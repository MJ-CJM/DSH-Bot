import { z } from 'zod';
import {
  computerRequest,
  computerSettings,
  endpoint,
  dependencySet,
  fileName,
  taskFiles,
  uid,
  checksum,
  receipt,
  toolSet,
} from '../../shared/computer.js';
import { hasCredential } from '../../shared/secrets.js';
import { botKeySchema } from '../../shared/identity.js';
import { createHash, randomBytes } from 'node:crypto';

export const hash = (v: string | Buffer) => createHash('sha256').update(v).digest('hex');
export const id = () => randomBytes(16).toString('hex');
export const protocol = 1;
export const maxFrame = 8 * 1024 * 1024;
export const instruction = z.strictObject({
  title: z
    .string()
    .max(128)
    .refine((v) => !hasCredential(v)),
  role: z
    .string()
    .max(8192)
    .refine((v) => !hasCredential(v)),
  job: computerRequest,
  scope: checksum.optional(),
  install: z.boolean(),
  expires: z.int(),
});
export type Instruction = z.infer<typeof instruction>;
export const managerCommand = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('status'), brief: z.literal(true).optional() }),
  z.strictObject({ kind: z.literal('configure'), settings: computerSettings }),
  z.strictObject({ kind: z.literal('submit'), input: instruction }),
  z.strictObject({
    kind: z.literal('control'),
    op: z.enum(['shutdown', 'pause', 'resume', 'rebuild', 'unlink']),
  }),
  z.strictObject({ kind: z.literal('stop'), id: uid, scope: checksum.optional() }),
  z.strictObject({ kind: z.literal('lookup'), id: uid, scope: checksum }),
  z.strictObject({ kind: z.literal('evidence'), id: uid }),
  z.strictObject({ kind: z.literal('renew'), id: uid, scope: checksum }),
  z.strictObject({ kind: z.literal('file'), id: uid, attempt: z.int().min(1).max(20), name: fileName }),
]);
export type Command = z.infer<typeof managerCommand>;
export const managerInit = z.strictObject({
  protocol: z.literal(protocol),
  bot: botKeySchema,
  instance: uid,
  token: checksum,
  settings: computerSettings,
  docker: z.string().min(1),
  engine: z.string().optional(),
  image: z.string().optional(),
  cli: z.array(
    z.strictObject({
      name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,50}$/),
      url: endpoint.refine((value) => value.startsWith('https://')),
      sha256: checksum,
    })
  ),
  pythonIndex: z
    .string()
    .url()
    .regex(/^https:\/\/[a-z0-9.-]+(?::\d+)?\/?$/i),
  npmIndex: z
    .string()
    .url()
    .regex(/^https:\/\/[a-z0-9.-]+(?::\d+)?\/?$/i),
  startDelayMs: z.int().min(0).max(15000).default(1000),
  leaseMs: z.int().min(10000).max(300000),
});
export type ManagerInit = z.infer<typeof managerInit>;
export const plan = z.strictObject({
  language: z.enum(['python', 'node', 'sh']),
  script: z.string().trim().min(1).max(48000),
  packages: dependencySet,
  reason: z.string().max(1000),
  outputs: z.array(fileName).max(8),
});
export type Plan = z.infer<typeof plan>;
export const material = z.strictObject({ plan, files: taskFiles });
export const fileData = z.strictObject({ name: fileName, base64: z.string().max(1450000), hash: checksum });
export type Artifact = z.infer<typeof fileData>;
export const runResult = z.strictObject({
  code: z.int(),
  stdout: z.string().max(8192),
  stderr: z.string().max(4096),
  artifacts: z.array(fileData).max(8),
});
export type RunResult = z.infer<typeof runResult>;
export const savedJob = z.strictObject({
  input: instruction,
  receipt,
  plans: z.array(plan).max(20),
  lease: z.int().optional(),
});
export type Job = z.infer<typeof savedJob>;
export const inventory = z.strictObject({
  ids: z.array(uid).max(10000),
  tools: z.array(toolSet).max(100),
  paused: z.boolean(),
  owner: checksum,
});
export type Inventory = z.infer<typeof inventory>;
export const cleanIssue = (error: unknown) =>
  error instanceof Error && /^computer-[a-z-]{1,80}$/.test(error.message)
    ? error.message
    : 'computer-unavailable';
export function ensure(condition: unknown, issue: string): asserts condition {
  if (!condition) throw new Error(`computer-${issue}`);
}
