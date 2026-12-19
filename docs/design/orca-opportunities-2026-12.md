# 从 Orca 看 DSH-Bot 的下一步

2026-12-13 · 产品与源码对照，供讨论

建议保留已经验收的单次派工和持续主聊。接下来先让用户在原对话回答三个问题。**还有什么需要我处理？这次工作有什么证据？下一步应该由谁继续？**

上次研究员修分页时，用户已经可以在同一条时间线上追问、停止、获得结果、切回 DSH 并引用原文。但要确认文件确实落盘、四项测试没有被改、没有重复派工，验收者还得在应用外查差异、复跑测试和比对回执。这个过程直接说明下一步的产品价值。

| 建议顺序 | 用户可见变化 | 收益 | 开发量 | 依赖 |
| --- | --- | --- | --- | --- |
| 1 | 打开研究员就知道要回复谁、等什么，能回原处处理 | 高，适用所有 Bot | 中 | 聚合已有状态，补齐按来源定位 |
| 2 | Codex 回复下能核对变更、测试和证据来源 | 高，适用项目任务 | 中到大 | 先验证两种执行路径能提供什么证据 |
| 3 | 群消息发送前看到谁会回答，群内待审批能直接定位 | 高，适用多人协作 | 小到中 | 复用同一套路由和原生审批 |
| 4 | 在当前会话知道哪些指令与工具已生效，出错时有明确下一步 | 高，减少排障 | 中 | 连接检查、会话版本、实际授权 |
| 5 | 保留团队另开话题，指定某项旧工作继续或转交 | 中到高 | 中到大 | 稳定的工作标识与权限复核 |
| 6 | 小镇模板能试做第一件事，主动跟进给出可编辑建议 | 中到高 | 中 | 先接已有来源，再考虑新增后台模型开销 |

开发量是相对比较。小表示主要改现有界面，中表示需扩展跨模块查询或交互，大表示涉及新的运行权限、存储或恢复机制。下文的建议均未排入开发计划。

## 一、Orca 的 Bot 怎样组织工作

### 1. 一项交付可以穿过多次聊天

Orca 的 Bot 有固定主聊，还能开其他聊天。工作可以来自主聊、群、外部线程和自动化。用户在不同地方看到的任务、问题、执行者和 PR 可以关联到同一个事项（Item）。它给 Bot 的指令要求按交付物或需要决定的问题记录事项，写清完成条件，后续修改尽量回原执行者。这里要区分三层。

| 层次 | Orca 的实现 | DSH-Bot 可采用的规则 |
| --- | --- | --- |
| 给模型的工作约定 | 重要承诺建事项，代码工作一般交给 worker，同一工作优先向原 worker 追问 | 保留当前明确派工。重要回复上提供「跟进这件事」，普通问答不自动变任务 |
| 持久化记录 | 事项拥有评论、问题、链接、负责人、版本和事件。用户可以转给自己或其他 Bot | 让一次派工、后续返工和人工验收指向同一项工作。每次执行仍有独立回执 |
| 宿主强制检查 | 结束事项时检查关联的活跃 worker、等待和未关闭 PR，允许带原因的例外 | 仅检查用户声明的完成条件。代码评审交付报告即可，要求跟到合并才检查 PR 合并 |

例如用户说「帮我检查这个 PR」，交付物是评审结论。后续说「把第二条修掉」才新增一次修改尝试。两个动作能互相追溯，第一次通过的评审不授予第二次写权限。

依据　[工作约定](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-preamble.ts#L70) · [转派实现](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-items-writes.ts#L256) · [关闭检查](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-item-close-guard.ts#L191) · [关闭检查的异常用例](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-item-close-guard.test.ts#L182) · [DSH 现有任务、证据与返工](../../packages/dsh-bot/src/shared/proactive/work.ts#L101)

### 2. 首页先呈现需要人介入的事情

Orca 将事项按需要本人、进行中、等待外部、计划中、稍后、长期无进展、已关闭分组。这些是展示分组，稍后与过久未更新可以从时间和状态推导。一个重要细节是，用户的问题尚未解决时，即使另一个 worker 开始工作，问题仍应留在待回答区。它还区分「回答这个问题」与「只补一句备注」，问题被替换后旧回答不能静默套到新问题上。

DSH 已经有 [待处理汇总](../../packages/dsh-bot/src/client/pending-work.tsx#L29)、[Bot 概览和任务页](../../packages/dsh-bot/src/client/components/BotRightPanel.tsx#L170)、群回传审核、主动跟进与原生提问。当前几处入口各自有用，但主动跟进、外部执行回执、群审核分开读取。用户需要自行串起同一件事。尤其是关闭主动跟进时，仍应能发现已存在的外部执行异常或回传。

建议把首页做成同一个查询的两个视图，Bots 页看全部，研究员右侧只看本人相关。沿用当前四个页签，不再增加一排导航。以下是拟议界面，仅用示例数据。

```text
研究员                                      DSH  ·  查看本轮能力
概览      任务      文件      消息

需要你处理  2
  PR 评审群    有 1 条私有结果准备回群        预览并决定
  分页修复     研究员已回传，复测 4/4         查看证据

正在等待  1
  修复分支     等待 CI，绑定提交 a1b2c3      查看检查

最近变化
  上一轮已停止                              回到消息
```

- 同一事项只显示一次。先使用可靠的任务、请求或回执关联，不能按标题或相近时间合并。没有显式关系就分列。
- 需要我回答、批准或验收的显示在上部。等待 CI、配额恢复、他人评审放在下部，写明上次检查时间和下一次检查条件。仅有记录、没有观察者时标「未在跟进」。
- 点击直达原问题、原消息或原任务。没有精确定位能力时打开原会话并说明位置。已读、稍后提醒、拒绝和已解决分别处理，打开页面不改变任务状态。
- 查询部分来源失败时保留已知结果，标注哪些来源暂不可查。首页只加载必要摘要，避免为每个 Bot 拉完整对话、唤醒模型或重新执行。

依据　[分组实现](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-item-groups.ts#L39) · [等待与未答问题用例](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-items-waiting.test.ts#L79) · [快速回答](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-item-ask.ts#L1) · [问题和重复提交的版本兼容](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bot-runtime-capabilities.ts#L34)

**侧栏只提供捷径。** Orca 让主聊常驻，其他已打开的聊天按归属显示工作区，等待用户处理的项目优先。DSH 可在已有「最近对话」里固定主聊、给运行中或待确认的会话加一条状态，按需展开关联工作。沿用原生工作区和现有隐私预览，不替换整个宿主侧栏。跨 Bot 的待处理数与右栏来自同一份有权摘要。

依据　[Orca 侧栏归组](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-sidebar-chat-groups.ts#L21) · [DSH 活动视图](../../packages/dsh-bot/src/client/activity-view.ts#L8)

### 3. 把执行证据留在研究员的回复下

Orca 在聊天里按文件归并一轮的编辑事件，展开能回到具体工具操作，处理删除和截断。多条行级批注可以一起交给 Agent。需要留意，同一行改两次的累计编辑量与磁盘最终差异可能不同。DSH 当前 Codex 主聊将编辑、命令等事件映射为进度，保存最终正文，刻意不透出原始命令参数和中间思考。用户看到的「已回传」只能证明收到了结果。

建议沿用原回复，只有代码任务才附一行可展开摘要。以下展示具备相应证据时的样子。

```text
研究员  ·  Codex
已修复不足一页时少算一页的问题。

1 个文件有变化  ·  4 项通过  ·  已独立复测  ▾
  pagination.py       +1  −1                  查看差异
  测试文件与校验文件未变                       核对范围
  复测时的代码版本与当前一致                   查看记录
  继续修改            引用给 DSH              确认验收
```

| 能拿到的证据 | 可以怎么说 | 不能推断的事 |
| --- | --- | --- |
| 只有模型正文 | Codex 报告 4 项通过 | 测试实际执行、磁盘已改 |
| 结构化命令完成事件 | 某次命令正常退出或失败 | 退出码 0 就是四项测试全过 |
| 授权范围内的前后对比 | 指定文件在两个时间点之间变化 | 同目录其他改动全由本轮造成 |
| 对明确版本运行获准的验证器，获得可解析结果 | 该版本独立复测 4 过 0 败 | 后续修改的版本仍通过，或已获用户验收 |

落地先分开探测单次派工（2a，官方子代理）和持续主聊（2b，Codex 线程）。缺失字段显示未核实。额外读取文件和复跑测试须符合项目授权，不能执行模型正文里提到的任意命令。原始输出、绝对路径和补丁可能含私人内容，摘要按需读取，引用需预览。保留遗忘与撤权能力。已有工作区修复的证据结构可复用，其要求基线先失败的专项流程不必套给普通任务。

依据　[按轮编辑汇总](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/native-chat/tools/native-chat-turn-diffs.ts#L27) · [展开差异](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/renderer/src/components/native-chat/tools/diffs/NativeChatTurnDiffRollup.tsx#L45) · [批注转草稿](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/file-review/diff-comments-format.ts#L8) · [DSH 主聊事件](../../packages/dsh-bot/src/host/external-dispatch/codex-thread.ts#L132) · [原消息详情](../../packages/dsh-bot/src/client/main-chat-timeline.tsx#L47) · [已有验证流程](../../packages/dsh-bot/src/host/proactive/workspace-repair.ts#L228) · [已有证据组件](../../packages/dsh-bot/src/client/proactive/WorkspaceEvidence.tsx#L32)

## 二、Bot 的资料、能力和上下文

### 4. 让「文件已保存」和「本轮已使用」分别可见

Orca 固定生成 `AGENTS.md`、`CLAUDE.md`、`bot.json`，首次写入 `SOUL.md`、`MEMORY.md` 并建立 `memory/`。模板和导入还能增加技能、导入说明等文件。更重要的是，它区分新开、恢复、分叉时究竟有没有重送指令，为角色或记忆变化提供简短提示。同一套文件结构不能证明不同 Agent 收到了相同上下文。

DSH-Bot 已经支持编辑个人工作指令、分代笔记与受管记忆。继续保留这些能力。建议在现有文件页和引擎菜单显示同一份「本轮使用」摘要。

| 用户动作 | 应看到的反馈 |
| --- | --- |
| 在 DSH 主聊修改角色或工作指令 | 先显示已保存版本。下一轮确有注入记录时显示「已应用」 |
| 连接 Codex | 分别标明 Bot 角色、个人工作指令是否勾选，项目指令来源、工作目录及文件权限 |
| 角色或项目在运行期间变更 | 展示变化和是否需要重连。旧回复保留原执行信息，草稿不丢失 |
| 重启客户端 | 分开提示「原消息可见」「执行线程已结束或待重连」「项目写权限需重确认」 |

若只能确认请求中携带了资料，用「已发送」；没有读取证据时不能显示「模型已阅读」。DSH 的结构化记忆仍由记忆服务管理，保留现有权限、修订和遗忘语义。

依据　[Orca 的生成与初始化](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-home.ts#L156) · [启动与恢复规则测试](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-session-instructions-each-start.test.ts#L12) · [回合变化提示](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-context-note.ts#L1) · [DSH 文件方案](bot-files-workspace.md) · [重连与上下文检查](../../packages/dsh-bot/src/host/external-dispatch/service.ts#L190)

### 5. 把执行器选择做成能力说明

这份 Orca 源码列出 25 个可作为 Bot 后端的标识，包含 Codex、Claude、OpenCode、Gemini、DSH 等。具体可用项取决于运行机器、安装状态和结构化聊天支持。不同 Agent 对恢复、权限、工具和主动巡视的支持各异。Orca 自己接入 DSH 的方向也值得区分，它在自己的应用中启动 DSH，与 DSH 插件直接获得同一批执行器是两件事。

建议先给现有两种引擎显示实际差异。用户能看到当前 Bot 配置了什么、当前引擎能使用什么、本次获准做什么。把账号失效、缺少执行器、目录不可用、项目已变更、配置无法核实分开，提供重新检测、重新连接、重新选择项目等对应操作。检测本身不派工。

特别值得做的是 **Bot 健康检查**。借最近的启动故障举例，当记忆服务不能接管时，显示「记忆写入者状态无法确认，已暂停启动」和最近一次检查时间，提供安全重试及可复制的脱敏诊断。不可把注册失败绘成空 Bot 列表，也不提供一键删锁。Orca 的环境检查主要针对工具、登录和工作区，记忆检查是针对 DSH 的延伸。

依据　[Agent 列表](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-record-schemas.ts#L23) · [按主机判断可用性](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-agent-choices.ts#L28) · [Orca 的 DSH 适配](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/dsh/dsh-acp-launch-spec.ts#L16) · [环境检查](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/environment-doctor/environment-doctor.ts#L36) · [DSH 能力服务](../../packages/dsh-bot/src/host/capabilities/service.ts#L19) · [Codex 的实际限制](../../packages/dsh-bot/src/host/external-dispatch/codex-thread.ts#L179) · [记忆写入保护](../../packages/dsh-bot/src/host/memory/owner-lease.ts#L45)

**技能也要区分来源和生效范围。** Orca 对自有技能、特定引擎技能和关联项目技能分别记录。某些引擎得到的是技能清单，不能据此承诺自动加载。DSH 已有 Bot 自有技能、额外目录和驻留会话的已加载清单。建议先把三者并排展示，标明同名来源、当前使用版本和切换项目后的变化。项目授权到期后，后续草稿不再附带这些材料。

还有一个容易忽略的差异。Orca 会把模型和运行选项绑定到特定引擎，切换引擎时放弃不兼容选项。它另有一份确认过后台完成能开启后续回合的清单，当前只有 5 项，其中没有 Codex。这个范围只适用于后台任务结束后主动再开一轮，普通对话返回和停止另算。DSH 今后接入新 Agent 时，可以逐项验证能力，保留用户已经选好的主聊和派工模式。

依据　[技能来源与实际加载者](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-skill-projects.ts#L14) · [引擎专属启动参数](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-launch.ts#L17) · [后台完成后再唤醒](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-background-completion-wakeup.ts#L1) · [DSH 技能发现](../../packages/dsh-bot/src/host/capabilities/service.ts#L86)

### 6. 让用户找回已有工作，明确选择要带入的内容

Orca 可以搜索 Bot 的聊天和 worker，开启索引时还能查会话内容。它有一套近期聊天摘要，候选窗口为 48 小时，最多 10 条，每条最后回复最多 150 字符。另有按未完成事项和工作者动态生成的工作摘要。两类信息可以帮助 Bot 识别「上次说的那件事」。

建议在研究员的任务页提供按项目、时间、状态过滤，先查标题、来源及有权查看的结构化回执。点「接着做」展示来源和可编辑选段。跨引擎沿用现有引用流程，跨群只允许已授权内容。不要把最近十条私聊自动送进群聊或 Codex，也不要让会话搜索绕过遗忘规则。原会话不可访问时，只显示可公开的失效提示。

依据　[会话与 worker 搜索](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-chat-search-host.ts#L1) · [近期聊天窗口](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-recent-chats.ts#L13) · [当前工作摘要](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-active-work.ts#L1) · [DSH 引用与恢复验收](../verification/main-chat-hardening.md) · [受控历史查询](../../packages/dsh-bot/src/host/external-dispatch/history.ts)

### 7. 记忆整理与主动巡视分别设计

| 能力 | Orca 的做法 | DSH-Bot 下一步 |
| --- | --- | --- |
| 整理记忆 | 用增量材料生成草案，整理回合无工具，宿主检查并落盘 | 用现有整理、冲突和历史面板，预选本次新增内容。显示「2 条新偏好，1 条冲突」，逐条比较和采纳。来源撤销后重新核对 |
| 发现待办 | 当前巡视只列 Claude 与 Codex，默认工作日每四小时一次，一次最多 5 条，首屏显示 3 条 | 先从本地回执、失败检查、停滞工作中筛选。每条给理由、来源、可编辑下一步。无变化时静默，相同建议去重 |
| 触发条件 | 巡视有工具白名单，记忆整理不授予命令执行能力 | 仅在用户主动开启后考虑后台模型调用，显示频率、消耗和暂停入口。观察、提议和实际执行各自授权 |

例子是「昨天的分页修改已有新 CI 结果，要更新核验记录吗？」点击先打开检查结果。用户选择后才将建议带入新草稿。运行状态写在工作记录，长期偏好才进入记忆。

依据　[整理实现](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-memory-tidy-up.ts#L1) · [巡视范围和数量](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-look-around.ts#L11) · [只读执行策略](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-look-around-policy.ts#L1) · [建议去重](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-look-around-state.ts#L158) · [DSH 整理](../../packages/dsh-bot/src/host/memory/consolidation.ts) · [现有建议页](../../packages/dsh-bot/src/client/proactive/SuggestionPanel.tsx)

### 8. 让小镇里的角色附带一次可核验的试用

Orca 内置模板把首个任务、技能、连接器、触发条件和示例结果放在一起。创建时安装选中的技能，模板日程初始暂停。DSH 小镇已有角色、团队配方、参数、准备提示和验证话术。优先把其中三个模板做深。

| 模板 | 第一次就能做的事 | 后续可选 |
| --- | --- | --- |
| 研究员 | 选择一份资料，给出结论、证据与疑点 | 将稳定偏好提议为记忆 |
| PR 评审员 | 选择本地变更，生成按文件定位的风险清单 | 绑定具体 PR 和 CI，只读关注 |
| 故障排查员 | 选择失败记录，区分失败、超时和环境问题 | 生成一份待确认的 Codex 修复草稿 |

模板预览写清要启用的技能、需要的连接、首轮怎么判断成功。安装与采纳日程分开。导入旧 Bot 时先选文件、预览差异和来源，默认排除密钥、历史对话、私人记忆、写权限和已生效的自动任务。

依据　[PR 评审模板](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-template-catalog/coding.ts#L4) · [安装技能及生成配置](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-template-create.ts#L24) · [暂停日程](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-package-apply.ts#L47) · [外部 Bot 导入](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-import.ts#L1) · [DSH 小镇卡片结构](../../packages/dsh-bot/src/shared/town.ts#L58)

## 三、Bot 群组与跨 Bot 协作

### 9. 先让成员分工对用户可见

DSH 已有按需匹配、点名、轮询、群成员独立配置、群外代问和私有结果回传确认。Orca 值得学的是让用户在发出前理解接下来会发生什么，并让运行中的问题集中出现。

| 时刻 | Orca 参考 | DSH 的具体设计 |
| --- | --- | --- |
| 输入时 | [草稿受众计算](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-group-mentions.ts#L218) 与 [回复选择器](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/renderer/src/components/bots/BotGroupReplyPicker.tsx#L33) | 输入框上方一行「预计研究员回答 · 岗位匹配」「已点名 2 人 · 群内可见」。回应范围和阅读权限分开。支持仅此条改选，不改群默认 |
| 发送时 | [含糊点名处理](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-group-mentions.ts#L199) | 与 [现有 Host 路由](../../packages/dsh-bot/src/host/groups/routing.ts#L4) 共用选择逻辑，排除引用和代码。发送时复核成员版本，明确点名对象失效时提示重选，避免转给别人 |
| 协作时 | [交接提示](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/renderer/src/components/bots/BotGroupPeerRequestLine.tsx#L6) 与 [静默回合规则](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-group-quiet-wake.ts#L10) | 「研究员向评审员求证 → 已答复」折为一行，可展开原文。无公开回复且确认无副作用才折叠。失败、写入、待审批和未知保留 |
| 等待时 | [按成员切换问题](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/renderer/src/components/bots/BotGroupApprovalDock.tsx#L32) | 输入区只放一个待处理条，按成员定位原生提问、工具批准和回群预览。复用 [现有回传队列](../../packages/dsh-bot/src/client/components/GroupExportQueue.tsx)，批准工具执行与允许公开结果继续分开 |

预览只承诺首批响应者。后续请求支援、并发限制、工具批准可能改变实际参与者。保留事后路由依据。Orca 可以从成员的回复中识别点名继续交接，DSH 建议保留显式的消息工具、预算和去重，避免引用一句话就重复唤醒。

### 10. 一个团队可以有多个议题

Orca 给群新增话题时会给相关成员新开会话。DSH 已有群内引用、成员分工和团队配方，但引用前一条消息并不能隔离上下文。

推荐先在群菜单提供「用相同阵容新开讨论」。复用成员、岗位和协作章程，给用户看预览。第一版明确生成独立讨论，不承诺后来两个群同步增删成员。旧聊天、草稿、私有材料、待审回复、自动化和直接回传许可都不继承。经常出现同一阵容多个并行项目时，再考虑一个群内的多话题列表。

例如评审群分别讨论「登录异常」和「分页修复」，停止前者不能取消后者，前者的审批也不能批准后者的工具请求。

依据　[Orca 新话题](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-group-membership.ts#L155) · [DSH 群记录](../../packages/dsh-bot/src/shared/groups.ts#L67) · [团队配方](../../packages/dsh-bot/src/client/components/TeamRecipes.tsx)

### 11. 交接到某件具体的事

Orca 可以通过 @ 指定 Bot 或某个仍可接收消息的聊天。选择只提供明确地址，发送仍有后续步骤。DSH 有 Bot 互问、原请求回复、群内转问和人工引用，可优先统一目标选择。

- 「请研究员继续」可先选「主聊」「上次分页修复」「该次评审问答」。第一版只列有明确授权关系的任务或问答。
- 区分「引用给对方」「请对方协助」「转交负责人」。引用只写草稿，协助不改变归属，转交应保留原任务历史并重新核验接手权限。
- 接收者变更、原会话关闭、目标同名重建、源资料撤回时停止投递。不可静默改投主聊，不能把原目录写权限带过去。

依据　[会话目标](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-mention-context.ts#L36) · [主机核对目标](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-session-mentions.ts#L18) · [交接防重入](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-group-mention-handoffs.ts#L74) · [DSH 问答路由](../../packages/dsh-bot/src/host/messaging/reply-routing.ts#L95)

## 四、Bot 之外值得采用的 Orca 能力

| 方向 | 参考实现 | 适合 DSH-Bot 的最小增量 |
| --- | --- | --- |
| 项目接管 | [Hand to bot](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-take-over.ts#L10) 把现有工作区、执行者与目标交给 Bot | 从当前项目创建带目录和目标的交接草稿。没有目标先询问；已有进程仍归原执行者，首版不接管进程 |
| PR 与 CI | [失败检查转修复提示](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/source-control/checks/pr-checks-fix-prompt.ts#L23)、[单次等待](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/cli/automations/automation-watch-pr.ts#L72) | 复用 [已有 CI 来源](../../packages/dsh-bot/src/host/proactive/sources/github-ci.ts#L43)。从失败项生成带仓库、提交、检查链接及脱敏日志选段的派工草稿。提交变化时重查，取消和超时不自动判定代码错误 |
| 代码审阅 | [行级批注](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/file-review/diff-comments-format.ts#L8) | 多条意见合并为一份可编辑草稿。文件变化时提示原行号可能失效，发送失败保留意见 |
| 工作树 | [执行者放置](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/runtime/rpc/methods/orchestration/worker/start/placement/worker-worktree-creation.ts#L27)、[清理预检](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/git/worktrees/removal/worktree-removal-preflight.ts#L17) | 现阶段沿用项目选择，显示已选分支与目录占用，保留 [同目录冲突检查](../../packages/dsh-bot/src/host/external-dispatch/service.ts#L454)。未来需要并行写再考虑自动建树，未跟踪文件也要受保护 |
| 多 Agent Run | [实验编排说明](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/docs/site/content/docs/cli/orchestration.mdx#L8)、[决策依赖测试](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/runtime/orchestration/db/decision-gates/decision-gate-resolution.test.ts#L14) | 复用 Supergroup。先增加「方案确认后实施」「测试完成后评审」两种前置条件。保留任务与单次执行的区别。Orca 的 Run 负责持久标识和收件箱，调度另有执行者，旧 run 命令已停用 |
| 项目默认值 | [项目配置](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/docs/site/content/docs/model/orca-yaml.mdx) | 记住项目测试方式和常用资料，展示来源。仓库声明只提供建议，执行命令和写权限需用户授权 |
| 用量与通知 | [用量和重置时间](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/docs/site/content/docs/agents/usage-tracking.mdx)、[通知与静音](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/docs/site/content/docs/notifications.mdx) | 额度管家分列原生消耗、外部执行和未知费用。只展示提供方实际返回的额度，支持按工作静音、稍后提醒，合并重复完成通知 |
| 历史与恢复 | [会话历史](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/docs/site/content/docs/agents/session-history.mdx)、[跨工具交接快照](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/ai-vault/session-handoff-snapshot.ts#L58) | 先支持找回原消息和已选材料，清楚提示是否真的恢复执行上下文。不给插件增加扫描其他工具全部会话的权限 |
| 浏览器、设计和桌面 | [元素定位示例](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/docs/site/content/docs/recipes/design-mode-fix.mdx)、[电脑操作](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/docs/site/content/docs/cli/computer-use.mdx) | 接收用户明确选择的截图、定位信息和验收前后对照。浏览器、模拟器、终端与操作能力由可用的宿主工具承担，独立授权 |
| 远端与手机 | [移动伴侣](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/docs/site/content/docs/mobile.mdx)、[跨机器群组限制](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/docs/site/content/docs/bots/index.mdx#L70) | 优先让已有网页端适应窄屏，先做只读进度和待处理导航。未验证远端停止、撤权和结果归属前暂缓跨机器协作 |

## 五、连接器和自动化需要单独处理的边界

**可借鉴的产品设计**是把「谁发起」「以谁的身份操作」「在哪个会话执行」「结果送到哪里」「结果是否再唤醒 Bot」分别展示。即使外部来源都叫 GitHub，不同组织、仓库和授权账户也要能辨认。

以 PR 的 CI 为例，第一步只把失败事实关联到研究员的原任务，第二步由用户点击生成派工草稿，第三步核对目录、提交和文件权限后交给 Codex。用户试跑规则时只显示本地结果。原群失效或负责成员离群就暂停，不改投私人会话，不向外部线程自动发消息。

| 已有基础或限制 | 设计影响 |
| --- | --- |
| DSH 已有 [连接器分配和检查](../../packages/dsh-bot/src/host/connectors/service.ts#L238)、原生凭据与 MCP，Codex 主聊会主动禁用 MCP 等额外能力 | 分引擎标注已配置、可见、获准和暂不可用。连接测试成功后给出只读试问草稿 |
| DSH 已有 [原生日程与条件跟进](../../README.md#L104)，专项的定时桥曾有 [冷恢复限制](../dsh-api-notes.md#L2028) | 先复用现有能力。新增桥接前需证明重启、重入和过期会话都不会重复执行，不能将旧版结论外推到所有版本 |
| [当前 IM 服务](../../packages/dsh-bot/src/host/im/service.ts) 明确未开放收发；Orca 部分外部请求经过其云服务，团队共享也有账户开关 | 不把连接器已配置当作外部可用。先做来源与授权预览，再选一种确有需求的渠道，单独验证身份、幂等和撤权 |
| 共享 Bot 会动用拥有者的资源。Orca 部分事项的默认可见视图建立在信任团队成员的前提上 | DSH 保留逐条授权、群回传审核、项目写入确认和按创建代际隔离。分享配置不复制账号和访问权 |

依据　[自动化执行与回传目标](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/automation-bot-target.ts#L25) · [手动试跑](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/automations/bot-automation-launch.ts#L136) · [连接器清单](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-connector-entries.ts#L48) · [群成员校验](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-group-automation-run.ts#L34) · [共享开关](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/team-share/team-sharing-switch.ts#L1) · [事项受众边界](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-item-access.ts#L1)

## 六、建议按三个版本验证

### 第一版　减少找入口和猜状态

1. 研究员概览、Bots 待处理和群内待办使用同源摘要。先适配原生交互、主动跟进、群待审、Codex 回执四类来源。来源停用与查询失败要分开显示。
2. 原回复增加证据来源和「查看这次执行」。首版即使只有模型自述也能明确标注。两个执行器路径分别验证结构化事件后，才按能力增加文件和命令详情。
3. 群输入框预览本轮响应者，显示与消息可见范围的区别。首版不改变原路由策略。
4. 在已有引擎菜单显示当前权限与资料范围，启动异常时给出准确的恢复入口。

**验收场景**　研究员接到分页修复，群里同时有一条私有结果待确认。打开首页能分别回到原处，刷新不增加执行次数。终止一轮后不显示成功。只收到模型文本时不能写「独立复测通过」。群成员失效后不能误发。冷启动恢复记录不恢复写授权。

**首批可交付范围**　先用三份真实样例核对字段能否取得，包括一条失败的单次派工、一条有文件编辑的主聊、一条等待用户回复的群消息。确认挂接位置、去重与权限后，只发布「需要你处理」和「查看本次执行」两个入口。证据采集、群预览和诊断各自验收，不互相阻塞。

### 第二版　支持验收、返工和交接

给需要跟踪的任务补充完成条件、执行尝试与证据关联。在原结果上选择行段批注，生成返工草稿。允许明确指定已有任务、队友和原问题。增加同阵容新讨论与按项目过滤。

**验收场景**　同一项分页修复先失败后修复，两个执行记录都可查，用户只看到一个待验收事项。切回 DSH 后状态查询不带正文，引用预览可取消，原文撤回后禁止继续引用。新的讨论没有旧讨论的私有材料和授权。

### 第三版　让高频工作可以复用

补齐三个小镇模板，增加只读建议、增量记忆整理、绑定具体提交的 CI 跟进。按实际需要验证新执行器，列出每个执行器的聊天、停止、恢复、文件授权、证据、用量能力。对未验证能力隐藏或说明原因。

**验收场景**　安装模板不会启动后台任务。相同 CI 事件重放多次仅保留一条建议。切换提交、移除成员或撤销连接后旧授权失效。用户没开启模型巡视时，查看首页不产生调用。

### 暂不扩大的范围

保留当前 Codex 主聊切换与单次派工确认。暂缓自主编码派工、群直接派工、自动创建和清理工作树、自动合并、全量跨会话记忆、托管中继、手机端及完整 IDE。以后若要并行改码或让 Bot 自行调用执行器，单独评估额度、权限、重复执行与中止语义。

## 七、实现时优先复用什么

| 需要的能力 | 复用入口 | 仍需验证 |
| --- | --- | --- |
| 原消息展示和交接 | DSH 的 `conversation.chat.node`、会话绑定和 `setDraft`，[现有回执与草稿说明](../dsh-api-notes.md#L3) | 在不同客户端定位到具体历史消息的能力，失效时退回原会话 |
| 个人与群的待办 | 现有 [待办](../../packages/dsh-bot/src/client/pending-work.tsx)、[右栏](../../packages/dsh-bot/src/client/components/BotRightPanel.tsx)、[群执行面板](../../packages/dsh-bot/src/client/group-execution.tsx)、DSH 原生提问与审批 | 不同来源能否提供同一工作的稳定关联。只关联可证实的记录 |
| 项目证据 | 现有工作区证据与验收组件、[原生子代理绑定](../../packages/dsh-bot/src/host/external-dispatch/bound-activation.ts)、Codex 线程事件 | 两种路径分别在 rc.2 和 rc.5 核实字段、脱敏、截断、撤权与重启 |
| 任务延续与费用 | [跟进定义](../../packages/dsh-bot/src/shared/proactive/follow-up.ts)、[任务费用投影](../../packages/dsh-bot/src/host/proactive/task-cost.ts)、原生会话查询 | 自动跟进条件、外部费用和授权的有效期，不能用未知值填零 |
| 项目与群并发 | DSH 工作区登记、现有群路由和 Supergroup | 工作区登记不证明具备 Git 工作树创建、回滚和清理能力。新流程独立验证后才开放 |

## 调研口径

以指定的本地 Orca 1.4.214（`a3129cf48e0`）及 DSH-Bot 0.7.8 当前工作区（`f575cbe` 加未提交改动）为准。Orca 链接固定到读取的提交，引用含实现、仓库内产品文档和测试用例。DSH 原生能力参考项目接口核实记录和已安装的 `0.2.1-rc.2` 公开包说明。本机预期的 `deepseek-harness` 参考源码目录不可用。涉及 rc.5 的既有结论以对应验证记录为限。

本次为静态对照，未运行 Orca，未针对新建议进行客户端实测。原有 [Orca 工作台提案](orca-bot-workspace-proposal.md)、[两期实施方案](bot-external-agents-roadmap.md) 和 [统一主聊验收](../verification/unified-bot-main-chat.md) 继续保留。这里的排序供决策使用，不改变原有审批或派工策略。
