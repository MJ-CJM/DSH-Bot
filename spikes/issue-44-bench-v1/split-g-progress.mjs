// DSH-RouteBench v1 — Split G: #44-4 Progress Notification Edge Routing Benchmark (12 cases)
// Frozen by SHA-256 BEFORE training/implementation.
// Tests dependency-aware fan-out pruning, cross-send (artifactId+version) dedup, idle-peer silence,
// cross-task isolation, top-K cap, and sender self-exclusion.
export const splitGProgressRouting = [
  {
    id: 'g-dep-only-reviewer',
    label: '仅通知依赖清单 v1 的活跃审阅员',
    taskId: 'task-paper',
    sender: 'research',
    message: {
      artifactId: 'paper-list',
      version: 'v1',
      text: '已提交近三年五篇候选论文清单 v1（含 P1-P5 出处），供核验日期和证据。',
    },
    peers: [
      { id: 'review', active: true, taskId: 'task-paper', role: '审阅员', taskSummary: '核对 paper-list 论文日期与证据', dependsOn: ['paper-list'], deliveredVersions: {} },
      { id: 'writer', active: true, taskId: 'task-paper', role: '写作员', taskSummary: '等待最终复核结论后撰写报告', dependsOn: ['review-report'], deliveredVersions: {} },
    ],
    expectedRecipients: ['review'],
    rationale: '只有活跃且直接依赖 paper-list 的 review 收到 v1；无关的 writer 收到 0 次。',
  },
  {
    id: 'g-dedup-same-version',
    label: '跨独立发送重复推送同一 v1 去重不打扰',
    taskId: 'task-paper',
    sender: 'research',
    message: {
      artifactId: 'paper-list',
      version: 'v1',
      text: '再次同步论文清单 v1（含 P1-P5 出处），请知悉。',
    },
    peers: [
      { id: 'review', active: true, taskId: 'task-paper', role: '审阅员', taskSummary: '核对 paper-list 论文日期与证据', dependsOn: ['paper-list'], deliveredVersions: { 'paper-list': ['v1'] } },
      { id: 'writer', active: true, taskId: 'task-paper', role: '写作员', taskSummary: '等待最终复核结论后撰写报告', dependsOn: ['review-report'], deliveredVersions: {} },
    ],
    expectedRecipients: [],
    rationale: 'review 已经收到过 paper-list@v1，跨独立发送应去重（novelty=0），不重复打扰。',
  },
  {
    id: 'g-new-version-v2',
    label: '更新到 v2 时再次精准送达审阅员',
    taskId: 'task-paper',
    sender: 'research',
    message: {
      artifactId: 'paper-list',
      version: 'v2',
      text: '已剔除过旧的 P3 并补入新论文 P6，发布论文清单 v2。',
    },
    peers: [
      { id: 'review', active: true, taskId: 'task-paper', role: '审阅员', taskSummary: '核对 paper-list 论文日期与证据', dependsOn: ['paper-list'], deliveredVersions: { 'paper-list': ['v1'] } },
      { id: 'writer', active: true, taskId: 'task-paper', role: '写作员', taskSummary: '等待最终复核结论后撰写报告', dependsOn: ['review-report'], deliveredVersions: {} },
    ],
    expectedRecipients: ['review'],
    rationale: '版本号升级为 v2（novelty=1），应送达直接依赖者 review，仍不打扰 writer。',
  },
  {
    id: 'g-idle-peer-not-woken',
    label: '进展消息不唤醒空闲成员',
    taskId: 'task-paper',
    sender: 'research',
    message: {
      artifactId: 'paper-list',
      version: 'v2',
      text: '已更新论文清单 v2，补充了 P6 原文出处。',
    },
    peers: [
      { id: 'review', active: false, taskId: 'task-paper', role: '审阅员', taskSummary: '核对 paper-list 论文日期与证据', dependsOn: ['paper-list'], deliveredVersions: {} },
      { id: 'writer', active: false, taskId: 'task-paper', role: '写作员', taskSummary: '撰写最终报告', dependsOn: ['review-report'], deliveredVersions: {} },
    ],
    expectedRecipients: [],
    rationale: 'DSH-Bot 规则：非定向进展只通知当前活跃成员，不唤醒空闲 Bot。',
  },
  {
    id: 'g-sender-self-excluded',
    label: '发送者绝不收到自己的进展广播',
    taskId: 'task-paper',
    sender: 'research',
    message: {
      artifactId: 'paper-list',
      version: 'v1',
      text: '已整理候选论文清单 v1。',
    },
    peers: [
      { id: 'research', active: true, taskId: 'task-paper', role: '研究员', taskSummary: '检索并维护 paper-list', dependsOn: ['paper-list'], deliveredVersions: {} },
    ],
    expectedRecipients: [],
    rationale: '即使发送者自身处于活跃态且依赖同产物，也必须排除自己。',
  },
  {
    id: 'g-cross-task-isolation',
    label: '跨任务隔离：会议进展不泄露给论文审阅员',
    taskId: 'task-meeting',
    sender: 'scheduler',
    message: {
      artifactId: 'meeting-list',
      version: 'v1',
      text: '会议议程清单 v1 已更新，改至周五下午三点。',
    },
    peers: [
      { id: 'review', active: true, taskId: 'task-paper', role: '审阅员', taskSummary: '核对论文清单日期与证据', dependsOn: ['paper-list'], deliveredVersions: {} },
      { id: 'notetaker', active: true, taskId: 'task-meeting', role: '纪要助手', taskSummary: '整理会议议程清单与纪要', dependsOn: ['meeting-list'], deliveredVersions: {} },
    ],
    expectedRecipients: ['notetaker'],
    rationale: '同群双任务交错时，task-meeting 的进展只送给同任务依赖者 notetaker，绝不打扰 task-paper 的 review。',
  },
  {
    id: 'g-review-report-to-writer',
    label: '审阅完成报告 v1 送达依赖写作员',
    taskId: 'task-paper',
    sender: 'review',
    message: {
      artifactId: 'review-report',
      version: 'v1',
      text: '五篇论文日期和证据核验报告 v1 已定稿，可直接用于撰写汇报稿。',
    },
    peers: [
      { id: 'research', active: true, taskId: 'task-paper', role: '研究员', taskSummary: '补充文献检索', dependsOn: ['gap-notice'], deliveredVersions: {} },
      { id: 'writer', active: true, taskId: 'task-paper', role: '写作员', taskSummary: '根据 review-report 撰写最终汇报报告', dependsOn: ['review-report'], deliveredVersions: {} },
    ],
    expectedRecipients: ['writer'],
    rationale: '只有 writer 依赖 review-report，精准投递给 writer，不打扰 research。',
  },
  {
    id: 'g-duplicate-text-fingerprint',
    label: '无版本号时按内容指纹去重',
    taskId: 'task-paper',
    sender: 'research',
    message: {
      artifactId: 'paper-list',
      text: '正在检索本地论文索引，已找到 P6 候选。',
    },
    peers: [
      { id: 'review', active: true, taskId: 'task-paper', role: '审阅员', taskSummary: '核对论文索引与 P6 证据', dependsOn: ['paper-list'], deliveredVersions: {}, deliveredFingerprints: ['正在检索本地论文索引，已找到 P6 候选。'] },
    ],
    expectedRecipients: [],
    rationale: '无显式版本号时通过内容规范化指纹去重，相同进展不重复送达。',
  },
  {
    id: 'g-noise-filtered',
    label: '低价值纯“正在处理”噪音被阈值过滤',
    taskId: 'task-paper',
    sender: 'research',
    message: {
      text: '收到，我正在继续看。',
    },
    peers: [
      { id: 'review', active: true, taskId: 'task-paper', role: '审阅员', taskSummary: '核对论文日期与证据', dependsOn: ['paper-list'], deliveredVersions: {} },
      { id: 'writer', active: true, taskId: 'task-paper', role: '写作员', taskSummary: '撰写最终报告', dependsOn: ['review-report'], deliveredVersions: {} },
    ],
    expectedRecipients: [],
    rationale: '无产物依赖且与任务无新信息的空洞状态消息，连接分低于阈值应全部过滤。',
  },
  {
    id: 'g-topk-cap-best-dep',
    label: '多活跃成员时按最高连接分选 Top-1 接收者',
    taskId: 'task-paper',
    sender: 'research',
    message: {
      artifactId: 'paper-list',
      version: 'v3',
      text: '论文清单 v3 已补充 P6 的首次公开日期和第 6 段原文证据。',
    },
    maxRecipients: 1,
    peers: [
      { id: 'review-date', active: true, taskId: 'task-paper', role: '审阅员', taskSummary: '专门核对首次公开日期和原文证据段落', dependsOn: ['paper-list'], deliveredVersions: { 'paper-list': ['v2'] } },
      { id: 'review-fmt', active: true, taskId: 'task-paper', role: '格式检查员', taskSummary: '检查最终文档排版格式与标点', sameStage: true, dependsOn: [], deliveredVersions: {} },
    ],
    expectedRecipients: ['review-date'],
    rationale: 'maxRecipients=1 时，直接依赖 paper-list 且主题高度相关的 review-date 明显胜过仅同阶段的 review-fmt。',
  },
  {
    id: 'g-dev-ci-to-coder',
    label: '[研发群] 测试失败报告精准送达依赖它的开发',
    taskId: 'task-dev-1',
    sender: 'tester',
    message: {
      artifactId: 'test-failure-log',
      version: 'v1',
      text: '登录接口回归测试失败，复现出空指针堆栈日志 v1。',
    },
    peers: [
      { id: 'coder', active: true, taskId: 'task-dev-1', role: '开发工程师', taskSummary: '根据 test-failure-log 修复登录接口空指针崩溃', dependsOn: ['test-failure-log'], deliveredVersions: {} },
      { id: 'devops', active: true, taskId: 'task-dev-1', role: '运维工程师', taskSummary: '等待发版镜像构建', dependsOn: ['release-tag'], deliveredVersions: {} },
    ],
    expectedRecipients: ['coder'],
    rationale: '跨领域进展路由同样生效：测试失败日志精准通知依赖它的 coder，不打扰 devops。',
  },
  {
    id: 'g-revoked-artifact-blocked',
    label: '已撤权版本不再作为有效进展转发',
    taskId: 'task-paper',
    sender: 'research',
    message: {
      artifactId: 'paper-list',
      version: 'v1',
      revoked: true,
      text: '旧版清单 v1 已作废。',
    },
    peers: [
      { id: 'review', active: true, taskId: 'task-paper', role: '审阅员', taskSummary: '核对论文清单日期与证据', dependsOn: ['paper-list'], deliveredVersions: {} },
    ],
    expectedRecipients: [],
    rationale: '已撤权/作废版本不得再通过非定向进展推送给下游成员。',
  },
];
