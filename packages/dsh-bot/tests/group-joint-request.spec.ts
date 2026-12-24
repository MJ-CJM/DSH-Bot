import { describe, expect, it } from 'vitest';
import { jointRecipient } from '../src/shared/group-joint-request.js';

const members = [
  { id: 'a', name: 'demo-lead' }, { id: 'b', name: 'field-research' },
  { id: 'c', name: '研究员' }, { id: 'd', name: 'QA Team' },
];
const original = '@demo-lead 你能否和 field-research 再联合调研下？';
describe('joint requests from a single group addressee', () => {
  it.each([
    [original, 'b'],
    ['＠DEMO-lead，能不能跟 FIELD-research 再做一轮联合调研？', 'b'],
    ['@demo-lead 请与研究员一起分析一下这个方案吧。', 'c'],
    ['@demo-lead 麻烦你叫上 QA Team 共同验证一下', 'd'],
    ['@demo-lead: Could you research this with Field-Research again?', 'b'],
    ['@demo-lead please team up with QA Team to review this.', 'd'],
  ])('selects one peer for %s', (text, id) => {
    expect(jointRecipient(text, 'a', members)).toBe(id);
  });

  it.each([
    '请与研究员一起分析的例子', '和研究员合作过吗', '请不要和研究员一起分析', '如果可以就和研究员一起分析',
    '请跟研究员一起分析，别发出去', '请和研究员私下讨论', '请和研究员一起讨论的是什么',
    '你能否和 field-research 再联合调研下？仅举例', '你能否和 field-research 再联合调研下？\n不要发送',
    '请与研究员和 QA Team 一起分析', '请与研究员、QA Team 一起分析', '请与研究员一起审查 @QA Team',
    '请和 @field-research 一起调研', '请和 field-research-2 一起调研', '请跟研究员助理共同讨论',
    '请与 demo-lead 联合分析', '请和已移除成员一起分析', '原文：请和研究员一起分析', '“和研究员一起分析”',
    '请和研\u200b究员一起分析', '请和研究员一起分析\u2028不要发', 'please do not work with QA Team to test this',
    'please work with QA Team to test this if possible', 'could you research with QA Team and field-research?',
    'please collaborate with QA Team in private', 'can you research this with field-researchers?',
  ])('declines ambiguous or unrelated text %s', body => {
    expect(jointRecipient(`@demo-lead ${body}`, 'a', members)).toBeUndefined();
  });

  it('requires the current, uniquely named participants and exact user address', () => {
    expect(jointRecipient('请与研究员一起分析', 'a', members)).toBeUndefined();
    expect(jointRecipient(original, 'b', members)).toBeUndefined();
    expect(jointRecipient(original, 'a', members.filter(m => m.id !== 'b'))).toBeUndefined();
    for (const name of ['FIELD-RESEARCH', 'ｄｅｍｏ-lead']) {
      expect(jointRecipient(original, 'a', [...members, { id: 'dup', name }])).toBeUndefined();
    }
    for (const prefix of ['> ', '示例：', '我和 ', '@研究员 ', '\u0060']) {
      expect(jointRecipient(prefix + original, 'a', members)).toBeUndefined();
    }
  });
});
