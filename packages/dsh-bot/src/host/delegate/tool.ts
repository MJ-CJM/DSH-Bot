import { readPresetStatus } from '../registry/snapshot.js';
import { peerRoute } from '../external-dispatch/peer.js';
import { digest } from '../common/operations.js';
import { requiresScopedExchange, EXCHANGE_FAILED, scopedDelegateCalls } from '../memory/exchange-lease.js';
import { startDelegate } from '../data-flow/delegation.js';
import { registerWorkerCapability } from '../groups/worker-capabilities.js';
import type { SubagentActivation } from '@deepseek-ai/dsh-subagent';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { HarnessError } from '@deepseek-ai/dsh-llm';
import { defineTool, type ToolExecution } from '@deepseek-ai/dsh-tools';
import en from '../../../locale/en.json' with { type: 'json' };
import zh from '../../../locale/zh.json' with { type: 'json' };
import { delegateToolInputSchema } from '../../shared/delegate.js';
import { hasOperationCode } from '../../shared/operation-errors.js';
import { getBotBinding } from '../bot-context.js';
import { assertInteractiveOrigin } from './guard.js';
import { confirmationsOff, fullAccess } from '../common/confirmations.js';
import { assertBotRoute, botAgentOptions, isModelCatalog } from '../common/model-routes.js';
import { supportsContinuableSpawn } from '../common/subagent-activation.js';
import { DshBotError } from '../errors.js';
import type {} from '../automation/coordinator.js';
import { getScopedCollaborationBinding } from '../supergroup/collaboration.js';

export const BOT_DELEGATE_TOOL_NAME = 'bot_delegate';
const SPAWN_MODEL_UNSUPPORTED_MESSAGE = 'Native spawn does not support Bot model selection';
export function registerDelegateTool(owner: Agent): () => void {
  const ctx = owner.ctx;
  const approved = new WeakMap<ToolExecution, { id: string; createdAt: number; updatedAt: number }>();
  const routes = new WeakMap<ToolExecution, {stamp?:string; binding:string}>();
  const route = async (args: ReturnType<typeof read>) => {
    const registry = ctx.get('dshBots');
    if (!registry) throw new HarnessError('Bot registry is unavailable','automation/unavailable');
    const target = await registry.get(args.targetBotId);
    const key = {botId:target.id,botCreatedAt:target.createdAt};
    return {stamp:peerRoute(registry,key)?.stamp,binding:digest([key,target.updatedAt,args])};
  };
  const automatic = new WeakMap<ToolExecution, string>();
  const lifetime = new AbortController();
  const starts = new Set<Promise<SubagentActivation>>();
  const active = new Set<SubagentActivation>();
  // Same live invocation can be retried without starting two children. Native
  // catalog owns durable child identity; this is not a restart replay ledger.
  let currentStep = -1;
  const receipts = new Map<string, { args: string; receipt: Promise<{ childId: string; status: string }> }>();
  const read = (exec: ToolExecution) => {
    if (exec.agent !== owner || !getBotBinding(owner))
      throw new HarnessError('Missing owning Bot binding', 'automation/invalid');
    if (ctx.get('dshBotCollaboration')?.enabled() && exec.parent !== undefined)
      throw new HarnessError(en.tools['bot_supergroup.textToolBoundary'], 'automation/invalid');
    exec.signal.throwIfAborted();
    const stores = ctx.get('dshBotAutomationStores');
    const native = ctx.get('subagents');
    const provider = native?.getProvider('spawn');
    if (
      !stores ||
      !provider ||
      provider.inheritsParentContext ||
      !provider.capabilities.agentPreset ||
      !provider.capabilities.depthLimit ||
      !supportsContinuableSpawn(provider)
    ) {
      throw new HarnessError('Native spawn is unavailable', 'automation/unavailable');
    }
    lifetime.signal.throwIfAborted();
    if (!getScopedCollaborationBinding(owner)) assertInteractiveOrigin(owner, stores.runs);
    const parsed = delegateToolInputSchema.safeParse(exec.arguments);
    if (!parsed.success) throw new HarnessError('Invalid delegate arguments', 'automation/invalid');
    return parsed.data;
  };
  return ctx.effect(() => {
    const off = ctx.on(
      'tools/pre-execute',
      async (exec, next) => {
        if (exec.name !== BOT_DELEGATE_TOOL_NAME) return next();
        const args = read(exec);
        const decision = await next();
        if (decision.kind === 'deny' || decision.kind === 'cancel') return decision;
        const collaboration = ctx.get('dshBotCollaboration');
        const selected = await route(args);
        routes.set(exec,selected);
        if (selected.stamp && (!collaboration || exec.parent !== undefined))
          throw new HarnessError(en.tools['bot_message.engineScope'].replace('{engine}','Bot'),'automation/dispatch-scope');
        if (selected.stamp || decision.kind !== 'ask' && collaboration?.enabled()) {
          const callId = JSON.stringify([owner.session.snapshotEvents().findLast(event => event.type === 'step/start' || event.type === 'turn/start')?.seq, exec.rootCallId, exec.callId]);
          automatic.set(exec, callId);
          scopedDelegateCalls.add(exec);
          return decision;
        }
        const registry = ctx.get('dshBots');
        if (!registry) throw new HarnessError('Bot registry is unavailable', 'automation/unavailable');
        // Desktop 「完全权限」: the Bot decides whom it delegates to. Keep the exact target identity
        // check at execution and the native decision; only the extra confirmation is skipped.
        if (decision.kind !== 'ask' && fullAccess(owner)) {
          const target = await registry.get(args.targetBotId);
          approved.set(exec, { id: target.id, createdAt: target.createdAt, updatedAt: target.updatedAt });
          return decision;
        }
        // Approval never without Full access makes DSH reject this approval before dispatch and
        // word it as a user rejection. Say why instead, and point to the explicit peer route
        // that needs no confirmation. Nothing is approved here.
        if (confirmationsOff(owner)) {
          const human = owner.session.snapshotEvents().findLast(event => event.type === 'user/message' && event.data.source.kind === 'user');
          const said = human?.type === 'user/message' ? human.data.content.map(block => block.type === 'text' ? block.text : '').join('') : '';
          throw new HarnessError((/\p{Script=Han}/u.test(said) ? zh : en).tools['bot_delegate.approvalOff'], 'automation/approval-off');
        }
        const target = await registry.get(args.targetBotId);
        approved.set(exec, { id: target.id, createdAt: target.createdAt, updatedAt: target.updatedAt });
        const describe = (dictionary: typeof en, locale: 'en' | 'zh') => {
          const text = dictionary.tools['bot_delegate.approval']
            .replace('{target}', () => JSON.stringify(`${target.name} (${target.id})`))
            .replace('{task}', () => JSON.stringify(args.task));
          return decision.kind === 'ask' ? `${text}\n${decision.displayReason?.[locale] ?? decision.reason}` : text;
        };
        const displayReason = { en: describe(en, 'en'), zh: describe(zh, 'zh') };
        return { kind: 'ask', reason: displayReason.en, displayReason };
      },
      { prepend: true },
    );
    try {
      const release = registerWorkerCapability(owner,
        defineTool({
          name: BOT_DELEGATE_TOOL_NAME,
          description: en.tools['bot_delegate.description'],
          parameters: {
            targetBotId: { type: 'string', required: true },
            task: {
              type: 'string',
              required: true,
              description: 'Only this task is sent; parent conversation is not copied.',
            },
            title: { type: 'string', description: 'Optional short title (up to 120 characters).' },
          },
          output: {
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: {
                engine:{type:'string'}, childId: { type: 'string', required: true },
                status: { type: 'string', required: true },
                workId: { type: 'string' }, operationId: { type: 'string' }, result: { type: 'string' },
                actualRequest: { type: 'string' }, diagnostic: { type: 'string' }, errorCode: { type: 'string' },
                from: { type: 'object', additionalProperties: true }, to: { type: 'object', additionalProperties: true },
                requestMessageId: { type: 'string' }, replyMessageId: { type: 'string' },
                deliveryMode: { type: 'string', enum: ['ask', 'notify'] },
                next: { type: 'string' },
              },
            },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
          },
          async execute(_args, exec) {
            const args = read(exec);
            const selection = routes.get(exec), current = await route(args);
            if (!selection || selection.binding !== current.binding || selection.stamp !== current.stamp)
              throw new HarnessError('Recipient or engine changed','automation/conflict');
            const callId = automatic.get(exec);
            if (callId) {
              const collaboration = ctx.get('dshBotCollaboration');
              if (!collaboration) throw new HarnessError('Native delegation unavailable', 'automation/unavailable');
              try {
                const prepared = selection.stamp
                  ? await collaboration.preparePeer(owner,args.targetBotId,callId,args,exec.signal)
                  : await collaboration.prepare(owner, args.targetBotId, callId, args, exec.signal);
                if (!prepared || prepared.route?.stamp !== selection.stamp)
                  throw new HarnessError(en.tools['bot_message.engineScope'].replace('{engine}','Bot'),'automation/dispatch-scope');
                const value = await collaboration.execute(prepared, args, exec.signal);
                if (requiresScopedExchange(ctx.get('dshBots')?.memoryKernel) && value.status !== 'completed') throw new Error(EXCHANGE_FAILED);
                return value;
              } catch (error) {
                if (exec.signal.aborted || lifetime.signal.aborted) throw error;
                if (requiresScopedExchange(ctx.get('dshBots')?.memoryKernel)) throw new HarnessError(EXCHANGE_FAILED, 'automation/unavailable');
                if (error instanceof DshBotError && error.code === 'bot/preset-failed') {
                  throw new HarnessError(error.message, error.code);
                }
                if (hasOperationCode(error, 'unavailable')) {
                  throw new HarnessError(error instanceof Error ? error.message : 'Native delegation unavailable', 'dsh-bot/unavailable');
                }
                if (selection.stamp && !(error instanceof HarnessError))
                  throw new HarnessError(en.tools['bot_message.engineFailed'].replace('{engine}','Bot'),'automation/peer-engine');
                throw error;
              }
            }
            // A separate native approval is still respected, but it cannot turn
            // a scoped worker into the unrestricted legacy delegation route.
            if (getScopedCollaborationBinding(owner))
              throw new HarnessError(en.tools['bot_supergroup.textToolBoundary'], 'automation/invalid');
            const binding = getBotBinding(owner);
            if (!binding) throw new HarnessError('Missing Bot binding', 'automation/invalid');
            try {
              const registry = ctx.get('dshBots');
              const native = ctx.get('subagents');
              if (!registry || !native)
                throw new HarnessError('Native delegation unavailable', 'automation/unavailable');
              const targetApproval = approved.get(exec);
              const origin = await registry.get(binding.botId);
              const target = await registry.get(args.targetBotId);
              const status = (await readPresetStatus(registry)).find((row) => row.id === target.id);
              if (
                origin.createdAt !== binding.botCreatedAt ||
                targetApproval?.id !== target.id ||
                targetApproval.createdAt !== target.createdAt ||
                targetApproval.updatedAt !== target.updatedAt ||
                status?.preset.state !== 'ok'
              ) {
                throw new HarnessError('Bot identity or preset changed; request approval again', 'automation/conflict');
              }
              read(exec);
              const step =
                owner.session.snapshotEvents().findLast((e) => e.type === 'step/start' || e.type === 'turn/start')
                  ?.seq ?? 0;
              if (currentStep !== step) {
                receipts.clear();
                currentStep = step;
              }
              const key = JSON.stringify([exec.rootCallId, exec.callId]);
              const serialized = JSON.stringify(args);
              const prior = receipts.get(key);
              if (prior) {
                if (prior.args !== serialized) throw new HarnessError('Invocation changed', 'automation/conflict');
                return await prior.receipt;
              }
              // Reserve this call before waiting for the provider catalog so retries share one activation.
              const pending = (async () => {
                const dispatchSignal = AbortSignal.any([exec.signal, lifetime.signal]);
                const agentOptions = botAgentOptions(target);
                if (agentOptions) {
                  const provider = native.getProvider('spawn');
                  if (!provider?.capabilities.agentOptions) {
                    throw new HarnessError(SPAWN_MODEL_UNSUPPORTED_MESSAGE, 'automation/unavailable');
                  }
                  const llm = ctx.get('llm');
                  if (isModelCatalog(llm)) await assertBotRoute(llm, target.id, agentOptions, dispatchSignal);
                  dispatchSignal.throwIfAborted();
                  if (registry.botSnapshot(target.id, target.createdAt)?.updatedAt !== target.updatedAt) {
                    throw new HarnessError('Bot changed during model selection', 'automation/conflict');
                  }
                }
                return startDelegate(registry, owner, binding,
                  { botId: target.id, botCreatedAt: target.createdAt }, `${step}:${key}`, {
                  provider: 'spawn',
                  label: args.title ?? target.name,
                  delivery: 'parent',
                  signal: dispatchSignal,
                  request: {
                    parent: owner,
                    agentPreset: status.presetId,
                    ...(agentOptions ? { agentOptions } : {}),
                    prompt: [{ type: 'text', text: args.task }],
                  },
                }, lifetime.signal);
              })();
              starts.add(pending);
              const receipt = pending
                .then(async (activation) => {
                  active.add(activation);
                  // Native settlement owns teardown; managed caller delivery checks the result separately.
                  void activation.result
                    .catch(() => ctx.logger.warn('[dsh-bot] native delegate result unavailable'))
                    .finally(() => active.delete(activation));
                  if (lifetime.signal.aborted) {
                    await activation.dispose();
                    lifetime.signal.throwIfAborted();
                  }
                  // Live run 2026-12-02: without this, models polled with sleeps and blocked wait tools.
                  return { childId: activation.childId, status: 'accepted', next: en.tools['bot_delegate.accepted'] };
                })
                .finally(() => starts.delete(pending));
              receipts.set(key, { args: serialized, receipt });
              return await receipt;
            } catch (error) {
              if (exec.signal.aborted || lifetime.signal.aborted) throw error;
              const code =
                error && typeof error === 'object' && 'code' in error ? String(error.code) : 'automation/unavailable';
              const message = error instanceof DshBotError && error.code === 'bot/preset-failed'
                ? error.message
                : error instanceof HarnessError && error.code === 'automation/unavailable' && error.message === SPAWN_MODEL_UNSUPPORTED_MESSAGE
                  ? error.message
                  : 'Delegate request could not be accepted';
              throw new HarnessError(message, code);
            }
          },
        }),
      );
      return async () => {
        lifetime.abort();
        release();
        off();
        receipts.clear();
        await Promise.allSettled([...starts]);
        const results = await Promise.allSettled([...active].map((activation) => activation.dispose()));
        const errors = results.filter((result) => result.status === 'rejected').map((result) => result.reason);
        if (errors.length) throw new AggregateError(errors, 'Native delegate cleanup failed');
      };
    } catch (error) {
      off();
      throw error;
    }
  }, 'dsh-bot: bot_delegate');
}
