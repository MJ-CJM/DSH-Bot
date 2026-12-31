import { setTimeout as delay } from 'node:timers/promises';
import { sameBot } from '../../shared/identity.js';
import { hasCredential } from '../../shared/secrets.js';
import { activeStates } from '../../shared/computer.js';
import { Serial } from '../common/operations.js';
import type { DshBotRegistry } from '../registry.js';
import type { Computers } from '../bot-computer/service.js';
import {
  assertAllowed,
  isActive,
  bindingKey,
  type ImService,
  type Rule,
  type Row,
  type Store,
} from './contract.js';
import { parseChoice, promptFor, type Generate } from './agent.js';
import { decide, control, taskAction, explicitAction } from './policy.js';
import {
  approvalRequired,
  deliver,
  desktopText,
  desktopReceipt,
  receivedTask,
  safeReply,
  settleDelivery,
  type Sender,
} from './replies.js';
import { fileIdentity, snapshot, writeResult } from './project.js';

export type Resolve = (row: Row) => { im: ImService; rule: Rule; name: string; maxText: number };
const completed = (r: Row) =>
  r.state === 'done'
    ? '已完成'
    : r.state === 'stopped'
      ? '已停止'
      : r.state === 'uncertain'
        ? '待核实'
        : r.state === 'waiting'
          ? '等待授权'
          : r.state === 'stopping'
            ? '正在停止'
            : isActive(r)
              ? '进行中'
              : '未完成';
const limit = (value: string, n: number) => (value.length > n ? `${value.slice(0, n - 1)}…` : value);
const duration = (row: Row) => Math.max(1, Math.min(row.deadline - Date.now(), 2147483000));
export class Worker {
  private readonly running = new Map<
    string,
    { controller: AbortController; done: Promise<void>; reconsider?: boolean }
  >();
  private readonly publications = new Map<string, Promise<boolean>>();
  private tails = new Map<string, Promise<void>>();
  private stopped = false;
  private readonly cancelling = new Map<string, Promise<Row['state'] | undefined>>();
  private admission = new Serial();
  constructor(
    private registry: DshBotRegistry,
    private store: Store,
    private resolve: Resolve,
    private generate: Generate,
    private send: Sender,
    private computers?: Computers
  ) {}
  private get messages() {
    return this.store.table('messages');
  }
  private rows() {
    return Array.from(this.messages.entries(), ([, r]) => r);
  }
  private put(row: Row) {
    return this.messages.put(row.key, structuredClone(row));
  }
  inFlight(key: string) {
    return this.running.has(key);
  }
  canResume(row: Row) {
    return (
      !this.cancelling.has(row.key) &&
      row.action === 'computer' &&
      row.state === 'running' &&
      row.actionAt !== undefined &&
      !this.running.has(row.key)
    );
  }
  // Publish the question before admitting any model, tool or control action.
  // This lane is separate from long-running work, so a desktop stop is prompt.
  private publish(row: Row, signal: AbortSignal) {
    if (!row.desktop) return Promise.resolve(true);
    const previous = this.publications.get(row.session);
    const ready = (previous ?? Promise.resolve(true))
      .then(async () => {
        const state = desktopReceipt(this.store, row);
        if (state === 'sent') return true;
        const check = () => {
          signal.throwIfAborted();
          assertAllowed(!this.stopped && row.deadline > Date.now());
          return this.resolve(row);
        };
        const timeout = this.registry.config.messageChannels?.timeoutMs;
        assertAllowed(timeout && row.state === 'received' && !row.decision && !row.actionAt);
        const abort = AbortSignal.any([signal, AbortSignal.timeout(Math.min(timeout, duration(row)))]);
        const delivery = await deliver(this.store, this.send, {
          record: row,
          phase: 'desktop',
          signal: abort,
          im: check().im,
          text: desktopText(row.text),
          check: () => {
            abort.throwIfAborted();
            check();
          },
        });
        return delivery === 'sent';
      })
      .catch(() => false)
      .then(async (sent) => {
        if (!sent && !signal.aborted && !this.stopped) {
          const current = this.messages.get(row.key);
          if (current && isActive(current)) {
            const state = desktopReceipt(this.store, current);
            const uncertain = state === 'sending' || state === 'unknown';
            await this.put({
              ...current,
              state: uncertain ? 'uncertain' : 'failed',
              issue: 'changed',
              delivery: uncertain ? 'unknown' : 'refused',
            });
          }
        }
        return sent;
      })
      .catch(() => false)
      .finally(() => {
        if (this.publications.get(row.session) === ready) this.publications.delete(row.session);
      });
    this.publications.set(row.session, ready);
    return ready;
  }
  schedule(row: Row) {
    if (this.stopped || this.cancelling.has(row.key)) return;
    const running = this.running.get(row.key);
    if (running) {
      if (row.reviewed && row.state === 'queued') running.reconsider = true;
      return;
    }
    const controller = new AbortController();
    const cmd = control(row.text);
    const lane = cmd && cmd.action !== 'reset' ? `control:${row.session}` : `work:${row.generation}`;
    const before = this.tails.get(lane) ?? Promise.resolve();
    const ready = this.publish(row, controller.signal);
    const done = before
      .then(async () => {
        if (!(await ready)) return;
        const live = this.messages.get(row.key);
        if (
          controller.signal.aborted ||
          this.cancelling.has(row.key) ||
          !live ||
          !['received', 'queued', 'running'].includes(live.state)
        )
          return;
        await this.run(structuredClone(live), controller.signal);
      })
      .catch(() => {})
      .finally(() => {
        const retry = this.running.get(row.key)?.reconsider;
        this.running.delete(row.key);
        if (this.tails.get(lane) === done) this.tails.delete(lane);
        // A fast approval can race with the end of the waiting notice.
        // Keep this recheck inside the tracked promise so close() drains it.
        if (retry && !this.stopped && !controller.signal.aborted) {
          const current = this.messages.get(row.key);
          if (current?.state === 'queued') this.schedule(current);
        }
      });
    this.running.set(row.key, { controller, done });
    this.tails.set(lane, done);
  }
  private settleCalls(row: Row, used?: number) {
    if (used === undefined || row.reserved === undefined) return;
    row.calls -= Math.max(0, row.reserved - used);
    delete row.reserved;
  }
  private async stopComputer(row: Row, rule: Rule): Promise<{ stopped: boolean; used?: number }> {
    if (!this.computers || !rule.computer || row.action !== 'computer') return { stopped: true };
    const { id, revision } = rule.computer;
    for (let n = 0; n < 24; n++) {
      const r = await this.computers
        .external(row.bot, id, revision, row.session, { kind: 'stop', id: row.request })
        .catch(() => undefined);
      if (!r) return { stopped: false };
      if (!activeStates.has(r.state)) return { stopped: r.state === 'stopped', used: r.calls };
      await delay(250);
    }
    return { stopped: false };
  }
  cancel(old: Row, rule: Rule) {
    const existing = this.cancelling.get(old.key);
    if (existing) return existing;
    // Aborting a runner can finish its promise before the stopping receipt
    // is durable. The periodic resume scan must not pick up that gap.
    const done = this.stop(old, rule).finally(() => this.cancelling.delete(old.key));
    this.cancelling.set(old.key, done);
    return done;
  }
  private async stop(old: Row, rule: Rule): Promise<Row['state'] | undefined> {
    let row = structuredClone(this.messages.get(old.key));
    if (!row) return;
    const running = this.running.get(row.key);
    running?.controller.abort();
    if (row.delivery === 'sending') {
      // The send may have reached the destination even though the worker was aborted.
      await running?.done;
      const current = this.messages.get(old.key);
      if (!current) return;
      row = structuredClone(settleDelivery(this.store, current));
      if (current.delivery === 'sending') await this.put(row);
    }
    if (!isActive(row)) return row.state;
    const wasRunning = row.actionAt !== undefined;
    row.state = 'stopping';
    await this.put(row);
    const { stopped, used } = wasRunning ? await this.stopComputer(row, rule) : { stopped: true, used: 0 };
    if (running && wasRunning) await running.done;
    const current = structuredClone(this.messages.get(row.key));
    assertAllowed(current);
    if (current.state === 'done' || current.state === 'uncertain') return current.state;
    this.settleCalls(current, used);
    current.state = stopped ? 'stopped' : 'uncertain';
    delete current.pending;
    await this.put(current);
    return current.state;
  }
  async revoke(version: string, rule: Rule) {
    const pending = this.rows().filter(
      (row) => row.rule === version && (isActive(row) || this.running.has(row.key))
    );
    for (const r of pending) this.running.get(r.key)?.controller.abort();
    await Promise.allSettled(pending.map((r) => this.cancel(r, rule)));
  }
  async close() {
    this.stopped = true;
    const tasks = [...this.running.values()];
    for (const t of tasks) t.controller.abort();
    await Promise.allSettled(tasks.map((t) => t.done));
    await Promise.allSettled(this.cancelling.values());
    await this.admission.close();
  }
  private async run(row: Row, original: AbortSignal) {
    const signal = AbortSignal.any([original, AbortSignal.timeout(duration(row))]);
    const check = () => {
      signal.throwIfAborted();
      assertAllowed(!this.stopped && Date.now() < row.deadline);
      return this.resolve(row);
    };
    const save = async () => {
      check();
      await this.put(row);
      check();
    };
    let rule: Rule | undefined;
    const reply = async (phase: NonNullable<Row['sendingPhase']>, text: string) => {
      const { im, maxText } = check();
      if (safeReply(text.trim())) text = limit(text.trim(), maxText);
      // A finished job can still be sending its result. Publish the new
      // phase with the final work state so an earlier ack cannot stand in
      // for a completed result, even across a process restart.
      row.delivery = 'sending';
      row.sendingPhase = phase;
      if (safeReply(text.trim())) row.notice = text.trim();
      else delete row.notice;
      await save();
      row.delivery = await deliver(this.store, this.send, { record: row, phase, signal, im, text, check });
      if (row.delivery !== 'sent') delete row.notice;
      delete row.sendingPhase;
      await save();
    };
    const history = () => {
      const prior = this.rows()
        .filter(
          (r) =>
            r.session === row.session &&
            r.at <= row.at &&
            r.key !== row.key &&
            r.state === 'done' &&
            r.delivery === 'sent'
        )
        .sort((a, b) => a.at - b.at);
      return prior.slice(prior.findLastIndex((r) => r.action === 'reset') + 1);
    };
    const reserve = (count: number) => {
      const { rule } = check();
      const rows = this.rows().filter((r) => r.at > Date.now() - 86400000 && sameBot(r.bot, row.bot));
      const sum = (rs: Row[]) => rs.reduce((n, r) => n + r.calls, 0);
      const actor = rows.filter(
        (r) =>
          r.event.actor.id === row.event.actor.id &&
          r.event.channel === row.event.channel &&
          r.event.fingerprint === row.event.fingerprint
      );
      if (
        sum(actor) + count > rule.policy.modelCalls ||
        sum(rows) + count > (this.registry.config.messageChannels?.botDailyCalls ?? 500)
      ) {
        row.issue = 'budget';
        throw new Error('budget');
      }
      row.calls += count;
    };
    const ask = async (phase: 'plan' | 'work', file?: string) => {
      const selected = check();
      await this.admission.run(async () => {
        reserve(1);
        await save();
      });
      const channel = this.registry.config.messageChannels;
      assertAllowed(channel);
      const access = selected.rule.computer;
      const observation =
        phase === 'plan' && access && decide(selected.rule.policy, 'computer').mode === 'allow'
          ? await this.computers?.observe(row.bot, access).catch(() => undefined)
          : undefined;
      check();
      return this.generate({
        record: row,
        rule: selected.rule,
        check,
        signal: AbortSignal.any([signal, AbortSignal.timeout(channel.timeoutMs)]),
        prompt: promptFor(selected.name, selected.rule, row, history(), phase, file, observation),
      });
    };
    try {
      rule = check().rule;
      if (!row.decision) {
        const immediate = control(row.text);
        row.state = 'planning';
        await save();
        row.decision = immediate ?? parseChoice(await ask('plan'));
        row.action = row.decision.action;
      }
      const choice = row.decision;
      const policy = rule.policy;
      const result = decide(policy, choice.action);
      if (!explicitAction(row.text, choice)) {
        row.state = 'denied';
        await save();
        if (policy.modes.chat === 'allow')
          await reply('answer', '请直接说明要执行的动作和目标。引用或假设中的操作不会执行。');
        return;
      }
      if (result.mode === 'deny') {
        row.state = 'denied';
        await save();
        if (policy.modes.chat === 'allow') await reply('answer', '这项操作未获授权，未执行。');
        return;
      }
      if (result.mode === 'ask' && !row.reviewed) {
        if ('file' in choice) {
          assertAllowed(
            choice.alias === policy.project?.alias &&
              row.text.includes(choice.alias) &&
              row.text.includes(choice.file)
          );
          row.target = fileIdentity(rule, choice.file, choice.action === 'create');
          row.detail = `${choice.alias} / ${choice.file}`;
        }
        row.pending = result.pending;
        // Publish the review only after the waiting notice settles. Otherwise
        // a late delivery write could undo an approval already made in the UI.
        if (policy.modes.chat === 'allow') await reply('waiting', approvalRequired);
        row.state = 'waiting';
        await save();
        return;
      }
      if (choice.action === 'chat' || choice.action === 'reset') {
        row.output = choice.action === 'chat' ? choice.answer : '已开启新话题。';
        row.state = 'done';
        await reply('answer', limit(row.output, 3990));
        return;
      }
      if (choice.action === 'status' || choice.action === 'cancel') {
        const possible = this.rows().filter(
          (r) =>
            r.ticket &&
            r.session === row.session &&
            r.key !== row.key &&
            (!choice.ticket || r.ticket === choice.ticket) &&
            (choice.action !== 'cancel' || isActive(r))
        );
        const current = possible.filter(isActive);
        const matches = current.length ? current : possible;
        let text = '没有找到你在本会话中的任务。';
        if (matches.length > 1)
          text =
            '请指定任务号 ' +
            matches
              .slice(-10)
              .map((r) => r.ticket)
              .join('、');
        if (matches.length === 1) {
          const t = matches[0];
          assertAllowed(t);
          if (choice.action === 'cancel') await this.cancel(t, rule);
          const live = this.messages.get(t.key);
          assertAllowed(live);
          text = `${live.ticket} ${completed(live)}`;
          if (choice.action === 'status' && live.state === 'done') text += this.output(live, rule);
        }
        row.output = text;
        row.state = 'done';
        await reply('control', text);
        return;
      }
      if (!row.ticket) {
        await this.admission.run(async () => {
          const journal = this.rows().filter((r) => sameBot(r.bot, row.bot) && r.ticket);
          const personal = journal.filter(
            (r) =>
              r.at > Date.now() - 86400000 &&
              r.event.actor.id === row.event.actor.id &&
              r.event.channel === row.event.channel &&
              r.event.fingerprint === row.event.fingerprint
          );
          if (personal.length >= policy.daily) {
            row.issue = 'budget';
            throw new Error('budget');
          }
          const counters = this.store.table('counters'),
            key = bindingKey(row.bot);
          const last =
            counters.get(key)?.last ??
            journal.reduce((n, j) => Math.max(n, Number(j.ticket?.slice(1)) || 0), 0);
          if (choice.action === 'computer') {
            const computer = check().rule.computer;
            assertAllowed(computer);
            reserve(computer.steps);
            row.reserved = computer.steps;
          }
          // Reserve an identifier before publishing the job. A crash may skip
          // a number, but never reuses one after retention or recovery.
          await counters.put(key, { last: last + 1 });
          row.ticket = `T${last + 1}`;
          row.state = 'queued';
          await save();
        });
        assertAllowed(row.ticket);
        await reply('ack', receivedTask(row.ticket));
      }
      row.state = 'running';
      await save();
      if (choice.action === 'computer') {
        const remote = rule.computer,
          pc = this.computers;
        assertAllowed(remote && pc);
        const options = [row.bot, remote.id, remote.revision, row.session] as const;
        const before = history()
          .filter((r) => r.action === 'computer')
          .at(-1);
        const resume = row.actionAt !== undefined;
        if (!resume) {
          row.actionAt = Date.now();
          await save();
        }
        let result = resume
          ? await pc.external(...options, { kind: 'status', id: row.request })
          : await pc.external(...options, {
              kind: 'submit',
              job: {
                id: row.request,
                prompt: row.text,
                files: [],
                ...(before && /刚才|上次|继续|reuse|previous/i.test(row.text)
                  ? { reuse: before.request }
                  : {}),
              },
              expires: row.deadline,
              install: policy.install,
            });
        const pcConfig = this.registry.config.botComputer;
        assertAllowed(pcConfig);
        const interval = Math.min(1500, pcConfig.leaseMs / 4);
        while (result && activeStates.has(result.state)) {
          await delay(interval, undefined, { signal });
          check();
          result = await pc.external(...options, { kind: 'renew', id: row.request });
        }
        this.settleCalls(row, result?.calls);
        if (result?.state === 'failed' || result?.state === 'stopped') {
          row.issue = 'computer';
          row.state = result.state;
          await save();
          await reply('result', `${row.ticket} ${completed(row)}，请查看电脑记录。`);
          return;
        }
        assertAllowed(result?.state === 'completed' && result.attempts.at(-1)?.passed);
        row.output = result.result;
        row.detail = `computer ${result.id} · ${result.attempts.length} attempts`;
      } else if (choice.action === 'read' || choice.action === 'create' || choice.action === 'write') {
        assertAllowed(
          choice.alias === policy.project?.alias &&
            row.text.includes(choice.alias) &&
            row.text.includes(choice.file)
        );
        if (row.reviewed)
          assertAllowed(row.target === fileIdentity(rule, choice.file, choice.action === 'create'));
        const current = snapshot(rule, choice.file, choice.action === 'create');
        if (choice.action === 'read') {
          row.output = await ask('work', current.text);
          row.detail = `${choice.file} · ${current.hash}`;
        } else {
          if (current.text !== undefined)
            assertAllowed(policy.modes.read === 'allow' || row.pending?.includes('read'));
          const body = await ask('work', current.text);
          row.actionAt = Date.now();
          await save();
          const sha = writeResult(rule, choice.file, current.hash, body, check);
          row.detail = `${choice.file} · ${current.hash} → ${sha}`;
          row.output = body;
        }
      } else row.output = await ask('work');
      assertAllowed(row.output !== undefined && !hasCredential(row.output));
      row.state = 'done';
      await reply('result', `${row.ticket} 已完成${this.output(row, rule)}`);
    } catch {
      if (original.aborted) return;
      if (rule && row.action === 'computer' && row.actionAt !== undefined && row.state !== 'done') {
        const final = await this.stopComputer(row, rule);
        this.settleCalls(row, final.used);
      }
      if (row.state === 'done' || row.state === 'failed' || row.state === 'denied') {
        await this.put(
          row.delivery === 'sending' ? settleDelivery(this.store, row) : { ...row, delivery: 'unknown' }
        );
        return;
      }
      row.state = row.actionAt !== undefined ? 'uncertain' : 'failed';
      row.issue ??= signal.aborted ? 'timeout' : row.action === 'computer' ? 'computer' : 'execution';
      delete row.output;
      await this.put(row);
      if (rule && !signal.aborted && (row.ticket || rule.policy.modes.chat === 'allow'))
        await reply(
          'result',
          row.issue === 'budget'
            ? '本次额度不足，未继续执行。已接下的任务仍可查询或停止。'
            : `${(row.ticket ? `${row.ticket} ` : '') + completed(row)}，请查看桌面任务记录。`
        ).catch(() => {});
    }
  }
  private output(row: Row, rule: Rule) {
    if (!taskAction(row.action) || rule.policy.reply === 'status' || !row.output) return '';
    if (rule.policy.reply === 'summary') {
      if (row.action === 'write' || row.action === 'create') return '，已保存 1 个文件。';
      if (row.action === 'computer') return '，电脑验证通过。';
      return `，已生成 ${row.output.length} 字的结果。`;
    }
    return `\n${limit(row.output, 3850)}`;
  }
}
