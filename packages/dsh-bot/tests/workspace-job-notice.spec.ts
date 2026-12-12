import type { Agent } from '@deepseek-ai/dsh-agent';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
import { describe, expect, it } from 'vitest';
import { isWorkspaceJobNotice } from '../src/host/common/workspace-job-notice.js';

function fixture(kind = 'bash', background = true) {
  const call = { turn: 1, step: 2, callId: 'call', name: kind, arguments: JSON.stringify({ command: 'echo ok', run_in_background: background }) };
  const job = { jobId: 'job-1', owner: 'main', kind, label: 'echo ok', startedAt: 10, toolCall: { callId: 'call', rootCallId: 'call' } };
  const status = '[status: completed, exit code: 0]';
  const notice = { id: 'notice', role: 'user', source: { kind: 'tool-jobs', form: 'notice', summary: `${kind} echo ok ${status}` },
    content: [{ type: 'text', text: `background job job-1 (${kind}: echo ok) finished ${status}. Output:\nok` }] } as unknown as UserMessage;
  const resultText = { type: 'text', text: 'started background job job-1' };
  const insertion = { type: 'agent/inbox/spliced', seq: 6, data: { target: 'next-step', start: 0, inserted: [notice] } };
  const events = [
    { type: 'assistant/message', seq: 1, surfaceOp: 'append', data: { turn: 1, step: 2,
      message: { content: [{ type: 'tool-call', id: call.callId, name: kind, arguments: call.arguments }] } } },
    { type: 'tool/call', seq: 2, data: call },
    { type: 'job/registered', seq: 3, data: job },
    { type: 'tool/result', seq: 4, surfaceOp: 'append', sourceEventSeqs: [2], data: { turn: 1, step: 2,
      message: { toolCallId: 'call', isError: false, content: [resultText] } } },
    { type: 'job/settled', seq: 5, data: { ...job, finishedAt: 12, status: 'completed', detail: 'exit code: 0', cause: 'producer' } },
    insertion,
  ];
  const agent = { session: { id: 'main', header: {}, snapshotEvents: () => events } } as unknown as Agent;
  return { agent, notice, events, resultText, insertion, job };
}

describe('receipts for native workspace job notifications', () => {
  it.each(['bash', 'pwsh'])('keeps the original output and authenticates the same %s message on retry', kind => {
    const { agent, events, notice, insertion } = fixture(kind);
    events.push({ ...insertion, seq: 10 });
    expect(isWorkspaceJobNotice(agent, structuredClone(notice))).toBe(true);
    expect(isWorkspaceJobNotice(agent, { ...notice, content: [{ type: 'text', text: 'changed' }] })).toBe(false);
    expect(isWorkspaceJobNotice(agent, { ...notice, id: 'different' } as UserMessage)).toBe(false);
  });

  it('checks inline text against retained job output without advancing the native cursor', () => {
    const { agent, notice } = fixture();
    const view = { id: 'job-1', owner: 'main', startedAt: 10, finishedAt: 12 };
    const chunks = [{ channel: 'stdout', text: 'partial' }, { channel: 'stdout', text: 'ok\n' }];
    Object.assign(agent, { ctx: { get: () => ({ list: () => [view], readAt: () => ({ chunks, lossy: false }) }) } });
    expect(isWorkspaceJobNotice(agent, notice)).toBe(true);
    chunks.splice(1, 1, { channel: 'stdout', text: 'different' });
    expect(isWorkspaceJobNotice(agent, notice)).toBe(false);
  });

  it('accepts an actual timeout promotion after partial output', () => {
    const { agent, notice, resultText } = fixture('bash', false);
    expect(isWorkspaceJobNotice(agent, notice)).toBe(false);
    resultText.text = 'early output\n[still running after 3ms; moved to background job job-1]';
    expect(isWorkspaceJobNotice(agent, notice)).toBe(true);
    resultText.text += '\nregular output';
    expect(isWorkspaceJobNotice(agent, notice)).toBe(false);
  });

  it('requires the original owner, root tool call, background result and first delivery at settlement', () => {
    const { agent, events, notice, insertion, resultText, job } = fixture();
    job.owner = 'other'; expect(isWorkspaceJobNotice(agent, notice)).toBe(false); job.owner = 'main';
    job.toolCall.rootCallId = 'outer'; expect(isWorkspaceJobNotice(agent, notice)).toBe(false); job.toolCall.rootCallId = 'call';
    resultText.text = 'foreground output'; expect(isWorkspaceJobNotice(agent, notice)).toBe(false);
    resultText.text = 'started background job job-1';
    events.push({ ...insertion, seq: 8 }); events.splice(events.indexOf(insertion), 1);
    expect(isWorkspaceJobNotice(agent, notice)).toBe(false);
  });
});
