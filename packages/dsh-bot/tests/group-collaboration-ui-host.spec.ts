import type { UserMessage } from '@deepseek-ai/dsh-llm';
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent';
import { Session, type SessionId } from '@deepseek-ai/dsh-session';
import type { SubagentResult } from '@deepseek-ai/dsh-subagent';
import { describe, expect, it, vi } from 'vitest';
import { need } from '../src/host/common/operations.js';
import { executeRootSetup } from '../src/host/groups/root-guard.js';
import { selectOnDemand } from '../src/host/groups/routing.js';
import { Groups, groupsDomain } from '../src/host/groups/service.js';
import { Config } from '../src/host/registry-config.js';
import { townDomain } from '../src/host/town/model.js';
import { TownService } from '../src/host/town/service.js';
import { GROUP_ROOT_PRESET, groupKey, type GroupRecord } from '../src/shared/groups.js';
import { GROUPS_REMOTE } from '../src/shared/groups-contract.js';
import { alpha, beta, withIntegrations } from './integration-support.js';

async function hostFixture(f: Parameters<Parameters<typeof withIntegrations>[0]>[0]) {
  const roots = new Map<string, AgentHandle>();
  const config = Config({ dataDir: f.root, seedExamples: false, groupRoundTimeoutMs: 1000, groupTaskTimeoutMs: 1000 });
  Object.assign(f.registry, {
    config,
    invalidate: () => {},
    list: async () => [...f.bots.values()],
    status: async () => [...f.bots.keys()].map((id) => ({ id, presetId: `bot-${id}`, preset: { state: 'ok' as const } })),
  });
  const workspaces = new Map<string, { id: string; path: string; sessionIds: SessionId[]; attachSession(id: SessionId): Promise<void> }>();
  const workspaceRegistry = {
    archiveSession: vi.fn(async () => {}),
    create: vi.fn(async (path: string) => {
      let ws = workspaces.get(path);
      if (!ws) {
        ws = {
          id: `ws-${workspaces.size}`,
          path,
          sessionIds: [],
          async attachSession(id: SessionId) {
            if (!this.sessionIds.includes(id)) this.sessionIds.push(id);
          },
        };
        workspaces.set(path, ws);
      }
      return ws;
    }),
  };
  f.ctx.provide('workspaceRegistry', workspaceRegistry as never);
  Object.assign(f.registry, {
    ensureBotsWorkspace: async () => {
      const ws = await workspaceRegistry.create(f.root);
      return { path: ws.path, workspaceId: ws.id };
    },
  });
  f.ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'synthetic', model: 'loopback' }) } as typeof f.ctx.agentDefaultModel);
  f.ctx.provide('agentPresets', { register: vi.fn(() => async () => {}), mount: vi.fn(async () => {}) } as unknown as typeof f.ctx.agentPresets);
  f.ctx.provide(
    'agents',
    {
      get: (id: string) => roots.get(id)?.agent,
      create: vi.fn(async ({ sessionId, meta }: { sessionId: SessionId; meta?: { cwd?: string; agentPreset?: string } }) => {
        const session = Session.create(sessionId, undefined, { version: 4, id: sessionId, createdAt: Date.now(), isSeeded: false, ...meta });
        let activity = Promise.resolve();
        const agent = {
          id: sessionId,
          session,
          ctx: f.ctx,
          inbox: { nextTurn: [], nextStep: [] },
          whenIdle: vi.fn(() => activity),
          followup: vi.fn((message: UserMessage) => {
            activity = (async () => {
              const turn = session.snapshotEvents().filter((e) => e.type === 'turn/start').length + 1;
              session.append('turn/start', { turn });
              if (meta?.agentPreset === GROUP_ROOT_PRESET) {
                expect(await executeRootSetup(agent, [message], turn)).toBe(true);
              }
              session.append('turn/end', { turn, reason: { kind: 'completed' } });
            })();
            void activity.catch(() => {});
          }),
        } as unknown as Agent;
        const handle = { agent, dispose: vi.fn(async () => { roots.delete(sessionId); }) };
        roots.set(sessionId, handle);
        return handle;
      }),
      resume: vi.fn(),
    } as unknown as typeof f.ctx.agents,
  );
  f.ctx.provide('sessions', { flush: vi.fn(async () => true), get: (id: string) => roots.get(id)?.agent.session } as unknown as typeof f.ctx.sessions);
  f.ctx.provide(
    'sessionController',
    { rename: vi.fn(async ({ title }: { title: string }) => ({ title, renamed: true })), projections: async () => ({ kind: 'sequenced', values: { agentPreset: GROUP_ROOT_PRESET } }) } as unknown as typeof f.ctx.sessionController,
  );
  f.ctx.provide(
    'subagents',
    {
      drainDescendants: async () => {},
      getProvider: () => ({ inheritsParentContext: false, capabilities: { agentPreset: true, agentOptions: true, depthLimit: true } }),
      startActivation: vi.fn(async (input: { childId?: SessionId }) => ({
        childId: input.childId ?? ('child-1' as SessionId),
        result: Promise.resolve({ output: [{ type: 'text', text: 'reply' }], stopReason: 'completed' } as SubagentResult),
        dispose: vi.fn(async () => {}),
      })),
    } as unknown as typeof f.ctx.subagents,
  );

  let groupStore = await f.ctx.storageDomain.open(groupsDomain);
  let groups = new Groups(f.ctx, f.registry, groupStore, () => {});
  await groups.start();
  const townStore = await f.ctx.storageDomain.open(townDomain);
  const town = new TownService(f.ctx, f.registry, groups, townStore);

  return {
    get groups() {
      return groups;
    },
    get domain() {
      return groupStore;
    },
    town,
    async reopen() {
      await groups.close();
      groupStore = await f.ctx.storageDomain.open(groupsDomain);
      groups = new Groups(f.ctx, f.registry, groupStore, () => {});
      await groups.start();
    },
    async close() {
      await town.close();
      await groups.close();
    },
  };
}

describe('Manual group collaboration Host semantics', () => {
  it('supports memberRoles updates/clearing in editMembers and explicit null clearing of playbook/starterPrompt in edit across reopen', async () => {
    await withIntegrations(async (f) => {
      const s = await hostFixture(f);
      try {
        const created = await s.groups.create({
          operationId: 'collab-create',
          name: 'Manual Collaboration Crew',
          members: [alpha, beta],
          mode: 'natural',
          onDemand: true,
          memberRoles: [{ bot: alpha, role: 'Research lead' }],
          playbook: 'Coordinate clearly and fact-check claims.',
          starterPrompt: 'Audit the design doc.',
          historyConfirmed: true,
        });
        const key = groupKey(created);

        // Wire codec accepts editMembers with memberRoles and edit with null playbook/starterPrompt.
        const editMembersInput = GROUPS_REMOTE.methods['dshBot.groups/editMembers']?.input({ strict: true }).create();
        const parsedMembersEdit = editMembersInput?.parse({
          group: key,
          input: {
            operationId: 'edit-roles-1',
            expectedRevision: created.revision,
            expectedMembershipRevision: created.membershipRevision,
            members: [alpha, beta],
            memberRoles: [
              { bot: alpha, role: 'Research coordinator' },
              { bot: beta, role: 'Verification specialist' },
            ],
          },
        });
        expect(parsedMembersEdit).toBeDefined();

        // Reject invalid memberRoles (unknown Bot or duplicate Bot) without acquiring lock.
        await expect(
          s.groups.editMembers(key, {
            operationId: 'invalid-bot',
            expectedRevision: created.revision,
            expectedMembershipRevision: created.membershipRevision,
            members: [alpha, beta],
            memberRoles: [{ bot: { botId: 'outsider', botCreatedAt: 1 }, role: 'Intruder' }],
          }),
        ).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
        await expect(
          s.groups.editMembers(key, {
            operationId: 'dup-bot',
            expectedRevision: created.revision,
            expectedMembershipRevision: created.membershipRevision,
            members: [alpha, beta],
            memberRoles: [
              { bot: alpha, role: 'One' },
              { bot: alpha, role: 'Two' },
            ],
          }),
        ).rejects.toMatchObject({ code: 'dsh-bot/invalid' });

        // Role-only update succeeds without historyConfirmed and preserves idempotent receipt.
        const updatedRoles = await s.groups.editMembers(key, {
          operationId: 'edit-roles-1',
          expectedRevision: created.revision,
          expectedMembershipRevision: created.membershipRevision,
          members: [alpha, beta],
          memberRoles: [
            { bot: alpha, role: 'Research coordinator' },
            { bot: beta, role: 'Database SQL verifier' },
          ],
        });
        expect(updatedRoles.status).toBe('saved');
        expect(updatedRoles.group?.memberRoles).toEqual([
          { bot: alpha, role: 'Research coordinator' },
          { bot: beta, role: 'Database SQL verifier' },
        ]);
        expect(await s.groups.editMembers(key, {
          operationId: 'edit-roles-1',
          expectedRevision: created.revision,
          expectedMembershipRevision: created.membershipRevision,
          members: [alpha, beta],
          memberRoles: [
            { bot: alpha, role: 'Research coordinator' },
            { bot: beta, role: 'Database SQL verifier' },
          ],
        })).toEqual(updatedRoles);

        // selectOnDemand routes unmentioned questions using updated manual memberRoles.
        const viewAfterRoles = await s.groups.view(key);
        const routed = selectOnDemand(viewAfterRoles.group, viewAfterRoles.members, 'Check database SQL latency', [], undefined, false, 16);
        expect(routed.routing.reason).toBe('role-match');
        expect(routed.selected[0]?.bot).toEqual(beta);

        // TeamRecipes.capture and TownService.captureGroup preserve manual roles, playbook, and starterPrompt.
        const capturedRecipe = await s.groups.teamRecipes.capture(key, 'Manual Capture');
        expect(capturedRecipe.playbook).toBe('Coordinate clearly and fact-check claims.');
        expect(capturedRecipe.starterPrompt).toBe('Audit the design doc.');
        expect(capturedRecipe.roles.map((r) => r.role)).toEqual(['Research coordinator', 'Database SQL verifier']);
        const capturedTown = await s.town.captureGroup({ group: key });
        expect(capturedTown.playbook.en).toBe('Coordinate clearly and fact-check claims.');
        expect(capturedTown.starterPrompt.en).toBe('Audit the design doc.');

        // Partial edit (toggling onDemand without playbook/starterPrompt) preserves existing playbook/starterPrompt.
        const toggled = await s.groups.edit(key, {
          expectedRevision: need(updatedRoles.group).revision,
          expectedMembershipRevision: need(updatedRoles.group).membershipRevision,
          name: created.name,
          mode: 'natural',
          onDemand: false,
          members: [alpha, beta],
        });
        expect(toggled.playbook).toBe('Coordinate clearly and fact-check claims.');
        expect(toggled.starterPrompt).toBe('Audit the design doc.');

        // Explicit null clears playbook and starterPrompt completely (no null fields stored on GroupRecord).
        const cleared: GroupRecord = await s.groups.edit(key, {
          expectedRevision: toggled.revision,
          expectedMembershipRevision: toggled.membershipRevision,
          name: created.name,
          mode: 'natural',
          onDemand: true,
          members: [alpha, beta],
          playbook: null,
          starterPrompt: null,
        });
        expect(cleared.playbook).toBeUndefined();
        expect(cleared.starterPrompt).toBeUndefined();
        expect('playbook' in cleared).toBe(false);
        expect('starterPrompt' in cleared).toBe(false);

        // Empty array in editMembers clears memberRoles cleanly.
        const clearedRoles = await s.groups.editMembers(key, {
          operationId: 'clear-roles',
          expectedRevision: cleared.revision,
          expectedMembershipRevision: cleared.membershipRevision,
          members: [alpha, beta],
          memberRoles: [],
        });
        expect(clearedRoles.group?.memberRoles).toEqual([]);

        // Verify persistence across Host restart.
        await s.reopen();
        const reloaded = (await s.groups.view(key)).group;
        expect(reloaded.playbook).toBeUndefined();
        expect(reloaded.starterPrompt).toBeUndefined();
        expect(reloaded.memberRoles).toEqual([]);

        // Groups created with autoAllowExport populate exportApprovals for all members; omitted omits it.
        const autoGroup = await s.groups.create({
          operationId: 'collab-auto-export',
          name: 'Direct Reply Crew',
          members: [alpha, beta],
          mode: 'natural',
          onDemand: true,
          autoAllowExport: true,
          historyConfirmed: true,
        });
        expect(autoGroup.exportApprovals?.map((row) => row.bot)).toEqual([alpha, beta]);
        expect(created.exportApprovals).toBeUndefined();
      } finally {
        await s.close();
      }
    });
  });

  it('exportReview.review distinguishes private-memory vs local-tool sourceKind', async () => {
    await withIntegrations(async (f) => {
      const s = await hostFixture(f);
      try {
        const g = await s.groups.create({
          operationId: 'source-kind-group',
          name: 'Source Kind Crew',
          members: [alpha, beta],
          mode: 'mention',
          historyConfirmed: true,
        });
        const key = groupKey(g);
        const turn = {
          id: 'turn:source-kind',
          group: key,
          operationId: 'op-source-kind',
          requestDigest: 'd',
          inputMessageId: 'input-1',
          createdAt: 1,
          updatedAt: 1,
          revision: 1,
          schemaVersion: 1 as const,
          membershipRevision: 1,
          orderedMemberIds: ['m1'],
          mode: 'mention' as const,
          contextThroughSeq: -1,
          state: 'partial' as const,
        };
        await s.domain.table('turns').put(turn.id, turn);

        for (const [index, versions] of [[0, ['v1']], [1, []]] as const) {
          const deliveryId = `${turn.id}:${index}`;
          const flowId = crypto.randomUUID();
          await s.domain.table('deliveries').put(deliveryId, {
            id: deliveryId,
            revision: 1,
            turnId: turn.id,
            memberId: 'm1',
            ordinal: index,
            bot: alpha,
            botRevision: 1,
            presetId: 'bot-alpha',
            childSessionId: `child-${index}`,
            contextOutputMessageIds: [],
            contextTruncated: false,
            state: 'failed',
            stopReason: 'completed',
            reasonCode: 'export-approval-required',
            exportFlowId: flowId,
          });
          const payload = JSON.stringify({
            id: `msg-${index}`,
            at: 1,
            source: {
              kind: 'dsh-bot-group',
              group: key,
              turnId: turn.id,
              memberId: 'm1',
              speaker: { bot: alpha, name: 'Alpha' },
              childSessionId: `child-${index}`,
              stopReason: 'completed',
              replyTo: 'input-1',
              causeId: turn.id,
            },
            content: [{ type: 'text', text: `Body ${index}` }],
          });
          Object.assign(f.registry, {
            memoryKernel: {},
            memoryOutlets: {
              review: () => ({
                digest: `d-${index}`,
                envelope: {
                  outlet: 'group-result',
                  binding: {
                    invocation: `child-${index}/${deliveryId}:result`,
                    bot: alpha,
                    target: { kind: 'group', ...key, members: [alpha, beta] },
                    sourceVersions: [...versions],
                  },
                  content: payload,
                },
              }),
            },
          });
          const preview = await s.groups.exportReview.review(key, deliveryId);
          expect(preview.sourceKind).toBe(versions.length ? 'private-memory' : 'local-tool');
        }
      } finally {
        await s.close();
      }
    });
  });
});
