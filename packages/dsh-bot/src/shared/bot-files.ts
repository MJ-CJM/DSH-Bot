import { z } from 'zod';
import { memoryFields, utf8Bytes } from './schema.js';

export const topicMarker = '<!-- dsh:topics -->';
export const endMarker = '<!-- /dsh:topics -->';
export const generatedIndexSection = /^<!-- dsh:topics -->\r?\n[\s\S]*?^<!-- \/dsh:topics -->(?:\r?\n|$)/mu;
export function indexNotes(content: string): string {
  return content.replace(generatedIndexSection, '');
}

// The bilingual text is part of the on-disk format. Add a version when changing it.
const referenceExplanation = '这篇笔记已纳入本 Bot 的记忆。在 DSH 打开此主题可查看当前内容。\nThis note is saved in this Bot’s memory. Open the topic in DSH to read it.';
export function formatMemoryReference(id: string): string {
  return `dsh-memory:${id}\n\n${referenceExplanation}\n`;
}
export function parseMemoryReference(content: string | undefined): string | undefined {
  if (!content?.startsWith('dsh-memory:')) return undefined;
  const text = content.replaceAll('\r\n', '\n').replace(/\n$/u, '');
  const [header] = text.split('\n', 1);
  if (!header) return undefined;
  const id = header.slice('dsh-memory:'.length);
  if (!z.uuid().safeParse(id).success) return undefined;
  return text === header || text === `${header}\n\n${referenceExplanation}` ? id : undefined;
}
export const rootFiles = ['AGENTS.md', 'bot.json', 'CLAUDE.md', 'MEMORY.md', 'SOUL.md'] as const;
export const topicFolders = { legacy: 'memory', notes: 'memory/notes', archive: 'memory/archive' } as const;
export const topicName = z.string().refine(name => {
  if (!/\.md$/iu.test(name) || utf8Bytes(name) > 255) return false;
  const stem = name.slice(0, -3);
  return !!stem && [...stem].length <= 76 && stem === stem.trim() && !stem.startsWith('.') && !stem.endsWith('.') &&
    !/[<>:"/\\|?*\p{Cc}\p{Cf}]/u.test(stem) &&
    !/^(?:con|conin\$|conout\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(stem);
});
const topicIn = (folders: readonly string[]) => z.string().refine(path => {
  const separator = path.lastIndexOf('/');
  return folders.includes(path.slice(0, separator)) && topicName.safeParse(path.slice(separator + 1)).success;
});
export const topicPath = topicIn([topicFolders.notes, topicFolders.archive]);
export const legacyTopicPath = topicIn([topicFolders.legacy]);
// The old grammar allowed e.g. CON.md. An interrupted journal must still be resolvable.
const previousTopicPath = z.string().max(160).regex(/^memory\/(?:(?:notes|archive)\/)?[\p{L}\p{N}][\p{L}\p{M}\p{N} _-]{0,75}\.md$/u);
export const recoveryTopicPath = z.union([topicIn(Object.values(topicFolders)), previousTopicPath]);
const unavailableFile = z.object({
  folder: z.enum(['', topicFolders.legacy, topicFolders.notes, topicFolders.archive]),
  name: z.string(),
  reason: z.enum(['location', 'directory', 'link', 'format', 'name', 'size', 'encoding', 'unreadable']),
});
export type UnavailableFile = z.infer<typeof unavailableFile>;
const path = z.union([z.enum(rootFiles), topicPath]);
const version = z.object({ hash: z.string(), revision: z.number().int() });
export const fileOperation = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list') }),
  z.strictObject({ op: z.literal('search'), query: z.string().trim().min(1).max(128) }),
  z.strictObject({ op: z.literal('read'), path }),
  z.strictObject({ op: z.literal('write'), path, content: z.string().max(65536), section: z.literal('workInstructions').optional(),
    seenProposal: z.number().int().optional(), ...version.shape })
    .refine(op => (op.path === 'AGENTS.md') === (op.section === 'workInstructions'), 'Use a section write for AGENTS.md'),
  z.strictObject({ op: z.literal('restore'), path, ...version.shape }),
  z.strictObject({ op: z.literal('create'), path: topicPath }),
  z.strictObject({ op: z.literal('move'), path: topicPath, to: topicPath, ...version.shape }),
  z.strictObject({ op: z.literal('delete'), path: topicPath, ...version.shape }),
  z.strictObject({ op: z.literal('promote'), path: topicPath, ...version.shape }),
  z.strictObject({ op: z.literal('revise'), id: z.uuid(), content: memoryFields.shape.content, expectedRevision: z.number().int() }),
  z.strictObject({ op: z.literal('remember'), content: memoryFields.shape.content, expectedRevision: z.number().int() }),
  z.strictObject({ op: z.literal('reveal'), folder: z.enum([topicFolders.legacy, topicFolders.notes, topicFolders.archive]).optional() }),
]);
export const filePage = z.object({
  kind: z.literal('files'), root: z.string(), paths: z.array(path),
  unavailable: z.array(unavailableFile).optional(),
  migration: z.object({
    status: z.enum(['done', 'blocked']), reason: z.enum(['notesOccupied', 'pendingPromotion', 'moveConflict']).optional(),
    moved: z.array(z.object({ from: z.string(), to: z.string() })),
  }).optional(),
  file: z.object({ path, content: z.string(), hash: z.string(), revision: z.number(),
    generated: z.boolean(), canonical: z.string().optional(),
    workInstructions: z.string().optional(), instructionsOverview: z.string().optional() }).optional(),
  facts: z.array(z.object({ id: z.string(), version: z.string(), content: z.string() })).optional(),
  memoryRevision: z.number().optional(),
});
export type FileOperation = z.infer<typeof fileOperation>;
export type FilePage = z.infer<typeof filePage>;
