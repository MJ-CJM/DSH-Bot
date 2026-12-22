import { z } from 'zod';
import { catalogIds, matchesCatalog } from './acp-catalog.js';

export const acpPath = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^\/[^\p{Cc}"\\]+$/u);
const name = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[\p{L}\p{N} ._·()-]+$/u);
const argument = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[\w.-]+$/)
  .refine(
    (value) =>
      !/^(?:-[ec].*|sk-.*|--eval|--exec|--require|--import|--loader|--run|--.*(?:token|password|key|secret).*)$/i.test(
        value,
      ),
  );
export const acpId = z
  .string()
  .regex(/^acp:[0-9a-f-]{36}$/)
  .refine((value) => z.uuid().safeParse(value.slice(4)).success);
const spec = z.strictObject({
  name,
  path: acpPath,
  args: z.array(argument).max(12),
  template: z.enum(['custom', ...catalogIds] as const),
});
export type AcpSpec = z.infer<typeof spec>;
// Launch recipes use the existing generic adapter. Do not add product IDs to persistent storage.
export const acpRecord = spec.extend({
  template: z.enum(['custom', 'qwen']),
  id: acpId,
  revision: z.uuid(),
  fingerprint: z.string(),
  version: z.string(),
  state: z.enum(['pending', 'ready', 'disabled', 'auth']),
  model: z.string().optional(),
});
export type AcpRecord = z.infer<typeof acpRecord>;
const liveModel = z.object({ id: z.string().min(1).max(128), option: z.string().min(1).max(200) });
const liveInfo = z.object({
  provider: z.string(),
  endpoint: z.string(),
  variable: z.string(),
  models: z.array(liveModel).max(64),
});
export const acpOperation = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list') }),
  z.strictObject({ op: z.literal('configure'), expectedEnabled: z.boolean(), enabled: z.boolean() }),
  z.strictObject({ op: z.literal('checkLogin'), engine: z.enum(['codex','opencode','claude-code','antigravity']) }),
  z.strictObject({ op: z.literal('refresh') }),
  z.strictObject({ op: z.literal('catalog') }),
  z.strictObject({
    op: z.literal('probe'),
    spec: spec.refine(matchesCatalog),
    consent: z.literal(true),
    replace: z.strictObject({ id: acpId, revision: z.uuid() }).optional(),
  }),
  z.strictObject({ op: z.literal('inspectProfile'), id: acpId, revision: z.uuid() }),
  z.strictObject({
    op: z.literal('connectProfile'),
    id: acpId,
    revision: z.uuid(),
    ticket: z.uuid(),
    consent: z.literal(true),
  }),
  z.strictObject({ op: z.literal('testProfile'), id: acpId, revision: z.uuid(), consent: z.literal(true) }),
  z.strictObject({ op: z.literal('trial'), id: acpId, revision: z.uuid(), consent: z.literal(true) }),
  z.strictObject({ op: z.literal('disable'), id: acpId, revision: z.uuid() }),
  z.strictObject({ op: z.literal('remove'), id: acpId, revision: z.uuid() }),
]);
export type AcpOperation = z.infer<typeof acpOperation>;
export const acpChoice = z.object({
  product: z.enum([...catalogIds] as [(typeof catalogIds)[number], ...(typeof catalogIds)[number][]]).optional(),
  live: liveInfo.optional(),
  profileOnly: z.literal(true).optional(),
  id: acpId,
  name,
  option: z.string(),
  model: z.string().optional(),
  state: z.enum(['ready', 'disabled', 'pending', 'auth', 'changed']),
});
export const probeIssue = z.enum(['handshake', 'models', 'recovery']);
export const engineDirectory = z.object({
  kind: z.literal('engines'),
  available: z.boolean(),
  environment: z.object({
    enabled: z.boolean(), editable: z.boolean(), platform: z.string(), arch: z.string(),
    versions: z.object({ codex: z.array(z.string()), claude: z.array(z.string()), opencode: z.array(z.string()), antigravity: z.array(z.string()).optional() }),
    host: z.string().optional(), supported: z.boolean(), compatible: z.boolean(), subprocess: z.boolean(),
  }).optional(),
  review: liveInfo.extend({ ticket: z.uuid(), id: acpId, revision: z.uuid() }).optional(),
  detected: z.partialRecord(z.enum(catalogIds), acpPath.nullable()).optional(),
  problem: z
    .enum([
      'editor', 'save', 'apply', 'busy',
      'missing',
      'config',
      'variable',
      'ambiguous',
      'endpoint',
      'denied',
      'quota',
      'network',
      'model',
      'capability',
      'unverified',
      'launch',
      'program',
      'protocol',
      'auth',
      'trial',
      'changed',
      'unsupported',
      'duplicate',
      'recovery',
    ])
    .optional(),
  connections: z.array(
    acpChoice.extend({
      revision: z.uuid(),
      template: acpRecord.shape.template,
      path: acpPath,
      args: spec.shape.args,
      version: z.string(),
      users: z.array(z.string()),
    }),
  ),
  builtins: z.array(
    z.object({
      engine: z.enum(['codex', 'opencode', 'claude-code', 'antigravity']),
      status: z.enum(['ready', 'missing', 'identity', 'unsupported', 'unverified', 'ambiguous']),
      login: z.enum(['api','profile','unknown','signedOut','subscription','signedIn']).optional(),
      checkedAt: z.number().int().nonnegative().optional(),
      probeIssue: probeIssue.optional(),
      version: z.string().optional(),
      model: z.string().optional(),
      users: z.array(z.string()),
    }),
  ),
});
export type EngineDirectory = z.infer<typeof engineDirectory>;
