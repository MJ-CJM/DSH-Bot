import { describe, expect, it, vi } from 'vitest';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { DshBotRegistry } from '../src/host/registry.js';
import { nativeRounds } from '../src/host/external-dispatch/context.js';
import { workReceipts } from '../src/host/work-evidence.js';

describe('conversation continuity evidence boundaries', () => {
  it('uses only completed, visible human question and final answer pairs', () => {
    const turns = ['visible', 'hidden', 'cancelled', 'interrupted', 'tool', 'attachment', 'automation'];
    const nodes: number[] = [];
    const events = turns.flatMap((kind, turn) => {
      const seq = turn * 4;
      nodes.push(seq+1);
      if (kind !== 'hidden') nodes.push(seq+2);
      return [
        { type:'turn/start', seq, data:{turn} },
        { type:'user/message', seq:seq+1, surfaceOp:'append', data:{
          source:{kind:kind === 'automation' ? 'internal' : 'user'},
          content:[{type:'text',text:kind}, ...(kind === 'attachment' ? [{type:'image'}] : [])],
        } },
        { type:'assistant/message', seq:seq+2, surfaceOp:'append', data:{turn, interrupted:kind === 'interrupted',
          message:{content:[{type:'reasoning', text:'hidden'}, {type:'text',text:'answer'},
            ...(kind === 'tool' ? [{type:'tool-call'}] : [])]} } },
        { type:'turn/end', seq:seq+3, data:{turn,reason:{kind:kind === 'cancelled' ? 'cancelled' : 'completed'}} },
      ];
    });
    expect(nativeRounds({surface:{nodes},snapshotEvents:()=>events} as unknown as Agent['session']))
      .toEqual([{seq:3,question:'visible',answer:'answer'}]);
  });

  it('reports only terminal status and time for authorized same-session one-shot work', () => {
    const bot = {botId:'reader',botCreatedAt:1};
    const allowed = {bot, memoryEpoch:1, executor:'codex', sessionId:'main', state:'completed',
      createdAt:Date.parse('2026-12-12T12:00Z'),output:'PRIVATE',directory:'PRIVATE',userText:'PRIVATE'};
    const rows = [{}, {group:{}}, {chatId:'CODING'}, {bot:{...bot,botCreatedAt:2}}, {sessionId:'other'},
      {memoryEpoch:2}, {executor:'other'}, {state:'running'}].map((item, i) => [String(i),{...allowed,...item,id:String(i)}]);
    const kernel = { epoch:1, blocked:false, assertReadable:vi.fn(), domain:{table:()=>({entries:()=>rows})} };
    const registry = { memoryKernel:kernel, botSnapshot:()=>({allowedExecutors:['codex']}),
      config:{externalDispatch:{enabled:true}} } as unknown as DshBotRegistry;
    const result = workReceipts(registry,bot,'main');
    expect(result).not.toContain('PRIVATE');
    expect(result.match(/completed/g)).toHaveLength(1);
    expect(result).toContain('2026-12-12');
    kernel.blocked = true;
    expect(workReceipts(registry,bot,'main')).toBe('');
  });
});
