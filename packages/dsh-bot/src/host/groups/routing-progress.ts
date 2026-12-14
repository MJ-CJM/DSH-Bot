import { z } from 'zod';
import { digest } from '../common/operations.js';

export const progressRoutingConfigSchema = z.strictObject({
  weights: z.strictObject({
    topic: z.number().min(0).max(1),
    dependency: z.number().min(0).max(1),
    novelty: z.number().min(0).max(1),
  }).default({ topic: 0.35, dependency: 0.35, novelty: 0.30 }),
  minEdgeScore: z.number().min(0).max(1).default(0.55),
  maxRecipients: z.number().int().positive().max(16).default(1),
});

export type ProgressRoutingConfig = z.output<typeof progressRoutingConfigSchema>;

export type ProgressPeerState = {
  id: string;
  active: boolean;
  taskId: string;
  role?: string;
  taskSummary: string;
  sameStage?: boolean;
  dependsOn: readonly string[];
  deliveredVersions?: Readonly<Record<string, readonly string[]>>;
  deliveredFingerprints?: readonly string[];
};

export type ProgressMessagePayload = {
  artifactId?: string;
  version?: string;
  revoked?: boolean;
  text: string;
};

const CJK_OR_ALNUM_RE = /[\u4e00-\u9fff0-9a-z]+/gu;
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().trim();

function extractBigramsAndTokens(text: string): Set<string> {
  const spans = normalize(text).match(CJK_OR_ALNUM_RE) ?? [];
  const out = new Set<string>();
  for (const sp of spans) {
    for (let i = 0; i < sp.length - 1; i++) out.add(sp.slice(i, i + 2));
    if (/^[a-z0-9_-]{2,24}$/u.test(sp)) out.add(`tok:${sp}`);
  }
  return out;
}

function topicRelevance(msgText: string, peerSummary: string): number {
  const a = extractBigramsAndTokens(msgText);
  const b = extractBigramsAndTokens(peerSummary);
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const g of a) if (b.has(g)) inter += 1;
  return Number((inter / Math.sqrt(a.size * b.size)).toFixed(6));
}

export type ProgressRouteDecision = {
  selectedRecipientIds: string[];
  scored: Array<{
    peerId: string;
    topic: number;
    dependency: number;
    novelty: number;
    edgeScore: number;
    admitted: boolean;
  }>;
  excluded: Array<{
    peerId: string;
    reason: 'sender-self' | 'peer-idle' | 'cross-task' | 'artifact-revoked' | 'duplicate-version' | 'duplicate-fingerprint' | 'below-threshold' | 'capped-topk';
  }>;
};

/**
 * #44-4 Dependency-aware, deduplicated progress edge router.
 * Grounded in G-Designer (ICML 2025) & AgentDropout (ACL 2025):
 * prunes redundant broadcast edges while preserving active dependent handoffs.
 */
export function routeGroupProgress(
  config: ProgressRoutingConfig,
  taskId: string,
  senderId: string,
  message: ProgressMessagePayload,
  peers: readonly ProgressPeerState[],
  maxRecipientsOverride?: number,
): ProgressRouteDecision {
  const scored: ProgressRouteDecision['scored'] = [];
  const excluded: ProgressRouteDecision['excluded'] = [];
  const fingerprint = digest(normalize(message.text));
  const cap = maxRecipientsOverride ?? config.maxRecipients;

  for (const peer of peers) {
    if (peer.id === senderId) {
      excluded.push({ peerId: peer.id, reason: 'sender-self' });
      continue;
    }
    if (!peer.active) {
      excluded.push({ peerId: peer.id, reason: 'peer-idle' });
      continue;
    }
    if (peer.taskId !== taskId) {
      excluded.push({ peerId: peer.id, reason: 'cross-task' });
      continue;
    }
    if (message.revoked) {
      excluded.push({ peerId: peer.id, reason: 'artifact-revoked' });
      continue;
    }
    // Cross-send dedup by (artifactId, version)
    if (message.artifactId && message.version) {
      const seen = peer.deliveredVersions?.[message.artifactId] ?? [];
      if (seen.includes(message.version)) {
        excluded.push({ peerId: peer.id, reason: 'duplicate-version' });
        continue;
      }
    }
    // Fallback content-fingerprint dedup
    if (peer.deliveredFingerprints?.some(fp => fp === fingerprint || digest(normalize(fp)) === fingerprint)) {
      excluded.push({ peerId: peer.id, reason: 'duplicate-fingerprint' });
      continue;
    }

    const dependency = message.artifactId && peer.dependsOn.includes(message.artifactId)
      ? 1.0
      : peer.sameStage
        ? 0.5
        : 0.0;
    const novelty = 1.0;
    const topic = topicRelevance(`${message.artifactId ?? ''} ${message.text}`, `${peer.role ?? ''} ${peer.taskSummary}`);
    const w = config.weights;
    const edgeScore = Number((w.topic * topic + w.dependency * dependency + w.novelty * novelty).toFixed(6));
    scored.push({ peerId: peer.id, topic, dependency, novelty, edgeScore, admitted: false });
  }

  scored.sort((a, b) => b.edgeScore - a.edgeScore || a.peerId.localeCompare(b.peerId));
  const selectedRecipientIds: string[] = [];
  for (const row of scored) {
    if (row.edgeScore < config.minEdgeScore) {
      excluded.push({ peerId: row.peerId, reason: 'below-threshold' });
      continue;
    }
    if (selectedRecipientIds.length >= cap) {
      excluded.push({ peerId: row.peerId, reason: 'capped-topk' });
      continue;
    }
    row.admitted = true;
    selectedRecipientIds.push(row.peerId);
  }
  return { selectedRecipientIds, scored, excluded };
}
