import type { Context } from '@deepseek-ai/cordis';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import type {} from '@deepseek-ai/dsh-subagent/remote';
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client';
import type { SubagentAddress, SubagentPromptRequest, SubagentPromptRequestId } from '@deepseek-ai/dsh-subagent/client';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { TypertRemoteNamespaceMap, RemoteResult } from '@deepseek-ai/dsh-typert-protocol';
import type { BotRecord } from '../shared/schema.js';
import type { DshBotRemoteMethods } from '../shared/remote-contract.js';
import { createPollingCatalog, type BotCatalogOptions } from './state.js';

const unwrap = <T>(result: RemoteResult<T>): T => { if (!result.ok) throw result.error; return result.value; };
type ParentRemote = TypertRemoteNamespaceMap['subagents'];
type ChildPrompt = Omit<SubagentPromptRequest, 'parentSessionId' | 'mode'>;
interface ChildRemote {
  interruptByUser(childSessionId: SessionId): ReturnType<ParentRemote['interruptByParent']>;
  prompt(request: ChildPrompt): ReturnType<ParentRemote['prompt']>;
}
// 0.2.2-rc.5 authorizes browser operations on the child Session. Select the
// mounted contract before dispatch so a rejection never triggers a second call.
function addressesChild(remote: ParentRemote | ChildRemote): remote is ChildRemote {
  return typeof (remote as Partial<ChildRemote>).interruptByUser === 'function';
}
export interface BackgroundTask { address: SubagentAddress; label: string; running: boolean | undefined }
export function createBackgroundActions(ctx: Context, options: BotCatalogOptions = {}) {
  return { forBot(bot: Pick<BotRecord, 'id' | 'createdAt'>) {
    const own = () => ctx.get('remote.dshBot') as DshBotRemoteMethods;
    const native = (): ParentRemote | ChildRemote => ctx.get('remote.subagents') as ParentRemote | ChildRemote;
    const identity = async () => {
      const current = unwrap(await own().get(bot.id));
      if (current.createdAt !== bot.createdAt) throw new Error('Bot identity changed');
      const main = unwrap(await own().status()).find(row => row.id === bot.id)?.mainSessionId;
      return main as SessionId | undefined;
    };
    const sessions = ctx.get('sessions') as unknown as ISessions;
    const read = async (): Promise<BackgroundTask[]> => {
      const main = await identity(); if (!main) return [];
      await sessions.refreshProjections(main);
      const state = sessions.list.getSnapshot();
      const snapshot = state.projectionsBySession[main];
      if (!snapshot || (snapshot.state !== 'ready' && !(snapshot.state === 'idle' && snapshot.values.subagentCatalog !== undefined))) throw new Error('Child catalog unavailable');
      // Same public Host status source used by native ui-subagent, even for unlisted children.
      const uiSession = ctx.get('uiSession') as unknown as { sessionStatus: { getSnapshot(): ReadonlyMap<string, { running?: boolean }> } } | undefined;
      const statuses = uiSession?.sessionStatus.getSnapshot();
      return (snapshot.values.subagentCatalog ?? []).map(child => ({
        address: { parentSessionId: main, childSessionId: child.id,
          mode: child.mode === 'continuable' ? 'continuable' : child.mode === 'one-shot' ? 'one-shot' : 'unknown' },
        label: child.label ?? child.id, running: statuses?.get(child.id)?.running ?? state.byId[child.id]?.running,
      }));
    };
    const catalog = createPollingCatalog(ctx, { tasks: [] as BackgroundTask[] }, async () => ({ tasks: await read() }), options);
    const validate = async (task: BackgroundTask) => {
      const tasks = await read();
      if (await identity() !== task.address.parentSessionId) throw new Error('Main conversation changed');
      const current = tasks.find(row => row.address.parentSessionId === task.address.parentSessionId
        && row.address.childSessionId === task.address.childSessionId && row.address.mode === task.address.mode);
      if (!current) throw new Error('Child no longer belongs to this Bot');
      return current;
    };
    const interrupt = async (task: BackgroundTask) => {
      const { address } = await validate(task);
      if (address.mode !== 'continuable') throw new Error('Use the native child conversation controls');
      const remote = native();
      if (addressesChild(remote)) unwrap(await remote.interruptByUser(address.childSessionId));
      else unwrap(await remote.interruptByParent(address.childSessionId, address.parentSessionId, 'continuable'));
    };
    return { catalog,
      async open(task: BackgroundTask) { await validate(task); ctx.uiWorkspace.openSession(task.address); },
      async supplement(task: BackgroundTask, text: string, delivery: 'queue' | 'steer') {
        const current = await validate(task);
        if (current.running !== true || task.address.mode !== 'continuable' || !text.trim()) throw new Error('Only a running task can accept this input');
        const remote = native();
        const request: ChildPrompt = { childSessionId: current.address.childSessionId,
          requestId: crypto.randomUUID() as SubagentPromptRequestId, delivery, content: [{ type: 'text', text: text.trim() }] };
        unwrap(await (addressesChild(remote) ? remote.prompt(request)
          : remote.prompt({ ...request, parentSessionId: current.address.parentSessionId, mode: 'continuable' })));
        await catalog.refresh();
      },
      async stop(task: BackgroundTask) {
        await interrupt(task);
        await catalog.refresh();
      },
      async stopAll() {
        // Snapshot explicit targets; never stops the parent or children arriving after the click.
        const targets = (await read()).filter(task => task.running !== false && task.address.mode === 'continuable');
        const results = await Promise.allSettled(targets.map(interrupt));
        await catalog.refresh();
        if (results.some(result => result.status === 'rejected')) throw new Error('Some tasks could not be stopped');
      },
      dispose: () => catalog.dispose(),
    };
  } };
}
export type BackgroundActions = ReturnType<typeof createBackgroundActions>;
