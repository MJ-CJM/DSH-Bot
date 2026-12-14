import Schema from '@deepseek-ai/schemastery';
import { z } from 'zod';
import type { GroupRecord, GroupMember } from '../../shared/groups.js';
import type { BotRecord } from '../../shared/schema.js';
import { digest } from '../common/operations.js';
import type { selectOnDemand } from './routing.js';
import { predictTrainedStep, resolveAdaptiveStage3Weights, trainedRouterModelSchema, type TrainedPrediction } from './routing-trained.js';

const id = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
const phrase = z.string().trim().min(2).max(64);
const fraction = z.number().min(0).max(1);
const unique = <T>(rows: readonly T[], key: (row: T) => string) =>
  rows.length === new Set(rows.map(key)).size;
const stepSchema = z.strictObject({
  id,
  name: z.string().trim().min(1).max(128).optional(),
  description: z.string().trim().min(1).max(512).optional(),
  phrases: z.array(phrase).min(1).max(24),
  cues: z.strictObject({
    actions: z.array(phrase).min(1).max(24),
    objects: z.array(phrase).min(1).max(24),
  }).optional(),
  interchangeable: z.array(id).min(2).max(16).refine(ids => new Set(ids).size === ids.length).optional(),
  primaryRole: phrase,
  supportingRoles: z.array(phrase).max(8).default([]),
  required: z.array(id).min(1).max(16),
  preferred: z.array(z.strictObject({ capability: id, weight: fraction.positive() })).max(16)
    .refine(rows => unique(rows, row => row.capability)).default([]),
  requireGroupMessage: z.boolean().default(false),
  requiredTools: z.array(id).max(16).default([]),
  tokenBudget: z.number().int().positive().default(4000),
});
const historySchema = z.strictObject({
  step: id,
  accepted: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
  medianTokens: z.number().int().nonnegative().optional(),
}).refine(row => row.passed <= row.accepted, 'Passed count exceeds accepted count');
const memberSchema = z.strictObject({
  botId: id,
  capabilities: z.array(id).max(32),
  history: z.array(historySchema).max(16).refine(rows => unique(rows, row => row.step)).default([]),
});
const settings = z.strictObject({
  steps: z.array(stepSchema).min(1).max(16).refine(rows => unique(rows, row => row.id)),
  members: z.array(memberSchema).max(128).refine(rows => unique(rows, row => row.botId)),
  weights: z.strictObject({
    relevance: fraction.default(0.50),
    phase: fraction.default(0.30),
    quality: fraction.default(0.20),
    cost: fraction.default(0.10),
  }).default({ relevance: 0.50, phase: 0.30, quality: 0.20, cost: 0.10 }),
  minScore: fraction.default(0.60),
  minMargin: fraction.default(0.10),
  mode: z.enum(['observe', 'enforce']).default('observe'),
  trainedModel: trainedRouterModelSchema.optional(),
});
const configSchema = z.union([z.literal(false), settings]);
export type GroupRoutingObservationConfig = z.output<typeof configSchema>;
export type GroupRoutingObservationInput = z.input<typeof configSchema>;
export const groupRoutingObservationConfig = Schema.transform(Schema.any(),
  value => configSchema.parse(value ?? false)).default(false);
export const GROUP_ROUTING_OBSERVATION = 'dsh-bot group-routing-observation';

type Routing = ReturnType<typeof selectOnDemand>['routing'];
const normalized = (text: string) => text.normalize('NFKC').toLowerCase();
const rounded = (value: number) => Number(value.toFixed(6));
function currentStepText(text: string) {
  const input = normalized(text);
  const first = /首先|(?<![优事率抢])先(?![前后行天导生进])|\bfirst\b/u.exec(input);
  if (!first) return input;
  const [current] = input.slice(first.index + first[0].length)
    .split(/[,，。;；\n]|然后|随后|接着|最后|再|之后|\b(?:then|finally|afterwards)\b/u, 1);
  return current ?? input;
}

// Keep an instruction's action and object in the same clause. A date alone
// can just as easily be part of a writing assignment as a request to review it.
function currentInstructions(text: string) {
  const clauses = normalized(text).split(/[,，。;；!?！？\n]|而是/u);
  const positive = clauses.filter(clause => !/(?:不要|不必|不用|不需要|无需|暂不|先不|先别|别再|请勿|别去)|(?:^|请|\s)别/u.test(clause));
  const instructions = positive.join('，').trim();
  const now = instructions.split(/然后|随后|接着|最后|之后再|再(?=请|让|把|写|查|审|补|找|核)|\b(?:then|finally)\b/u, 1)[0];
  const parts = (now ?? '').split('，').map(clause => clause.trim()).filter(Boolean);
  const first = parts.findIndex(clause => /首先|(?<![优事率抢])先(?![前后行天导生进])|\bfirst\b/u.test(clause));
  if (first < 0) return parts;
  return /^(?:请)?(?:首先|先|first)$/iu.test(parts[first] ?? '') ? parts.slice(first + 1, first + 2) : parts.slice(first, first + 1);
}

function stepEvidence(step: z.output<typeof stepSchema>, clauses: readonly string[]) {
  if (clauses.some(clause => step.phrases.some(term => clause.includes(normalized(term))))) return 'phrase';
  const cues = step.cues;
  if (cues && clauses.some(clause => cues.actions.some(term => clause.includes(normalized(term))) &&
    cues.objects.some(term => clause.includes(normalized(term))))) return 'action-object';
}

/** Pure advisory calculation from current public group metadata and Host-declared capabilities. */
export function observeGroupRouting(
  config: Exclude<GroupRoutingObservationConfig, false>,
  group: GroupRecord,
  members: readonly GroupMember[],
  records: ReadonlyMap<string, BotRecord>,
  readyBotIds: ReadonlySet<string>,
  routing: Routing,
  text: string,
  hasAttachments: boolean,
) {
  const audit = {
    policy: digest(config),
    actualMemberIds: [...routing.selectedMemberIds],
    actualReason: routing.reason,
    recommendedMemberIds: [] as string[],
  };
  if (routing.strategy === 'explicit')
    return { ...audit, status: 'explicit', reason: routing.reason, recommendedMemberIds: [...routing.selectedMemberIds] };
  if (hasAttachments)
    return { ...audit, status: 'needs-confirmation', reason: 'attachment-access-unverified' };

  let step: z.output<typeof stepSchema> | undefined;
  let evidence: string | undefined;
  let trainedSummary: Pick<TrainedPrediction, 'modelId' | 'path' | 'topClass' | 'confidence' | 'margin' | 'probabilities' | 'latencyMs'> | undefined;

  if (config.trainedModel) {
    const prediction = predictTrainedStep(config.trainedModel, text, config.steps);
    trainedSummary = {
      modelId: prediction.modelId,
      path: prediction.path,
      topClass: prediction.topClass,
      confidence: prediction.confidence,
      margin: prediction.margin,
      probabilities: prediction.probabilities,
      latencyMs: prediction.latencyMs,
    };
    if (prediction.kind === 'abstain') {
      return { ...audit, status: 'needs-confirmation', reason: prediction.abstainReason ?? 'low-confidence', trained: trainedSummary };
    }
    step = config.steps.find(candidate => candidate.id === prediction.step);
    if (!step) {
      return { ...audit, status: 'needs-confirmation', reason: 'unknown-step', trained: trainedSummary };
    }
    evidence = prediction.path;
  } else {
    const clauses = config.steps.some(candidate => candidate.cues) ? currentInstructions(text) : [currentStepText(text)];
    const matches = config.steps.filter(candidate => stepEvidence(candidate, clauses));
    [step] = matches;
    if (!step || matches.length !== 1) return { ...audit, status: 'needs-confirmation',
      reason: matches.length ? 'ambiguous-step' : 'unknown-step', matchedSteps: matches.map(candidate => candidate.id) };
    evidence = stepEvidence(step, clauses);
  }

  const totalPreferenceWeight = step.preferred.reduce((sum, row) => sum + row.weight, 0);
  const requiredTools = [...new Set([...(step.requireGroupMessage ? ['group_message'] : []), ...step.requiredTools])];
  const eligible: Array<{
    member: GroupMember;
    bot: BotRecord;
    profile: z.output<typeof memberSchema>;
    role: string | undefined;
    phase: number;
    relevance: number;
    quality: number;
    cost: number;
    matchedPreferences: string[];
    acceptedSamples: number;
    costBasis: 'neutral' | 'declared-median';
  }> = [];
  const excluded = [];

  for (const member of members) {
    if (!member.enabled || member.removedAt !== undefined) continue;
    const bot = records.get(member.id);
    const profile = config.members.find(row => row.botId === member.bot.botId);
    if (!bot || !readyBotIds.has(bot.id) || !profile) {
      excluded.push({ memberId: member.id, reason: !bot || !readyBotIds.has(bot.id) ? 'bot-unavailable' : 'capabilities-unknown' });
      continue;
    }
    const missing = step.required.filter(capability => !profile.capabilities.includes(capability));
    if (missing.length) {
      excluded.push({ memberId: member.id, reason: 'missing-capabilities', missing });
      continue;
    }
    const deniedTool = requiredTools.find(tool => bot.tools.deny.includes(tool));
    if (deniedTool) {
      excluded.push({ memberId: member.id, reason: 'tool-denied', tool: deniedTool });
      continue;
    }
    const role = group.memberRoles?.find(row => row.bot.botId === bot.id && row.bot.botCreatedAt === bot.createdAt)?.role;
    const phase = role === step.primaryRole ? 1 : role && step.supportingRoles.includes(role) ? 0.5 : 0;
    const preferred = step.preferred.filter(row => profile.capabilities.includes(row.capability));
    const relevance = totalPreferenceWeight ? preferred.reduce((sum, row) => sum + row.weight, 0) / totalPreferenceWeight : 0.5;
    const history = profile.history.find(row => row.step === step.id);
    const quality = history ? (history.passed + 1) / (history.accepted + 2) : 0.5;
    const cost = history?.medianTokens === undefined ? 0.5 : Math.min(history.medianTokens / step.tokenBudget, 1);
    eligible.push({
      member, bot, profile, role, phase,
      relevance: rounded(relevance), quality: rounded(quality), cost,
      matchedPreferences: preferred.map(row => row.capability),
      acceptedSamples: history?.accepted ?? 0,
      costBasis: history?.medianTokens === undefined ? 'neutral' : 'declared-median',
    });
  }

  const maxAcceptedSamples = eligible.reduce((mx, row) => Math.max(mx, row.acceptedSamples), 0);
  const adaptive = resolveAdaptiveStage3Weights(config.trainedModel, config.weights, maxAcceptedSamples);
  const w = adaptive.weights;
  const scores = eligible.map(row => ({
    memberId: row.member.id,
    role: row.role,
    relevance: row.relevance,
    phase: row.phase,
    quality: row.quality,
    cost: row.cost,
    score: rounded(w.relevance * row.relevance + w.phase * row.phase + w.quality * row.quality - w.cost * row.cost),
    matchedPreferences: row.matchedPreferences,
    acceptedSamples: row.acceptedSamples,
    costBasis: row.costBasis,
  }));
  scores.sort((a, b) => b.score - a.score);
  const result = {
    ...audit,
    step: step.id,
    evidence,
    scores,
    excluded,
    ...(trainedSummary ? { trained: trainedSummary, scoringRegime: adaptive.regime, effectiveWeights: w } : {}),
  };
  const [lead, second] = scores;
  if (!lead) return { ...result, status: 'no-eligible', reason: 'no-qualified-member' };
  if (lead.score < config.minScore)
    return { ...result, status: 'needs-confirmation', reason: 'low-score' };
  if (second && rounded(lead.score - second.score) < config.minMargin) {
    if (step.interchangeable) {
      const close = scores.filter(row => rounded(lead.score - row.score) < config.minMargin);
      const permitted = new Set(step.interchangeable);
      const rank = new Map(members.map(member => [member.id, member]));
      const equivalent = close.every(row => {
        const candidate = rank.get(row.memberId);
        return candidate && permitted.has(candidate.bot.botId) && row.score === lead.score &&
          row.role === lead.role && row.phase === lead.phase && row.relevance === lead.relevance &&
          row.quality === lead.quality && row.cost === lead.cost && row.costBasis === lead.costBasis &&
          row.acceptedSamples === lead.acceptedSamples &&
          row.matchedPreferences.join(',') === lead.matchedPreferences.join(',');
      });
      if (equivalent) {
        const ordered = members.filter(member => close.some(row => row.memberId === member.id)).sort((a, b) =>
          a.order - b.order || a.id.localeCompare(b.id));
        const [chosen] = ordered;
        if (chosen) return { ...result, status: 'recommend', reason: 'interchangeable-members',
          interchangeableMemberIds: ordered.map(member => member.id), recommendedMemberIds: [chosen.id] };
      }
    }
    return { ...result, status: 'needs-confirmation', reason: 'close-scores' };
  }
  return { ...result, status: 'recommend', reason: 'highest-score', recommendedMemberIds: [lead.memberId] };
}

export type GroupRoutingObservationReceipt = { turnId: string } & ReturnType<typeof observeGroupRouting>;
declare module '@deepseek-ai/cordis' {
  interface Events {
    'dsh-bot/group-routing-observed'(receipt: GroupRoutingObservationReceipt): void;
  }
}
