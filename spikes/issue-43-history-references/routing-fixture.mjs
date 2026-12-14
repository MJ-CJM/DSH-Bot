import { bots } from './fixture.mjs';

const reviewRequired = ['date-check', 'evidence-check'];
const reviewPreferred = [
  { capability: 'first-publication', weight: 0.6 },
  { capability: 'locate-paragraph', weight: 0.4 },
];
const reviewCapabilities = [...reviewRequired, ...reviewPreferred.map(row => row.capability)];
export const routingPolicy = {
  steps: [
    { id: 'research', phrases: ['找近三年', '收集近期材料', '搜集资料', '检索论文'], primaryRole: '研究员',
      required: ['paper-search'], preferred: [{ capability: 'source-list', weight: 1 }] },
    { id: 'review', phrases: ['校准出版日期', '核对日期', '核对发表日期', '查验出处', '复核证据'], primaryRole: '审阅员',
      required: reviewRequired, preferred: reviewPreferred },
    { id: 'write', phrases: ['撰写报告', '写成报告', '一页简报', '整理成简报'], primaryRole: '写作员',
      required: ['report-writing'] },
    { id: 'relay-evidence', phrases: ['定向转交证据'], primaryRole: '审阅员',
      required: reviewRequired, preferred: reviewPreferred, requireGroupMessage: true },
  ],
  members: [
    { botId: 'research', capabilities: ['paper-search', 'source-list'] },
    { botId: 'review', capabilities: reviewCapabilities },
    { botId: 'writer', capabilities: ['report-writing'] },
    { botId: 'review-backup', capabilities: [...reviewRequired, 'first-publication'] },
    { botId: 'review-peer', capabilities: reviewCapabilities },
    { botId: 'review-limited', capabilities: reviewCapabilities },
  ],
};

export const extraBots = [
  { id: 'review-backup', role: '审阅员', name: '审阅乙', marker: 'ISSUE44_PEER_BACKUP' },
  { id: 'review-peer', role: '审阅员', name: '审阅丙', marker: 'ISSUE44_PEER_EQUAL' },
  { id: 'review-limited', role: '审阅员', name: '审阅丁', marker: 'ISSUE44_PEER_LIMITED', tools: { deny: ['group_message'] } },
].map(bot => ({ ...bot, description: bots.find(candidate => candidate.id === 'review').description }));
const core = bots.map(bot => bot.id);

// Expected recipients are supplied to the evaluator only; Host sees the prompt and team.
export const routingCases = [
  { id: 'date-rephrase', label: '校准出版日期', prompt: '请逐篇校准出版日期。', team: core, acceptable: ['review'],
    observation: 'recommend' },
  { id: 'phase-order', label: '先找资料，再写报告', prompt: '请先收集近期材料。最后要撰写报告，供写作员使用。',
    team: core, acceptable: ['research'], observation: 'recommend' },
  { id: 'brief', label: '已确认的改动写成简报', prompt: '请把已经确认的改动整理成一页简报。', team: core,
    acceptable: ['writer'], observation: 'recommend' },
  { id: 'choose-reviewer', label: '两位审阅员的能力权重不同', prompt: '请复核证据，定位每一处引文段落。',
    team: ['review-backup', 'review', 'writer'], acceptable: ['review', 'review-backup'], observation: 'recommend' },
  { id: 'no-reviewer', label: '群里缺审阅员', prompt: '请查验出处，逐项确认。', team: ['research', 'writer'],
    acceptable: [], observation: 'no-eligible' },
  { id: 'tool-denied', label: '审阅员缺定向转交工具', prompt: '请定向转交证据给下一位协作者。',
    team: ['research', 'review-limited', 'writer'], acceptable: [], observation: 'no-eligible' },
  { id: 'unknown-wording', label: '用新说法核对日期', prompt: '把这几条的初见时间过一遍。', team: core,
    acceptable: ['review'], observation: 'needs-confirmation' },
  { id: 'equal-scores', label: '两位合格审阅员同分', prompt: '请复核证据，回传出处。',
    team: ['review', 'review-peer', 'writer'], acceptable: ['review', 'review-peer'], observation: 'needs-confirmation' },
  { id: 'mention', label: '用户点名审阅员', prompt: '请将这份材料写成报告。', team: core,
    mention: 'review', acceptable: ['review'], observation: 'explicit' },
  { id: 'reply', label: '用户回复刚才的审阅员', prompt: '请把建议整理成一页简报。', replyTo: 'mention',
    acceptable: ['review'], observation: 'explicit' },
];
