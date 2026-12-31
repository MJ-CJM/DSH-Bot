import {
  activeStates,
  type ComputerView,
  type ToolProgress,
  type Receipt,
  type ComputerSettings,
} from '../src/shared/computer.js';
import {
  ensure,
  hash,
  cleanIssue,
  inventory,
  savedJob,
  type Inventory,
  type Job,
  type Command,
  type Artifact,
  type Instruction,
} from '../src/host/bot-computer/protocol.js';
import { Channel } from './channel.js';
import { prepareTools } from './packages.js';
import type { Engine } from './engine.js';

export class Jobs {
  index: Inventory;
  rows = new Map<string, Job>();
  running?: { id: string; controller: AbortController; done: Promise<void> };
  private toolProgress?: ToolProgress;
  private writing: Promise<unknown> = Promise.resolve();
  private closing = false;
  private settling = false;
  private constructor(
    readonly engine: Engine,
    public channel: Channel,
    index: Inventory
  ) {
    this.index = index;
  }
  static async open(engine: Engine) {
    const channel = new Channel(engine, await engine.launch('service'));
    try {
      await channel.ready();
      const current = inventory.nullish().parse(await channel.get('inventory'));
      const owner = hash(engine.config.token + engine.config.instance);
      ensure((current?.owner ?? owner) === owner && (current || !engine.config.engine), 'volume');
      const jobs = new Jobs(engine, channel, current ?? { ids: [], tools: [], paused: false, owner });
      if (!current) await jobs.persist();
      for (const key of jobs.index.ids) {
        const job = savedJob.parse(await channel.get(key));
        ensure(
          job.receipt.id === key &&
            job.input.job.id === key &&
            !jobs.rows.has(key) &&
            job.receipt.inputHash === hash(JSON.stringify({ job: job.input.job, scope: job.input.scope })) &&
            !!job.input.scope === (job.receipt.source !== 'owner') &&
            !!job.input.scope === (job.lease !== undefined),
          'storage'
        );
        jobs.rows.set(key, job);
        if (activeStates.has(job.receipt.state) && job.receipt.state !== 'queued') {
          job.receipt.state = 'uncertain';
          delete job.receipt.installing;
          job.receipt.issue = 'computer-interrupted';
          await jobs.persist(job);
        }
      }
      return jobs;
    } catch (e) {
      await channel.running.close();
      throw e;
    }
  }
  private persist(job?: Job) {
    if (job) job.receipt.updated = Date.now();
    const snapshot = structuredClone(job);
    const index = structuredClone(this.index);
    const next = this.writing.then(async () => {
      if (snapshot) await this.channel.put(snapshot.receipt.id, snapshot);
      await this.channel.put('inventory', index);
    });
    this.writing = next.catch(() => {
      this.closing = true;
    });
    return next;
  }
  private live(row: Job) {
    const now = Date.now();
    return now < row.receipt.expires && (row.lease === undefined || now < row.lease);
  }
  private async submit(input: Instruction) {
    ensure(this.engine.config.settings.model.trim(), 'model');
    const t = Date.now(),
      key = input.job.id;
    const inputHash = hash(JSON.stringify({ job: input.job, scope: input.scope }));
    const old = this.rows.get(key);
    if (old) {
      ensure(inputHash === old.receipt.inputHash, 'conflict');
      return;
    }
    ensure(
      !this.index.paused && !this.closing && input.expires > t && this.index.ids.length < 10000,
      'paused'
    );
    if (input.job.reuse) {
      const other = this.rows.get(input.job.reuse);
      ensure(other && other.input.scope === input.scope && other.receipt.state === 'completed', 'scope');
    }
    const receipt: Receipt = {
      id: key,
      prompt: input.job.prompt,
      source: input.scope ? 'channel' : 'owner',
      state: 'queued',
      inputHash,
      created: t,
      updated: t,
      expires: Math.min(input.expires, t + 60000 * this.engine.config.settings.minutes),
      calls: 0,
      attempts: [],
      image: this.engine.image,
      platform: this.engine.platform,
      result: '',
    };
    const row = {
      input,
      receipt,
      plans: [],
      lease: input.scope ? t + this.engine.config.leaseMs : undefined,
    };
    this.rows.set(key, row);
    this.index.ids.push(key);
    await this.persist(row);
  }
  private async work(row: Job, signal: AbortSignal) {
    const { receipt: r, input } = row;
    const settings = this.engine.config.settings;
    const check = () => {
      signal.throwIfAborted();
      ensure(this.live(row), 'expired');
    };
    let retriedLimit = false;
    try {
      for (; r.calls < settings.steps; ) {
        check();
        r.state = 'planning';
        r.calls++;
        await this.persist(row);
        let choice: Job['plans'][number];
        try {
          choice = await this.channel.think(row, signal);
        } catch (error) {
          // An explicitly truncated desktop response contains no executable
          // plan. Charge the failed turn, then allow one fresh generation
          // within the original lease, duration and call budget.
          check();
          if (
            !settings.useDesktop ||
            retriedLimit ||
            r.calls >= settings.steps ||
            cleanIssue(error) !== 'computer-output-limit'
          )
            throw error;
          retriedLimit = true;
          r.issue = 'computer-output-limit';
          continue;
        }
        if (r.issue === 'computer-output-limit') delete r.issue;
        check();
        const tools = await this.prepare(row, choice, signal);
        check();
        row.plans.push(choice);
        r.state = 'running';
        delete this.toolProgress;
        delete r.installing;
        await this.persist(row);
        check();
        const run = await this.channel.execute(row, choice, signal, tools?.id);
        const passed =
          run.code === 0 &&
          choice.outputs.every(name => run.artifacts.some(a => a.name === name)) &&
          (input.job.expected === undefined
            ? Boolean(run.stdout.trim() || run.artifacts.some(a => a.base64))
            : input.job.expected.trim() === run.stdout.trim());
        const artifacts = run.artifacts.map(({ base64, ...f }) => ({
          ...f,
          bytes: Buffer.byteLength(base64, 'base64'),
        }));
        const attempt = {
          time: Date.now(),
          container: run.container,
          code: run.code,
          stdout: run.stdout,
          stderr: run.stderr,
          passed,
          scriptHash: hash(choice.script),
          tools: tools?.id,
          artifacts,
        };
        await this.channel.put(`${r.id}-${r.attempts.length + 1}`, run.artifacts);
        r.attempts.push(attempt);
        check();
        if (passed) {
          r.state = 'completed';
          r.result = run.stdout;
          delete r.issue;
          break;
        }
        r.issue = 'computer-verification';
        await this.persist(row);
      }
      if (r.state !== 'completed') r.state = 'failed';
    } catch (error) {
      const cancelled = signal.aborted || !this.live(row);
      const unresolved = cleanIssue(error) === 'computer-stop-unconfirmed';
      r.state = unresolved ? 'uncertain' : cancelled ? 'stopped' : 'failed';
      r.issue = unresolved ? 'computer-stop-unconfirmed' : cancelled ? 'computer-stopped' : cleanIssue(error);
      delete this.toolProgress;
      delete r.installing;
    } finally {
      await this.persist(row);
    }
  }
  private async prepare(row: Job, choice: Job['plans'][number], signal: AbortSignal) {
    if (!choice.packages.length) return;
    // The durable v1 receipt has one preparation state. Only the actual
    // resolver knows whether this job needs a new volume or an existing one.
    const progress = (kind: ToolProgress['kind']) => {
      signal.throwIfAborted();
      row.receipt.state = 'installing';
      row.receipt.installing = choice.packages;
      this.toolProgress = { jobId: row.receipt.id, kind };
      return this.persist(row);
    };
    const tool = await prepareTools(this.engine, choice, this.index.tools, row.input.install, signal, progress);
    if (tool && !this.index.tools.some(t => t.id === tool.id)) {
      if (signal.aborted || !this.live(row)) {
        await this.engine.forgetCandidate(tool.id);
        throw new Error('computer-expired');
      }
      this.index.tools.push(tool);
      await this.persist(row);
    }
    return tool;
  }
  async stop(row: Job) {
    const r = row.receipt;
    if (!activeStates.has(r.state)) return;
    if (this.running?.id === r.id) {
      r.state = 'stopping';
      this.running.controller.abort();
    } else r.state = 'stopped';
    await this.persist(row);
  }
  get disconnected() {
    return (this.channel.closed || this.closing) && !this.settling && !this.running;
  }
  async stopAll() {
    this.closing = true;
    for (const row of this.rows.values()) await this.stop(row);
    await this.running?.done;
    await this.writing;
    await this.channel.running.close();
  }
  tick() {
    if (this.running) {
      const active = this.rows.get(this.running.id);
      if (!active || !this.live(active)) this.running.controller.abort();
    }
    if (this.running || this.settling || this.closing || this.channel.closed || this.index.paused) return;
    const next = [...this.rows.values()].find(j => j.receipt.state === 'queued');
    if (!next) return;
    // Let the owner cancel an accepted task before spending a model call.
    // An external task already has a short, renewable lease.
    if (!next.input.scope && Date.now() < next.receipt.created + this.engine.config.startDelayMs) return;
    const controller = new AbortController();
    const done = this.work(next, controller.signal)
      .catch(() => {
        this.closing = true;
      })
      .finally(() => {
        this.running = undefined;
      });
    this.running = { id: next.receipt.id, controller, done };
  }
  private state() {
    return this.channel.closed || this.closing ? 'offline' : this.index.paused ? 'paused' : 'online';
  }
  private status(first?: Job): ComputerView {
    const jobs: Receipt[] = first ? [first.receipt] : [];
    let size = first ? Buffer.byteLength(JSON.stringify(first.receipt)) : 0;
    for (const row of Array.from(this.rows.values()).reverse()) {
      if (row === first) continue;
      size += Buffer.byteLength(JSON.stringify(row.receipt));
      if (jobs.length >= 50 || size > 3000000) break;
      jobs.push(row.receipt);
    }
    const progress = this.toolProgress;
    return {
      computerId: this.engine.config.instance,
      revision: 0,
      settings: this.engine.config.settings,
      state: this.state(),
      jobs,
      ...(progress && jobs.some(r => r.id === progress.jobId && r.state === 'installing')
        ? { toolProgress: progress }
        : {}),
      tools: this.index.tools,
      engine: this.engine.engine,
      platform: this.engine.platform,
      image: this.engine.image,
    };
  }
  private idle() {
    ensure(!this.running && ![...this.rows.values()].some(r => activeStates.has(r.receipt.state)), 'busy');
  }
  private async rebuild() {
    this.idle();
    let next: Channel | undefined;
    try {
      await this.channel.running.close();
      ensure(!this.closing, 'offline');
      next = new Channel(this.engine, await this.engine.launch('service'));
      await next.ready();
      const stored = inventory.parse(await next.get('inventory'));
      ensure(stored.owner === this.index.owner, 'volume');
      // Compare the persisted representation, including paused state and tools.
      ensure(JSON.stringify(stored) === JSON.stringify(inventory.parse(this.index)), 'storage');
      ensure(!this.closing && !next.closed, 'offline');
      this.channel = next;
    } catch (error) {
      // The old channel has already been retired. Fail closed until the
      // owner resumes from the verified volume with a fresh manager.
      this.closing = true;
      await next?.running.close();
      throw error;
    }
  }
  async command(cmd: Command, configure: (v: ComputerSettings) => Promise<void>): Promise<ComputerView> {
    // work() marks the receipt terminal before its final write finishes.
    // Publish that result and allow idle-only commands at the same boundary.
    const brief = cmd.kind === 'status' && cmd.brief;
    const run = this.running;
    const row = run && this.rows.get(run.id);
    if (!brief && run && row && !activeStates.has(row.receipt.state)) await run.done;
    if (cmd.kind === 'status')
      return brief || this.closing ? { state: this.state(), revision: 0, tools: [], jobs: [] } : this.status();
    ensure(!this.closing, 'offline');
    this.settling = true;
    try {
      if (cmd.kind === 'configure') {
        this.idle();
        await configure(cmd.settings);
        this.engine.config.settings = cmd.settings;
      } else if (cmd.kind === 'submit') {
        await this.submit(cmd.input);
        return this.status(this.rows.get(cmd.input.job.id));
      } else if (cmd.kind === 'control') {
        if (cmd.op === 'pause' || cmd.op === 'resume') {
          this.index.paused = cmd.op === 'pause';
          await this.persist();
        } else if (cmd.op === 'rebuild') {
          await this.rebuild();
        } else await this.stopAll();
      } else {
        const job = this.rows.get(cmd.id);
        ensure(job, 'missing');
        if ('scope' in cmd && cmd.scope !== undefined) ensure(cmd.scope === job.input.scope, 'scope');
        if (cmd.kind === 'lookup') return this.status(job);
        if (cmd.kind === 'stop') {
          await this.stop(job);
          return this.status(job);
        }
        if (cmd.kind === 'evidence') {
          const { id, files, expected } = job.input.job;
          return {
            ...this.status(job),
            evidence: { id, files, expected, scripts: job.plans.map(p => p.script) },
          };
        }
        if (cmd.kind === 'renew') {
          ensure(job.input.scope === cmd.scope && this.live(job), 'expired');
          job.lease = Date.now() + this.engine.config.leaseMs;
          return this.status(job);
        }
        if (cmd.kind === 'file') {
          const receipt = job.receipt.attempts[cmd.attempt - 1];
          const target = receipt?.artifacts.find(f => f.name === cmd.name);
          ensure(target, 'missing');
          const files = await this.channel.get<Artifact[]>(`${cmd.id}-${cmd.attempt}`);
          const file = files?.find(f => f.name === cmd.name);
          ensure(file && hash(Buffer.from(file.base64, 'base64')) === target.hash, 'artifact');
          return { ...this.status(), file };
        }
      }
      return this.status();
    } finally {
      this.settling = false;
    }
  }
}
