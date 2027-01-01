import type { ComputerMethods,ChannelMethods } from '../shared/channel-contract.js';
import type { Context } from '@deepseek-ai/cordis';
import type { ReactElement } from 'react';
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol';
import type { BotKey } from '../shared/integrations.js';
import { graphResultSchema, type GraphStatus } from '../shared/reference-memory.js';
import type { ReferenceMemoryMethods, WorkspaceMethods } from '../shared/workspace-contract.js';
import { createPollingCatalog, type PollingCatalog, type BotCatalogOptions } from './state.js';
const unwrap = <T>(r: RemoteResult<T>): T => {
  if (!r.ok) throw r.error;
  return r.value;
};
/** Optional public dsh-im panel. Credential fields and their state stay with its owner. */
interface ImPanel {
  readonly version: number;
  render(props: { preferredSectionId: string }): ReactElement | null;
}
declare module '@deepseek-ai/cordis' {
  interface Context {
    dshImClient?: ImPanel;
    'remote.dshBot.computer'?: ComputerMethods;
    'remote.dshBot.channels'?: ChannelMethods;
  }
}
export interface WorkspaceActions {
  imPanel?(): ImPanel | undefined;
  computer?:ComputerMethods['request'];
  channels?:ChannelMethods['request'];
  workspace(input: Parameters<WorkspaceMethods['request']>[0]): ReturnType<WorkspaceMethods['request']>;
  graph(input: Parameters<ReferenceMemoryMethods['request']>[0]): ReturnType<ReferenceMemoryMethods['request']>;
  createGraph(bot: BotKey): PollingCatalog<{ status?: GraphStatus }>;
  refreshBots?(): Promise<void>;
}
export function createWorkspaceActions(
  ctx: Context,
  options: BotCatalogOptions,
  refreshBots?: () => Promise<void>,
): WorkspaceActions {
  const workspace = (input: Parameters<WorkspaceMethods['request']>[0]) => {
    const remote = ctx.get('remote.dshBot.workspace');
    if (!remote) throw new Error('Workspace unavailable');
    return remote.request(input);
  };
  const graph = (input: Parameters<ReferenceMemoryMethods['request']>[0]) => {
    const remote = ctx.get('remote.dshBot.referenceMemory');
    if (!remote) throw new Error('Reference graph unavailable');
    return remote.request(input);
  };
  return {
    workspace,
    graph,
    imPanel() {
      const panel = ctx.get('dshImClient');
      return panel?.version === 1 && typeof panel.render === 'function' ? panel : undefined;
    },
    async computer(input) {
      const remote=ctx.get('remote.dshBot.computer');
      if(!remote)throw new Error('Computer unavailable');
      return remote.request(input);
    },
    async channels(input) {
      const remote=ctx.get('remote.dshBot.channels');
      if(!remote)throw new Error('Messaging unavailable');
      return remote.request(input);
    },
    ...(refreshBots ? { refreshBots } : {}),
    createGraph: (bot) =>
      createPollingCatalog(
        ctx,
        {} as { status?: GraphStatus },
        async () => ({
          status: graphResultSchema.parse(unwrap(await graph({ action: 'status', bot }))).status,
        }),
        options,
      ),
  };
}
