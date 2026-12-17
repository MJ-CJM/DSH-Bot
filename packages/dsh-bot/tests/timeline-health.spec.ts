import { describe, expect, it } from 'vitest';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { StreamChunk } from '@deepseek-ai/dsh-llm';
import { observeReport, timelineIssue } from '../src/host/memory/timeline-health.js';

describe('native timeline diagnostics', () => {
  it('recognizes native save failures without reflecting arbitrary error text', () => {
    const data = { message: 'Timeline could not save the Session. Check storage and retry.' };
    const agent = {session:{snapshotEvents:() => [{seq:1,type:'plugin:timeline/failure',data}]}} as unknown as Agent;
    expect(timelineIssue(agent)).toBe('storage');
    data.message = 'private provider error';
    expect(timelineIssue(agent)).toBe('abnormal');
  });
  for (const mode of ['normal','missing','cancelled','timeout','native-timeout','limit','denied','abnormal']) {
    it('observes ' + mode + ' without replay, editing reports or exposing text', async () => {
      const events = [{seq:1,type:'plugin:timeline/report'}];
      const agent = {session:{seq:2,snapshotEvents:() => events}} as unknown as Agent;
      const controller = new AbortController();
      let calls = 0;
      async function* source(): AsyncIterable<StreamChunk> {
        calls++;
        if (mode === 'denied') throw new Error('denied');
        if (mode === 'cancelled') controller.abort();
        if (mode === 'timeout') controller.abort(new DOMException('late','TimeoutError'));
        if (mode === 'native-timeout') controller.abort(new Error('Timeline summary timed out'));
        if (mode === 'missing') return;
        yield { type:'finish',reason:{kind:mode === 'limit' ? 'max-tokens' : mode === 'abnormal' ? 'tool-calls' : 'stop'} };
      }
      try {
        for await (const chunk of observeReport(agent, controller.signal, source(), () => mode !== 'denied'))
          expect(chunk.type).toBe('finish');
      } catch (error) { expect(mode).toBe('denied'); expect(String(error)).toContain('denied'); }
      expect(calls).toBe(1);
      expect(events).toHaveLength(1);
      expect(timelineIssue(agent)).toBe(mode === 'normal' ? undefined : mode === 'native-timeout' ? 'timeout' : mode);
      events.push({seq:4,type:'plugin:timeline/report'});
      expect(timelineIssue(agent)).toBeUndefined();
    });
  }
});
