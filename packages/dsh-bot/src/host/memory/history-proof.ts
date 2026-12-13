import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session';
import type { ForgetPreview } from '../../shared/memory-forget.js';
import type { MemoryKernel } from './op-log.js';

/** Capture source dependencies before payload erasure; persist only session identities, never content hashes. */
export function contaminatedHeads(kernel: MemoryKernel, preview: ForgetPreview,
  heads: ReadonlyArray<{ header: SessionHeader; head?: SessionEvent }>, presetPrefix = 'bot-'): string[] {
  const versions = [...kernel.domain.table('ops').entries()].flatMap(([, op]) => op.versions)
    .filter(v => preview.targets.includes(v.memoryId));
  const ids = new Set(versions.map(v => v.versionId));
  const contents = versions.flatMap(v => {
    const payload = kernel.domain.table('payloads').get(v.contentRef);
    return payload ? [payload.content] : [];
  });
  return heads.filter(({ header, head }) => {
    if (head?.type !== 'system/message') return false;
    const text = head.data.message.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
    const read = [...kernel.domain.table('receipts').entries()].some(([, r]) =>
      r.sessionId === header.id && r.versionIds.some(id => ids.has(id)));
    const owner = versions.some(v => v.scope === 'private' &&
      header.agentPreset === `${presetPrefix}${v.ownerBotKey.botId}`);
    const truncated = text.split('\n').flatMap(line => {
      const match = line.match(/^\s*- (?:\[pinned\] )?\[[^\]]+\] \[truncated\] (".*")$/);
      if (!match?.[1]) return [];
      try { const value: unknown = JSON.parse(match[1]); return typeof value === 'string' ? [value] : []; }
      catch { return []; }
    });
    return contents.some(content => text.includes(content) || text.includes(JSON.stringify(content))) ||
      ((read || owner) && truncated.some(value => value.endsWith('…') &&
        contents.some(content => content.startsWith(value.slice(0, -1)))));
  }).map(({ header }) => header.id);
}
