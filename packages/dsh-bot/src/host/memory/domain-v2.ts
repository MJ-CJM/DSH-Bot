import { acpRecord } from '../../shared/acp.js';
import { dispatchRow, engineDefaults, mainChatPreference } from '../../shared/external-dispatch.js';
import { consolidationRunSchema } from '../../shared/memory-consolidation.js';
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain';
import { z } from 'zod';
import { botKeySchema } from '../../shared/identity.js';
import { flowRecordSchema, flowSessionSchema } from '../../shared/managed-flow.js';
import { barrierSchema, metaSchema, migrationSchema, opSchema, migrationItemSchema } from '../../shared/memory-ops.js';
import { payloadSchema } from '../../shared/memory-v2.js';
import { forgetJobSchema } from '../../shared/memory-forget.js';
import { groupRecallReadsSchema } from '../../shared/group-recall-reads.js';

export const memoryDomain = defineDomain({ name: 'dsh_bot_memory', version: 3, compatibleVersions: [2], layout: 'per-record', tables: {
  layout: domainTable(z.strictObject({ phase: z.enum(['copied', 'ready']), extensionVersion: z.literal(3).optional(), acpVersion:z.literal(1).optional() })),
  meta: domainTable(metaSchema), ops: domainTable(opSchema), payloads: domainTable(payloadSchema),
  // Disposable cache rows cannot prevent recovery of a valid authoritative log.
  projections: domainTable(z.unknown()), barriers: domainTable(barrierSchema),
  receipts: domainTable(z.strictObject({ id: z.uuid(), epoch: z.number().int().nonnegative(),
    sessionId: z.string(), versionIds: z.array(z.uuid()), state: z.enum(['read', 'blocked', 'verified']) })),
  migration: domainTable(migrationSchema), migration_items: domainTable(migrationItemSchema),
  forget_jobs: domainTable(forgetJobSchema),
  flows: domainTable(flowRecordSchema), flow_sessions: domainTable(flowSessionSchema),
  acp_connections: domainTable(acpRecord),
  external_main_chats: domainTable(mainChatPreference),
  // Switching back to DSH removes the binding. These hints cannot select a route.
  external_engine_defaults: domainTable(engineDefaults.extend({
    bot: botKeySchema,
    codexBinding: z.string().optional(),
  })),
  external_dispatches: domainTable(dispatchRow),
  consolidation_runs: domainTable(consolidationRunSchema),
  recall_reads: domainTable(groupRecallReadsSchema),
  // One fresh native child, its originating tool call and its actual return to the parent.
  // No prompt, file contents or model output is retained in this table.
  workspace_children: domainTable(z.strictObject({ owner: botKeySchema, parentId: z.string(),
    parentCreatedAt: z.number(), childCreatedAt: z.number(), callId: z.string(),
    notice: z.strictObject({ id: z.string(), digest: z.string() }).optional() })),
  // Optional proof of the last native text request admitted during a private stop.
  // Loss of this table cannot grant access to an existing conversation.
  chat_checkpoints: domainTable(z.strictObject({ owner: botKeySchema, epoch: z.number().int().nonnegative(),
    createdAt: z.number().int().nonnegative(), nextSeq: z.number().int().nonnegative(),
    turn: z.number().int().nonnegative(), step: z.number().int().nonnegative() })),
} });
export type MemoryDomain = Domain<Omit<typeof memoryDomain, 'layout'>>;
