import { expect, it } from 'vitest';
import { historyPage } from '../src/host/external-dispatch/history.js';
import type { DispatchPage, DispatchRow } from '../src/shared/external-dispatch.js';

function fixture(count: number): DispatchPage {
  const rows: DispatchRow[] = Array.from({ length:count }, (_,i) => ({
    state:'completed',sessionId:'main', bot:{botId:'one',botCreatedAt:1}, memoryEpoch:0, generation:'one',
    id:`row-${i}`,chatId:'chat',operationId:`op-${i}`, timelineCommandId:`turn-${i}`,
    createdAt:count-i, digest:'digest',directory:'/project', executor:'codex',
    output:'text'.repeat(256), sentText:'PRIVATE_INSTRUCTIONS', userText:'question',
  }));
  return { rows, kind:'dispatch',sessionId:'main',enabled:true,online:true,connections:[],previewChars:80 };
}
it.each([100, 1000])('bounds history transfer, pins visible turns and invalidates after redaction (%i rows)', count => {
  const page=fixture(count);
  const request = { op:'list' as const, visible:['command:turn-80'] };
  const first=historyPage(page, request);
  expect(first.rows).toHaveLength(33);
  expect(first.rows.at(-1)?.id).toBe('row-80');
  expect(JSON.stringify(first)).not.toContain('PRIVATE_INSTRUCTIONS');
  const same=historyPage(page, { ...request, known:first.revision });
  expect(same.unchanged).toBe(true);
  expect(same.rows).toHaveLength(0);
  expect(JSON.stringify(same).length).toBeLessThan(500);
  const more=historyPage(page,{ ...request, cursor:first.cursor });
  expect(more.rows).toHaveLength(65);
  const retired=historyPage({...page, rows:page.rows.map(row=>({...row,output:undefined}))}, {...request,known:first.revision});
  expect(retired.unchanged).not.toBe(true);
  expect(retired.rows.some(row=>row.output)).toBe(false);
  expect(historyPage(page,{op:'list'})).toBe(page);
});
it('keeps a live task, an old anchored receipt and a legacy question even outside the latest window', () => {
  const page=fixture(70);
  page.rows=page.rows.map((row,i)=> i===65 ? {...row,state:'running'} :
    i===66 ? {...row,chatId:undefined,messageId:'old-message'} :
    i===67 ? {...row,operationId:undefined,timelineCommandId:undefined} : row);
  const first=historyPage(page,{op:'list',visible:['message:old-message']});
  expect(first.rows.slice(-2).map(r=>r.id)).toEqual(['row-65','row-66']);
  expect(first.taskCount).toBe(1);
  expect(first.legacyCount).toBe(1);
  expect(historyPage(page,{op:'list',visible:['id:row-67']}).rows.at(-1)?.sentText).toBe('PRIVATE_INSTRUCTIONS');
});
it('keeps a late receipt outside the visible window on checks and idempotent replies', () => {
  const page = fixture(100);
  const check = historyPage(page, { op: 'list', visible: ['operation:op-98'] });
  const send = historyPage(page, { op: 'sendChat', sessionId: 'main', chatId: 'chat',
    operationId: 'op-98', text: 'question', visible: [] });
  for (const result of [check, send]) {
    expect(result.rows).toHaveLength(33);
    expect(result.rows.at(-1)?.id).toBe('row-98');
    expect(JSON.stringify(result)).not.toContain('PRIVATE_INSTRUCTIONS');
  }
  const all = historyPage(page, { op: 'list', visible: ['all'] });
  expect(all.rows).toHaveLength(100);
  expect(historyPage(page, { op: 'list', visible: ['all'], known: all.revision }).rows).toHaveLength(0);
});
