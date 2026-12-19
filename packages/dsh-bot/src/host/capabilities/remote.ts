import type { Context } from '@deepseek-ai/cordis';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import type { TypertContribution } from '@deepseek-ai/dsh-typert-registry';
import { CAPABILITIES_REMOTE, type CapabilitiesMethods } from '../../shared/capabilities-contract.js';
import type { Capabilities } from './service.js';
export const CAPABILITIES_HOST = { package: 'dsh-bot/capabilities', face: 'host', schemas: [], get invocations() { return CAPABILITIES_REMOTE.descriptors; }, model: { services: [], events: [], objects: [] } } satisfies TypertContribution;
export class CapabilitiesRemote extends TypertRemoteService {
  constructor(ctx: Context, private capabilities: Capabilities) { super(ctx, 'dshBotCapabilitiesRemote', { namespace: 'dshBot.capabilities' }); }
  @Remote async request(input: Parameters<CapabilitiesMethods['request']>[0]) {
    if (['dispatch', 'dispatchOwner', 'dispatchSummary', 'freshConversation', 'files', 'fileLocations'].includes(input.action) && this.ctx.invocation?.peer.principal.kind !== 'owner') throw new Error('Owner access required');
    if (input.action === 'ownedSkills' || input.action === 'previewSkill' || input.action === 'engines' || input.action === 'setWorkingDirectory' || input.action === 'directoryAccess') {
      const invocation = this.ctx.invocation;
      if (invocation?.peer.principal.kind !== 'owner') throw new Error('Owner access required');
      return this.capabilities.request(input, invocation.signal);
    }
    return this.capabilities.request(input);
  }
}
declare module '@deepseek-ai/cordis' { interface Context { dshBotCapabilitiesRemote: CapabilitiesRemote } }
