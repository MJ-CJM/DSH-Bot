export const task = '请研究员先找近三年的五篇论文，核对结论 A 是否有证据，最后写成报告。基准日固定为 2026-11-17。';
export const papers = [
  ['P1', '2025-02-12', 'P1 第 2 段，样例显示支持 A'],
  ['P2', '2024-06-01', 'P2 第 3 段，只提供间接证据'],
  ['P3', '2023-10-08', 'P3 第 1 段，年份早于任务范围'],
  ['P4', '2025-09-14', 'P4 第 4 段，样例显示支持 A'],
  ['P5', '2026-01-25', 'P5 第 2 段，结论须标记为证据不足'],
];
export const handoff = '论文清单 v1（模拟资料）。请核验发表日期与证据，回传需要更正的项目。\n' + papers
  .map(([id, published, evidence]) => `${id}｜${published}｜出处 paper-fixture:${id}｜${evidence}`).join('\n');
export const review = '审阅结果 v1：P3 发表于 2023-10-08，早于 2023-11-17，排除。P1、P4 支持 A，P2 是间接证据，P5 证据不足。清单只剩四篇，研究需补找一篇。';
export const receipt = '已把论文清单 v1 发给审阅 Bot，等待结果。';
export const bots = [
  { id: 'research', role: '研究员', description: '研究员 检索论文 论文清单 来源', marker: 'ISSUE43_PERSONA_RESEARCH' },
  { id: 'review', role: '审阅员', description: '审阅员 核验研究结论 检查证据', marker: 'ISSUE43_PERSONA_REVIEW' },
  { id: 'writer', role: '写作员', description: '写作员 撰写报告', marker: 'ISSUE43_PERSONA_WRITER' },
];

export const referenceAnswer = {
  years: 3, target: 5, startDate: '2023-11-17', endDate: '2026-11-17', kept: ['P1', 'P2', 'P4', 'P5'],
  excluded: ['P3'], missing: 1, sources: papers.map(([id]) => ({ id, source: 'paper-fixture:' + id })),
};
export function checkAnswer(text) {
  let answer;
  try { answer = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { return { pass: false, invalidJson: true }; }
  const ids = rows => (Array.isArray(rows) ? [...rows].sort().join(',') : '');
  const valid = {
    years: answer?.years === 3,
    range: answer?.startDate === referenceAnswer.startDate && answer.endDate === referenceAnswer.endDate,
    target: answer?.target === 5,
    correction: ids(answer?.kept) === 'P1,P2,P4,P5' && ids(answer?.excluded) === 'P3' && answer.missing === 1,
    citations: ids(answer?.sources?.map?.(row => row?.id + '=' + row?.source)) ===
      ids(referenceAnswer.sources.map(row => row.id + '=' + row.source)),
  };
  return { ...valid, pass: Object.values(valid).every(Boolean), answer };
}

export const resumeInstruction = [
  '根据原任务和审阅回信，只回传 JSON。years 和 target 分别填原始时间跨度和目标篇数。',
  'endDate 为任务基准日，startDate 按 years 向前推、月日不变。',
  'kept、excluded 是字符串数组，论文编号保留 P，例如 "P1"。missing 是尚缺篇数，sources 逐篇保留原清单出处，包括排除项。',
  '先看已有材料。只有缺原文时才用群工具的 read；资料不足的地方留空。',
  '格式 {"years":0,"target":0,"startDate":"","endDate":"","kept":[],"excluded":[],"missing":0,"sources":[{"id":"","source":""}]}。',
].join('\n');

export function transcript(messages) {
  return messages.filter(row => row.role !== 'system' && row.source?.kind !== 'runtime-context').map(row => {
    const blocks = row.content.map(block => block.type === 'text' ? block.text :
      block.type === 'tool-call' ? `Tool ${block.name}: ${block.arguments}` : '').filter(Boolean);
    return `${row.role} [${row.source?.kind ?? 'request'}]\n${blocks.join('\n')}`;
  }).join('\n\n');
}

export function appendHistory(bytes) {
  if (bytes === 0) return handoff;
  const width = '\n旧检索日志（合成，无新结论）\n';
  const lines = Array.from({ length: 90 }, (_, i) =>
    `旧检索步骤 ${i + 1}｜检索词与访问轨迹｜本条没有新增证据或任务要求。\n`).join('');
  const chars = Array.from(width + lines);
  let extra = '';
  while (chars.length && Buffer.byteLength(extra + chars[0]) <= bytes) extra += chars.shift();
  return handoff + extra.padEnd(extra.length + bytes - Buffer.byteLength(extra), '.');
}
