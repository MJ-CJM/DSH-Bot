import { expectProgressReply } from './result-recall.js';
import { workRuntime } from '../work-status.js';
import { peerRoute } from '../external-dispatch/peer.js';
import { requiresScopedExchange, EXCHANGE_FAILED } from '../memory/exchange-lease.js';
import { addressedPeerTask } from '../supergroup/peer-task.js';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { registerWorkerCapability } from '../groups/worker-capabilities.js';
import { defineTool, type ToolExecution } from '@deepseek-ai/dsh-tools';
import { messageToolInputSchema, retainedHistoryMessageInput, type MessageToolInput } from '../../shared/messaging.js';
import { digest, OperationError } from '../common/operations.js';
import { getBotBinding } from '../bot-context.js';
import { invocation } from './safety.js';
import { outlets } from '../data-flow/tool-guard.js';
import { fullAccess } from '../common/confirmations.js';
import type { MessagingSafety } from './safety.js';
import en from '../../../locale/en.json' with { type: 'json' };
import zh from '../../../locale/zh.json' with { type: 'json' };
import { getScopedCollaborationBinding } from '../supergroup/collaboration.js';
import { Config as SupergroupSettings } from '../supergroup/config.js';
import { hasOperationCode } from '../../shared/operation-errors.js';
import { HarnessError } from '@deepseek-ai/dsh-llm';
export function registerMessageTool(agent: Agent, safety: MessagingSafety): () => void {
  const ctx = agent.ctx;
  const registry = ctx.get('dshBots');
  if (!registry) throw new OperationError('unavailable');
  const current = () => { const service = ctx.get('dshBotMessaging'); if (!service) throw new OperationError('unavailable'); return service; };
  const scopedOnly = new WeakSet<ToolExecution>();
  const proposals = new WeakMap<ToolExecution, { digest: string; targets: Array<{ botId: string; botCreatedAt: number }> }>();
  const owning = async () => getScopedCollaborationBinding(agent)?.bot ?? current().exact(agent);
  const stamp = async (input: MessageToolInput, exec: ToolExecution, target: unknown) => digest([input, target, invocation(agent, exec), await registry.get((await owning()).botId), agent.session.snapshotEvents().filter((e) => e.type === 'user/message').map((e) => e.type === 'user/message' ? e.data.id : '')]);
  let active = true;
  /** A teammate exchange that ended must not read as an approval rejection (live run 2026-12-09: the model blamed
   * approval and told the user to change the permission mode). */
  /** Tool texts in the language of the person's latest message. */
  const localTools = () => {
    const said = agent.session.snapshotEvents().findLast(event => event.type === 'user/message' && event.data.source.kind === 'user');
    const text = said?.type === 'user/message' ? said.data.content.map(block => block.type === 'text' ? block.text : '').join('') : '';
    return (/\p{Script=Han}/u.test(text) ? zh : en).tools;
  };
  const exchangeEnded = (error: unknown, to: string) => {
    const tools = localTools();
    if (hasOperationCode(error, 'exchange-closed')) return new HarnessError(tools['bot_message.exchangeClosed'], 'automation/exchange-closed');
    if (hasOperationCode(error, 'dispatch-scope')) return new HarnessError(tools['bot_message.dispatchScope']
      .replace(/\{to\}/g, () => registry.botSnapshot?.(to)?.name ?? to), 'automation/dispatch-scope');
    if (hasOperationCode(error, 'answers-not-sent')) return new HarnessError(tools['bot_message.answersNotSent'], 'automation/answers-not-sent');
    if (hasOperationCode(error, 'message-too-large')) return new HarnessError(tools['bot_message.tooLarge']
      .replace('{limit}', () => String(registry.config.messageMaxBytes)), 'automation/message-too-large');
    if (error !== 'deadline') return error;
    const minutes = String(Math.max(1, Math.round(SupergroupSettings(registry.config.supergroup).timeoutMs / 60000)));
    return new HarnessError(tools['bot_message.exchangeTimedOut'].replace('{to}', () => to).replace('{minutes}', () => minutes),
      'automation/exchange-timeout');
  };
  const read = async (exec: ToolExecution) => {
    exec.signal.throwIfAborted();
    if (!active || !safety.active || exec.agent !== agent || exec.parent !== undefined)
      throw new OperationError('approval-denied');
    await owning();
    return messageToolInputSchema.parse(exec.arguments);
  };
  const scope = async (input: MessageToolInput) => {
    if (input.action === 'list') return 'list';
    const key = input.action === 'reply' ? current().store.get(input.replyTo)?.envelope.from : undefined;
    const bot = await registry.get(input.action !== 'reply' ? input.to : key?.botId ?? '').catch(error => {
      if (requiresScopedExchange(registry.memoryKernel) && input.action === 'send') throw new Error(EXCHANGE_FAILED);
      throw error;
    });
    const recipient = {botId:bot.id,botCreatedAt:bot.createdAt};
    const route = input.action === 'query' || input.action === 'send' && input.mode === 'ask' ? peerRoute(registry,recipient) : undefined;
    return { ...recipient, revision: bot.updatedAt, route };
  };
  return ctx.effect(() => {
    const off = ctx.on('tools/pre-execute', async (exec, next) => {
      if (exec.name !== 'bot_message') return next();
      const input = await read(exec), target = await scope(input);
      const decision = await next();
      if (decision.kind === 'deny' || decision.kind === 'cancel') return decision;
      const targets = typeof target === 'string' ? [] : [{ botId: target.botId, botCreatedAt: target.botCreatedAt }];
      if (requiresScopedExchange(registry.memoryKernel) && input.action === 'send') scopedOnly.add(exec);
      proposals.set(exec, { digest: await stamp(input, exec, target), targets });
      if (input.action === 'list' || input.action === 'result' || input.action === 'query' ||
          registry.memoryAdmission?.restrictsHistory && retainedHistoryMessageInput(input)) return decision;
      // Checked collaborative execution or exact managed egress handles the ordinary data permission.
      // Return the upstream decision unchanged so host policy can still require a native approval.
      const ordinary = input.action === 'reply' || input.priority === 'normal';
      const fromKey = getBotBinding(agent);
      let reviewTeamDispatch = false;
      if (input.action === 'send' && fromKey && !agent.session.header.parentSession && typeof target !== 'string' &&
        registry.botSnapshot?.(fromKey.botId, fromKey.botCreatedAt)?.builtinRole === 'chief' &&
        registry.botSnapshot?.(target.botId, target.botCreatedAt)?.builtinRole === 'sidekick' && !registry.config.supergroup.enabled) {
        const messageId = current().provenance(agent).userMessageId;
        const event = agent.session.snapshotEvents().findLast(e => e.type === 'user/message' && e.data.id === messageId);
        const text = event?.type === 'user/message' ? event.data.content.map(block => block.type === 'text' ? block.text : '').join('\n') : '';
        reviewTeamDispatch = !addressedPeerTask(text, target.botId, await registry.list());
      }
      if (ordinary && !reviewTeamDispatch && (getScopedCollaborationBinding(agent) || outlets(registry))) return decision;
      // Desktop 「完全权限」: the Bot decides how it talks to its teammates (interrupts, unprompted dispatch).
      if (decision.kind !== 'ask' && fullAccess(agent)) return decision;
      const from = getBotBinding(agent);
      const values = { from: from?.botId ?? '', to: typeof target === 'string' ? target : target.botId,
        mode: input.action === 'reply' ? 'reply' : input.mode, content: input.content,
        priority: input.action === 'reply' ? 'normal' : input.priority };
      const describe = (dict: typeof en) => {
        const message = dict.tools['bot_message.approval'].replace(/\{(from|to|mode|content|priority)\}/g,
          (_, key: keyof typeof values) => values[key]);
        return values.priority === 'interrupt' ? `${dict.tools['bot_message.interruptWarning']}\n${message}` : message;
      };
      const displayReason = { en: describe(en), zh: describe(zh) };
      if (decision.kind === 'ask') {
        displayReason.en += `\n${decision.displayReason?.en ?? decision.reason}`;
        displayReason.zh += `\n${decision.displayReason?.zh ?? decision.reason}`;
      }
      return { kind: 'ask', reason: displayReason.en, displayReason };
    }, { prepend: true });
    const guard = ctx.tools.guard((exec) => exec.name === 'bot_message' &&
      (!active || exec.parent !== undefined || !proposals.has(exec)) ? 'Message approval missing or nested dispatch' : undefined);
    const release = registerWorkerCapability(agent, defineTool({
      name: 'bot_message', description: en.tools['bot_message.description'],
      parameters: {
        action: { type: 'string', required: true, enum: ['list', 'send', 'reply', 'result', 'query'] },
        topic: { type: 'string', enum: ['capabilities', 'progress', 'previous-result', 'runtime', 'tasks', 'team-overview', 'report'] },
        to: { type: 'string' }, content: { type: 'string' }, mode: { type: 'string', enum: ['ask', 'notify'] },
        priority: { type: 'string', enum: ['normal', 'interrupt'] }, replyTo: { type: 'string' }, requestId: { type: 'string' },
        sharePrivate: { type: 'boolean' }, inReplyToContext: { type: 'string' }, answerIds: { type: 'array', items: { type: 'string' } },
        cursor: { type: 'string' }, limit: { type: 'integer' },
      },
      output: { schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(_args, exec) {
        const input = await read(exec), target = await scope(input);
        if (proposals.get(exec)?.digest !== await stamp(input, exec, target)) throw new OperationError('conflict');
        const external = typeof target !== 'string' ? target.route : undefined;
        if (registry.memoryAdmission?.restrictsHistory && input.action !== 'list') {
          const retained = retainedHistoryMessageInput(input), supergroup = registry.supergroup;
          if (retained?.action !== 'send' || !supergroup || getScopedCollaborationBinding(agent))
            throw new OperationError('approval-denied');
          // The proposed message body is never sent. The native dispatch service projects
          // only the task that the user addressed to this exact recipient in the current turn.
          const result = await supergroup.dispatchAddressedMessage(agent, retained.to, exec.signal);
          return JSON.parse(JSON.stringify(result));
        }
        const humanId = input.action === 'query' ? current().provenance(agent).userMessageId : undefined;
        if (input.action === 'query') {
          if (!humanId) throw new OperationError('approval-denied');
          if (['runtime','tasks','progress','team-overview'].includes(input.topic)) {
            if(typeof target==='string' || agent.session.header.parentSession || registry.memoryKernel?.blocked)
              throw new OperationError('approval-denied');
            // Model callers never inherit the owner's cross-session visibility.
            if(input.topic==='team-overview')return {scope:'directory',items:registry.directorySnapshot().map(({id,name})=>({id,name}))} as {scope:string;items:{id:string;name:string}[]};
            const {out}=workRuntime(ctx,registry,{botId:target.botId,botCreatedAt:target.botCreatedAt});
            const runtime={name:out.name,engine:out.engine,selected:out.selected??null,lastUsed:out.last??null};
            if(input.topic==='runtime')return runtime;
            const peer=await current().peerResult(agent,input.to,undefined,true);
            const summary={...runtime,scope:'shared-only',lastExchange:peer.status,globalStatus:'unknown'};
            return summary;
          }
          if (input.topic==='report') {
            const message=agent.session.snapshotEvents().findLast(e=>e.type==='user/message'&&e.data.id===humanId);
            const body=message?.type==='user/message' && message.data.source.kind==='user'?
              message.data.content.map(b=>b.type==='text'?b.text:'').join(''):'';
            if(!/汇报|报告|主动说明|status report|brief me/iu.test(body) || typeof target==='string' ||
              /不要|不想|无需|不用|拒绝|禁止|不许|别让|do not|don't|never/iu.test(body.replace('不要重复派工','').replace('Do not repeat the task.','')) ||
              registry.directorySnapshot().filter(b=>body.includes(b.name)||body.includes(b.id)).length!==1 ||
              !registry.directorySnapshot().some(b=>b.id===target.botId && (body.includes(b.name)||body.includes(b.id))))
              throw new OperationError('approval-denied');
          } else {
            const found = await current().resolveQuery(agent, input);
            if (found) return { ...found };
            if (external) return {status:'missing'};
          }
        }
        if (input.action === 'result') return { ...await current().peerResult(agent, input.to, input.requestId) };
        if (input.action === 'list') {
          if (!getScopedCollaborationBinding(agent)) return current().directory(agent, input.cursor, input.limit);
          const items = registry.directorySnapshot().filter(bot => bot.id !== getBotBinding(agent)?.botId && (!input.cursor || bot.id > input.cursor)).slice(0, input.limit);
          return { items };
        }
        const collaboration = ctx.get('dshBotCollaboration');
        try {
          const prepared = (input.action === 'send' && input.priority === 'normal' && !input.sharePrivate) ||
            (input.action === 'query' && input.topic === 'report')
            ? await collaboration?.preparePeer(agent, input.to, invocation(agent, exec), input, exec.signal) : undefined;
          if (prepared) {
            if (!collaboration || (prepared.mode === 'ask' && prepared.route?.stamp !== external?.stamp))
              throw new OperationError('conflict');
            const value = await collaboration.execute(prepared, input, exec.signal);
            if (requiresScopedExchange(registry.memoryKernel) && value.status !== 'completed') throw new Error(EXCHANGE_FAILED);
            if (external && prepared.progress && value.status === 'completed' && value.requestMessageId && !agent.session.header.parentSession)
              expectProgressReply(agent,prepared.scope.messageId,exec.callId,prepared.target.botId,value.requestMessageId,prepared.report);
            return { ...value };
          }
        } catch (error) {
          if (scopedOnly.has(exec) || requiresScopedExchange(registry.memoryKernel)) throw new Error(localTools()['bot_message.scopedFailed']);
          if (external && !(error instanceof HarnessError) && !exec.signal.aborted)
            throw new HarnessError(localTools()['bot_message.engineFailed'].replace('{engine}',()=>external.name), 'automation/peer-engine');
          throw exchangeEnded(error, input.action === 'send' ? input.to : '');
        }
        if (external) throw new HarnessError(localTools()['bot_message.engineScope'].replace('{engine}',()=>external.name), 'automation/dispatch-scope');
        // No worker was prepared. This invocation never dispatched, so a
        // status lookup would be both misleading and outside the scoped tool.
        if (scopedOnly.has(exec) || requiresScopedExchange(registry.memoryKernel))
          throw new Error(localTools()['bot_message.scopedNotSent']);
        // answerIds only shapes a task the Host drafts from the person's words. This send carries content as written,
        // so refuse rather than report a queued message without the chosen answers (review on #92).
        if (input.action === 'send' && input.answerIds?.length)
          throw new HarnessError(localTools()['bot_message.answersNotSent'], 'automation/answers-not-sent');
        if (getScopedCollaborationBinding(agent)) throw new OperationError('approval-denied');
        if (typeof target === 'string') throw new OperationError('invalid');
        exec.signal.throwIfAborted();
        safety.grant(agent, input, { botId: target.botId, botCreatedAt: target.botCreatedAt },
          digest([agent.session.id, invocation(agent, exec)]), proposals.get(exec)?.targets ?? [], exec.signal,
          () => active && (!humanId || current().provenance(agent).userMessageId === humanId));
        try { return await current().send(agent, input, invocation(agent, exec), exec.signal); }
        catch (error) { throw exchangeEnded(error, target.botId); }
        finally { safety.revoke(digest([agent.session.id, invocation(agent, exec)])); }
      },
    }));
    return () => { active = false; release(); guard(); off(); };
  }, 'dsh-bot: bot_message');
}
