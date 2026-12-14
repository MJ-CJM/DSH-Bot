import { routingPolicy } from './routing-fixture.mjs';

// These capability labels stay in the profile. The Host ships no universal
// Chinese task dictionary and requires no model call to apply this policy.
const cues = {
  research: {
    actions: ['检索', '搜集', '搜寻', '搜索', '寻找', '查找', '收集', '找出', '找来', '补找', '补齐', '搜一下'],
    objects: ['论文', '文献', '资料', '材料', '候选', '文章', '学术研究'],
  },
  review: {
    actions: ['核对', '校验', '核验', '查验', '核实', '检查', '核查', '确认', '比对', '复查', '复核', '验证', '对照', '过一遍', '查一查'],
    objects: ['日期', '年份', '发表时间', '出版时间', '首次公开', '初见时间', '最早公开', '哪一年', '哪天', '证据', '出处', '原文', '引文', '引用', '来源'],
  },
  write: {
    actions: ['撰写', '写成', '编写', '整理', '汇总', '改写', '起草', '拟写', '排版', '润色', '压缩', '改成', '整合', '做成'],
    objects: ['报告', '简报', '摘要', '结论', '草稿', '初稿', '一页', '一段', '文字', '汇报', '文稿', '稿子'],
  },
  'relay-evidence': {
    actions: ['转交', '发送', '转发', '转给', '交给', '发给', '递交', '转送'],
    objects: ['证据', '引文', '出处', '核验材料'],
  },
};
export const improvedRoutingPolicy = {
  ...routingPolicy,
  steps: routingPolicy.steps.map(step => ({
    ...step, cues: cues[step.id],
    ...(step.id === 'review' ? { interchangeable: ['review', 'review-peer'] } : {}),
  })),
};
