import { z } from 'zod';
import { hasCredential } from './secrets.js';
import { botKeySchema } from './identity.js';

export const uid = z.string().regex(/^[a-f0-9]{32}$/);
export const checksum = z.string().regex(/^[a-f0-9]{64}$/);
export const fileName = z.string().regex(/^[a-zA-Z0-9_\p{L}][a-zA-Z0-9._ \p{L}-]{0,119}$/u);
export const endpoint = z
  .string()
  .max(500)
  .refine((value) => {
    try {
      const u = new URL(value);
      return (
        !hasCredential(value) &&
        !u.username &&
        !u.password &&
        !u.search &&
        !u.hash &&
        u.href === value &&
        (u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(u.hostname)))
      );
    } catch {
      return false;
    }
  });
export const computerSettings = z.strictObject({
  model: z
    .string()
    .trim()
    .max(150)
    .refine((v) => !hasCredential(v)),
  endpoint,
  useDesktop: z.boolean().optional(),
  provider: z.string().min(1).max(256).optional(),
  install: z.boolean(),
  steps: z.int().min(1).max(20),
  minutes: z.int().min(1).max(120),
  memoryMiB: z.int().min(256).max(8192),
  downloadMiB: z.int().min(1).max(512),
  toolsMiB: z.int().min(32).max(8192),
});
export const computerDefaults = {
  model: '',
  endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
  install: true,
  steps: 6,
  minutes: 15,
  memoryMiB: 768,
  downloadMiB: 96,
  toolsMiB: 1024,
};
export type ComputerSettings = z.infer<typeof computerSettings>;
export const packageRequest = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('python'),
    name: z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,80}$/i),
    version: z
      .string()
      .regex(/^[0-9][a-z0-9.+-]{0,40}$/i)
      .optional(),
  }),
  z.strictObject({
    kind: z.literal('npm'),
    name: z.string().regex(/^(?:@[a-z0-9][a-z0-9_.-]{0,60}\/)?[a-z0-9][a-z0-9_.-]{0,80}$/),
    version: z
      .string()
      .regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:-[\w.-]{1,30})?$/)
      .optional(),
  }),
  z.strictObject({ kind: z.literal('cli'), name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,50}$/) }),
]);
export type PackageRequest = z.infer<typeof packageRequest>;
export const dependencySet = z.array(packageRequest).max(12);
export const taskFiles = z
  .array(z.strictObject({ name: fileName, text: z.string().max(65536) }))
  .max(8)
  .refine(
    (files) =>
      new Set(files.map((f) => f.name)).size === files.length &&
      files.reduce((n, f) => n + f.text.length, 0) <= 131072
  );
export const computerRequest = z
  .strictObject({
    id: uid,
    prompt: z.string().trim().min(1).max(16000),
    files: taskFiles,
    expected: z.string().max(4096).optional(),
    reuse: uid.optional(),
  })
  .refine((input) => !hasCredential(JSON.stringify(input)));
export type ComputerRequest = z.infer<typeof computerRequest>;
export const taskState = z.enum([
  'queued',
  'planning',
  'installing',
  'running',
  'stopping',
  'stopped',
  'completed',
  'failed',
  'uncertain',
]);
export const activeStates = new Set<z.infer<typeof taskState>>([
  'queued',
  'planning',
  'installing',
  'running',
  'stopping',
]);
export const attempt = z.strictObject({
  time: z.int(),
  container: checksum,
  code: z.int(),
  stdout: z.string().max(8192),
  stderr: z.string().max(4096),
  passed: z.boolean(),
  scriptHash: checksum,
  tools: uid.optional(),
  artifacts: z
    .array(
      z.strictObject({
        name: fileName,
        bytes: z.int().nonnegative(),
        hash: checksum,
      })
    )
    .max(10),
});
export const receipt = z.strictObject({
  id: uid,
  // 'feishu' is the legacy wire value returned by pre-upgrade managers.
  source: z.enum(['owner', 'channel', 'feishu']),
  prompt: z.string().max(16000),
  inputHash: checksum,
  state: taskState,
  created: z.int(),
  updated: z.int(),
  expires: z.int(),
  calls: z.int().nonnegative(),
  result: z.string().max(16000),
  issue: z.string().max(120).optional(),
  attempts: z.array(attempt).max(20),
  image: z.string(),
  platform: z.string(),
  installing: dependencySet.optional(),
});
export type Receipt = z.infer<typeof receipt>;
export const toolSet = z.strictObject({
  id: uid,
  packages: dependencySet,
  versions: z.string().max(6000),
  bytes: z.int().nonnegative(),
  installed: z.int(),
  lock: checksum,
  runtime: checksum.optional(),
  source: checksum.optional(),
  downloadBytes: z.int().nonnegative().optional(),
  reason: z.string().max(1000),
  image: z.string(),
});
export type ToolSet = z.infer<typeof toolSet>;
export const baseToolList = z
  .array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9+._-]{0,47}$/))
  .min(1)
  .max(128)
  .refine((names) => new Set(names).size === names.length);
export const computerView = z.strictObject({
  revision: z.int(),
  computerId: uid.optional(),
  state: z.enum(['absent', 'preparing', 'online', 'paused', 'offline', 'unlinked', 'error']),
  settings: computerSettings.optional(),
  issue: z.string().max(120).optional(),
  engine: z.string().optional(),
  platform: z.string().optional(),
  image: z.string().optional(),
  baseTools: baseToolList.optional(),
  tools: z.array(toolSet),
  jobs: z.array(receipt),
  evidence: z
    .strictObject({
      id: uid,
      files: taskFiles,
      expected: z.string().max(4096).optional(),
      scripts: z.array(z.string().max(48000)).max(20),
    })
    .optional(),
  file: z.strictObject({ name: fileName, base64: z.string().max(1450000), hash: checksum }).optional(),
});
export const computerAction = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('status') }),
  z.strictObject({ kind: z.literal('check') }),
  z.strictObject({ kind: z.literal('create'), settings: computerSettings }),
  z.strictObject({ kind: z.literal('configure'), settings: computerSettings }),
  z.strictObject({
    kind: z.literal('control'),
    op: z.enum(['pause', 'resume', 'rebuild', 'shutdown', 'unlink', 'relink']),
  }),
  z.strictObject({ kind: z.literal('submit'), job: computerRequest }),
  z.strictObject({ kind: z.literal('stop'), id: uid }),
  z.strictObject({ kind: z.literal('evidence'), id: uid }),
  z.strictObject({ kind: z.literal('file'), id: uid, attempt: z.int().min(1).max(20), name: fileName }),
]);
export const computerInput = z.strictObject({
  bot: botKeySchema,
  revision: z.int().nonnegative(),
  action: computerAction,
});
export type ComputerInput = z.infer<typeof computerInput>;

// Only the manager and the desktop need live progress. Keep this extension
// out of the image bundles so an interface update does not invalidate tools.
function withToolProgress() {
  return computerView.extend({
    toolProgress: z.strictObject({ jobId: uid, kind: z.enum(['install', 'verify']) }).optional(),
  });
}
export const liveComputerView = /* @__PURE__ */ withToolProgress();
export type ComputerView = z.infer<typeof liveComputerView>;
export type ToolProgress = NonNullable<ComputerView['toolProgress']>;
