import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session';
import type { ForgetJob } from '../../shared/memory-forget.js';
import type { MemoryKernel } from './op-log.js';

type SavedSession = { header: SessionHeader; events: readonly SessionEvent[] };

function parseRecord(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* A non-native or incomplete tool record is not proof. */ }
}

/**
 * Verify the old save's origin without recreating a payload or asserting that
 * a particular history, queue or copy has been cleaned.
 */
export async function verifyLegacySaveSource(kernel: MemoryKernel, job: ForgetJob, presetPrefix: string,
  read: (id: string) => Promise<SavedSession | undefined>): Promise<boolean> {
  if (!job.targets.length) return false;
  const versions = [...kernel.domain.table('ops').entries()].flatMap(([, op]) => op.versions);
  for (const target of job.targets) {
    const matches = versions.filter(version => version.memoryId === target);
    const version = matches[0];
    if (matches.length !== 1 || !version || version.revision !== 1 || version.scope !== 'private' ||
      version.provenance.channel !== 'model' || version.sourceRefs.length !== 1) return false;
    const ref = version.sourceRefs[0];
    if (!ref?.sessionId || !job.sessionIds.includes(ref.sessionId)) return false;
    const saved = await read(ref.sessionId);
    if (!saved || saved.header.id !== ref.sessionId || saved.header.isSeeded ||
      saved.header.agentPreset !== `${presetPrefix}${version.ownerBotKey.botId}`) return false;
    const paired = saved.events.filter(event => {
      if (event.type !== 'tool/result' || event.data.error || event.data.message.isError ||
        event.data.message.content.length !== 1) return false;
      const block = event.data.message.content[0];
      const result = block?.type === 'text' ? parseRecord(block.text) : undefined;
      if (result?.id !== target || result.deduplicated !== false) return false;
      const calls = saved.events.filter(call => call.type === 'tool/call' && call.seq < event.seq &&
        call.data.turn === event.data.turn && call.data.step === event.data.step &&
        call.data.callId === event.data.message.toolCallId);
      const call = calls[0];
      if (calls.length !== 1 || call?.type !== 'tool/call' || call.data.name !== 'bot_memory_save') return false;
      const input = parseRecord(call.data.arguments);
      return typeof input?.content === 'string' && input.content.trim().length > 0;
    });
    if (paired.length !== 1) return false;
  }
  return true;
}
