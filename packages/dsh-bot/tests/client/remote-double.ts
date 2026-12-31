import { required } from '../fixtures/required.js';
import type { ComputerMethods,ChannelMethods } from "../../src/shared/channel-contract.js";
import type { WorkspaceMethods, ReferenceMemoryMethods } from "../../src/shared/workspace-contract.js";
import type { GroupMethods } from "../../src/shared/groups-contract.js";
import type { GroupView, GroupSummary } from "../../src/shared/groups.js";
import type { CollaborationMethods } from "../../src/shared/collaboration-contract.js";
import { IM_PIN, type TeamBoard } from "../../src/shared/collaboration.js";
import type { IntegrationMethods } from "../../src/shared/integrations-contract.js";
import { EMPTY_INTEGRATIONS } from "../../src/client/integrations-state.js";
import type { AutomationRemoteMethods } from "../../src/shared/automation-contract.js";
import type { RunRecord } from "../../src/shared/automation.js";
import type { NativeTask } from "../../src/client/automation-state.js";
import type { ScheduleCatalogEntry } from '@deepseek-ai/dsh-schedule/client';
import type { NativeAggregate } from "../../src/shared/native-schedule.js";
import type { TypertRemoteNamespaceMap } from "@deepseek-ai/dsh-typert-protocol";
import { RemoteError } from "@deepseek-ai/dsh-typert-protocol";
import type { SessionSummary } from "@deepseek-ai/dsh-api-session-controller/client";
import type { BotStatus, DshBotRemoteMethods } from "../../src/shared/remote-contract.js";
import { type ActivitySession, isActivityUnread } from "../../src/shared/activity.js";
import { vi } from "vitest";
import type { CleanupStatus } from '../../src/shared/memory-forget.js';
import type { TownRemoteMethods } from '../../src/shared/town-contract.js';
import type { TownBotCard, TownGroupCard } from '../../src/shared/town.js';
import { townBotCardSchema, townBundleSchema, townGroupCardSchema } from '../../src/shared/town.js';
import { findBuiltInTownBot, findBuiltInTownGroup } from '../../src/shared/town-catalog.js';
import { type BotCreateInput, type BotRecord, type MemoryRecord, botCreateSchema, botSchema, normalizeBotPatch } from "../../src/shared/schema.js";

export function bot(input: BotCreateInput = { id: "alpha-bot", name: "Alpha Bot" }): BotRecord {
	return botSchema.parse({ ...botCreateSchema.parse(input), schemaVersion: 1, createdAt: 1, updatedAt: 1 });
}

export function remoteDouble(initial: BotRecord[] = []) {
	const data = {
		groups: [] as GroupSummary[],
		groupView: undefined as GroupView | undefined,
    groupExportEnabledBots: [] as Array<{ botId: string; botCreatedAt: number }>,
		board: { supported: false, reason: "native-service-missing", members: [], tasks: [] } as TeamBoard,
		integrations: structuredClone(EMPTY_INTEGRATIONS),
		sessionRows: [] as SessionSummary[],
		routines: [] as NativeTask[],
		legacy: [] as NativeAggregate["legacy"],
		runs: [] as RunRecord[],
		records: initial,
		presetIdPrefix: "custom-",
		memories: [] as MemoryRecord[],
		activities: [] as ActivitySession[],
		statuses: undefined as BotStatus[] | undefined,
    cleanups: [] as CleanupStatus[],
    onboarding: new Map<string, import('../../src/shared/onboarding.js').OnboardingStatus>(),
    townCustom: { bots: [] as TownBotCard[], groups: [] as TownGroupCard[] },
	};
  let forgetTarget = '';
	const activity = {
		list: vi.fn<DshBotRemoteMethods["activity"]["list"]>(async () => ({
			ok: true,
			value: {
				sessions: [...data.activities],
				bots: data.records.map((bot) => {
					const sessions = data.activities.filter((row) => row.botId === bot.id).sort((a, b) => b.updatedAt - a.updatedAt);
					const latest = sessions[0];
					return {
						botId: bot.id,
						lastActivityAt: latest?.updatedAt ?? 0,
						unreadCount: sessions.filter((row) => row.unread).length,
						...(latest ? { latest: { ...latest.lastMessage, sessionId: latest.sessionId } } : {}),
					};
				}),
			},
		})),
		markRead: vi.fn<DshBotRemoteMethods["activity"]["markRead"]>(async (sessionId) => {
			const row = data.activities.find((item) => item.sessionId === sessionId);
			if (!row) return { ok: false, error: new RemoteError("activity/not-found", "", {}) };
			const read = { ...row, lastReadAt: Math.max(Date.now(), row.lastMessage.at, row.lastReadAt ?? 0) };
			const next = { ...read, unread: isActivityUnread(read) };
			data.activities = data.activities.map((item) => (item.sessionId === sessionId ? next : item));
			return { ok: true, value: next };
		}),
	};
  const autoStatus = { configured: true, effectiveAutoShare: false as const, reason: 'unverifiable-user-input' as const,
    botDaily: 5, domainDaily: 20, timeZone: 'Asia/Shanghai', revision: 2 };
	const memory = {
    autoShareStatus: vi.fn(async () => ({ ok: true as const, value: { ...autoStatus } })),
    setAutoShare: vi.fn(async (input: { enabled: boolean; expectedRevision: number }) => {
      autoStatus.configured = input.enabled; autoStatus.revision++;
      return { ok: true as const, value: { ...autoStatus } };
    }),
    previewForget: vi.fn<DshBotRemoteMethods['memory']['previewForget']>(async (_botId, selection) => {
      forgetTarget = selection.memoryId;
      return { ok: true, value: { previewRevision: '00000000-0000-4000-8000-000000000001', ...selection,
        revision: 1, targets: [selection.memoryId], sessionIds: ['synthetic-session'], versions: 1, historyNodes: 1,
        summaries: 0, copies: 0, pendingMessages: 0, conservative: true, rootInstructions: false } };
    }),
    chooseForget: vi.fn<DshBotRemoteMethods['memory']['chooseForget']>(async () => {
      data.memories = data.memories.filter(r => r.id !== forgetTarget);
      const value: CleanupStatus = { id: '00000000-0000-4000-8000-000000000001', stopped: true,
        strong: false, phase: 'blocked', reasons: ['history'], sessions: 1 };
      data.cleanups = [value]; return { ok: true, value };
    }),
    cleanupStatuses: vi.fn(async () => ({ ok: true as const, value: data.cleanups })),
    rootInstructions: vi.fn(async () => ({ ok: true as const, value: { root: '/synthetic/Bots', files: [] } })),
    retryCleanup: vi.fn<DshBotRemoteMethods['memory']['retryCleanup']>(async () => ({ ok: true, value: data.cleanups[0] as CleanupStatus })),
		list: vi.fn<DshBotRemoteMethods["memory"]["list"]>(async (id) => ({ ok: true, value: data.memories.filter((row) => row.botId === id) })),
		search: vi.fn<DshBotRemoteMethods["memory"]["search"]>(async (id, input) => ({
			ok: true,
			value: data.memories.filter((row) => row.botId === id && row.content.includes(input.query)),
		})),
    removalScope: vi.fn<DshBotRemoteMethods['memory']['removalScope']>(async id => ({
      ok: true, value: { count: data.memories.filter(row => row.botId === id).length, token: 'b'.repeat(64) },
    })),
		quarantineCount: vi.fn(async () => ({ ok: true as const, value: 3 })),
		count: vi.fn<DshBotRemoteMethods["memory"]["count"]>(async (id) => ({ ok: true, value: data.memories.filter((row) => row.botId === id).length })),
		save: vi.fn<DshBotRemoteMethods["memory"]["save"]>(async () => ({ ok: true, value: { id: "memory-test", deduplicated: false } })),
		update: vi.fn<DshBotRemoteMethods["memory"]["update"]>(async (botId, id, patch) => {
			const row = data.memories.find((item) => item.botId === botId && item.id === id);
			if (!row) throw new Error("Missing memory");
			const next = { ...row, ...patch, updatedAt: row.updatedAt + 1 };
			data.memories = data.memories.map((item) => (item === row ? next : item));
			return { ok: true, value: next };
		}),
		delete: vi.fn<DshBotRemoteMethods["memory"]["delete"]>(async (botId, id) => {
			data.memories = data.memories.filter((row) => row.botId !== botId || row.id !== id);
			return { ok: true, value: undefined };
		}),
	};
	const methods = {
		activity,
		memory,
		catalogInfo: vi.fn<DshBotRemoteMethods["catalogInfo"]>(async () => ({ ok: true, value: { presetIdPrefix: data.presetIdPrefix } })),
		list: vi.fn<DshBotRemoteMethods["list"]>(async () => ({ ok: true, value: [...data.records] })),
		status: vi.fn<DshBotRemoteMethods["status"]>(async () => ({
			ok: true,
			value:
				data.statuses ??
				data.records.map((record) => ({
					id: record.id,
					presetId: `host-selected/${record.id}`,
					mainSessionId:
						data.sessionRows
							.filter((row) => !row.blank && row.origin !== "subagent" && row.projectionValues?.agentPreset === `host-selected/${record.id}`)
							.sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id ??
						data.activities.filter((row) => row.botId === record.id).sort((a, b) => b.updatedAt - a.updatedAt)[0]?.sessionId,
					preset: { state: "ok" as const },
				})),
		})),
		openConversation: vi.fn<DshBotRemoteMethods["openConversation"]>(async () => ({ ok: true, value: { sessionId: "test-created-session" } })),
    openConversationExact: vi.fn<DshBotRemoteMethods['openConversationExact']>(async (owner) => {
      const record = data.records.find(row => row.id === owner.botId && row.createdAt === owner.botCreatedAt);
      if (!record) return { ok: false, error: new RemoteError('bot/conflict', 'Bot incarnation changed', {}) };
      return { ok: true, value: { sessionId: 'test-created-session' } };
    }),
    resolveWorkspaceBlank: vi.fn<DshBotRemoteMethods['resolveWorkspaceBlank']>(async ({ sessionId }) =>
      ({ ok: true, value: { sessionId } })),
		ensureHome: vi.fn<DshBotRemoteMethods["ensureHome"]>(async (id) => ({ ok: true, value: { path: `/test/dsh-bot/bots/${id}/home` } })),
		ensureBotsWorkspace: vi.fn<DshBotRemoteMethods["ensureBotsWorkspace"]>(async () => ({
			ok: true,
			value: { workspaceId: "bots-workspace", path: "/test/dsh-bot/bots" },
		})),
		get: vi.fn<DshBotRemoteMethods["get"]>(async (id) => {
			const record = data.records.find((item) => item.id === id);
			if (!record) throw new Error(`Missing test Bot ${id}`);
			return { ok: true, value: record };
		}),
    createForChat: vi.fn<DshBotRemoteMethods['createForChat']>(async input => {
      const existing = data.onboarding.get(input.bot.id);
      if (existing?.operationId === input.operationId) {
        const record = data.records.find(bot => bot.id === input.bot.id);
        if (!record) throw new Error('Created Bot missing');
        return { ok: true, value: record };
      }
      const record = bot(input.bot); data.records = [...data.records, record];
      data.onboarding.set(record.id, { botId: record.id, operationId: input.operationId, state: 'pending', retryable: false });
      return { ok: true, value: record };
    }),
    startOnboarding: vi.fn<DshBotRemoteMethods['startOnboarding']>(async input => {
      const value = { ...input, state: 'submitted' as const, retryable: false };
      data.onboarding.set(input.botId, value); return { ok: true, value };
    }),
    retryOnboarding: vi.fn<DshBotRemoteMethods['retryOnboarding']>(async input => {
      const value = { ...input, state: 'submitted' as const, retryable: false };
      data.onboarding.set(input.botId, value); return { ok: true, value };
    }),
    onboardingStatus: vi.fn<DshBotRemoteMethods['onboardingStatus']>(async botId => ({ ok: true,
      value: data.onboarding.get(botId) ?? { botId, state: 'unavailable', retryable: false } })),
		create: vi.fn<DshBotRemoteMethods["create"]>(async (input) => {
			const record = bot(input);
			data.records = [...data.records, record];
			return { ok: true, value: record };
		}),
		update: vi.fn<DshBotRemoteMethods["update"]>(async (id, patch) => {
			const record = data.records.find((item) => item.id === id);
			if (!record) throw new Error(`Missing test Bot ${id}`);
			const updated = botSchema.parse({ ...record, ...normalizeBotPatch(patch), updatedAt: record.updatedAt + 1 });
			data.records = data.records.map((item) => (item.id === id ? updated : item));
			return { ok: true, value: updated };
		}),
		dismissUnsavedRole: vi.fn<DshBotRemoteMethods["dismissUnsavedRole"]>(async (id, at) => {
			const row = data.statuses?.find((item) => item.id === id);
			if (row?.unsavedRole?.at !== at) return { ok: true, value: false };
			data.statuses = data.statuses?.map((item) => (item.id === id ? { ...item, unsavedRole: undefined } : item));
			return { ok: true, value: true };
		}),
		duplicate: vi.fn<DshBotRemoteMethods["duplicate"]>(async (id, newId) => {
			const record = data.records.find((item) => item.id === id);
			if (!record) throw new Error(`Missing test Bot ${id}`);
			const duplicate = { ...record, id: newId, name: `${record.name} copy` };
			data.records = [...data.records, duplicate];
			return { ok: true, value: duplicate };
		}),
		delete: vi.fn<DshBotRemoteMethods["delete"]>(async (id) => {
			data.records = data.records.filter((item) => item.id !== id);
			return { ok: true, value: undefined };
		}),
	};
	const routine = {
		aggregate: vi.fn<AutomationRemoteMethods<"dshBot.nativeSchedule">["aggregate"]>(async () => ({
			ok: true,
			value: {
				bindings: data.routines.map((r) => ({ botId: r.botId, botCreatedAt: r.botCreatedAt, sessionId: r.sessionId, nativeScheduleId: r.id })),
				legacy: data.legacy,
				legacySkipped: 0,
				legacyUnavailable: false,
				nativeAvailable: true,
			},
		})),
		deleteLegacy: vi.fn<AutomationRemoteMethods<"dshBot.nativeSchedule">["deleteLegacy"]>(async (id) => {
			data.legacy = data.legacy.filter((r) => r.id !== id);
			return { ok: true, value: true };
		}),
		runNow: vi.fn<AutomationRemoteMethods<"dshBot.nativeSchedule">["runNow"]>(),
	};
	const schedule = {
		catalog: vi.fn<TypertRemoteNamespaceMap["schedule"]["catalog"]>(async () => ({ ok: true, value: data.routines as ScheduleCatalogEntry[] })),
		update: vi.fn<TypertRemoteNamespaceMap["schedule"]["update"]>(async (request) => {
			const r = data.routines.find((row) => row.id === request.id);
			if (!r || 'target' in r) return { ok: true, value: { id: request.id, updated: false, code: "schedule_not_found" } };
			const value = { ...r, ...(request.title ? { title: request.title } : {}), ...(request.prompt ? { prompt: request.prompt } : {}) };
			data.routines = data.routines.map((row) => (row.id === r.id ? value : row));
			return { ok: true, value: { id: r.id, updated: true, record: value } };
		}),
		delete: vi.fn<TypertRemoteNamespaceMap["schedule"]["delete"]>(async (request) => {
			data.routines = data.routines.filter((r) => r.id !== request.id);
			return { ok: true, value: { id: request.id, deleted: true } };
		}),
		history: vi.fn<TypertRemoteNamespaceMap["schedule"]["history"]>(async (request) => ({
			ok: true,
			value: { id: request.id, records: [], earlierRecordsUnavailable: false, earlierRecordsPruned: false, retention: { days: 30, records: 200 } },
		})),
	};
	const run = {
		get: vi.fn<AutomationRemoteMethods<"dshBot.run">["get"]>(),
		list: vi.fn<AutomationRemoteMethods<"dshBot.run">["list"]>(async (options) => ({
			ok: true,
			value: data.runs.filter((row) => !options.nativeScheduleId || row.nativeScheduleId === options.nativeScheduleId).slice(0, options.limit ?? 50),
		})),
	};
	const automation = { status: vi.fn<AutomationRemoteMethods<"dshBot.automation">["status"]>(async () => ({ ok: true, value: { state: "ready" } })) };
	const connectors = {
		catalog: vi.fn<IntegrationMethods<"dshBot.connectors">["catalog"]>(async () => ({ ok: true, value: data.integrations })),
		saveDefinition: vi.fn<IntegrationMethods<"dshBot.connectors">["saveDefinition"]>(),
		saveAssignment: vi.fn<IntegrationMethods<"dshBot.connectors">["saveAssignment"]>(),
		applyIdle: vi.fn<IntegrationMethods<"dshBot.connectors">["applyIdle"]>(),
		importLegacy: vi.fn<IntegrationMethods<"dshBot.connectors">["importLegacy"]>(),
	};
	const notifications = {
		savePolicy: vi.fn<IntegrationMethods<"dshBot.notifications">["savePolicy"]>(),
		markRead: vi.fn<IntegrationMethods<"dshBot.notifications">["markRead"]>(),
		test: vi.fn<IntegrationMethods<"dshBot.notifications">["test"]>(),
	};
	const collaboration = {
		board: vi.fn<CollaborationMethods["board"]>(async () => ({ ok: true, value: data.board })),
		ensure: vi.fn<CollaborationMethods["ensure"]>(),
		createTask: vi.fn<CollaborationMethods["createTask"]>(),
		updateTask: vi.fn<CollaborationMethods["updateTask"]>(),
	};
	const groups = {
    getExportApprovalSettings: vi.fn<GroupMethods['getExportApprovalSettings']>(async () => {
      const current = data.groupView;
      if (!current) throw new Error('No group fixture');
      const members = current.members.filter(member => member.removedAt === undefined);
      return { ok: true, value: { groupRevision: current.group.revision, membershipRevision: current.group.membershipRevision,
        readers: members.map(member => ({ bot: member.bot, name: data.records.find(bot => bot.id === member.bot.botId && bot.createdAt === member.bot.botCreatedAt)?.name ?? member.bot.botId })),
        eligibleBots: members.map(member => member.bot), enabledBots: [...data.groupExportEnabledBots],
        canEnable: current.group.state === 'ready' && !current.group.archived && !current.group.supergroup } };
    }),
    setExportApproval: vi.fn<GroupMethods['setExportApproval']>(async (key, bot, enabled, revision, membershipRevision) => {
      const current = data.groupView?.group;
      if (!current || key.groupId !== current.id || key.groupCreatedAt !== current.createdAt) throw new Error('No matching group fixture');
      if (revision !== current.revision || membershipRevision !== current.membershipRevision) throw new Error('Group revision conflict');
      data.groupExportEnabledBots = data.groupExportEnabledBots.filter(row => row.botId !== bot.botId || row.botCreatedAt !== bot.botCreatedAt);
      if (enabled) data.groupExportEnabledBots.push(bot);
      const group = { ...current, revision: current.revision + 1 };
      if (data.groupView) data.groupView = { ...data.groupView, group };
      data.groups = data.groups.map(row => row.group.id === group.id && row.group.createdAt === group.createdAt ? { ...row, group } : row);
      return { ok: true, value: group };
    }),
    teamList: vi.fn<GroupMethods["teamList"]>(async () => ({ ok: true, value: [] })),
    teamCapture: vi.fn<GroupMethods["teamCapture"]>(),
    teamSave: vi.fn<GroupMethods["teamSave"]>(),
    teamRemove: vi.fn<GroupMethods["teamRemove"]>(),
    teamPreview: vi.fn<GroupMethods["teamPreview"]>(),
    teamApply: vi.fn<GroupMethods["teamApply"]>(),
    teamApplyMembers: vi.fn<GroupMethods["teamApplyMembers"]>(),
    editMembers: vi.fn<GroupMethods["editMembers"]>(),
    getMemberEditResult: vi.fn<GroupMethods["getMemberEditResult"]>(),
    getRelayDetails: vi.fn<GroupMethods['getRelayDetails']>(),
    closeStaleExports: vi.fn<GroupMethods['closeStaleExports']>(),
    setWorkingDirectory: vi.fn<GroupMethods['setWorkingDirectory']>(async (key, _expectedCwd, path) => {
      const group = data.groupView?.group;
      if (!group || key.groupId !== group.id || key.groupCreatedAt !== group.createdAt) throw new Error('No group fixture');
      return { ok: true, value: { sessionId: group.rootSessionId, cwd: path } };
    }),
    setEngineAccess: vi.fn<GroupMethods['setEngineAccess']>(),
    revokeEngineAccess: vi.fn<GroupMethods['revokeEngineAccess']>(),
    inspectEngine: vi.fn<GroupMethods['inspectEngine']>(),
    setReplyMode: vi.fn<GroupMethods['setReplyMode']>(async (key, input) => {
      const current = data.groupView?.group;
      if (!current || key.groupId !== current.id || key.groupCreatedAt !== current.createdAt || input.expectedRevision !== current.revision)
        throw new Error('Group revision conflict');
      const group = { ...current, replyMode: input.replyMode ?? undefined, revision: current.revision + 1 };
      if (data.groupView) data.groupView = { ...data.groupView, group };
      data.groups = data.groups.map(row => row.group.id === group.id && row.group.createdAt === group.createdAt ? { ...row, group } : row);
      return { ok: true, value: group };
    }),
    setConcurrency: vi.fn<GroupMethods['setConcurrency']>(async (key, input) => {
      const current = data.groupView?.group;
      if (!current || key.groupId !== current.id || key.groupCreatedAt !== current.createdAt) throw new Error('No matching group fixture');
      if (input.expectedConcurrentMembers !== (current.concurrentMembers ?? null)) throw new Error('Concurrency conflict');
      const { concurrentMembers: _old, ...record } = current;
      const group = { ...record, ...(input.concurrentMembers === null ? {} : { concurrentMembers: input.concurrentMembers }), revision: current.revision + 1 };
      if (data.groupView) data.groupView = { ...data.groupView, group };
      data.groups = data.groups.map(row => row.group.id === group.id && row.group.createdAt === group.createdAt ? { ...row, group } : row);
      return { ok: true, value: group };
    }),
		open: vi.fn<GroupMethods["open"]>(async () => {
			if (!data.groupView) throw new Error("No group fixture");
			return { ok: true, value: { sessionId: data.groupView.group.rootSessionId, workspaceId: "workspace" } };
		}),
    openAttachment: vi.fn<GroupMethods["openAttachment"]>(),
		markRead: vi.fn<GroupMethods["markRead"]>(async () => ({ ok: true, value: true })),
		list: vi.fn<GroupMethods["list"]>(async () => ({ ok: true, value: data.groups })),
		recallForBot: vi.fn<GroupMethods["recallForBot"]>(async () => ({ ok: true, value: { items: [], incomplete: false } })),
		historyPage: vi.fn<GroupMethods['historyPage']>(async () => ({
      ok: false, error: new RemoteError('gateway/invocation-unavailable', 'Legacy fixture', { endpoint: 'dshBot.groups/historyPage' }),
    } as const)),
    operationReceipt: vi.fn<GroupMethods['operationReceipt']>(async () => ({
      ok: false, error: new RemoteError('gateway/invocation-unavailable', 'Legacy fixture', { endpoint: 'dshBot.groups/operationReceipt' }),
    } as const)),
    view: vi.fn<GroupMethods["view"]>(async () => {
			if (!data.groupView) throw new Error("No group fixture");
			return { ok: true, value: data.groupView };
		}),
		create: vi.fn<GroupMethods["create"]>(),
		edit: vi.fn<GroupMethods["edit"]>(),
		setModel: vi.fn<GroupMethods["setModel"]>(async (key, input) => {
			const current = data.groupView?.group;
			if (!current || key.groupId !== current.id || key.groupCreatedAt !== current.createdAt) throw new Error("No matching group fixture");
			if (input.expectedModelRevision !== (current.modelRevision ?? 0)) throw new Error("Model revision conflict");
			const group = { ...current, revision: current.revision + 1, modelRevision: (current.modelRevision ?? 0) + 1,
				...(input.memberId ? { memberModelSelections: [
          ...(current.memberModelSelections ?? []).filter(row => row.memberId !== input.memberId),
          ...(input.modelSelection ? [{ memberId: input.memberId, modelSelection: input.modelSelection }] : []),
        ] } : { modelSelection: input.modelSelection ?? undefined }) };
			if (data.groupView) data.groupView = { ...data.groupView, group };
			data.groups = data.groups.map(row => row.group.id === group.id && row.group.createdAt === group.createdAt ? { ...row, group } : row);
			return { ok: true, value: group };
		}),
		send: vi.fn<GroupMethods["send"]>(),
		cancel: vi.fn<GroupMethods["cancel"]>(),
		archive: vi.fn<GroupMethods["archive"]>(),
		deleteGroup: vi.fn<GroupMethods["deleteGroup"]>(),
	};
	const im = {
		status: vi.fn(async () => ({
			ok: true as const,
			value: {
				pin: IM_PIN,
				installed: false,
				contractDetected: false,
				inboundSupported: false as const,
				outboundSupported: false as const,
				reason: "plugin-missing" as const,
			},
		})),
	};
	const computer={request:vi.fn<ComputerMethods["request"]>(async()=>({ok:true as const,value:{state:'absent' as const,revision:0,tools:[],jobs:[]}}))};
	const channels={request:vi.fn<ChannelMethods["request"]>(async()=>({ok:true as const,value:{state:'missing' as const,revision:0,rules:[],records:[]}}))};
	const workspaceManagement = { request: vi.fn<WorkspaceMethods["request"]>() };
	const referenceMemory = {
		request: vi.fn<ReferenceMemoryMethods["request"]>(async (input) => ({
			ok: true,
			value: { status: { bot: input.bot, state: "internal", toolCount: 0, writer: false, copies: [] } },
		})),
	};
	const town: TownRemoteMethods = {
		customCatalog: vi.fn<TownRemoteMethods["customCatalog"]>(async () => ({ ok: true, value: data.townCustom })),
		installBot: vi.fn<TownRemoteMethods["installBot"]>(async (input) => {
			const card = data.townCustom.bots.find((b) => b.id === input.cardId) ?? findBuiltInTownBot(input.cardId);
			const created = bot({
				id: input.botId,
				name: input.name ?? card?.name[input.language] ?? input.botId,
				description: card?.oneLiner[input.language] ?? "",
				template: card?.template ?? "standard",
				avatarColor: card?.avatarColor ?? "indigo",
				avatarVariant: card?.avatarVariant ?? "classic",
				persona: { prefix: input.personaOverride ?? card?.persona.zh ?? "" },
				townCardId: input.cardId,
				starterPrompt: card?.verify.zh ?? "",
			});
			data.records.push(created);
			return { ok: true, value: created };
		}),
		previewGroup: vi.fn<TownRemoteMethods["previewGroup"]>(async (input) => {
			const card = data.townCustom.groups.find((g) => g.id === input.cardId) ?? required(findBuiltInTownGroup(input.cardId));
			return {
				ok: true,
				value: {
					cardId: card.id,
					name: card.name[input.language],
					mode: card.mode,
					onDemand: card.onDemand,
					slots: card.roles.map((role) => {
						const existing = data.records.find((r) => r.townCardId === role.botCardId || r.id === role.preferredBotId);
						if (existing) {
							return {
								roleId: role.id,
								role: role.role[input.language],
								botCardId: role.botCardId,
								template: role.template,
								avatarColor: role.avatarColor,
								avatarVariant: role.avatarVariant,
								mode: "reuse" as const,
								match: "town-card" as const,
								bot: { botId: existing.id, botCreatedAt: existing.createdAt },
								newBotName: role.role[input.language],
								candidates: data.records.map((r) => ({
									bot: { botId: r.id, botCreatedAt: r.createdAt },
									name: r.name,
									template: r.template,
									avatarColor: r.avatarColor,
									avatarVariant: r.avatarVariant,
								})),
							};
						}
						return {
							roleId: role.id,
							role: role.role[input.language],
							botCardId: role.botCardId,
							template: role.template,
							avatarColor: role.avatarColor,
							avatarVariant: role.avatarVariant,
							mode: "create" as const,
							match: "create" as const,
							newBotId: role.preferredBotId,
							newBotName: role.role[input.language],
							candidates: [],
						};
					}),
				},
			};
		}),
		assembleGroup: vi.fn<TownRemoteMethods["assembleGroup"]>(async (input) => {
			const card = data.townCustom.groups.find((g) => g.id === input.cardId) ?? required(findBuiltInTownGroup(input.cardId));
			const createdAt = Date.now();
			const group = {
				id: `group-${input.cardId.toLowerCase()}`,
				operationId: input.operationId,
				createDigest: "digest",
				createdAt,
				updatedAt: createdAt,
				schemaVersion: 1 as const,
				name: input.groupName ?? card.name[input.language],
				rootSessionId: `group-root-${input.cardId.toLowerCase()}`,
				rootPresetId: "dsh-bot-group-root" as const,
				cwd: input.cwd ?? "/workspace",
				mode: card.mode,
				onDemand: card.onDemand,
				townCardId: card.id,
				playbook: input.playbookOverride ?? card.playbook[input.language],
				starterPrompt: card.starterPrompt[input.language],
				membershipRevision: 1,
				revision: 1,
				archived: false,
				state: "ready" as const,
			};
			const assembledView: GroupView = {
				group,
				unread: false,
				readRevision: 0,
				memberLimit: 6,
				members: [],
				unavailableMemberIds: [],
				running: false,
				turns: [],
				deliveries: [],
				messages: [],
				hasEarlier: false,
			};
			data.groupView = assembledView;
			data.groups = [assembledView, ...data.groups];
			return { ok: true, value: { group, createdBots: [] } };
		}),
		captureBot: vi.fn<TownRemoteMethods["captureBot"]>(async (input) => {
			const record = data.records.find((row) => row.id === input.bot.botId) ?? bot({ id: input.bot.botId, name: input.bot.botId });
			const card = townBotCardSchema.parse({
				id: `custom-bot-${record.id}`,
				district: input.district ?? "office",
				readiness: "ready",
				name: { zh: record.name, en: record.name },
				oneLiner: { zh: input.oneLiner ?? (record.description || record.name), en: input.oneLiner ?? (record.description || record.name) },
				avatarColor: "indigo",
				avatarVariant: "classic",
				suggestedBotId: record.id,
				template: record.template,
				persona: { zh: record.persona.prefix || record.name, en: record.persona.prefix || record.name },
				promptLanguage: "bilingual",
				verify: { zh: input.starterPrompt ?? "Hi", en: input.starterPrompt ?? "Hi" },
				params: [],
				related: [],
				source: { origin: "custom" },
			});
			data.townCustom = { ...data.townCustom, bots: [...data.townCustom.bots.filter((b) => b.id !== card.id), card] };
			return { ok: true, value: card };
		}),
		captureGroup: vi.fn<TownRemoteMethods["captureGroup"]>(async (input) => {
			const card = townGroupCardSchema.parse({
				id: `custom-group-${input.group.groupId}`,
				district: "team",
				readiness: "ready",
				name: { zh: input.group.groupId, en: input.group.groupId },
				oneLiner: { zh: input.oneLiner ?? "Custom team", en: input.oneLiner ?? "Custom team" },
				mode: "natural",
				onDemand: true,
				roles: [
					{ id: "role-1", role: { zh: "Lead", en: "Lead" }, preferredBotId: "assistant", template: "standard", avatarColor: "indigo", avatarVariant: "classic" },
					{ id: "role-2", role: { zh: "Helper", en: "Helper" }, preferredBotId: "sidekick", template: "standard", avatarColor: "teal", avatarVariant: "baby" },
				],
				playbook: { zh: "Coordinate clearly.", en: "Coordinate clearly." },
				starterPrompt: { zh: input.starterPrompt ?? "Start task.", en: input.starterPrompt ?? "Start task." },
				params: [],
				related: [],
				source: { origin: "custom" },
			});
			data.townCustom = { ...data.townCustom, groups: [...data.townCustom.groups.filter((g) => g.id !== card.id), card] };
			return { ok: true, value: card };
		}),
		saveCustomBot: vi.fn<TownRemoteMethods["saveCustomBot"]>(),
		saveCustomGroup: vi.fn<TownRemoteMethods["saveCustomGroup"]>(),
		removeCustom: vi.fn<TownRemoteMethods["removeCustom"]>(async () => ({ ok: true, value: true })),
		importBundle: vi.fn<TownRemoteMethods["importBundle"]>(async (bundle) => {
			const parsed = townBundleSchema.parse(bundle);
			data.townCustom = { bots: [...parsed.bots], groups: [...parsed.groups] };
			return { ok: true, value: data.townCustom };
		}),
		exportBundle: vi.fn<TownRemoteMethods["exportBundle"]>(async () => ({
			ok: true,
			value: { format: "dsh-bot-town" as const, version: 1 as const, bots: data.townCustom.bots, groups: data.townCustom.groups },
		})),
	};
	return { methods, data, routine, schedule, run, automation, connectors, notifications, collaboration, im, groups, computer, channels, workspaceManagement, referenceMemory, town };
}
