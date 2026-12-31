import { Config as ConsolidationConfig } from './memory/consolidation-config.js';
import { proactiveConfigFields, type ProactiveConfig } from './proactive/config.js';
import { Config as RetrievalConfig } from './memory/retrieval-config.js';
import { messagingConfigFields, validateMessagingConfig, type MessagingConfig } from './messaging/config.js';
import Schema from '@deepseek-ai/schemastery';
import { shadowConfigFields, type ShadowConfig } from './shadow/config.js';
import { MEMORY_LIST_MAX_LIMIT } from '../shared/schema.js';
import { effectiveGroupMemberLimit, GROUP_MEMBER_LIMIT } from '../shared/group-limits.js';
import { GROUP_CONCURRENT_MEMBERS } from '../shared/group-concurrency.js';
import { Config as SupergroupSettings, type SupergroupConfig } from './supergroup/config.js';

export interface Config extends MessagingConfig, ShadowConfig, ProactiveConfig {
  botComputer?: {
    docker: string; pythonIndex:string; npmIndex:string; leaseMs:number; startDelayMs:number; desktopMaxOutputTokens?:number;
    presenceTimeoutMs?: number;
    cli: {name:string;url:string;sha256:string}[];
  };
  messageChannels?: {botDailyCalls:number;pairMs:number; maxAgeMs:number; pollMs:number; retentionDays:number; timeoutMs:number; maxOutputTokens:number};
  memoryConsolidation: import('./memory/consolidation-config.js').Config;
  externalDispatch: { acpProbeTimeoutMs?:number; acpIdleMs?:number; agents?: { id: 'claude-code' | 'opencode' | 'antigravity' | 'qwen-code' | 'deveco'; path?: string; model?: string; auth?: 'cli' | 'api'; project?: {directory:string;files:string[];editable?:string}; enabled?: boolean }[]; codexRuntime?: { source?: "auto" | "local" | "bundled"; path?: string }; dynamicMemory?: boolean; skillGuidance?: boolean; memorySuggestions?: boolean; returnQuotes?: boolean; groupIdleMs?: number; historyRounds?: number; historyChars?: number; memoryItems?: number; memoryChars?: number; chatTimeoutMs?: number; chatMaxDurationMs?: number; chatInterruptTimeoutMs?: number; enabled: boolean; maxTaskChars: number; resultPreviewChars: number; codexModel?: string; claudeCodeModel?: string };
  supergroup: SupergroupConfig;
  onboardingEnabled: boolean;
  onboardingMaxOutputTokens: number;
  onboardingTimeoutMs: number;
  nativeToolPolicy: 'native' | 'restricted';
  groupMaxContinuations: number;
  groupConcurrentTurns: number;
  groupConcurrentMembers: number;
  groupMemberTimeoutMs: number;
  groupLeaderStallNoticeMs?: number;
  groupTaskTimeoutMs: number;
  memoryGrantTtlMs: number;
  autoShareEnabled: boolean;
  autoShareBotDaily: number;
  autoShareDomainDaily: number;
  memoryRetrieval: import('./memory/retrieval-config.js').Config;
  groupRecall: {
    maxCandidates: number;
    maxResults: number;
    maxSourceChars: number;
    maxOutputChars: number;
    timeoutMs: number;
    maxSessionBytes: number;
    maxSessionEvents: number;
    maxTrackedReads: number;
  };
  referenceMemoryTimeoutMs: number;
  referenceMemoryMaxFileBytes: number;
  groupMaxMembers: number;
  groupMaxTurns: number;
  groupMaxDepth: number;
  groupContextMaxBytes: number;
  groupRoundTimeoutMs: number;
  connectorApplyTimeoutMs: number;
  notificationDailyLimit: number;
  notificationCooldownSec: number;
  routineOutcomeLimit: number;
  notificationRetentionDays: number;
  notificationMaxRecords: number;
  notificationSendTimeoutMs: number;
  seedExamples: boolean;
  presetIdPrefix: string;
  presetOrder: number;
  /** Files such as skills; storageDomain retains its separately configured backend root. */
  dataDir: string;
  selfSkillBotIds?: string[];
  maxInjectChars: number;
  privateShare: number;
  sharedShare: number;
  journalShare: number;
  journalDays: number;
  quotaTimeZone: string;
  memorySectionOrder: number;
  memoryListLimit: number;
  enableBotManageInStandard: boolean;
  botManagePersonaPreviewChars: number;
  activityMaxSessionsPerBot: number;
  activityMaxSessionsTotal: number;
}
const activityLimit = (name: string, fallback: number) =>
  Schema.transform(Schema.number(), (value) => {
    if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} must be a positive safe integer`);
    return value;
  }).default(fallback);
const channelLimits = Schema.object({
    botDailyCalls:Schema.number().min(1).max(10000).step(1).default(500),
    pairMs:Schema.number().min(30000).max(600000).step(1).default(180000),
    maxAgeMs:Schema.number().min(10000).max(3600000).step(1).default(300000),
    timeoutMs:Schema.number().min(1000).max(600000).step(1).default(120000),
    pollMs:Schema.number().min(1000).max(60000).step(1).default(30000),
    retentionDays:Schema.number().min(2).max(365).step(1).default(30),
    maxOutputTokens:Schema.number().min(128).max(16384).step(1).default(4096),
  }).default({});
// An absent object must stay absent until we have checked the legacy field.
const optionalChannelLimits = Schema.transform(channelLimits, limits => limits);
const baseConfig = Schema.object({
  botComputer: Schema.object({
    desktopMaxOutputTokens:Schema.number().min(128).max(16384).step(1).default(8192),
    presenceTimeoutMs:Schema.number().min(100).max(5000).step(1).default(800),
    docker:Schema.string().pattern(/\S/).default('docker'),
    pythonIndex:Schema.string().pattern(/^https:\/\/[a-z0-9.-]+(?::\d+)?\/?$/i).default('https://pypi.org'),
    npmIndex:Schema.string().pattern(/^https:\/\/[a-z0-9.-]+(?::\d+)?\/?$/i).default('https://registry.npmjs.org'),
    startDelayMs:Schema.number().min(0).max(15000).step(1).default(1000),
    leaseMs:Schema.number().min(10000).max(300000).step(1).default(45000),
    cli:Schema.array(Schema.object({
      name:Schema.string().pattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,50}$/).required(),
      url:Schema.string().pattern(/^https:\/\//).required(),
      sha256:Schema.string().pattern(/^[0-9a-f]{64}$/).required(),
    })).default([]),
  }).default({}),
  messageChannels: optionalChannelLimits,
  // Upgrade the original single-platform settings without adding a second control to the UI.
  feishuChannel: optionalChannelLimits.hidden(),
  externalDispatch: Schema.object({
    dynamicMemory: Schema.boolean().default(true),
    skillGuidance: Schema.boolean().default(true),
    memorySuggestions: Schema.boolean().default(true),
    returnQuotes: Schema.boolean().default(true),
    groupIdleMs: Schema.number().min(1000).max(3600000).step(1).default(300000),
    historyRounds: Schema.number().min(0).max(20).step(1).default(6),
    historyChars: Schema.number().min(0).max(16000).step(1).default(3000),
    memoryItems: Schema.number().min(0).max(10).step(1).default(3),
    memoryChars: Schema.number().min(0).max(4000).step(1).default(800),
    acpProbeTimeoutMs: Schema.number().min(1000).max(60000).step(1).default(10000),
    acpIdleMs: Schema.number().min(10000).max(3600000).step(1).default(600000),
    chatTimeoutMs: Schema.number().min(1000).max(3600000).step(1).default(180000),
    chatMaxDurationMs: Schema.number().min(1000).max(86400000).step(1).default(1800000),
    chatInterruptTimeoutMs: Schema.number().min(1000).max(120000).step(1).default(10000),
    enabled: Schema.boolean().default(false),
    agents: Schema.array(Schema.object({
      id: Schema.union(['claude-code','opencode','antigravity','qwen-code','deveco']).required(),
      enabled: Schema.boolean().default(false),
      path: Schema.string().min(1).max(4096),
      auth: Schema.union(['cli','api']),
      model: Schema.string().min(1).max(160),
      project: Schema.union([Schema.const(undefined), Schema.object({
        directory: Schema.string().min(1).max(4096).required(),
        files: Schema.array(Schema.string().min(1).max(105)).min(1).max(8).required(),
        editable: Schema.string().min(1).max(105),
      })]),
    })).max(5),
    codexRuntime: Schema.object({
      source: Schema.union(['auto','local','bundled']).default('auto'),
      path: Schema.string().max(4096),
    }),
    codexModel: Schema.string().max(160),
    claudeCodeModel: Schema.string().max(160),
    maxTaskChars: Schema.number().min(1).max(65536).step(1).default(8192),
    resultPreviewChars: Schema.number().min(1).max(8192).step(1).default(512),
  }).default({ enabled: false, maxTaskChars: 8192, resultPreviewChars: 512 }),
  memoryConsolidation: ConsolidationConfig,
  supergroup: SupergroupSettings,
  onboardingEnabled: Schema.boolean().default(true),
  // Reasoning and visible text can share the same completion budget.
  onboardingMaxOutputTokens: Schema.number().min(32).max(2048).step(1).default(1024),
  onboardingTimeoutMs: Schema.number().min(1000).max(120000).step(1).default(30000),
  routineOutcomeLimit: Schema.transform(Schema.number().min(1).max(10000), value => {
    if (!Number.isSafeInteger(value)) throw new TypeError('routineOutcomeLimit must be an integer');
    return value;
  }).default(200),
  nativeToolPolicy: Schema.union(['native', 'restricted']).default('native'),
  groupConcurrentMembers: Schema.transform(Schema.number().min(GROUP_CONCURRENT_MEMBERS.min).max(GROUP_CONCURRENT_MEMBERS.max), value => {
    if (!Number.isSafeInteger(value)) throw new TypeError('groupConcurrentMembers must be an integer');
    return value;
  }).default(GROUP_CONCURRENT_MEMBERS.default),
  groupTaskTimeoutMs: Schema.number().min(0).max(3600000).step(1).default(0),
  // A notification only. Zero disables it. The original worker keeps its lease.
  groupLeaderStallNoticeMs: Schema.number().min(0).max(3600000).step(1).default(180000),
  groupMemberTimeoutMs: Schema.number().min(0).max(3600000).step(1).default(0),
  groupConcurrentTurns: Schema.transform(Schema.number().min(1).max(16), value => {
    if (!Number.isSafeInteger(value)) throw new TypeError('groupConcurrentTurns must be an integer');
    return value;
  }).default(2),
  groupMaxContinuations: Schema.transform(Schema.number().min(0).max(64), value => {
    if (!Number.isInteger(value)) throw new TypeError('groupMaxContinuations must be an integer');
    return value;
  }).default(32),
  ...messagingConfigFields,
  ...shadowConfigFields,
  ...proactiveConfigFields,
  memoryGrantTtlMs: Schema.number().min(1000).max(3600000).step(1).default(300000),
  autoShareEnabled: Schema.boolean().default(true),
  autoShareBotDaily: Schema.number().min(0).max(10000).step(1).default(5),
  autoShareDomainDaily: Schema.number().min(0).max(100000).step(1).default(20),
  memoryRetrieval: RetrievalConfig,
  groupRecall: Schema.object({
    maxCandidates: Schema.number().min(1).max(64).step(1).default(16),
    maxResults: Schema.number().min(1).max(20).step(1).default(5),
    maxSourceChars: Schema.number().min(128).max(8000).step(1).default(1800),
    maxOutputChars: Schema.number().min(256).max(32000).step(1).default(8000),
    timeoutMs: Schema.number().min(100).max(30000).step(1).default(5000),
    maxSessionBytes: Schema.number().min(65536).max(67108864).step(1).default(4194304),
    maxSessionEvents: Schema.number().min(100).max(100000).step(1).default(20000),
    maxTrackedReads: Schema.number().min(1).max(256).step(1).default(64),
  }),
  referenceMemoryTimeoutMs: Schema.number().min(1000).max(120000).step(1).default(30000),
  referenceMemoryMaxFileBytes: Schema.number().min(1024).max(67108864).step(1).default(8388608),
  groupMaxMembers: Schema.transform(Schema.number().min(2).max(GROUP_MEMBER_LIMIT).step(1), value => {
    if (!Number.isSafeInteger(value)) throw new TypeError('groupMaxMembers must be an integer');
    return effectiveGroupMemberLimit(value);
  }).default(GROUP_MEMBER_LIMIT),
  groupMaxTurns: Schema.number().min(1).max(32).step(1).default(GROUP_MEMBER_LIMIT),
  groupMaxDepth: Schema.number().min(1).max(8).step(1).default(1),
  groupContextMaxBytes: Schema.number().min(1024).max(262144).step(1).default(32768),
  groupRoundTimeoutMs: Schema.number().min(1000).max(3600000).step(1).default(300000),
  connectorApplyTimeoutMs: Schema.number().min(1000).max(120000).step(1).default(30000),
  notificationDailyLimit: Schema.number().min(0).max(1000).step(1).default(20),
  notificationCooldownSec: Schema.number().min(0).max(86400).step(1).default(60),
  notificationRetentionDays: Schema.number().min(1).max(365).step(1).default(30),
  notificationSendTimeoutMs: Schema.number().min(1000).max(120000).step(1).default(30000),
  notificationMaxRecords: Schema.number().min(1).max(10000).step(1).default(1000),
  activityMaxSessionsPerBot: activityLimit('activityMaxSessionsPerBot', 50),
  activityMaxSessionsTotal: activityLimit('activityMaxSessionsTotal', 1000),
  seedExamples: Schema.boolean().default(true),
  enableBotManageInStandard: Schema.boolean().default(false),
  botManagePersonaPreviewChars: Schema.transform(Schema.number(), (value) => {
    if (!Number.isSafeInteger(value) || value < 1)
      throw new TypeError('botManagePersonaPreviewChars must be a positive safe integer');
    return value;
  }).default(200),
  presetIdPrefix: Schema.string()
    .pattern(/^[a-z][a-z0-9-]*$/)
    .default('bot-'),
  presetOrder: Schema.transform(Schema.number(), (value) => {
    if (!Number.isFinite(value)) throw new TypeError('presetOrder must be finite');
    return value;
  }).default(50),
  selfSkillBotIds: Schema.array(Schema.string().pattern(/^[a-z0-9][a-z0-9-]{1,31}$/)).default([]),
  dataDir: Schema.string().pattern(/\S/).default('$DSH_HOME/dsh-bot'),
  maxInjectChars: Schema.transform(Schema.number(), (value) => {
    if (!Number.isSafeInteger(value) || value < 0)
      throw new TypeError('maxInjectChars must be a nonnegative safe integer');
    return value;
  }).default(4000),
  privateShare: Schema.number().min(0).max(1).default(0.6),
  sharedShare: Schema.number().min(0).max(1).default(0.4),
  journalShare: Schema.number().min(0).max(1).default(0.25),
  journalDays: Schema.number().min(1).max(3650).step(1).default(30),
  quotaTimeZone: Schema.transform(Schema.string(), (value) => {
    new Intl.DateTimeFormat('en', { timeZone: value }); return value;
  }).default(Intl.DateTimeFormat().resolvedOptions().timeZone),
  memorySectionOrder: Schema.transform(Schema.number(), (value) => {
    // rc.2: persona prefix = 0, the first tool policy (PTC_ONLY) = 800.
    if (!Number.isFinite(value) || value <= 0 || value >= 800)
      throw new TypeError('memorySectionOrder must be between 0 and 800');
    return value;
  }).default(100),
  memoryListLimit: Schema.transform(Schema.number(), (value) => {
    if (!Number.isInteger(value) || value < 1 || value > MEMORY_LIST_MAX_LIMIT) {
      throw new TypeError(`memoryListLimit must be an integer from 1 to ${MEMORY_LIST_MAX_LIMIT}`);
    }
    return value;
  }).default(20),
});
type ConfigInput = Omit<Partial<Config>, 'memoryRetrieval' | 'supergroup' | 'messageChannels'> & {
  messageChannels?: Partial<NonNullable<Config['messageChannels']>>;
  feishuChannel?: Partial<NonNullable<Config['messageChannels']>>;
  memoryRetrieval?: Partial<Config['memoryRetrieval']>; supergroup?: Partial<SupergroupConfig>;
};
export const Config: Schema<ConfigInput, Config> = Schema.transform(baseConfig, (value) => {
  const { feishuChannel, ...rest } = value;
  const config = { ...rest, messageChannels: rest.messageChannels ?? feishuChannel ?? channelLimits({}) } as unknown as Config;
  if (![config.autoShareBotDaily, config.autoShareDomainDaily, config.memoryGrantTtlMs].filter(v => v !== undefined).every(Number.isSafeInteger))
    throw new TypeError('Automatic sharing quotas must be safe integers');
  if (Math.abs(config.privateShare + config.sharedShare - 1) > 1e-9) throw new TypeError('Memory shares must sum to one');
  return validateMessagingConfig(config);
}).default(baseConfig({messageChannels:{}}) as Config);
