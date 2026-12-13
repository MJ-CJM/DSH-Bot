import type { Agent } from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-jobs';
import { boundContextSummary, type UserMessage } from '@deepseek-ai/dsh-llm';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { isDeepStrictEqual } from 'node:util';
import type { HistorySubject } from '../memory/history-subject.js';

// The job controller contributes this source at runtime; the pinned base union omits it.
export function hasJobSource(message: UserMessage): boolean {
  const kind: string = message.source.kind;
  return kind === 'tool-jobs';
}

function backgroundResult(args: string, text: string, jobId: string): boolean {
  let parameters: unknown;
  try { parameters = JSON.parse(args); } catch { return false; }
  if (!parameters || typeof parameters !== 'object') return false;
  if ('run_in_background' in parameters && parameters.run_in_background === true)
    return text === `started background job ${jobId}`;
  // rc.2 includes follow-up instructions after the marker; rc.5 ends at it.
  const footer = '\nThe command keeps running in the background. You will be notified when it finishes; read newer output with job_output, stop it with job_kill.';
  const normalized = text.endsWith(footer) ? text.slice(0, -footer.length) : text;
  const marker = normalized.slice(normalized.lastIndexOf('\n') + 1);
  const match = /^\[still running after \d+ms; moved to background job ([^\]\s]+)\]$/.exec(marker);
  return match?.[1] === jobId;
}

function renderedNotice(agent: HistorySubject, message: UserMessage, job: SessionEvent<'job/settled'>['data']) {
  const status = job.detail === undefined ? `[status: ${job.status}]` : `[status: ${job.status}, ${job.detail}]`;
  const summary = boundContextSummary(`${job.kind} ${job.label} ${status}`);
  if (!isDeepStrictEqual(message.source, { kind: 'tool-jobs', form: 'notice', summary })) return false;
  const label = job.label.trimStart().split('\n');
  const title = boundContextSummary(label.length > 1 ? label[0] + '…' : label[0] ?? '');
  const head = `background job ${job.jobId} (${job.kind}: ${title}) finished ${status}.`;
  const [block] = message.content;
  if (message.content.length !== 1 || block?.type !== 'text') return false;
  if (block.text === head + ' Read its output with job_output.' || block.text === head + ' No new output.') return true;
  const prefix = head + ' Output:\n';
  if (!block.text.startsWith(prefix)) return false;

  return matchesRetainedOutput(agent, job, block.text.slice(prefix.length));
}

function matchesRetainedOutput(agent: HistorySubject, job: SessionEvent<'job/settled'>['data'], expected: string): boolean {
  // A running Host can independently verify inline shell text without consuming a
  // job's cursor. After restart its in-memory ring is gone; use the original,
  // immutable delivery paired with the native events below.
  const jobs = agent.ctx?.get('jobs');
  const live = jobs?.list(agent.session.id).find(j => j.id === job.jobId);
  if (!jobs || !live) return true;
  if (live.owner !== job.owner || live.startedAt !== job.startedAt || live.finishedAt !== job.finishedAt) return false;
  const output = jobs.readAt(job.jobId, 0, agent.session.id);
  if (output.lossy || output.chunks.some(c => c.gapBefore)) return true;
  const chunks = output.chunks.filter(c => c.channel !== 'log');
  const stdout = chunks.filter(c => c.channel !== 'stderr').map(c => c.text).join('');
  const stderr = chunks.filter(c => c.channel === 'stderr').map(c => c.text).join('');
  // A timeout promotion or an earlier job_output may already have consumed a
  // prefix. The delivery is a suffix of each retained channel from one cursor.
  let outStart = 0, errStart = 0;
  for (const chunk of chunks) {
    const out = stdout.slice(outStart), err = stderr.slice(errStart);
    const separator = out && !out.endsWith('\n') ? '\n' : '';
    const length = out.length + err.length + (err ? separator.length + '[stderr]\n'.length : 0);
    if (length === expected.length || length === expected.length + 1) {
      const rendered = out + (err ? separator + '[stderr]\n' + err : '');
      if (rendered.replace(/\n$/, '') === expected) return true;
    }
    if (chunk.channel === 'stderr') errStart += chunk.text.length;
    else outStart += chunk.text.length;
  }
  return false;
}

export function isWorkspaceJobNotice(agent: HistorySubject, message: UserMessage): boolean {
  return !agent.session.header.parentSession && authenticJobNotice(agent, message);
}

/** Only for callers that have already verified the live, same-Bot workspace child.
 * A parent's shell job cannot supply input to the child. */
export function isWorkspaceChildJobNotice(agent: Agent, message: UserMessage): boolean {
  const { parentSession, origin } = agent.session.header;
  return !!parentSession && origin === 'subagent' && authenticJobNotice(agent, message);
}

/** Authenticate the original native delivery. Its source has no job ID. A queue retry
 * must match that first insertion in full, including the ID and any inline output. */
function authenticJobNotice(agent: HistorySubject, message: UserMessage): boolean {
  if (!hasJobSource(message) || message.role !== 'user') return false;
  const events = agent.session.snapshotEvents();
  const at = events.findIndex(e => e.type === 'agent/inbox/spliced' && e.data.inserted.some(m => m.id === message.id));
  const insertion = events[at], settled = events[at - 1];
  if (insertion?.type !== 'agent/inbox/spliced' || insertion.data.removedCount || !isDeepStrictEqual(insertion.data.inserted, [message]) ||
      settled?.type !== 'job/settled' || settled.seq + 1 !== insertion.seq) return false;
  const job = settled.data, callId = job.toolCall?.callId;
  if (!callId || job.toolCall?.rootCallId !== callId || job.owner !== agent.session.id ||
      (job.kind !== 'bash' && job.kind !== 'pwsh') || job.cause === 'teardown' || !renderedNotice(agent, message, job)) return false;
  const call = events.find(e => e.type === 'tool/call' && e.data.callId === callId);
  const registration = events.find(e => e.type === 'job/registered' && e.data.jobId === job.jobId);
  if (call?.type !== 'tool/call' || call.data.name !== job.kind || registration?.type !== 'job/registered' ||
      !(call.seq < registration.seq && registration.seq < settled.seq)) return false;
  const r = registration.data;
  if (r.owner !== job.owner || r.kind !== job.kind || r.label !== job.label || r.startedAt !== job.startedAt ||
      !isDeepStrictEqual(r.toolCall, job.toolCall)) return false;
  const result = events.find(e => e.type === 'tool/result' && e.data.message.toolCallId === callId);
  if (result?.type !== 'tool/result' || result.seq <= registration.seq || result.data.message.isError ||
      result.sourceEventSeqs?.length !== 1 || result.sourceEventSeqs[0] !== call.seq ||
      result.data.turn !== call.data.turn || result.data.step !== call.data.step || result.surfaceOp !== 'append') return false;
  const [block] = result.data.message.content;
  if (result.data.message.content.length !== 1 || block?.type !== 'text') return false;
  // A foreground shell job is registered and settled too. Only a background or
  // timeout-promoted return value creates an asynchronous delivery for this call.
  if (!backgroundResult(call.data.arguments, block.text, job.jobId)) return false;
  return events.some(e => e.type === 'assistant/message' && e.seq < call.seq && e.surfaceOp === 'append' &&
    e.data.turn === call.data.turn && e.data.step === call.data.step && e.data.message.content.some(b =>
      b.type === 'tool-call' && b.id === callId && b.name === job.kind && b.arguments === call.data.arguments));
}
