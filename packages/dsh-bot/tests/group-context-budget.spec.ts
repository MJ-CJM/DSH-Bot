import { expect, it } from 'vitest';
import { groupContext } from '../src/host/groups/routing.js';
import type { GroupMessage } from '../src/shared/groups.js';

const row = (seq: number): GroupMessage => ({
  id: `m-${seq}`, seq, at: seq, turnId: `t-${seq}`, authorKind: 'user',
  text: `第 ${seq} 项 “𠮷” 🎈 e\u0301 \n \t "quoted" \\`,
  ...(seq % 4 === 0 ? { hasNonText: true, attachments: [
    { type: 'file' as const, attachment: { attachmentId: `file-${seq}`, name: '附件.pdf', bytes: 27 } },
  ] } : {}),
});
const question = { ...row(10001), text: 'Summarize this discussion.' };

it('gives a concrete size for finite examples without overriding requested test coverage', () => {
  const render = (text:string) => groupContext('Group', 'Tester', [], { ...question,text }, [], [], 32768,
    undefined,false,undefined,undefined,'acceptance',undefined,undefined,false,undefined,
    {author:true,startedEmpty:true,file:'app.test.cjs',command:'node --test app.test.cjs',entry:'app.cjs'}).text;
  const contract = '产品要求：0 → 3，1 → 4，2 → 5。';
  expect(render(contract)).toContain('只写 4 条。前 3 条');
  expect(render(contract + '请提供至少十条用例。')).not.toContain('只写 4 条');
  expect(render('Required examples: 0 -> 3, 1 -> 4, 2 -> 5.')).toContain('Write exactly 4 tests');
});

type WireRow = { id: string; currentReport?: boolean; chairOpening?: boolean };
function split(text: string) {
  const line = text.lastIndexOf('\n') + 1;
  return { prefix: text.slice(0, line), data: JSON.parse(text.slice(line)) as { history: WireRow[]; earlierContentOmitted: boolean } };
}

// Oracle for the old eviction order. Serialize the complete JSON again after
// every removal, independently of the production byte-counting strategy.
it.each(['ordinary', 'filtered', 'quote', 'reports', 'chair'])(
  'preserves the original prompt and source IDs at each UTF-8 byte boundary (%s)', mode => {
    const history = Array.from({ length: 25 }, (_, i) => row(i));
    const input = { ...question, replyTo: ['quote', 'reports', 'chair'].includes(mode) ? 'm-0' : undefined };
    const reports = mode === 'reports' ? ['m-3', 'm-6'].map(outputId => ({ member: 'peer', state: 'completed', outputId })) : undefined;
    const render = (max: number) => groupContext('Group', 'Target', ['Peer'], input, history, history.slice(0, 8),
      max, undefined, false, undefined, undefined, reports && { reports }, undefined,
      mode === 'chair' ? 'm-1' : undefined, mode === 'filtered');
    const { prefix, data } = split(render(32768).text);
    const protectedRows = data.history.filter(r => r.currentReport || r.chairOpening).map(r => r.id);
    const serialize = () => prefix + JSON.stringify(data);
    let verified = 0;
    while (data.history.length) {
      const old = serialize();
      const bytes = Buffer.byteLength(old);
      if (bytes <= 2049) break; // The existing compact prompt has a different header.
      const current = render(bytes);
      const ids = data.history.map(m => m.id);
      expect(current.text).toBe(old);
      expect(current.truncated).toBe(data.earlierContentOmitted);
      expect(current.messageIds).toEqual([question.id, ...ids]);
      expect(current.outputIds).toEqual(history.slice(0, 8).map(m => m.id).filter(id => ids.includes(id)));
      const removeAt = data.history.findIndex(m => protectedRows.length ? !protectedRows.includes(m.id) : m.id !== input.replyTo);
      if (removeAt < 0) break;
      data.history.splice(removeAt, 1);
      data.earlierContentOmitted = true;
      expect(render(bytes - 1).text).toBe(serialize());
      verified++;
    }
    expect(verified).toBeGreaterThan(10);
  });

it('bounds full-group recap work by the input plus retained messages, independently of wall-clock speed', () => {
  let reads = 0;
  const history = Array.from({ length: 10_000 }, (_, seq): GroupMessage => ({
    ...row(seq),
    get text() {
      if (++reads > 20_000) throw new Error('Repeated full transcript serialization');
      return `公开消息 ${seq} 🚀`;
    },
  }));
  const result = groupContext('G', 'Bot', [], question, history, [], 32768);
  expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(32768);
  const { data } = split(result.text);
  expect(data.earlierContentOmitted).toBe(true);
  expect(data.history.at(-1)?.id).toBe('m-9999');
  expect(data.history.map(r => r.id)).toEqual(history.slice(-data.history.length).map(r => r.id));
  expect(reads).toBeLessThanOrEqual(history.length + data.history.length);
});

it('never silently shortens quoted review evidence to fit one missing byte', () => {
  const review = { question: row(1), answers: [2, 3, 5].map(seq => ({
    ...row(seq), authorKind: 'bot' as const, text: row(seq).text.repeat(6),
  })), fingerprint: 'current' };
  const render = (max: number) => groupContext('G', 'Reviewer', [], question, [], [], max, undefined,
    false, undefined, undefined, 'joint', undefined, undefined, false, review);
  const full = render(32768);
  const size = Buffer.byteLength(full.text);
  expect(size).toBeGreaterThan(2049);
  expect(render(size)).toEqual(full);
  expect(() => render(size - 1)).toThrow(expect.objectContaining({ code: 'dsh-bot/group-data-blocked' }));
});
