# DSH API 核实记录

## 2026-12-31 · 群会话重复初始化

- 群首次创建需要真实的无模型回合。普通恢复时，`agentPresets.inspectCompositions(agent.ctx)` 读取当前 Agent 所在的原生预设版本及其活动模块。公开返回项为 `id`、`modules[].moduleName` 等。锁定的 `0.2.1-rc.2` 与日常 `0.4.0-rc.2` 都提供该接口。只接受唯一的群预设和该插件自己的群守卫。查询失败会回到原生一次性初始化许可流程。
- 用首个建群操作、群创建时间、首个完整回合与最新回合、空收件箱、原生工作区归属和固定标题共同核对。已有独立执行目录且无需改名、修复或移动时，只核对持久化。刷盘后检查原生事件序号、Agent 实例和群状态。校验失败不会发布新入口。未增加群成员、模型权限或新的接收通道。见[回归用例](../packages/dsh-bot/tests/integration-groups.spec.ts)。

## 2026-12-31 · 重载插件对原会话的影响

- `sessionController.resolveAgent(id)` 可以返回仍由宿主管理的原生 Agent。插件更新后，不能假定该操作会重发 `agent/created`。在 `agents.get(id)` 仍指向该对象、本代 Bot 主会话身份一致但插件上下文已撤下时，引擎核对会作废预览并返回 `main-not-attached`。没有凭历史会话指针补授工具或写入权限。原生 `agentPresets.select` 仅用于首轮尚未开始的会话。见[桌面记录与条件复现](acceptance/bot-computer-feishu-2026-12-28/desktop-rc2.md)。
- `sessionTitle.get(session)` 可读取已加载会话的当前标题和来源。只有 `source.kind === 'user'` 且标题完全匹配时复用该值，仍执行原生刷盘、核对会话身份并监听后续改名。自动命名、无来源或标题不一致仍通过 `sessionController.rename` 固定标题。冷会话的目录查询继续读取既有投影。

## 2026-12-30 · 日常 DSH 0.4.0-rc.2 与群聊归类

- 日常客户端从 `0.4.0-rc.1` 升到 `0.4.0-rc.2`。原包仅声明前者，新宿主在插件页明确显示「未运行」和版本不兼容。对照两个经签名校验的应用包，开发依赖中两版都能找到的 56 个 DSH 包的公开导出声明一致，其中包括全部 13 个 DSH peer。核对工作区、会话、会话持久化、会话控制器、Agent、子代理和子进程这 7 个包的 106 个 JavaScript 文件，内容相同。发布与本机引擎白名单仅增加这个确切版本，开发依赖保持原始锁定。通过版本检查后还需分别验证运行行为。
- `workspaceRegistry.resolveBySession` 读取侧栏归属，`Workspace.createdAt` 是原生工作区登记时间。已有归属优先。对群会话，只有群根、建群操作 ID、群创建时间、首个创建回合与登记时间都相符才整理。通过已有的目录标记校验托管群，外部目录另做规范路径与项目隔离检查。创建和恢复均在无模型的初始化回合结束后处理，无需再开一个会话。
- 继续用 `environments.get`、`mainDirectory`、`environment/change` 和原生日志读写租约保留私有环境。原生 `detachSession` 与 `attachSession` 分别落盘，单独记录待处理的会话，失败先尝试回挂。只有原工作区为空且目标归属完整时才注销登记。群删除只解除自己的会话关联。没有独立环境能力的旧宿主保留路径绑定行为。见[群聊回归](../packages/dsh-bot/tests/integration-groups.spec.ts)和[会话归类回归](../packages/dsh-bot/tests/bot-workspace-placement.spec.ts)。

- **原生工作区与环境的关系**　日常 `0.4.0-rc.2` 上注销原工作区也会移除该工作区的环境登记。归类前先在原生会话中保留环境选择。复查移入 Bots 的 9 个群和其他转移会话时，原始目录与事件前缀未变。清理群之前记录原生登记身份，清理后校验原对象、环境以及剩余会话。用户改名或在同一路径重新登记时保留该工作区。见[实机数据](acceptance/bot-computer-feishu-2026-12-28/desktop-rc2.md)。
- **Codex 核对和切换**　启动阶段超时向客户端返回 `codex-start-timeout`，与用户主动取消、配置变化区分。原引擎继续有效。通过既有错误码处理和本地化文案呈现，未增加 DSH 服务或权限。

## 2026-12-30 · 新建 Bot 与多人群聊

- 桌面 DSH `0.4.0-rc.1` 的目录查询继续使用 `@deepseek-ai/dsh-api-session-controller` 的 `SessionSummary`、`sessionController.list` 与 `projections`。列表只用于寻找旧版未绑定的根会话。已经绑定的主会话仍按原生 ID、Bot 创建时间、父子关系和有效预设核对。每次目录查询单独取列表，失败可以重读。显式打开不沿用先前的列表。
- 只读查询已命名且没有激活的旧会话，验证通过后不再重复读取同一投影。写入绑定、改名、恢复、会话激活或打开时仍核对当前身份。用真实的原生会话存储和虚构数据测量。模拟停用预设、查询时激活和同 ID 重建的测试见 [主会话用例](../packages/dsh-bot/tests/main-session.spec.ts)。
- Host 判断能否派发时，用插件内的 `presetStatus()` 读取当前模板和预设。用于界面的 `status()` 仍返回主会话状态。未增加 Remote 方法或权限。群里显示飞书标识只说明成员有绑定，群聊的访问授权与飞书收件规则独立。

## 2026-12-28 · 空项目首测的工具切换

- 在 0.4.0-rc.1 桌面端，群模型选择器显示 DeepSeek-V4.1-Flash，本机该路由的原生 `request/context` 与 `assistant/message` 记录为 `deepseek-account/deepseek-flash`。界面名称和供应商标识要分别记录。其他安装以实际配置为准。
- 排期验收复现了写入后只报告缺少命令工具的情况。第二步的原生工具表已列出 `bash`，没有命令调用或审批事件。工具可见性、真实调用、成功回执分别核对，不能从模型描述推断审批被拒。
- 继续用既有的 `tools.restrict` 和 `setSandboxMode`。空项目首次验收的临时限制按写入、运行两步切换。插件在原生写入结束后将工作会话收紧到只读。只有文件摘要一致且上层原本提供 `bash` 时，才将临时限制从 `write` 换到 `bash`。其他继承工具保持隐藏。插件不运行测试命令，实际调用仍受固定命令、文件摘要、目录、沙箱与审批检查。缺少回执不能派发返工。

## 2026-12-27 · Desktop 0.4.0-rc.1

- 0.4.0-rc.1 公开的 `@deepseek-ai/dsh-api-session-controller` 已无 `inspect`。群评审用量核算在旧宿主优先使用原接口，失败时保留原异常。在新版宿主，已挂载会话使用 `ctx.sessions.get(id)` 的 `header` 和 `snapshotEvents()`。冷会话通过 `ctx.sessionPersistence.open(id, 'read')` 读取 `header` 与 `read().events`，在 `finally` 中关闭。若读取期间会话重新挂载，需核对 ID 和创建时间。不会经由 `resolveAgent` 激活代理。会话身份、消息来源或用量记录不完整时仍按未知处理。
- 在隔离 Host 上通过 `scripts/proactive-bot-workflow.mjs` 的 `--group-follow-up` 向三个群评审调用分别提供 60 Token 合成用量，另外两次尝试不提供用量。适配前，0.2.1-rc.2 记录 180 和 2 次未知，0.4.0-rc.1 记录 0 和 5 次未知。验收要求再次核对冷恢复后的用量和未知次数。

- 隔离宿主实测，0.4.0-rc.1 生成的 `workspace` 存储版本为 3，0.3.0-rc.5 读取它时拒绝启动工作区服务。跨版本回退要用原宿主和升级前的副本。用原 0.9.0 安装包在 0.4.0-rc.1 直接加载也会被拒绝。验收脚本不添加版本豁免。
- 在此版本的原生 Bot 工作区中，`sessionController.fork` 可以创建有历史的分支。分支不具有 Bot 主会话身份，即使带有有效的群引用也不能代替主会话调用该 Bot。新旧两代分支、无引用的分支、成员撤销与重新入群使用隔离的合成消息分别验证。检查原生拒绝原因和模型请求计数。
- 兼容性验收从仓库根用 `scripts/dsh` 调用 CLI，`DSH_HOME` 指向仓库的 `.dsh-dev`。多宿主脚本显式选择 `desktop040` 时，将 `DSH_BOT_DSH_BIN` 指向相应 CLI。旧基线和桌面版检查分别校验真实版本，桌面兼容性检查不改变开发依赖。

- 0.4 的公开 `SessionRetainOptions.facets` 将事件连接与对话装配分开。群成员执行卡片与统计共用子会话引用，展开和右栏都使用 `facets: { conversation: true }`，继续只显示原生 Chat 可见节点。仅保留连接时，隔离浏览器中即使已有执行记录，Chat 快照仍可能为空。
- 角色与记忆冷启动回归应安装打包后的插件。0.4 桌面宿主会为实际安装的插件提供公开的 `dsh-session-store` 和 `dsh-session-data`。本地工作区软链接加载时无法解析这两个模块，历史清理核验会以 `unavailable` 停止。
- 使用已注册的 `agent/turn-stopping` 和 `agent.steer` 提醒仍在执行的原负责人。只接受当前派单、当前轮次和已核对的单条群请求，忽略外部同名来源。无工具调用时最多提醒一次。原生工具调用、成员校验与审批流程仍决定是否派单。群内文字不构成派单回执。
- 独立文字评审发言复用 `agent/turn-stopping` 和 `agent.steer`。`dsh-bot-speech-reminder` 只用于本次发言，校验当前绑定、发言阶段、派送 ID 和整条消息。出现审批、工具尝试或其他输入后不再补问。主持、裁决和普通问答均不注册此提醒。
- 对空项目首次实现、限定文件的返工和独立验收，沿用同一停轮事件和当前工作 Agent 的绑定。未调用工具的文字回复可在本次尝试中收到一次提醒。工具拒绝、取消和失败时不借此重试。验收以原生执行记录和文件摘要为准。
- 0.4 会在既有主会话中追加更新过的 system 片段。检查角色更新时，应核对最新的角色贡献和当前系统提示词装配结果。历史 system 片段仍可能包含旧角色。已用隔离模型核对同轮更新和冷启动恢复。
- 0.4 的 `ctx.tools.setRoot` 在组装目录时禁止递归读取同一个工具服务。连接器运行状态汇总会统计工具数量，不能在这个回调内调用。改用注册时保存的工具定义与当前 Agent 的注册视图比对，并检查连接器分配和生效版本。已复现并复测两个 Bot 分别绑定同名本地 MCP 服务的冷启动。
- 启用记忆出口检查时，Bot 私聊的每次跨 Bot 传递单独核验授权。一次授权不会跨进程恢复。已持久化但尚未处理的原生收件箱输入等待用户继续，不因重启主动唤醒。私聊转交的工作轮不能借用接收方的任意本地工具或 MCP 连接。
- 群删除验收必须将原生 JSONL 会话放在隔离 DSH_HOME 的 sessions 目录。把会话根指到外部目录时，删除会返回 recovery-needed。已核实同名群操作与原生会话一起按身份区分，未放宽路径检查。

- 该宿主在插件详情中明确将原 `>=0.2.1-rc.2 <0.3.0` 声明判为不兼容。本次为 engines.dsh 和运行时 DSH peers 并列增加精确的 `0.4.0-rc.1`，不调整开发依赖或将范围扩大至其他 0.4 版本。
- 公开的 @deepseek-ai/dsh-workspace 0.4.0-rc.1 将工作区主目录移到默认环境。通过 workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId) 解析。对旧记录保留 path 读取，无法解析或两个来源冲突时不绑定、不清理。
- 核对公开 npm 包 `@deepseek-ai/dsh-client-ui-input-trigger@0.4.0-rc.1` 和 `@deepseek-ai/dsh-client-input-trigger@0.4.0-rc.1` 的 client 入口。前者保留类型和菜单，运行时构造函数由后者导出。只在旧入口缺少构造函数时，通过 DSH Client 平台模块表延迟加载后者，复用原生 InputTriggerService、InputTriggerController 和独立的群作用域。两种入口都不打入插件包。原 0.2.1-rc.2 开发类型不变。
- 隔离 0.4.0-rc.1 浏览器复现旧调用导致 conversation.composer 崩溃。适配后验证中英客户端打开群、收件人变化保护草稿、确认后单次发送和回复。该检查只使用本地合成模型。

- 对比公开 npm 包 @deepseek-ai/dsh-subprocess 在 0.3.0-rc.5 和 0.4.0-rc.1 的 src 目录，源码相同。按安装清单中的 dsh-subagent 版本识别本机直连，保持 executable 校验、试运行和授权检查。跨宿主指纹只用于请求新的确认。

## 2026-12-27 · 原生停轮事件与验收提醒

- 已核对锁定的 `@deepseek-ai/dsh-agent` 公开类型 `Agent`、`agent/turn-stopping`（`lib/types/runtime-types.d.ts`）和 `@deepseek-ai/dsh-llm` 的 `createUserMessage`。在工作 Agent 的 Context 注册监听并随绑定释放。事件只表示模型即将停轮，`agent.steer(message)` 可追加一条本轮输入，工具仍由模型选择和宿主执行。调用 steer 本身不产生验收证明。
- 只对已验证的单条转交、已有固定测试套件、未尝试执行且没有审批事件或阻断的文本收尾提醒一次。首测还须已有写入。提醒通过 `MessageSourceMap` 声明来源，按当次套件对象、完整消息比对，不能当通用环境消息使用。进程重启不复用内存中的提醒。缺失原生执行回执仍按未核实处理。
- 独立验收已失败且总管核准返工时，若开发成员在首次读文件前以纯文本收尾，可通过同一停轮事件提醒一次。独立来源 `dsh-bot-repair-reminder` 只在当次存活的开发绑定上按完整消息校验，有工具尝试、审批、用户补充或阻断即跳过。提醒不代调工具，不扩大写入范围。交回的实现还须与失败时记录的文件摘要不同，后续仍由原测试者执行。
- 在桌面版 0.4.0-rc.1 上，已结束的工作会话可能在原生 Chat 快照中没有工具详情。成员执行详情复用公开的 `SessionBinding.eventSource`，只在可读子会话上订阅当前输入的结构化工具事件，以补充权限拒绝提示。切换成员或卸载时释放订阅。此显示不构成新的授权，也不将聊天正文视为拒绝凭据。
- 桌面遮挡时页面可能仍报告 hidden。Client 对有订阅且处于 accepted / running 的会话保留低频查询，回到空闲或取消订阅即停止。原生点击没有带来可见性变化时，可触发一次限频刷新。未修改 DSH 窗口或系统休眠策略。

## 2026-12-26 · 持续监督的单次派单与实测回执

- 沿用公开的 `system-prompt/assemble`、`llm/stream`、`Session.snapshotEvents()` 和原生工具注册、审批。锁定包没有强制指定本轮某个工具的通用选项。对已核验的单一群转交，复用既有请求投影，保留完整原文及其身份。首次派单和配对返工只展示已注册的 `group_message`。自主开发的独立验收在首个已授权请求中只展示已有的 `bash`，后续工具调用仍由 DSH 原生循环处理。没有相应工具或输入校验不符时不做此投影。纯观察及只汇总时不需要工具。授权、调用和是否已派出仍以原生执行记录为准。
- 在 0.3.0-rc.5 桌面版实际观察到群输入后仍有 `agent-instructions`、`runtime-context`、`skill-catalog`、`time-context`。这些已知的原生补充不切断同一步的工具回执。新的实质性输入和轮次边界会切断匹配。按工具调用编号匹配前台 bash 结果，进程非零退出和明确失败不能被无关的成功输出覆盖。具体范围与验收见[单条开发需求实测](design/refactor-082/14-autonomous.md)。

## 2026-12-26 · 群独立短答的模型请求

- 在锁定的 0.2.1-rc.2 发布包类型中，`agent/request` 只调整调用配置，不能改写已派生的消息。实际部署使用同一套公开的 `llm/stream` 链和 `GenerateOptions.messages / tools / toolHistory`。会话和授权按原包核验。沿用 `ToolReplay` 的一次性副本，在原授权租约内经 `this.stream` 发出，校验撤销状态、取消信号及原消息。没有额外的求解或纠错调用。工具执行后的下一步仍由 DSH 驱动。
- 仅对绑定中的单条已准入 `agent-message/relay` 检查父会话、消息 ID、内容摘要、问题 ID、用户来源、空历史、无附件及原生 `runtime-context` 内的固定权限提醒。0.2 的类型未声明此新版来源，缺失时回到完整请求。保留原角色、来源及宿主提醒，原题始终在用户层。只有符合短答条件的第一步清除副本中无关的工具声明及对应的历史工具更新。独占只读工具请求只能从原有定义中选出一个，缺失或重名时沿用原请求，不创建工具、不改工具执行授权。
- 原生 `llm/adapters-updated` 监听由当前 agent 的 effect 回收。注册表更新后停用该工作会话的简化，副本交接时发生变更则拒绝派发。没有修改 DSH 配置、模型选择策略、采样参数或公开依赖。锁定参考源码目录在本机不可用，接口依据仓库锁定的发布包与本机 DSH 桌面实测分别核对。见[同模型对照](design/refactor-082/11-model-comparison.md)。

## 2026-12-26 · 群任务目录与单次回答格式

- 继续使用本插件的 `dshBot.groups/historyPage`。目录查询可带 `{ scope: 'directory', taskPage: true, throughSeq, beforeTurnId }`，仅在选择该协议时返回与 `view.messages` 等长的 `taskNumbers`。原生会话的已发布用户输入决定编号。旧协议的严格 `GroupView` 不加字段。普通群不随标题拉取每轮正文与回执，负责人任务簿按根任务截页，并保留同一根下的补充和执行状态。
- 复用原生会话事件、可见性投影、成员版本、快照上界和回执游标。客户端验证组、输入、编号、根任务、快照及相邻分页。旧服务首次明确不支持方法或对该端点的查询参数报告不兼容时，才允许旧目录路径。权限失败、损坏数据和中断不能触发放宽读取。统计和活动沿用各自的读取方式。
- 适用的群工作者在所属 agent 的 `systemPrompt.context` 注册格式提示，使用 `interpolate: false`，随原生命周期解除。仅传递识别出的格式类别和字数，不把问题、范例答案或用户原文提升为系统指令。访客、自动群、补充输入或失效绑定不能复用这段提示。对无历史、无协作任务、无职责及无附件等条件同时满足的独立短答，仅保留原题里的格式要求，避免上下文重复提示。该接口没有强制约束解码的保证。
- 实测边界见[第三批协作简化与验收](design/refactor-082/10-verification.md)。万轮数据来自隔离环境，日常 macOS DSH 另有实际发信、搜题、定位和联合复核验证。

## 2026-12-26 · 群发送预检与原生消息恢复

- `dshBot.groups/previewSend(group, input)` 是本插件的 owner Remote。普通群的用户消息先在原有队列中计算成员顺序、联合复核方和上限，返回版本化的 `decision`。客户端比对草稿中的对象、预期接收人及顺序，发送时传 `expectedDecision`。Host 在受理时重新计算并在写入前再核对。预检不会创建消息、消耗投递额度、授予权限或替代最终审批。
- 旧 Host 首次明确不提供该端点时沿用旧协议。已经协商成功后端点消失、响应损坏、取消或断线都不能作为放弃校验的依据。收件范围变化时保留草稿。已发送但结果不明时按原操作 ID 查询 `operationReceipt`，不得换一个 ID 重投。超级群、记忆操作、来宾和跟进继续使用各自的校验。
- 原生消息节点可能先于群编辑器挂载。初次读群时参考本插件现有的 `dshBot.automation/status`，只在启动中有限等待，最后以群服务实际读取为准。复用已注册的轮询目录、`historyPage` 和原生 Session。消息行先等当前页和共享的历史页，再按需补查引用。群身份、根会话及成员版本必须匹配，不能跨版本复用已呈现内容。
- 原生 Session 继续管理事件、滚动和定位。Host 新索引只记录群、轮次和投递之间的关系，不保留原文或权限判断。读取时重新应用可见性规则。无新增 DSH 包或内部模块依赖。运行结果见[第二批验收](design/refactor-082/09-verification.md)。

## 普通群的明确联合请求

群主在普通群直接点名一位成员并明确邀请另一位具名成员共同执行任务时，Host 在用户输入准入时识别这对成员。复用当前群原文、投递队列、子会话和结果审核。合作方先执行，被点名者只在已发布的本轮报告可见后复核汇总。两个投递分别消耗一次自动执行额度。没有引入新宿主 API，也不从旧聊天、工具输出或成员回复提取新授权。

该路径沿用群成员代际、委派权限、工作区隔离及单次发言审核。未获准的报告不会送给汇总者。缺少结果、明确报告受阻或拒绝回传时，任务不能标为完整交付。多位明确 @、私聊、来宾、附件、轮询、受监督任务以及外部执行引擎发起的请求继续走原有路径。

## 2026-12-23 · 群成员投递、工具和回传

- 群聊的收件人由当轮指令和当前成员身份决定。输入中带明确转述标记的引用行不应重复唤醒被引用成员。成员变更后继续使用当前读者获准读取的群副本。旧副本被过滤时，在请求中设置 `earlierContentOmitted`，不补传旧内容。
- 运行中的补充说明沿用 `subagents.prompt` 的 `delivery: 'steer'`。桌面 rc.5 实测其收件箱来源是 `user`，由 `rpcId` 对应本次补充的请求标识。群输入获准后才为目标工作登记正文摘要，校验原生消息 ID 并保留已消费凭据供后续步骤复核。若同一次执行取出后又退回该输入并以 `blocked` 结束，只结算可核实来源的执行，保留群内原文和无关队列。
- 自然群的 `group_message` 应先于工作区读取。受记忆保护限制时，跨成员发送和联网工具会随读者范围收窄而关闭。同一轮内允许正式交接的首位发言者，在明确未发出、用户要求派发且有当前群发言授权时，可以通过最终回复的定向交接语法继续。群成员身份、授权、预算与停止状态仍在实际交接前核对。已接收的 `requestReply` 若等待一次性审核，只在批准原回复后按原回执恢复回传。拒绝和普通发言都不会派生新任务。
- 复用 DSH 的 `job/registered`、`job/settled` 和 `agent/inbox/spliced` 校验本成员的后台完成通知。只接受原始调用、会话、当前投递、私有读者与通知正文都匹配的回执。纯设置修改无需临时把群置于恢复中。原生 `turn/end` 的明确记忆准入中断和工具拦截单独显示，普通模型拒答不会被推断为清理失败。
- Desktop 0.3.0-rc.5 中 Web 工具可能在 `agent/created` 后才对模型路由可见。群成员和访客在 `tools.restrict` 中保留已注册的 Web 候选，实际调用仍受原生注册、身份、路由和授权检查。受限子任务中宿主直接注册的桌面工具不受继承工具掩码影响。用独立 Agent 作用域的 `tools.setRoot` 和公开的 `@deepseek-ai/dsh-tools/pipeline` 原生目录过滤，保留自定义执行器、原有守卫和最终目录检查。
- 隔离 Host 已覆盖群内接力、文件、模型切换、逐项授权、记忆保存和主动复核。脚本中的模型为受控适配器。真实模型结果单独记录。

## 2026-12-23 · Desktop 0.3.0-rc.5 本机执行引擎

- 核对 macOS arm64 桌面包中的 `@deepseek-ai/dsh-subagent` 和 `@deepseek-ai/dsh-subprocess` 均为 0.3.0-rc.5。本机执行仍使用公开的 `subprocess.resolveExecutable` 和 `subprocess.spawn`。仅增加该宿主版本，保留平台、服务、程序摘要与账户检查。官方扩展的独立校验表不变。
- 同一本地程序从 rc.4 升到 rc.5 后需要重新确认群授权。上一版指纹只供确认界面识别，不能用来执行任务。

## 2026-12-23 · Bot 工具结果与队友消息的跨模型回放

- DSH 的公开 `llm/stream` 监听器收到冻结的主循环请求。某些提供方遇到工具调用与真实结果之间的 user 角色展示消息，会先为未收到结果的调用补一条失败结果。之后同一 ID 的真实结果就成了重复结果。桌面 0.3.0-rc.5 的旧会话中可见这个顺序，切换到严格校验的模型会报 400。
- Bot 只处理自己已准入的会话。在本地回复、技能与工具守卫之后，按 `tool-call.id` 与 `toolCallId` 一一核对完整批次。如果中间只有发往或来自本会话、满足插件消息结构的队友记录，就按原相对顺序先放工具结果、再放展示消息。保持原会话、所有消息对象、工具历史、模型路由和原生请求不变。遇到真人输入、其他来源、缺失或重复的结果就保留该批次原样。
- 需要调整顺序时由监听器通过公开 `LlmRuntime.stream` 发出冻结副本，原调用不再调用 `next()`。副本不打主循环标记，仅在原请求租约内按对象身份复核一次，沿用原请求的取消信号并通过宿主适配器。Timeline 继续记录原主循环前缀，带会话历史的 Timeline 和压缩请求也在原准入通过后调整相同批次。正常批次和其他会话仍走原链路。隔离测试见 `tests/tool-replay.spec.ts`。

## 2026-12-20 · Antigravity CLI 1.6.1 和本机账号

- 继续使用 DSH 公开的 `subprocess` 服务，运行经过摘要校验的 `agy`。仅打开入口不启动检测。没有配置密钥时，由 `agy login --status` 联网核验现有 Google 登录。插件仅从成功的标准输出构造账号摘要，失败或无法识别身份时不建立连接。密钥来源仍单独使用离线目录探测。
- Google 登录通过 `@agentclientprotocol/sdk@1.4.0` 的 `ClientSideConnection.listSessions({ cwd })` 检查临时目录，要求空列表且无后续页，再调用 `newSession`。不调用交互式认证或读取日常聊天。密钥路径按 `gemini-api-key` 单独认证。每次启动使用独立的 `--gemini-dir`，`--app-data-dir` 使用相对名。保留沙箱并拒绝工具授权。
- 标准 SDK 的 `NewSessionResponse` 不包含 agy 扩展字段 `models`。通过公开的 `ndJsonStream().readable` 在解析前只记录该会话的模型 ID。只展示同时匹配基础模型与返回列表的推理等级。通过 `setSessionConfigOption` 依次确认模型和 `thought_level`，持续检查 `default` 权限。
- 在 macOS arm64 和 Desktop 0.3.0-rc.4 上，已用现有登录实测模型目录，通过编译后的 Host 与实际 Desktop 确认非默认模型与推理等级。没有启动登录、发起推理或配置 Claude。详见[实测记录](acceptance/2026-12-20-agy-login.md)。

## 2026-12-19 · DSH 0.2.1-rc.2 与 0.3.0-rc.4 的旧功能回归

- 只需要工具名或判断工具目录是否为空时，0.2.1 使用 `tools.schemas(agent)`，0.3 使用 `tools.getAll(agent)`。必须传入实际执行的 Agent，读取它所在作用域的工具。目录缺失或读取抛错时直接报错，避免把无法检查的子任务误判为没有工具。旧版执行器投影仍用完整的 schema。
- 0.3 的子任务中断使用 `subagents.interrupt(childId, { kind: 'ancestor', agent })`。调用没有布尔回执，验收通过子任务请求被取消、并发任务未被中断以及最终回投次数判定。转发消息按 `agent-message` 的 `relay` 来源识别。群成员每一步执行前由插件同步群根会话的审批策略。群轮次空闲和成员投递成功分开核对。
- 0.2.1 的 `schedule.list({ sessionId })` 已按会话过滤，记录本身不含会话 ID。0.3 创建时分别传入 `timing`、`target` 及调用方，核对 `list().items` 中的目标会话。实测旧版调整触发时间和新版 `schedule.run` 均收到投递，Bot 的日程投影进入 `responded`，随后还能接受人工委派。
- 0.3 桌面首次挂接工作区时，实测新会话的原始头已是 Bot 预设，但标题事件之前又出现了切回默认助手的 `agent-preset/selected`。在写入绑定和标题之后再次核对。仅带 Bot 创建时间的精确打开可以复用空白主会话恢复，仍核对原始头、现有绑定、活跃身份、输入队列和历史。只传 ID、已有输入或切到了其他预设时保持拒绝。
- 升级为自动协作群的场景由 `bot_delegate` 发起共享任务，再由 `bot_supergroup` 启动群协作。实测保留原任务 ID 和累计调用次数。定向 `bot_message` 具有单独的接收人范围，不能依赖它授权更多成员阅读私聊内容。
- 在仓库根设置 `DSH_HOME="$PWD/.dsh-dev"` 和 `DSH_BOT_ARTIFACT` 指向待验收的本地安装包。运行 `node scripts/desktop-compat-runtime.mjs --mock-only` 使用隔离的 Mac 桌面实例。追加 `--cli` 通过 `scripts/dsh` 验证指定的 CLI。两条路径均使用受控模型，按场景独立配置，冷启动复用同一场景的持久化数据。另用已登录 GLM 实测新旧主会话隔离、群默认与成员选模、跨 Bot 执行中补充及完成后拒绝直接唤醒。

## 2026-12-18 · 普通群的回复选择和成员上限

- 群聊输入框复用 DSH 公开的 `Menu`、`Button` 与现有 Bot 头像。菜单勾选项表示这个群保存的默认回复人，按钮预览当前消息的回复人。明确 @、回复成员消息和全员轮次优先，选择回复人不产生隐式 @ 或写入授权。
- 新增仅 owner 可用的 `dshBot.groups/setReplyMode`，使用 `expectedRevision` 核对群版本。指定成员按群成员 ID 保存。移除该成员后切到仅提及模式，避免广播给其他人。清除选择后恢复群原来的路由规则。发送时先处理幂等重试，再核对 `expectedReplyMode`，避免其他窗口改过设置后误发。
- 仅提及模式下，未指定对象的普通消息写入群历史即完成，无成员执行、模型调用或执行详情。普通群默认成员上限和单轮上限均为 16，默认成员并发仍为 4。宿主显式配置的较低限制继续生效。自动协作群沿用原有规则和独立上限。
- 隔离验证使用 DSH 0.3.0-rc.3 Web、打包插件、工作区已安装依赖和本机回环模拟模型。2 人与 16 人群的亮暗主题、窄屏滚动、临时指定、跨窗口恢复和静默发送通过。16 人全员回复后冷启动保留设置与回执，没有重复模型调用。本轮未更新日常客户端或调用线上模型。

## 2026-12-17 · 执行引擎登录核对

- 复用现有执行引擎管理接口和 DSH subprocess。Codex 和 Claude Code 的上次登录核对结果与时间只保留在当前宿主内存中。重新检测和核对其他程序不会主动触发登录检查。切换程序或配置后，原结果不再用于新连接。关闭引擎或重启后需重新核对。用户在终端改变登录状态后，可在页面重新核对。Codex 返回 API key configured 时只标记本机已配置 API 身份，不显示密钥片段，也不推断服务端鉴权通过。
- Claude Code 2.1.348 的 macOS arm64 原生程序已核验 Apple 开发者签名、版本和 SHA-256。使用真实 CLI 和隔离回环服务验证了 SDK 消息、停止恢复、派工和项目修改。登录检查仅显示本机身份类别，订阅登录不提供 API 权限。上述验证不代表线上模型可访问。

## 2026-12-17 · M14 工作状态与按需汇报

- 只读的 `dshBot/workStatus` 仅允许 owner 调用。以 Bot ID、创建时间和已绑定主会话为边界。原生模型来自 `modelSelection.pending`、Bot 配置或宿主默认值，上次使用读取 `requestHeader().config`。外部引擎只接受同一选择的活动连接及已完成回执，未知值显示未报告。查询不启动 CLI、不恢复会话。
- 复用原生 Agent 状态、收件箱、Session 状态中的待交互项、`jobs.list`、`subagents.listChildren` 和例行任务投影。群聊按成员归属与加入时间核对投递，派工和群聊已记录的子线程不再计入后台任务。服务不可用时只显示能核实的部分。工作卡片通过 `conversation.chat.node` 注册，概览复用已有轮询调度。
- 直接查询只在本机展示跨会话状态。模型调用的普通进度工具仅能得到基础运行信息和双方共享回执。由本人点名要求的 `bot_message` 汇报走接收方引擎，工作量只传分类计数，不传私聊、群名、目录、命令、记忆或任务正文。回执不等于原任务验收。下文关于只读回执的旧约束仍适用于普通队友查询。
- 运行证据按候选包与验收环境单独记录。

## 2026-12-17 · Bot 间交接跟随接收方

- 点名提问、当前进度查询和任务委派复用现有协作工作、消息双向投影、一次性外发授权和回执。接收方使用本机引擎时，Host 以 Bot 代际查找其执行引擎，核对运行程序、账号、模型、权限及 Bot 版本，在独立的只读线程执行一次并等待退出。沿用已选角色和自定义工作指令，不传私聊记录、私人记忆或项目写权限。未核验的自定义 ACP 不参加跨 Bot 协作。
- 进度证据只来自双方可见的最近协作回执，完成只代表收到回答。已知请求结果仍通过原有只读查询获取。超时、切换、失效或拒绝不自动重发。单纯通知和对已收消息的答复保持原路径。
- 同一公开 subprocess 接口用于 0.3.0-rc.2 和 rc.3 的本机程序。官方扩展的版本、锁文件及入口完整性校验独立保留。rc.3 隔离宿主的原生子任务以带 senderSessionId 的 agent-message 传入，首块是发送方前缀。隔离测试按父会话识别消息并检查任务正文。

## 2026-12-16 · M12 多引擎资料、停止恢复与普通群

- 沿用现有 DSH owner Remote、subprocess、普通群和记忆服务，不新增宿主私有接口。单次派工继续使用独立权限。外部引擎只得到用户授权的文本，不读取 Bot 文件目录。
- Qwen Code 和 Goose 的已核验联网连接随 Bot 的模型配置进入普通群，群另行授权。校验覆盖连接 ID、可执行程序、账号、模型选项与 Bot 代际。群独立使用只读文字线程，明确的群或成员模型优先。群不附加私聊资料。撤销后回收相关连接，不能执行一次性派工或项目写入。
- ACP 停止后进程已销毁。历史投递记录保留，新进程仅恢复不带记忆来源的完整问答。动态记忆重新匹配、确认，固定授权含记忆时需要重新连接。写回使用原有用户复核的私人笔记接口，核对投递凭证和当轮已验证连接的标记，缺少标记的旧记录不给予该权限。
- 通用 ACP 仅在隔离试聊后提供单独的合成文字检测。检测针对当前程序版本和本次 Host，既不传真实资料也不认证供应商身份。通过后用户可在每次单聊连接时分别选择角色与指令，默认均关闭。不开放历史、记忆、群、联网、项目或委派。替换、禁用或重启后需重新检测。
- Claude Code 2.1.347 的 Apple Silicon 二进制已核对签名、文件摘要及 SDK 消息协议，仍需有效的受支持模型身份。程序核验不等于账号认证。
- 测试入口见 [ACP 联网适配测试](../scripts/acp-live.mjs)、[隔离文字测试](../scripts/acp-offline.mjs)和[浏览器验收](../scripts/acp-live-browser.mjs)。前两者需要指定已安装依赖的隔离目录、真实 CLI 或测试程序，使用各自独立的临时目录，测试服务仅监听回环地址。

## 2026-12-21 普通群 Codex 授权

- 仅当本地 Codex 的旧偏好精确匹配当前运行时提供的 `previousHostFingerprint`（Host rc.3 升至 rc.4）时，群路由才可返回 `hostReview: { writable }`。此时普通发送仍只读，旧授权失效。群主须通过 `inspectEngine` 重新核对账号和模型，再用独立的 `setEngineAccess` 确认本群此成员的权限。临时选择随 Host 重启失效，持续选择须匹配新运行时及原授权范围。撤销后恢复待确认的只读状态，全局与单聊偏好不变。
- 原生 sandboxPolicy 决定当前群工作目录可写的上限。原生权限不包含按 Bot、群和外部账号绑定的持续授权。复用工作目录、会话事件、storageDomain 和 owner Remote，表 engine_access 只保留范围摘要、选择和轮换标识。变更群成员、Bot 版本、模型、账号、目录、权限或记忆策略会改变校验范围。Host 重新生成本次证明，执行时仍检查实际账号与目录。
- 普通群用户单独点名或明确选择单一默认回复人时可记住 Codex 读取或修改选择。默认目标须同时匹配 expectedReplyMode、实际收件人和 defaultTarget，不将引用、轮询、多人或监督派工推定为此授权。revokeEngineAccess 限 owner，轮换标识并中止失效线程。已完成的文件修改不会回滚。删除群时一并移除该群记录。
- 本插件的 owner Remote `dshBot.groups/setEngineAccess` 可在输入框为空时独立修改授权。先由 `inspectEngine` 核对账号和模型，再提交群标识及 `{ scope, proof, write, instructions, remember }`。Host 在群队列内复核成员、账号、目录与权限，替换旧授权，返回新的 `{ scope, proof }`，不创建群消息或启动推理。切换到临时模式时只持久化轮换标识，旧的持续授权随即失效。临时证明只能按确认的指令选择使用，最多启动一次写入，之后仍可只读。此段记录实现约定，实测另记。
- 群用户输入仍由 Host 解析。外部引擎没有原生 worker 的工具上下文。普通群 owner 单人文字任务中，只有成功发布并刷盘的完整派工行（如 `@PPT Bot：制作提纲`）才会由 Host 通过原投递队列转交。已使用原生 `group_message` 的回复、历史消息、重放、引用、未通过导出审核的内容均不据此派工。复用群消息 ID、成员版本、取消、预算及收据。保留一次汇总，汇总不再派工，未输出、被拦下和已转交的指令不作为已完成报告。
- 通过「@ 外部协作」选定的外部接收人使用单轮只读授权。初始成员回到外部引擎汇总时也只读，并再次核对原授权。外部引擎不注入原生 worker 收件箱。以上为实现规则，实测结果单独记录。

## 2026-12-16 群聊授权、恢复间距与 Bot 资料来源

- 在 DSH 0.3.0-rc.2 隔离 Web 宿主中，群根恢复走无模型的 setup turn。空的 `turn-process` 后面仍有 `turn-tail`，即使所有 `conversation.chat.turnTail` 的 slot item 都为空，宿主也会给它留 16px 上边距。连续执行 18 次恢复后，相邻群消息间距实测从 8px 增至 296px。现在仅在有群输入框、过程计数全零、相邻收尾插槽为空时消除该边距。插槽继续挂载，插入卡片后恢复原生间距。宿主改变 DOM 标记时需复测此选择器。
- 群聊授权沿用原生 Modal、Checkbox、Button 和现有 `inspectEngine` 校验。写入只对当轮生效。使用模拟 Codex 传输检查到群成员收到自己的角色和该成员可见的群消息，勾选后才附加自定义工作指令。单次派工仍仅传任务正文。
- 引擎收到的 `SOUL.md` 和 `AGENTS.md` 分别标识 Bot 的 `persona.prefix` 和 `workInstructions`。标识说明正文来源，不授权读取 Bot 目录。单聊的长期记忆来自 DSH 记忆服务，`MEMORY.md` 及 `memory/` 不随连接发送。动态匹配只附加已确认的记忆片段，首条消息不会再同时携带空列表和匹配列表。

## 2026-12-16 欢迎语预算与已交接的会话资料

- 在 DSH 0.3.0-rc.2 的原生事件中，GLM-5.3-Flash 的一次开场只有推理块，随后收到 `turn/end` 的 `max-tokens`。插件的 `onboardingMaxOutputTokens` 默认值从 256 调至 1024，受已有更低的请求上限约束。沿用原生请求头和每次开场的实际预算回执，兼容过去的 256 回执。超限不重试，用户的下一条消息仍走普通配置。
- 隔离宿主中，用户抢先发言时，`cancel(..., {keepInbox: true})` 可能把未提交的欢迎语放回队首。插件在 `turn/end` 发布结束后的微任务中，仅移除被用户抢先打断且重新排队的同 ID 欢迎语。同步操作会在会话事件发布期间再次写入收件箱。通过 `node scripts/onboarding-native-runtime.mjs --mock-only` 验证排队、插话和图片均只进入一次，重启不再请求开场。
- 继续使用原有的 `planChat` 校验。普通追问中的已交接历史和已接收记忆可在「会话资料」查看。首次受限历史、技能说明和新增记忆仍在输入框逐次确认。隔离浏览器验证了 6 轮受限历史的首次确认、后续发送、草稿编辑与新增记忆。

## 2026-12-15 常用 ACP 的单聊配置

- 沿用 0.3.0-rc.2 的 owner Remote、`subprocess` 和会话时间线。宿主 ACP 委派接口没有提供此处需要的跨轮线程、逐次投递许可与停止后的已完成轮次恢复。新增适配只用于单聊，未新增宿主依赖。
- `acp_connections` 继续保存离线记录。产品标识按连接版本写入已有 `projections` 表。每次 Host 启动重新核对联网授权，产品名和离线试用均不能作为凭据来源证明。账号变更后旧选择失效，刷新时回收旧绑定。
- Qwen Code 0.29.8 的 ACP 模型选项带协议后缀，Goose 1.63.0 另报 provider 和 mode。两款 CLI 在受限目录中只拿到会话临时令牌。请求由 Host 绑定服务地址和配置来源，重建已授权的文字，拒绝工具调用和重定向。不依靠 ACP 的默认批准模式限制工具。
- [M9a 逐项验收](acceptance/bot-acp-live-chat-2026-12-15.md)区分 CLI 进程、模型服务和桌面端三层证据。

## 2026-12-15 本机 ACP 管理和原会话

- 复用 `CAPABILITIES_REMOTE`、Host 的 owner principal、公开的 `subprocess.resolveExecutable` / `subprocess.spawn`、主会话 slot 和 DSH 的 Modal。复用已锁定的 ACP SDK。通用连接只注册在 Bot 插件的本机连接表中，不向宿主注册可被其他模型调用的工具。
- 公开工作区入口可选目录。本次没有确认可选 Host 程序文件的公开接口，改为由用户输入 Host 上的绝对路径。Host 核对可执行文件、所有者、权限、架构、文件标识与内容，参数逐项传入。进程走 macOS 的 `sandbox-exec`，使用受限临时副本。隔离能力属于本次验证过的平台组合，不由 ACP 协议保证。
- DSH 0.3.0-rc.2 Web Host 实测，存储域 per-record 的键不接受含冒号的连接 ID。表 `acp_connections` 使用裸 UUID 作为键，值和对外契约保留 `acp:<uuid>`。第一次写入 ACP 选择前，在严格校验的 `layout` 表写入 `acp-fence`，旧 v3 解码器拒绝打开。不要通过手删标志降级。回退旧插件需要恢复切换前的完整存储副本。
- 实测范围和复现命令见[本机 ACP 验收记录](acceptance/bot-acp-engines-2026-12-15.md)。Qwen Code 仅验证到初始化和回收。没有启用云端认证、DSH 凭据转发或真实模型。

## 2026-12-15 本机 CLI 登录和模型

- 0.3.0-rc.2 的桌面 Host 通过公开的 `subprocess.resolveExecutable` 和 `subprocess.spawn` 发现及启动程序。桌面 PATH 缺项时检查常用安装位置，含 nvm。存在多个候选且宿主无法定位时不猜测。会话工作目录通过 `workingDirectory.get(agent.session)` 取得，缺省时保留手选。工作目录提示不授予文件访问权。
- OpenCode 2.5.1 由官方 CLI 自行打开本机数据库，通过 `auth list --format json --standalone` 核对连接，使用 ACP 的会话选项选择模型。CLI 负责本地持久化。DSH 不读取数据库内容，不把登录凭据传给 Client。Claude Code 通过禁网的 `auth status --json` 区分订阅与未登录，SDK 仅放行支持的 API 身份。
- [本机 CLI 验收](acceptance/cli-profile-2026-12-15.md) 继续验证下方隔离版的未完成项，分别列出真实服务、模拟模型和桌面结果。

## 2026-12-15 多引擎隔离接入

- 目标宿主为 macOS arm64 上的 0.3.0-rc.2。继续使用公开的 `pluginPackages.resolution`、`subprocess.spawn`、`waitForExit`、`subagents.registerProvider` 和 `startActivation`。开发依赖原有 DSH 锁定版本保持不变。官方 `@deepseek-ai/dsh-subagent-claude-code` 和 `@deepseek-ai/dsh-subagent-acp` 以单次激活为边界。持续追问由 Bot 持有的独立连接处理，不能从一次派工回执恢复。
- 新增运行依赖 `@agentclientprotocol/sdk@1.4.0` 和 `@anthropic-ai/claude-agent-sdk@0.3.263`。仅在连接时动态加载。前者使用 ClientSideConnection、ndJsonStream、initialize、newSession、setSessionConfigOption、prompt 和 cancel。后者使用 query、异步输入、spawnClaudeCodeProcess、accountInfo、interrupt 和 close。SDK 的中止确认与当前响应流结尾都要等到，超时则回收连接。
- 在隔离脚本中用 0.3.0-rc.2 的 LocalSubprocessRuntime 托管真实 CLI，指向仅本机可达的模拟 Anthropic 服务。核实了环境覆盖、双向管道、终态、临时目录以及两款官方 Provider 的启动与结果协议。ACP 的 session/new 还会传入 Provider 收到的 cwd，必须在 Provider 启动前分配临时工作目录，仅替换子进程 cwd 会导致握手失败。详见[多引擎验收记录](acceptance/bot-multi-engine-2026-12-15.md)。
- 认证边界仅核对独立凭据的指纹和客户端报告的来源。未验证线上账户有效性、余额、套餐权益或外部服务的数据留存。没有将 CLI 订阅登录转给 SDK，也没有从模型文本推断用量。

## 2026-12-14 Bot 资料与逐轮交接

- 查看锁定依赖公开声明中的 `systemPrompt.context`、`AssembleContext` 和 Agent 上下文。回调可取得作用域、取消信号和 Agent，但无法凭这些信息可靠地区分一次用户提交、重试、摘要与后台请求。保留原生角色及记忆注入。切回使用公开的 `conversation.input.for(scope)`、`state.getSnapshot()` 和 `setDraft`，只拼入已确认的逐行引用。没有安装全局上下文钩子。该结论是接口核对，未对所有后台请求作运行证明。
- 在隔离目录使用 Codex 0.153.4 的 `app-server generate-json-schema`，稳定版 v2 的 `ThreadStartParams` 有 `developerInstructions`，未见其与 `TurnStartParams` 提供本方案所需的稳定动态工具注册契约。没有启用实验协议、全局 MCP 或额外授权。Host 复用本地记忆查询、保存及 Bot 技能文件读取，逐轮仍经过一次 `turn/start`。将对应请求的启动确认或匹配的终态作为接收证据。该证据不能说明模型采用了资料。
- 新增的是插件自身的 capabilities 操作 `planChat`、`rememberChat` 和 `sendChat.planId`、`closeChat.bringBack`。预览原文仅供当前所有者核对，不进入跨窗口通知或长期的主会话状态缓存。记录授权版本、回执和数量，历史输出本身仍可能含有已授权内容。收回版本会阻止继续使用相关线程，已经交付的文字无法从外部召回。
- [三版隔离宿主、浏览器和线程退出验证](acceptance/bot-unified-context-2026-12-14.md)。测试适配器只替代 Codex 打开、验证、发送以及 DSH 模型，复用真实 Host、Remote、原生会话、记忆服务和插件时间线。另做进程退出压力测试，未调用在线模型。

## 2026-12-14 Bot 主会话委派与 Codex 用量

### 入口和授权

- DSH 主会话在启用外部委派、Bot 允许 Codex 且工具策略允许时注册 `bot_dispatch_agent`。模型可请求一次代码任务。用户在当前会话中先选项目目录，再发自然语言请求，例如“请独立复核这个工程里分页边界的处理，再告诉我你的判断”。是否发起委派取决于模型。以“让 Codex”开头的现有显式指令仍走手动派工卡，直接选 Codex 主会话仍走持续线程。
- 使用 `@deepseek-ai/dsh-tools` 的 `defineTool` 和 Agent 作用域注册。按实际绑定的主会话和本轮唯一人类输入核验，排除原生环境提示和经事件核实的换目录通知。嵌套调用、子会话、群成员执行和定时触发不获得这项授权。默认共享 Bots 根目录和插件数据目录不可用作自动委派项目。
- 预览、确认、停止复用所有者 Remote 和现有数据出口。默认逐次确认，关闭预览即取消。确认时可选择临时只读，限同一活跃会话、Bot 代际、目录身份与版本、工具和数据策略、执行器绑定，仅能原样发送本轮用户文本。授权按 `memoryGrantTtlMs` 到期，默认 5 分钟，可在引擎菜单撤销。模型改写和项目写入始终另行确认，写入还要求原生目录可写。
- 主会话用异步工具结果继续本轮推理。官方执行器使用 `subagents.startActivation` 的 `delivery: 'caller'`，只交付已批准的任务，避免再由父会话收到第二份自动通知。工具输出标记为外部非可信文本，限制在 `maxTaskChars`，原始回执保留在任务历史。等待确认和结果期间释放 Bot 队列。
- 隔离 DSH 0.3.0-rc.1 实测使用本地模型适配器、官方 Codex 执行器和回环 Responses 服务。一次确认产生一次请求，包含所选项目和批准的任务，不含父会话测试标记。原会话收到工具结果后继续生成回复。未使用真实账号或付费模型。

### 统计口径

- Codex 主会话和普通群成员的持续线程、当次执行从 app-server 的 `thread/tokenUsage/updated` 读取。只接受对应线程并匹配已确认回合，按累计值差分。分开记录未缓存输入、缓存读取、缓存写入和输出。推理已计入输出，上下文取 `last.totalTokens`，不累计。缺报后先重建基线，不把缺口转嫁给下一轮。
- 隔离 Codex 0.153.4 app-server 连接回环模型服务，两轮原始累计为 76、152，记录增量为 76、76。群统计和额度管家按成员交付汇总，不向群暴露 Codex 子会话或账号。官方单次派工 provider 不返回 token 明细，历史缺报也不估算。统计窗口列出已报告次数与总次数。
- 仅当前绑定的 Codex 主会话可从引擎菜单手动查询 `account/rateLimits/read`。展示使用百分比、窗口和重置时间，账号额度不写入回执。该路径使用模拟 RPC 检查账号变化和字段过滤，未验证线上额度。

## 2026-12-14 桌面端恢复研究员会话

0.3.0-rc.1 桌面端恢复已打开的会话时，曾出现主聊引擎与协作卡片首次读取失败，手动刷新或重新进入后恢复。主聊仅对首次后台 `list`、协作卡片仅对首次 `forSession` 请求失败补读，间隔 750 毫秒，最多两次。卡片共用一个定时器。成功、取消订阅或卸载即清理，身份或会话不匹配仍立即拒绝。发送、确认、停止和切换引擎都不自动重试。

## 2026-12-13 DSH 0.3.0-rc.1 的 Codex 执行器

- 通过 `pluginPackages.resolution` 中安装范围的 `@deepseek-ai/dsh-subagent` 版本选择绑定。0.3.0-rc.1 的官方 `@deepseek-ai/dsh-subagent-codex` 入口已变化，按版本和执行器配对核对本地包、锁文件中的 npm 完整性与入口 SHA-256。旧版插件、未核实的执行器和同名注册均不能替代它。0.2.1-rc.2、0.2.2-rc.5 保留各自绑定。
- 单次派工仍由独立作用域内的官方 provider 启动。主聊复用绑定对应的 Codex app-server 线程，使用宿主的 subprocess 服务。此次核实的组合为执行器和 SDK 协议包 0.3.0-rc.1、Codex 0.153.4。没有放开 Claude Code 在 0.3 上的绑定。
- 隔离 Web 宿主实测。普通 DSH 模型使用本地测试适配器，Codex 使用真实登录。单次派工从临时文件读出的随机值与卡片一致，下一轮普通聊天未自动携带结果。主聊同一线程两轮复述随机标记，第三轮停止，第四轮修复分页并回传测试结果。单一时间线有四个不同回合，独立复跑四项测试通过。
- `scripts/external-dispatch-binding.mjs` 的 `races` 仅替换执行入口计数，验证同名替换、热重载、重复确认和未授权调用。`chat` 的独立引用来源为测试数据，主聊仍是真实 Codex。`live` 配合 `scripts/external-dispatch-live-ui.mjs --codex-only` 或 `scripts/external-main-chat-project-ui.mjs` 验证真实 UI。测试复用本机 Codex 登录，DSH 数据与日常客户端隔离。

## 2026-12-13 合并 0.7.10 后的会话状态读取

DSH 0.2.1-rc.2 在 `uiSession` 上提供 `sessionStatus`。0.3.0-rc.1 将它拆成独立的 Cordis 服务 `uiSession.sessionStatus`。直接通过父服务读取会使功能分支在激活时抛出 `cannot get property "uiSession.sessionStatus" without inject`，导致 Bots 入口消失。工作概览和后台子任务现在共用 [sessionStatusStore](../packages/dsh-bot/src/client/session-status.ts)，优先用公开的 `ctx.get` 获取独立服务，旧版才读父服务已有的属性。全局页继续用 `useSessionStatus`。缺少状态来源时不推断待处理数为零。

在两个版本的隔离 Web 宿主运行 `scripts/bot-work-review-native.mjs`，分别通过 9 个检查点。覆盖激活后打开 Bots、回到同一条审批、替换审批、原会话提问与回答、清空待处理。使用本地测试适配器。该结果不覆盖 0.3 版外部编码执行器的注册来源和真实调用。

## 可选的群 Leader 路由（2026-12-17）

普通群沿用 group create/edit 和现有成员校验。Leader 模式在自然群记录上额外保存一名成员的 Bot ID 与创建时间，切换回自然模式时显式清空。未设置额外回复偏好时，普通用户消息和引用追问交给该成员。显式指定成员的消息直达，群外转问、记忆专用请求与自动协作仍保留各自的准入检查。已开始的任务固定本轮的 Leader，修改设置只影响后续任务。

复用 `group_message`、群任务调度器、已发布副本检查和回复审核。普通 Leader 派发后，宿主在成员结束时安排一次汇总。对下述启用了监督的群，Leader 先获得阶段检查机会，可以安排下一阶段。待审核结果只在批准后参与汇总。迟到的审批可解锁尚未启动的后继任务，最终汇总与审核恢复均不能重复启动已派任务。派发和成员报告仍属于该群，默认折叠到「协作过程」，不改变读者权限。

## A2H 监督、任务记录和专属技能（2026-12-19）

- 监督以群保存的 `supervision` 为准，普通自然群本轮只选中 Leader 时生效。专属技能 `selfSkillBotIds` 默认 `[]`，仅对启用专属技能的成员要求额外的检索放行回执。来宾、自动协作、记忆专用轮次和主动跟进不会因此获得群内派发权。
- 多轮讨论在所有者输入时冻结 `GroupTurn.discussion` 的轮数与成员顺序。复用原生子会话、群任务计划、发布审批和停止机制。开场发布后把每次发言登记为依赖前一步的计划项，使用原问题作为任务来源。预留一次裁决，超出 `groupMaxContinuations` 拒绝接单。开场与各项发言均须正式发布，只有同一轮次的完整回执可触发裁决。旧群和旧任务无此字段时保持原有路由。未新增 DSH 服务或 Remote 接口。
- `groupLeaderStallNoticeMs` 默认 `180000`，`0` 关闭提醒。宿主按执行事件时间检查活动，不解析成员私有正文。工作尚在运行时只发检查通知。已知失败和延迟检查分别用稳定的投递标识去重，任务停止时清理定时器。原有 `groupMaxContinuations`、并发与超时限制仍然适用。
- 现有 `group_message` 增加首轮 `classify-task` 和受监督 Leader 的 `plan`。步骤字段见 `src/shared/task-plan.ts`。当某步要求独立证明时，普通回执只能到达 `review`。只读工具 `bot_task_status` 校验活动会话、投递、成员版本和调用者。它不接受任意任务 ID。
- 所有者接口 `dshBot.groups/taskDetails` 与 `dshBot.groups/adjustTask` 复用群身份和版本校验。前者按需读取宿主 `sessionPersistence` 的会话头与调用回执，核对父会话和预设后统计。后者只改本地归属索引，不能通过合并或拆分授予执行权。新增的 `dsh_bot_task_records` 通过 `storageDomain` 管理，群删除时清理相应索引。
- `dshBot.capabilities/request` 增加仅所有者可用的 `ownedSkills` 和 `previewSkill`。前者列出当前 Bot 的技能摘要，后者按名读取。访问前后核对 Bot 创建时间。普通文件走受管目录，隔离 Bot 只从 `a2h-skill-vault-v1` 读已签名的启用版本。预览不能修改或启用技能。原生受管会话通过 `agent/pre-step`、工具守卫与 `llm/stream` 核验执行前检查，投递时再消费当次许可。
- 合并 0.8.0 时保留了上游外部线程的独立确认流程。群内专属技能检查依赖原生工作会话，选择不具备该回执能力的外部线程会在接单前拒绝，不会静默切换执行引擎。群 Leader 的审批与主会话 `supergroup.leaderDispatch` 配置互不替代。

以下是插件配置片段。用当前工作区真实存在的 Bot ID 替换示例值，在群的协作规则中另选 Leader。专属执行环境的子进程隔离依赖 macOS 的 `sandbox-exec`，其他平台会拒绝无法隔离的子进程。

```yaml
- id: dsh-bot
  config:
    selfSkillBotIds: [team-lead, ui-worker, logic-worker, integration-worker]
    groupLeaderStallNoticeMs: 180000
```

## 群聊任务目录（2026-12-17）

群聊输入框用宿主提供的 `react-dom.createPortal` 把任务目录放到当前会话的 `data-conversation-content` 下，核对 `data-conversation-session` 后才挂载。只在普通群聊且开启任务导航时隐藏同一会话中的原生轮次刻度。切回全部轮次或卸载时恢复。使用公开的群视图、群消息分页和 `sessions.binding(id).session.loadThrough(seq)` 加载历史。任务以群代际、输入消息 ID、轮次 ID 与原始位置定位。目录仅从已发布的人类提问生成预览，子会话与待确认回复不参与。未更改历史数据或任务权限。

## A2H 群成员在旧记忆恢复后的工作区工具

群内用 `group_message` 请求另一名成员执行任务时，DSH 会为该成员启动子会话。上游 0.7.10 会核查整个群的读者列表。旧版 A2H 曾为私有记忆保存 `contextRecovery`，即便相关 Bot 只在群内旁听，也会导致其他成员的独立任务无法使用工作区工具。

仅在所有保留的停用记录均已完成上下文恢复、群内执行者的子会话在恢复之后新建且没有继承历史时，按实际执行者检查私有记忆归属。仍逐次校验输入副本、成员身份、读取记录、工具定义和原生调用。涉及被停用记忆的执行者、外部访客和旧会话不适用这条规则。工作区结果继续使用群回复审核。

合并前，在 DSH 0.2.2-rc.5 隔离 Host 用模拟模型和九名成员验证了 Leader 发出请求，成员执行 bash、glob、write、read、edit，最后由群回复审核保留结果。文件写入与编辑在临时工作区完成。未调用真实模型。

## 忘记后恢复主会话的成员工具

恢复上下文后，原始会话历史仍受保护。当前会话真实注册的成员工具可以列出公开的 Bot 目录，也可以处理用户在本轮明确点名的单人问答。后者复用 Supergroup 的原生派发，发送内容由宿主从当前用户消息提取，沿用原有收件人、资料和防重检查。通用文件、Shell、转发旧私聊、通知和插队仍走原有权限边界。未验证所有权的模型请求和仍在恢复的会话仍会被拒绝。

## A2H 项目构建和模拟器验收

- `supergroup.leaderHarmony` 是本地 owner 配置。它绑定共享工作区内的一个工程、DevEco 工具路径、Bot 身份以及可选的本机 HDC 目标和页面断言。专用工具只在实际派发任务的回合中注册到授权成员，本次目标须包含工程名。设备动作还要求本轮选择设备验证。
- 复用原生 `ctx.subprocess.spawn`、Agent 工具注册和 scoped collaboration 生命周期。宿主在 macOS 独立目录内快照工程，收敛环境变量，使用 `sandbox-exec` 限制文件和网络，调用 DevEco 已安装的 Hvigor。只返回经核对的调试 HAP 和构建记录。
- 设备步骤使用固定的本地 HDC 目标和应用标识。收取控件树与截图前后都核对前台进程。点击只来自当前应用里匹配预配置选择器的单个控件。每项有独立回执，失败保持失败。通用 Shell、安装新增依赖的网络、发布签名和上架由其他流程处理。

## 2026-12-13 记忆清理期间的后台请求与子代理目录

- 0.3.0-rc.1 的主循环使用 `isAgentLoopRequest`。Timeline 的 `purpose=timeline-report` 另走 `llm/stream`，`plugin:timeline/request` 的 v1 记录只保留请求尾部及 `contextSeq`、`prefixLength`。插件只保存本次已准入的主请求坐标，按同一 Agent、会话、代次、路由和仍可见的消息逐一比对，在发出前复核并消费记录。汇总与格式重试可能没有历史前缀。新一步开始前已登记的汇总允许交叉完成，不能借旧记录补发。遇到历史擦除、已失效来源或取消仍阻断。辅助请求不产生工具授权，也不替换前台步骤凭据。
- `session-title` 要核对 `session/title-llm-request` 与仍可见的人类输入。原生 `compaction` 要核对当前压缩事务、路由、连续历史、工具配对和原生固定指令。仅核实 0.2.1-rc.2 与 0.3.0-rc.1 默认指令。未知模板、未核实路由及其他缺乏来源证明的后台请求不能用 purpose 自行放行。这两条路径有 Session 和请求结构测试，不能据此认定桌面已实际触发压缩。
- 0.3 在 `system-prompt/assemble` 之前固定本步工具。通过公开的 `tools.setRoot` 与 `@deepseek-ai/dsh-tools/pipeline` 的 `NativeToolRegistry` 在原生解析后投影工具，继续由宿主调度，并使用 `ToolExecution.definition` 复验调用身份。保留 0.2 的组装及执行器路径。受限时 `list_agents` 仅返回当前工作区内有完整启动回执的直属子代理，使用 `subagents.capacityOf` 和 `agents.get(id).status` 显示原生容量与活动状态。切换目录后不再列出此前子任务。inactive 仅表示未运行，验收要独立核实结果。受限角色用公开的 `systemPrompt.context` 覆盖 `subagent:identity` 中不适用的工具指引。
- 隔离实测使用原生 0.2.1-rc.2 / 0.3.0-rc.1 宿主和本地测试适配器。覆盖三名写入者、历史回放、0.3 列表与跨回合摘要、格式重试，以及已受影响会话保持阻断。没有修改宿主或全局清理标记。

## 2026-12-13 工作区切换与群聊转问

- DSH 0.2 的目录事件为 `working-directory/change`，0.3.0-rc.1 的工作区根目录事件为 `workspace-root/change`。新版从会话头重新计算工作区，回放混合版本归档时分别记录两种事件的前一个目录。两者后续的原生通知仍使用 `working-directory` 来源。插件核对相邻的 `next-step` 入队记录、消息身份和完整正文。任一目录事件都会使旧目录的附加写授权及子代理委派失效。新目录的可写性仍由宿主沙箱决定。
- 旧版插件曾把新版通知记为未知输入。复用原生 inbox 事件和当前会话投影核对通知的领取、按原样退回或按顺序写入步骤的记录。恢复仅用于判断当前操作是否与待清理记忆无关，不修改历史读者、队列或导出权限。
- 群外转问继续使用隔离的原生子会话。仅对从群主原始输入重新核验、明确询问受托 Bot 本人近况的问题，首段记忆工具默认查询本人可读记忆和已发布的共享事实。`includePrivate: false` 仍限定共享事实，转述方和一般问题保持原有默认范围。
- 活动摘要复用 `sessions.get` 和 `sessionPersistence.stat/open` 的只读会话以及已有的群聊回忆预算。仅取该 Bot 绑定主会话当前仍可见、由用户发起且正常完成的回合，最多三条。若最近三次都只是对话，保留最近两次和此前最近一次可核实的操作。只提供时间和固定操作类别，工具调用只证明尝试过。无法确认身份、来源或清理范围时跳过摘要。未知读者的旧记录须由在线主会话通过原生收件箱和记忆来源校验。主会话读过的记忆若已被修订，跳过依赖旧版的活动摘要，允许受托 Bot 独立查询现有记忆。在交给模型前再次检查主会话的归档状态。
- 活动摘要按私有来源处理，两段转发均核验审批。历史授权和只允许本地工具的授权均不覆盖新增的活动范围。新授权明确说明范围，持久记录只有范围标志，不包含私聊原文。

## 2026-12-12 DSH 0.3.0-rc.1 的会话与群聊兼容

- 在桌面自带 CLI 上复现旧包启动失败。0.2 系列从 `@deepseek-ai/dsh-session` 提供 `Session.create` 与 `foldSurface`。新宿主只在读取归档时按需加载公开的 `@deepseek-ai/dsh-session-store`（`Session.fromData`、`foldSurface`）和 `@deepseek-ai/dsh-session-data`（`ArraySessionData`）。用 `checkSessionLog` 校验快照，使用宿主的 `sessionData` 与消息投影恢复只在内存中使用的会话。缺少服务时中止该次读取。插件启动无需预先加载另一版的模块。
- 新版原生子任务的首条消息也可能是 `agent-message`，其 `form` 为 `relay`。插件按原生 `subagents.namesOf` 生成预期的发送者前缀，验证父会话、任务和正文块，保留旧宿主的首条 `user` 输入。群回忆依赖持久化的子消息回执，仍按参与范围、发布状态和记忆来源控制可读性。
- 群任务和受限协作由宿主收取最终回答并按接收范围转交。通过任务自身的 `systemPrompt.context` 覆盖新版 `subagent:identity` 中要求另发消息的指引，卸载时释放。群任务不提供原生 `send_message` 旁路。普通托管 Bot 只有在原生工具明确使用 `agent_id` 指向会话时才继承其数据权限，新版按名称解析的 `agent` 不能当成会话 ID 授权。跨 Bot 的投递继续走已绑定收件人的工具和审批流程。
- 新版原生 `spawn` 提供者以 `continuable === true` 声明续接能力。旧宿主用 `prepareContinuable` 函数声明这一能力。优先检查新版字段，同时保留提供者隔离、预设和深度条件。若 `subagent-settled` 附带失败或手动停止说明，核对该次原生激活的子会话、唯一已消费回合和 `turn/end`，逐字验证附加说明。
- 新宿主的客户端原语表移除了 `rankByName`。群目录在旧宿主继续复用该函数，缺失时仅对可见列表做名称匹配。群输入框沿用群成员提及和审批控件，以宿主提供的 `--dsh-chat-end-inset` 样式适配新版按钮与内边距，旧版沿用原有尺寸。
- 上述适配针对实测的候选宿主。保留原有开发依赖锁定和宿主版本声明。

## 2026-12-12 群外转问的持续授权

DSH 的执行权限管理工具调用和工作目录访问。群外 Bot、受托成员和群内读者的关系由插件管理。继续使用原生任务、收发回执与既有数据出口，每段投递仍按实际正文和接收方独立校验。群内只发布受托成员的回报，原文读取沿用原有权限。

仅所有者可通过 `dshBot.groups/reviewExport` 预览两段接收范围，在 `decideExport` 中选择 `relay-tools` 仅授权本地工具结果，或选择 `relay-always` 同意同时分享涉及私有记忆的回复。两次投递分别按实际的 `sourceVersions` 检查，受托成员新引入的记忆也需要授权。普通成员的 `always`、直接问群外 Bot、原生工具审批各自独立。群外转问授权绑定群和两个 Bot 的 ID 与创建时间、受托成员身份、名单版本及读者集合。除当前明确同意的转问外，仅新建时记录了本次授权 ID 的转问可用它。撤销后重新授权会生成新 ID，旧请求仍需确认。

群设置通过 `getExportApprovalSettings` 读取已保存的转问组合，用 `revokeRelayApproval` 携带群版本和成员版本撤销一项。变更成员会重置该群的转问授权。旧数据无此字段，默认逐次确认。

## 2026-12-12 后台子任务与首次收信

在隔离的官方 `0.2.2-rc.5` 宿主中，`@deepseek-ai/dsh-subagent/remote` 的 `subagents.interruptByUser(childSessionId)` 和 `prompt({ childSessionId, requestId, delivery, content })` 按子会话寻址。`0.2.1-rc.2` 仍用 `interruptByParent(childSessionId, parentSessionId, 'continuable')`，补充内容还要传 `parentSessionId` 和 `mode`。操作前复核 Bot 主会话、子会话归属及可继续状态，按已挂载的方法选择一次协议。拒绝后不切换协议重试。新版已用同一父会话下的两个子任务验证定向排队与中止。

首次收信时，宿主可能在 `agent/pre-step` 写入读取回执前索取工具目录。仅在核对空白主会话或已验证的收发记录后提供相应目录，工具执行仍逐次鉴权。纯展示消息必须匹配当前待处理消息的身份和内容摘要，且不能混入其他输入。该步骤只登记空读取并在本地结束，不向模型发送，也不替用户授权后续请求。

## 2026-12-12 研究员主聊的回执、草稿和旧会话

- 在已注册的原生命令返回预期 `commandId` 后，Host 还要等 `ctx.sessions.flush(agent.session)` 返回真。没有持久化监听者或持久化失败时中止派工，保留草稿。客户端核对只用查询操作。主聊替换和派工在同一个 Bot 代内串行判定，仍使用宿主的主聊创建和持久化接口。
- 在 rc.2 和 rc.5 的隔离 Web 客户端，插件用公开的 `sessions.binding(sessionId).ctx` 找到当前会话，再通过 `conversation.input.for(scope)` 读取输入状态并调用 `setDraft`。只有用户二次确认时才把选段写入 DSH 输入框，保留原有同目标草稿。取消时保持原文。这个调用本身不会提交消息。DSH 原生稿件中的副本由用户管理。
- 以下是插件自己的 owner Remote 扩展。历史消息先通过 `dispatchOwner` 将会话和命令或消息引用对应到原 Bot 代，再用 `dispatch.list` 读取该会话的已授权只读投影。分页参数 `visible`、`cursor` 和 `known` 只影响返回范围，不授予权限。未变的页省略正文。旧调用方不传分页参数时仍返回完整的授权列表。
- 当前会话的时间线、输入区和派工卡共享同一订阅。浏览器同源窗口间用 `BroadcastChannel` 发送无内容的失效通知，收到后清空再读。Host 侧变动也会在轮询时重新检查。后台页可能受宿主节流。卸载时通过 `ctx.effect` 释放订阅和通道。
- 继续使用 `llm/stream` 扩展点。只在已验证的主聊识别纯文本、单一用户来源的明确状态问题，按执行器授权、Bot 代、当前会话和记忆版本读取本地回执。回复仅给出时间、任务类型和记录状态。详情见[本轮验证](verification/main-chat-hardening.md)。

## 2026-12-10 Bots 工作区的原生「新会话」（#90）

在隔离的官方 `0.2.2-rc.5` Web 宿主里，先让一个 Bot 主会话保持空白，再从 Bots 工作区的另一个会话点侧栏「新会话」。主分支 `393b1ee` 上，原生工作区复用了这个空白 ID，将当前 preset 从 Bot 改成 `standard`。Bot 的持久绑定仍指向原 ID，输入区随即显示身份保护提示。#92 的「其他会话切到 Bot 模式」处理的是另一个 ID。

插件新增 owner Remote `dshBot/resolveWorkspaceBlank({ botId, botCreatedAt, sessionId })`。Host 核对准确的 Bot 代际、持久绑定和原生身份。若客户端读到旧状态而原主会话身份已确认，返回原 ID，客户端刷新 preset 投影与 Bot 目录。若创建时的 Bot preset 被切换到宿主默认 preset，复用既有的空白主会话恢复流程，核对空闲状态、消息历史、收件箱、资料标签及工作区成员关系。确认后，原 ID 恢复 Bot 身份，公开的 `sessionController.create({ workspaceId })` 为普通会话分配另一个 ID。身份冲突时继续暂停发送。

隔离浏览器实测覆盖英文亮色与中文暗色。在同一入口直接发送的首条消息进入独立的 `standard` 会话；从 Bots 目录打开原 Bot，首条消息仍使用原 ID 和该 Bot 的人设。将另一个已绑定主会话切到非默认的 `minimal` 后，界面继续显示保护提示并隐藏输入框。验证使用本地模拟模型。

## 2026-12-03 每个群单独设置同时执行的成员数

- **没有新增 DSH API 或依赖**：这是插件自己的数据。群记录 `groupRecordSchema` 新增可选字段 `concurrentMembers`（1–16 的整数），与群默认模型、成员模型覆盖存在同一条群记录里，经原有 `storageDomain` 群表和 `putGroup` 保存，不另建配置存储。旧群记录没有该字段，照常读取，调度时用插件配置 `groupConcurrentMembers`（默认 4）。
- **插件自身 owner Remote（不是 DSH API）**：`dshBot.groups/setConcurrency(group, { concurrentMembers, expectedConcurrentMembers })`，与 `setModel` 同在 `GroupMembers`、走同一个群队列；`concurrentMembers: null` 清除本群值。期望值与当前不符返回 `dsh-bot/conflict`；归档群同样冲突；自动协作（Supergroup）群拒绝；越界返回 `dsh-bot/invalid`。只改 `revision`，不动 `modelRevision`，不影响按模型版本绑定的待确认跟进。群视图新增可选 `concurrentMembersDefault`，由 Host 填入当前插件默认值，旧 Host 省略时界面按 4 显示。
- **调度**：成员先进先出队列每次放行时读取「本群值，否则插件默认」。保存后 Host 立即重新放行该群的队列，所以调高后排队成员马上开始；调低不会打断正在执行的成员。
- **不再从界面写回全局配置**：此前评估过的 ConfigEditor 写回 `groupConcurrentMembers` 的方案已撤下，全局默认仍只在 profile 的 `cordis.patch.yml` 里改。`@deepseek-ai/dsh-settings`（`ctx.settings.update`）同样未采用。
- **`groupConcurrentTurns`（默认 2）当前没有被调度读取**：源码里只在 Config schema 声明和校验；自 `7df508f`（2026-11-01，原生并发群讨论）起，群轮次一级的队列在 `groups/turns.ts` 的 `schedule()` 里写死：protocol 2 不限、旧协议为 1。改它目前不生效，本次未改动。
- **群成员上限**：新建群最多 6 位成员（`GROUP_MEMBER_LIMIT`），所以对新群而言 7–16 与 6 效果相同；早期创建的更大群聊才有区别。

## 2026-12-03 Bot 主聊天归入「Bots」工作区

- **工作区归属是一份名单**：侧栏按每个工作区记录里的 `sessionIds` 归类，不按会话目录推断；不在任何名单里的会话显示在「未分组」。按目录补登只在工作区存储第一次初始化时做一次。来源：锁定 rc.2 的 `@deepseek-ai/dsh-workspace` 源码，与桌面版 0.2.2-rc.5 包内同名实现一致。
- **`sessionController.create({ workspaceId })` 先建会话、后加入工作区**：Agent 准备阶段抛错时，会话日志已写入磁盘，但不会再调用 `attachSession()`。在与桌面版同一运行时的隔离宿主上实测：Bot 模型不可用时打开主聊天被拒，仍留下一个不在任何名单里的会话。插件因此在调用 `create` 前先按同一规则检查 Bot 模型（`assertBotRoute`）。
- **`Workspace.attachSession(sessionId)`**：公开方法。它会核对会话 header 的 `cwd` 经 realpath 后等于工作区路径，已在名单里时为空操作。插件只在打开主聊天时调用它，并且只对满足以下条件的主聊天调用：不在任何工作区名单里、`cwd` 等于「Bots」工作区路径、创建时间不早于该工作区的 `createdAt`（ISO 字符串）。比工作区更早的主聊天可能是随被删除的工作区离开的，保持原样。读取用 `workspaceRegistry.list()` / `get(id)`，实体的 `sessionIds` 已按 header 索引过滤。桌面版包内没有调用 `detachSession()` 的界面入口。
- **「完全权限」下的审批**：桌面版选「完全权限」后，会话记录 `approval/policy: never`。需要审批的工具调用随即记为 `approval/decided: rejected`，不是放行；当时这次 `bot_message` 要审批，所以在这个模式下一定被拒。来源：桌面版会话记录（只读）。2026-12-09 起，需要分享确认的 `bot_message` 在这个模式下不再提出确认，改为说明原因，见文末「「完全权限」下回答队友的提问」；同日再改为由 Bot 自己决定、直接分享，见文末「「完全权限」由 Bot 自己决定」。

## 2026-12-03 桌面版复验问题修复

- **已有会话换模型**：0.2.2-rc.5 的 `agent.model` 是公开 Model API。`current()` 依次返回待生效的选择、最近一次请求的选择、`agent.options`；`select({ provider, model, reasoningEffort? })` 作用于下一个还没开始准备的步骤，相同选择是空操作，调用方负责核实可用性。锁定的 rc.2 没有 `agent.model`，插件按存在与否使用，rc.2 仍走原来的组装钩子。来源：桌面版包内 `dsh-agent` 文档，以及与桌面版同一运行时的隔离宿主实测。
- **换模型的时机**：同一运行时里，步骤在 `agent/pre-step` 之前就读取 `model.current()`，所以插件在 `agent/status` 变为 `running` 时调用 `select()`，此时这一轮还没开始。`agent/status` 是锁定 rc.2 已有的公开钩子（emit 模式，载荷含 `agent` 和 `status`）。
- **回合错误码**：在 0.2.2-rc.5 里，从 `llm/stream` 钩子抛出的 `HarnessError(message, code)` 在 `turn/end` 里记为 `code: "UNKNOWN"`，只保留文案。插件因此按自己的拒绝文案识别杂活哥的模型拒绝，记录里只写错误码。
- **消息限流**：`messagePairRequests`（默认 6）与 `messagePairTotal`（默认 12）在 `messagePairWindowMs` 内限制同一对 Bot 的消息数，超出时 `bot_message` 返回 `DSH-Bot: unavailable`。默认值不变；脚本密集连发的隔离宿主测试在测试配置里调高。

## 2026-12-02 桌面版实测问题修复

- **完全权限下的委派**：公开 `@deepseek-ai/dsh-user-approval` 的 `ApprovalService.overrideOf(session)` 返回会话最后一次记录的审批策略。为 `never`（桌面版「完全权限」）时，`bot_delegate` 在提出审批前直接返回说明，不再让 DSH 以「the user rejected tool」自动拒绝。插件不批准任何请求，也不改策略；`overrideOf` 只能读到会话里的覆盖值，读不到部署默认值。2026-12-09 起，真正的「完全权限」（`never` 加沙箱 `danger-full-access`）直接委派、不再说明，只有 `never` 而不是完全权限时才说明，见文末「「完全权限」由 Bot 自己决定」。
- **原生重复调用提醒**：`repeat-tool-reminder` 是 DSH 已发布的原生消息来源（见 `@deepseek-ai/dsh-session-format-v3-to-v4` 的来源列表），由 agent loop 在同一轮里重复调用工具时插入。它不是新的用户输入，也不是后台汇报，现在和其他原生上下文来源一样，不影响派活来源判断和数据流标签。锁定的 rc.2 包里没有生成这条提醒的代码，是在桌面版运行记录里看到的。
- **可用模型列表**：杂活哥未选模型时的提示、`bot_manage` 保存模型前的检查，都用已记录的 `llm.listProviders()` / `llm.listModels(provider)`，与 Bot preset 采用模型时的规则相同。桌面版的 `list_subagent_models` 不在锁定 rc.2 的原生工具里，没有加入插件的原生工具白名单。
- **Markdown 显示**：队友消息原文改用公开 `@deepseek-ai/dsh-client-ui-primitives` 的 `MarkdownText`（群时间线已在用），由宿主提供实际渲染。
- **窗口失焦时的刷新**：客户端轮询原本在窗口失去焦点时完全停止，包括插件自己的 `dshBot/watch` 变更流。现在窗口可见但没有焦点时保持变更流，定时轮询退到最长间隔；只有页面隐藏时才完全停止。

## 群成员代问群外 Bot

群输入框的 `@` 候选取自当前群的可用成员，另提供 `@everyone`。名单或名称变更时，通过公开的 `InputTriggerController.refreshOpenMenu()` 刷新已打开的候选菜单。普通群仍可用「问 Jarvis」直接提问，或用「让通用助手问 Jarvis」委托成员转问。发送时 Host 根据当前群名单独立核对提及的成员。

群内受托成员和群外 Bot 各有独立的原生执行。问题送达取自群外执行的原生接收回执，受托成员收到答复后再生成群内消息。插件通过公开的会话接口给两个 Bot 的主会话写入收发标记。写入时用 Bot ID 和创建时间定位主会话，以便在同一会话内处理空白主会话的预设恢复。标记只包含收发事实，授权过的中转答复单独保存在数据出口中。

群转问详情通过仅限所有者的插件 Remote `dshBot.groups/getRelayDetails(request)` 按需加载。群页以群身份和轮次查询。主会话收发标记绑定当前原生会话、原生消息和托管投递标识。每段原文读取时重新校验当前读者、原任务和来源版本，单个标记只返回对应一次投递。

在隔离的 rc.5 宿主上用 `scripts/group-guest-browser.mjs` 验证两级回传。先用不同的合成答案区分群外执行和群内答复，再在 Jarvis 的原生会话核对入站和出站标记。每条公开群消息的折叠和阅读位置使用 `scripts/group-reply-fold-browser.mjs` 验证。

## 2026-11-22 群聊删除与原生会话归档（历史行为，2026-12-20 已变更）

插件的 owner Remote `dshBot.groups/deleteGroup(group, expectedRevision)` 使用群 ID、创建时间和版本定位本次确认的普通群。归档群也可删除。成员仍在执行或群关联自动协作任务时，Host 会说明阻止原因。成功后的删除回执用于处理重复确认，并防止重放旧的创建请求。

旧版删除群聊复用公开的 `WorkspaceRegistry.archiveSession(sessionId)`，由宿主归档群根会话并移除其原生置顶。普通群可能与其他群或 Bot 共用同一个工作区，因此删除以会话为单位。群目录和原生会话日志分别管理，成员 Bot 的主会话和私有记忆也有各自的生命周期。

独立的群归档操作在 rc.5 上使用公开的 `subagents.drainDescendants([rootAgent])` 停止目标群的子任务。rc.2 也提供该 API。用隔离 profile 冷启动两个宿主版本，验证同名群选择、重复请求、原生历史和成员私有记忆，复现入口为 `scripts/group-delete-host.mjs`。

## 2026-11-21 群成员名额

`dshBot.groups/view` 的 `memberLimit` 为 Host 对该群实际执行的人数上限。普通群使用 `groupMaxMembers`；自动协作群还受 Supergroup 配置约束。该值随视图计算，无需迁移存储。客户端读取缺少此字段的旧视图时按 6 人显示。停用但未移除的成员继续占用名额。

## 2026-11-19 双人问答、结果复用与首次收件

- 普通双人问答复用原生隔离执行及 Messaging 回执。Host 从真实用户指向收件人的任务文字或双方已交付的任务成果构建输入；发起 Bot 在长期主会话写的自由文本仍受原有资料出口约束。固定用途查询只接受目标及用途。私有正文授权继续绑定内容、身份及目的地。
- 原生空白主会话由首个实际展示消息通过 `Agent.followup` 启动。宿主建立受保护的 `system/message` 首项后提交展示记录。仅含已验证展示回执的步骤在 `llm/stream` 返回本地结束事件。直接向空白会话追加 `user/message` 会导致以后出现的首个系统消息无法从磁盘读回。
- 对能明确关联到上一轮单一请求的结果提问，原生会话在当前 Agent 的 `llm/stream` 返回已交付的答案。查询同时核对 Bot 代际、会话、投递证据、实际执行结算、可见范围和当前资料权限。未结算、失效或无法确认的记录仅返回状态。
- 已用同一安装包在开发宿主 rc.2 与日常版本 rc.5 的隔离环境完成首次问答、两次追问、结果复读、私有内容批准和拒绝、重启后的会话冷读。测试采用本地模拟模型。

## 2026-11-19：空白 Bot 主聊与普通群附件

- 官方 rc.5 的工作区可以复用尚未开始对话的原生空白 Session。若创建请求没有指定 preset，宿主会选择 `agentPresets.defaultId`，即使该 Session 原先属于 Bot。用户显式打开准确 Bot 代际时，插件核对持久绑定、原始 Session header、当前 preset、会话事件与收件箱，仅为仍未使用的原 Session 恢复原 Bot preset。公开 `Agent.runMaintenance` 在核对期间承接已排队的输入。`agentPresets.select` 不会重新发出 `agent/created`，因此按公开 `dsh-scope` 代际查找既有 Bot 初始化函数，并在落盘前核对实际 Bot 运行绑定。Client 在原生缓存仍显示旧身份或 Bot 目录显示不可用时，通过公开 `sessions.refreshProjections` 与目录刷新同步状态。已开始对话或身份无法确认的 Session 仍走既有保护逻辑。
- `fileUploads.resolve` 在锁定的 rc.2 合同返回文件引用，官方 rc.5 可返回完整 file 或 image block。群在绑定上传回执前验证并采用对应的标准 `ContentBlock`，图片临时编码长度不写入消息。已有一次重复封装的记录只在对应的群消息投影中恢复文件或图片，仍使用原生历史和附件权限核验。

## 2026-11-18：成员变更后的群回传待办

群目录、群输入区及历史执行详情使用同一条件识别成员版本已过期的回传。候选包括待审批的已暂存回复和旧版结果不明的记录。两类过期项均移出待审核计数，显示成员名单已经变化以及现有回传已失效。

本插件新增 owner Remote `closeStaleExports(group, expectedMembershipRevision)`。Host 在群队列内核对群代际和当前成员版本，批量记下关闭收据。无正文的旧记录也可关闭。原始轮次、交付、回传正文和私有授权不参与此次写入。关闭不会触发发送、预览、模型请求或扩大受众。原有审批与外发校验继续走既有 owner 审核路径，没有新增原生 DSH 接口。

## 2026-11-17：普通群输入动作和长期回传设置

- “只记录记忆”通过现有普通群输入框的公开菜单与草稿实现。选择后仅对下一次成功提交生效，失败、输入框让位于原生审批和重新挂载时保留该选择。Host 按既有 `memoryStatusOnly` 合同执行。
- 群设置新增两个 owner Remote。读取接口返回当前受众、可设 Bot 及持久设置。修改接口核对群版本、名册版本和准确读者，仅持久保存指定 Bot 的未来回传偏好。审核队列仍只处理当前回复，设置操作不会批准已暂存的正文。自动回传继续使用既有逐份精确内容校验。没有新增原生宿主依赖。

## 2026-11-17：原生日程与方法评估的 rc.2／rc.3 公开合同

只读核对锁定 rc.2 包与仓库内官方 rc.3 `app.asar` 的公开包入口：rc.2 日程目录以顶层 `sessionId` 归属；rc.3 以 `target: { kind: 'session', sessionId }` 归属，规则为 `rrule`。插件仅接受这两种准确 Session 归属，拒绝互相矛盾的 ID，也不从 `new`／`new_once` 或 involvedSessionIds 推断 Bot 身份。既有 sidecar 保留 Bot birthday 与原 Session，改变目标或重建 Bot 不接管旧任务。

rc.3 公开 `schedule.edit({ id, action, expectedUpdatedAt, patch? })` 取代旧 `update/delete`；规则编辑传 `patch.timing: { kind: 'rrule', rrule }`，保持原生验证和 updatedAt CAS。Client 当前合同的 history 只传 id／limit／before，旧合同保留 sessionId。插件“立即执行”仍是已有、需 owner 确认的手动工作流，不冒充原生定时触发或修复尚未证明的冷恢复。

rc.2 `sessionController.inspect(id).events` 与 rc.3 `sessionController.events({ address: { kind: 'session', sessionId }, maxMessages })` 均为公开只读历史入口。rc.3 返回 `{ records: [{ type: 'event', event }], hasMore }`，不调用 resolveAgent 激活 Session。方法评估在第一次文档工作准入前核对能力；交付后核对准确 input／assistant ID、turn/end、provider/model 和输出摘要。有界历史不完整或任一尝试中断时保留已取得的尝试收据及 failureCode，状态为 unknown，不压成无收据的 completed，也不自动重跑。真实同包运行结果由本轮最终验收记录单独确认。

整理 unknown 的 owner 关闭复用 `decideConsolidation(action='close')`。精确 proposal op 已存在时先核对，不重复生成；没有 op 的停留收据可由 owner 关闭。沿用既有 rejected 工作流终态与 decisionId/hash，另以只读投影标识 closedUnknown；不声称原生执行失败，不退还 modelRequests，也不把缺失 usage 当零。活跃生成不能关闭；来源失效的已提交候选不展示正文，且不会永久挡住有效新整理。

## 2026-11-17：小群固定回传待办与记忆写入回执

- 固定待办使用既有群 composer slot。批量操作串行调用既有 owner Remote 的单次决定。每条仍绑定准确预览、交付版本与受众。新增 `discardExport` 允许 owner 用准确版本丢弃失效的待审正文，无须先读取。已发送消息与持续许可分别保留结果。
- 记忆写入状态从公开 Session 的 `tool/call` 和 `tool/result` 核对。匹配成员会话的本轮输入、调用身份和准确的 `bot_memory_save` 成功收据。状态模式只对普通群新轮开放，允许私有记忆相关工具，群根只显示状态，不发布成员生成的正文。
- 普通群派工和参与群经历召回以相同内容的已发布副本证明授权。派工前再次校验最后纳入的正文和附件。主动任务托管副本按创建时的 `flowId` 与调用身份清理。原生会话历史按既有合同保留。
- group composer 使用会话范围内的样式隐藏零正文、零工具、零子执行的原生流程行。正常成员会话与原生详情不受该样式影响。rc.3 实际行为以同包浏览器收据为准。

## 2026-11-17：完成后的私有群回复审核

实际 rc.3 的原生 `ApprovalService.request` 与锁定 rc.2 合同一致：只能在开放的 turn 内请求；本轮故障的子任务已 `turn/end: completed`，不能在回传时补调原生审批，也不能改写 never 或伪造开放轮次。复用公开 Typert owner principal，增加插件自己的 `reviewExport/decideExport` 精确内容审核，明确区别于原生工具审批。Remote 不向模型暴露，owner 预览为纯文本，不加载 Markdown 图片；展示完整内容、群和全部读者后，决策绑定内容摘要、成员代际、delivery revision 和来源版本。

待审核回复存入已有 memory domain 的 `flows`（awaiting-approval），由原有 forget/epoch 清理处理，不存第二份私有正文。批准沿用 OnceGrants、两次出口检查与持久消费；保留原来源标签，不更改私有记忆 readers、不泛化后续权限、不自动启动成员或重放模型。未知实际发送仍 unknown；确定未发送的权限拦截、待审核、拒绝分别提示。重启保留未批准项，但不保留可重放的批准。

旧版 native-failure 仅在 owner 主动核对时，用公开 `sessionPersistence.open(..., 'read')` 和 Session 事件校验父/子/preset/输入/最终轮次；无既往出口记录、无已发布回复且可重现权限拦截时，才生成待审核项。原生 ambient 只按既有精确白名单忽略，不把它作为授权。

真实 Host、Browser、源码检查和部署证据见 [回传修复验收](releases/v0.7.1.md)。

## 公开包名迁移与原生设置归属（2026-11-16）

沿用已公开 0.6.7 的安装包名 `dsh-botgroup`。锁定原生 ui-plugin-manager 的 `plugins.bundle.config` keyed slot 按 npm 包名分发，故本版注册键改为 `dsh-botgroup`；内部 locale／Remote／存储及 `id: dsh-bot` 保留。Supergroup 配置保存核对当前公开包名，精确来源仍由原公开配置 API 处理。旧名到新名迁移须移除旧 bundle 并只改具名覆盖的 name，不能同时加载两份产品。实际同包升级与界面验证见[0.7.0 准备记录](releases/v0.7.0.md)。

## 官方签名宿主与独立 Bot 界面组合（2026-11-14）

- 官方 `0.2.2-rc.3` 继续 installation-first；同名 profile 包不能覆盖 native Client。复用公开 bundle 的静态 patch、文件入口和 canonical manifest identity，不修改官方 ASAR 或签名。
- 替代 web-app 保留五层官方声明及唯一 root Loader IDs，仅将三个 Client 的入口指向独立包。不能用新 Loader ID 或重复 ID 冒充原生设置归属；实际 `ui-chat` namespace 与公开 settings 修改、读回、写盘必须独立验证。
- Electron 保留 `desktop` profile，CLI boot/dump 被拒绝；`plugin --profile desktop add` 允许维护已初始化 profile。离线配置组合使用候选 `@deepseek-ai/dsh-app-boot` 根公开导出的 `loadProfileDirectory`、`readProfilePatches`、`renderConfigDump`，不启动 Host，也不导入内部实现路径。
- Bundle 只接受静态 patch 文件／数组，精确版本准入并不提供跨版本自动 fallback。以后升级需要同步迁移或恢复官方组合；本次官方签名通过不等于已运行下一版本自动升级。

同包 Host／Browser、官方签名、设置迁移与实际日常部署边界见[本轮验收](verification/official-signed-desktop-update.md)。

## 自动协作的可见 Bot 消息与身份（2026-11-13）

- 通过既有 Messaging 存储与公开 `Session.append('user/message', ..., { surfaceOp: 'append' })`、`sessions.flush` 将实际问答写入双方真实主聊；沿用既有消息来源和消息卡。此类 scoped 展示行不进入 Inbox，不调用 followup，不被旧 delivery/recovery 再次派工。
- 展示排除只接受持久记录的完整摘要、Bot 身份和主聊归属；不将任意 notice/source 字符串变成人类授权。人类来源、队友安全与消息 provenance 均处理准确的已持久化展示行。
- 根请求用原生独立的发件执行产生安全实际问题，再以明确 sender／recipient／question 发送。工具返回实际正文和引用，不声称长期主聊草稿已原样转发；notify 只投影通知而不启动收件模型。
- 用公开 `system-prompt/assemble` 对存在的工具 schema 过滤，草稿为空、收件仅受控 Bot 工具；当前 0.2.2 该阶段可尚无 tools 数组，按能力检测保留原形。受限执行不注册本插件的 standard／Bot 管理工具，真实 dispatch guard 保留。`agent/request` 仍只控制模型参数，未添加 tools override。
- 原生 `SubagentResult.diagnostic` 与精确请求失败码用于预算／空回复／native error；不从空输出猜测用户拒绝。双版本实际传输、旧模式、冷恢复和 CUA 证据见[消息交互验收](verification/bot-message-interaction-repair.md)。

## Supergroup 任务内自动协作（2026-11-13）

- Leader 的工作区文件派发使用 0.2.2 的公开 `sandboxPolicy.registerWritableRoot(session, directory)`，仅为本次受控子会话登记指定目录。运行时验证精确工作区、子会话和原生工具归属，并在退出时撤销登记。`working-directory` 是原生目录变更通知，不授予派发权限。
- 复用公开 `subagents.getProvider('spawn')`／`startActivation`，核对 `inheritsParentContext=false`、`agentPreset`／`depthLimit`／`prepareContinuable` 能力；`delivery: 'caller'` 将结果返回调用者，不自动写对端私人主聊。每次 activation 的深度按已授权读者与成员预算计算，不修改全局 groupMaxDepth。
- 原生子执行继承发起任务的 workspace／sandbox 边界、初始审批为 never。Bot preset 通过精确 childId／parent／preset／身份 reservation 识别干净任务，跳过本插件私有记忆、群回忆和 connector 自动注入；人格、原生运行上下文和技能目录仍由宿主保留。
- `agent/request` 在实际每次模型请求前计入既有工作预算。群的回调从 Groups 队列外进入同一工作计数，不新建调度域；Messaging 仅串行 native 接纳，不持目标队列等待结果或主聊 idle。
- 不改原生审批策略或通用答复器；原生 `next ask/deny/cancel`、guard 均保留。有效工作仅避免本插件重复 ask，资料出口仍核对实际 label。新任务使用真实用户文字投影，不重置父私聊的旧标签。
- 补充核实公开 `dsh-agent` 的 `model-selection` ContextFormed notice；它与已有精确 metadata 同样不构成人类授权，未知来源继续拒绝。
- 两个真实 Host 已用同一冻结包验证 direct／group／专家／接续／停止／恢复／旧格式兼容与标签保留；运行证据、原生审批审计及未执行范围见[实施验收](verification/supergroup-collaboration-authorization.md)。仓库依赖仍锁定 rc.2，未修改只读参考或日常安装。

## 原生上下文来源与协作审批（2026-11-13）

- `skill-catalog`（tool-skill 的 catalog source）和 `user-approval`（user-approval 的 ContextFormed 策略提示）均是原生上下文，不是人类或队友的实质授权。共享 helper 精确识别这两种及既有四种来源；消息、委派、Supergroup、跟进、wake 与新 data-flow payload 分类共用，不允许未知 kind 前缀或任意 context form。
- 跳过原生 metadata 后仍必须有真正的人类输入；不清除旧 unknown/no-egress 标签，不替代精确内容／目标授权。缺少真正用户输入的委派也明确拒绝。
- Native never 在 dispatch 前自动返回 rejected，Tools 仍可能使用“the user rejected tool”文案；该文案不能证明用户点过拒绝。Full access 默认与 never 配对，workspace-write 默认与 ask 配对，文件权限与审批能力不能混为一谈。
- 同一冻结包在 rc.2 与当前 0.2.2 的真实 Host 完成零预热首轮、真实 Skill 目录、native 策略提示、精确授权／拒绝和问答闭环；日常策略保持 never，详见[诊断与交付](verification/bot-native-context-approval.md)。

## 整体交互巡检补充（2026-11-13）

- 群成员只读执行的 factory-local views 与 Bot 主页面一样，通过公开 `conversation.session` owner 指定 chat，不继承没有入口可切回的轨迹选择。
- `ConversationContent` 通过 `useSessionStatus` 订阅 pendingInteraction 并传入 composer chain owner。群根／只读成员的 selector 在 pending 非空时让出，复用原生审批／问题接管，不读静态私有状态，也不放宽委派 never 策略。
- 自有侧栏菜单复用公开 Menu portal/autoFocus；资料附件核对本插件 RemoteResult，并显示已有双语错误。成员列表新增的是本插件内部可选展示参数，未新增 DSH API。
- command-mode 注销必须等待旧 UI 与公开 command handle 的 disposer，再准备新代际；异步清理完成不能覆盖后来发布的模式状态。

实际与合同证据、最终日常包及未运行范围见[整体交互验收](verification/bot-mode-interaction-audit.md)。

## Bot occurrence 的聊天视图（2026-11-13）

公开 `conversation.session` owner 支持 `{ view?: string }`，原生按 `view ?? active?.id` 渲染；`chat` 为原生 Chat 注册 id。Bot 的 factory-local `ConversationViews` 显式传 `{ view: 'chat' }`，避免继承轨迹偏好且隐藏原生标签后无法切回；不写原生 store 或偏好。`conversation.content` 自身仍只传公开的 variant/phase/hero，保留 embedded。rc.2 及当前桌面 0.2.2 源码均核实，实际结果见[聊天视图修正](verification/bot-mode-chat-view.md)。

## 单一模式菜单（2026-11-13）

标准侧栏的 `sidebar.footer.action` 为横向追加区域。将模式切换与旧 Bot 会话入口组成一条贡献、一个原生按钮；会话入口作为同菜单动作复用原 Modal。移除独立 footer 的通用背景容器，避免白块与重复入口。仍使用原 owner Remote 与公开 Menu/Button，没有新增 DSH API。结果见[侧栏底部修正](verification/bot-mode-footer.md)。

## 桌面入口与窗口按钮避让（2026-11-12）

- 复用 `sidebar.footer.action` 的 additive slot，使标准模式直接显示当前模式；Bot sidebar 的自有 footer 使用同一个 ModeSwitcher。owner settings/configure 和 expectedEnabled CAS 不变，没有新增 Host API 或定时轮询。
- 侧栏顶部按公开 `--dsh-frame-top-clearance` 减 `--dsh-frame-chrome-top` 留白。当前 Darwin 为 48px，Windows 不重复预留 chrome；原生 `shell.leading` 只有 Darwin 收起侧栏时出现，保持紧凑，不将其当唯一切换入口。窄屏 header 不再覆盖公开 leading clearance。
- 用户指定的彩色品牌使用共享轮廓及仓库 SVG 的固定资产色；只有 BrandMark 的源映射可使用这些颜色，其他 UI 继续使用主题 token。旧 BotBrandGlyph 和个人头像不改变。

真实双向切换、展开／收起、日常截图及数据收据见[桌面修正验收](verification/bot-mode-desktop-polish.md)。

## 日常 0.2.2 桌面适配（2026-11-12）

用户已明确选择日常 DSH 桌面版，完成[必要适配与实际部署](verification/bot-mode-desktop022-delivery.md)。下方“仅独立审批／桌面未改动”是各历史轮次的范围，不代表本次部署仍待授权。

- 以当前应用 `0.2.2-rc.2` 的准确 Client SHA 为基线创建三个 pure patch；没有将旧 rc.2 Client 整包替换到新宿主。原生 DOM/native keyboard/IME/modal 仲裁保留，只新增模式路由、Branch 入口及隐式 blank 的 preset 保留。公开模式合同仍与此前一致，详见 `adapters/bot-mode-desktop022/README.md`。
- 当前公开 `SubagentActivationSpec` 从旧 `request` 包装改为顶层字段。`compatibleActivationSpec` 在一次原生调用中同时提供相同引用的顶层字段和旧 request，四处启动入口共用；不重试、不扩大 agentOptions 或来源。
- 当前公开 `subagents.namesOf(sender).self` 参与原生后续消息前缀。Groups 先核对 root session 与活跃 Agent 完整身份，再按该公开方法产生一个准确内容摘要；只有旧方法缺失才使用原 Session ID，错误或空名称拒绝。
- 实际日常应用的三个 Client 来自 app.asar，单独装同名 profile 包不能证明解析来源。已更新三 Client、runtime inventory、ASAR 完整性和本地签名；生产 main/Host/Renderer 未改，测试隔离启动改动不部署。真实 HTTP factory 另行逐字节核对。
- CUA 真实系统快捷键和 CDP 注入按键属于不同输入路径。日常按键由前者验证；不把 CDP 搜索超时改记为通过，不修改用户键位。日常没有发送真实模型消息。

开发依赖仍锁定 `0.2.1-rc.2`；上述 native `0.2.2-rc.2` 兼容通过独立适配与功能检测实现，未升级项目依赖或修改只读参考。

## Bot 中心当前实现与适配合同（2026-11-12，独立审批服务已部署）

- 用户授权的 Bot 中心实现已部署到独立 `0.2.1-rc.2` Web 审批服务，当前桌面与数据保留。最终同包 49 项 Browser、31 项双窗口重连、23 项冷启动及 5 组真实 Host 检查通过；三项必要适配与原版 Renderer 的实际响应来源有完整字节校验。真实桌面 `0.2.2-rc.2` 副本只证明命令桥；完整桌面 UI 和真实模型质量未验证。详见[交付验收记录](verification/bot-mode-delivery.md)。
- 仓库内 shortcuts 适配新增公开 `registerCommandMode({ id, priority, commands }) -> { ready, dispose }`；模式临时覆盖命令与目录呈现，保留原键位和偏好文档。Client 等待 ready 后进入模式，关闭与卸载等待 disposer，所有资源受 `ctx.effect` 管理。该 API 属于独立适配产物，不是未适配 DSH rc.2 自带能力。
- 原生回复尾栏的“在新对话中分支”由 `TurnTailNodeView` 内直接构造，`conversation.chat.assistant-actions` 只能增加附加动作，不能屏蔽该原生按钮；实际 `forkAt` 直接调用 Session fork，绕过键盘命令。仓库内 Chat 适配订阅公开 `modePresentation`，并在执行时通过 `resolveCommandMode` 重核；原生 Chat 用 `registerCommandModeSurface('chat.branch')` 登记其生命周期。Client 要求 `commandModeSurfaces` 含 `chat.branch` 才能开启完整模式，保留原生复制、反馈和退出后的分支行为；最终同包运行证据单独验收。
- Client 通过公开 `sidebar`、`shell.leading`、`main.conversation` 与 `conversation.content` factory 处理 Bot/群导航，未知 Session 仅显示不可用说明；初始设置、依赖未就绪或失败时使用公开槽显示 guard，避免回落到可操作的 Session 树。关闭模式不保留额外轮询，设置变动用原生 Remote watch、连接/可见性事件及服务/能力就绪事件重核；开启后复用现有共享 UI scheduler。
- 原生 Workspace 的隐式空白复用改为复用其已有 `restoreBlank`，按精确 projection 保留 preset；显式选择 preset 的行为不变。适配通过 `registerCommandModeSurface('workspace.blank-preset')` 登记能力，Client 缺少该能力时不启动完整模式；无需 Bot ID 前缀特判或伪造消息。真实跨窗口和冷重启证明全部 Bot 主绑定不变。[Workspace 取证](../adapters/bot-mode-workspace/README.md)
- 自定义 Bot shell 调用公开 `conversation.content` factory 时使用 `variant: 'embedded'`。固定 rc.2 的 `ConversationContentInputProps` 明确提供 `main | embedded`，原生 sidebar-chat 也使用 embedded；该变体自行提供原生内容根与 `data-content-phase`，使滚动区域、settling 隐藏和 active composer 的 sticky/层级规则完整生效。`main` 变体依赖原生 `ConversationRoot` 祖先，不能在替换该祖先的 shell 中直接套用；本轮仅更正公开参数，不复制内部 CSS。最终包真实长群消息下的发送命中已通过。
- 本插件 owner Remote 新增 `dshBotSupergroup.catalog`、`byGroup`、`sendGroupInput`：核对完整 Bot/Group 身份、work/revision、幂等 operation、真实群根人类输入与真实 memberIds/replyTo，并保留输入与原 Bot 交付收据。自动群不退回普通 send；冲突保留消息与草稿，未知执行状态不盲目生成新操作。它们属于本插件合同，不是 DSH 原生接口。
- 专家工具会在 Groups 队列中登记工作请求，因此工作目录投影、群输入预查和排队接续不得持工作队列等待 `Groups.view`。审批服务实际暴露过这两条队列的锁反转；现将 Groups 查询移出工作队列，仍在原串行边界核对收据，并保留实际派工前的成员版本、来源、预算和取消 guard。增强真实 Host profile 同时执行专家工具与持续目录观察，证明同群 2→3 及后续原 Bot 交付，无需调整 DSH API 或 worker continuation。[并发与输入取证](spikes/bot-mode-group-input.md)
- 工作卡片停止前通过既有 owner `forSession` 重新核对精确工作与 Bot/群代际，并以最新 revision 请求取消；只有明确 `dsh-bot/conflict` 可重读重试一次，传输不确定时不重放。已终态不会被陈旧卡片改成取消；不放宽 Host CAS 或增加新的 DSH API。
- rc.2 Client artifact revision 包含 mtime/ctime/size。独立服务准备阶段只复制内容变化的 Client，同 SHA 插件不重装但仍审计冻结包与全部安装字节，避免每次重启人为触发核心 HMR。五包路径/哈希/mtime/ctime 在同包进程重启前后相等，两旧窗口自动恢复通过；这不等于通用核心代码热替换已获支持。探索的 Renderer 适配为未部署实验，最终使用原版基线。
- 冻结 `release-jYmDrK/dsh-bot-0.6.6.tgz`（SHA256 `593c70327de149cec5e3abfffbe843138c606ed2c26a8560bbe4d0e6b05b7a66`）已在隔离 rc.2 Host 完成 5 组增强验证：专家/目录并发、真实群输入/原 Bot 回答、幂等与 conflict 保留、忙碌排队、取消已排队结果。证据 `.dsh-dev/bot-mode-supergroup-input/1794493021878-89570/`；安装后指定 Host 文件及 Client 字节一致，群根和真实模型请求为零。本 profile 未加载 Browser，不将 Client 字节一致当成 UI 或 owner Remote 用户认证证据；整体同包门槛仍看交付验收记录。
- 除本节外，下方按日期编排的 API 取证均为各次运行快照；同日 B00、前置源码核查和原 Supergroup 记录均保留其当时的范围与结果；其中“未实现”“NOT_RUN”和旧桌面版本属于历史快照，不作为当前实现状态。

## 历史：Bot 中心模式原始 B00 运行结论（2026-11-12，适配前）

- 真实 rc.2 Browser 中使用公开 sidebar/leading slot 保留原生 Conversation 后，原生 New 仍离开 Bot，Archive 仍归档绑定 Session；重复 command ID/默认键实际拒绝，公共 disposer 恢复成立。9 项反例探针完成，但 **B00 Gate FAIL**。实际 Client 需 HTTP test-only apply 插桩才能加载探针；安装字节核对未等于实际响应核对，不能把该实验作为产品同包验收。[Shell 报告](spikes/bot-mode-shell.md)
- 普通 Groups 真实根人类输入通过 `Agent.followup` 保留引用并让原 Bot 排队回答；同来源换新消息 ID 会重执行，新 source 未准入会被 data-flow 标 unknown。worker continuation guard 保持精确拒绝。当时完整 work/revision、owner Remote 与耐久回交付尚未实现，因此不能直接套普通 send；后续实现以本页最新记录为准。[群输入报告](spikes/bot-mode-group-input.md)
- 当时核对的未适配桌面随附包元数据为 `0.2.2-rc.2`，其公开 shortcuts 没有临时路由。内部 `navigation.ts` 导出类不等于公开 `/client` 入口导出；当前入口实际只导出 apply/inject。当时隔离桌面桥为 NOT_RUN，适配范围尚待裁决；用户随后已授权[必要独立宿主适配](design/supergroup/host-command-routing.md)。原[完整记录](verification/bot-mode-b00.md)区分运行与源码证据。

## 历史：Bot 中心模式前置源码核查（2026-11-12，适配前）

- 公开 `ui-layout` 的 `sidebar` root single slot 可以整体替换导航；`shell.leading` 需同步处理 macOS 收起侧栏后的入口。原生中央 Conversation 与右栏有公开 factory/slots 可复用。替换 sidebar 会影响其声明的子 slots，不能假定原设置栏仍自动存在。源码：固定 rc.2 `packages/client/ui-layout/src/client/index.ts:58–119`、`ui-sidebar/src/client/index.ts:76–98`。
- 项目已通过 `openConversation(botId)` 和主对话持久绑定按 Bot 导航；新列表可将 Session ID 留在内部，群消息已有真实 speaker 投影。新旧历史只可按核实归属关联，不能按显示名或 preset 猜测完整私聊归属。
- 全局 `session.new/search/fork/archive` 由 `ui-workspace/src/client/shortcuts.ts:81–116` 注册，不随左树隐藏而消失。`ShortcutCommand` 没有已核实的 `when/isEnabled`，同 ID/默认键冲突注册报错（`shortcuts/src/client/types.ts:20–31,114–137`、`registry.ts:84–98`）。workspace 同插件同时提供原生 Conversation 依赖的导航服务，卸载不是已证可行方案。
- 当时 Supergroup 人类输入核对绑定发起 Bot 主对话；群内参与需新桥接真实群输入、原工作、队列和原 Bot 回交付，不得将群发言伪造主对话 user source。完整快捷键接管、群输入桥接和模式可逆恢复均 **NOT_RUN**，由 [B00](../tasks/supergroup/BOT-MODE.md) 在隔离环境先验证；未新增依赖或修改宿主。[审批方案](design/supergroup/bot-mode-proposal.md)

## 历史：原 Supergroup 实施与原生运行核查（2026-11-12）

- 分支 `codex/supergroup-p0` 采用 **Groups + 原生 Subagent** 路线。真实 rc.2 Host 证明原生 Team 不能通过现有公开 provider seam 保留独立 Bot preset/model，直接 Bot 子任务还受既有 continuation guard 约束；中性 preset 的 Team 增员、消息和清理测试通过。[原生取证](spikes/supergroup-native.md)
- 新增 `Groups.createSupergroup/sendSupergroup/editSupergroup/refreshSupergroupAuthority` 等是本插件内部 Host 接口，不是 DSH 新 API。非 JSON 的临时能力对象核对真实主会话、人类消息、Bot 代际、配置、读者范围、实际请求预算与期限；冷启动不自动恢复该能力。
- 原始文字以 `dsh-bot-supergroup` 来源关联真实输入，不伪造人类来源。初次准入绑定未来可能参与的获准专家池，活跃 roster 另行维护；后续 `ManagedOutlets.inherit` 仍取读者交集，私聊、私人记忆和被撤销来源不会被增员或摘要重新授权。真实 Host 已覆盖同群 2→3、同工作新输入、来源、私人 canary、撤权和预算不清零。[群薄桥取证](spikes/supergroup-groups.md)
- 在现有 Bot preset 的所属 Agent 上动态注册受控工具与专家目录，保留 preset/主会话/记忆绑定，不调用已开始会话的 `agentPresets.select/recompose`。Supergroup 单项设置变化复用原生 ConfigEditor 与 volatile 更新，避免整个 Bot fiber 重启。
- Client 使用公开 `uiConversation.events.register` 和非独占 `conversation.chat.node` renderer 在原始消息下投影真实群执行；不替换原生输入行或聊天 View。管理接口 `dshBotSupergroup/forSession` 与 `cancel` 使用严格 Typert codec 并要求 owner。[UI 运行记录](verification/supergroup-ui.md)
- 可见配置入口通过公开 `plugins.bundle.config` keyed/root slot 注册，key 为 `dsh-bot`；仅提供 Config schema 不会在原生插件详情自动生成设置表单。`@deepseek-ai/dsh-client-ui-plugin-manager/client` 仅用于类型导入，精确开发依赖锁定 `0.2.1-rc.2`，不新增运行时平台模块或 peer。新增本插件 owner Remote `settings/configure` 使用严格输入输出，通过公开 ConfigEditor、`loader.locate/resolve` 校验所属插件并保存；检查 expectedEnabled 与当前配置，确认局部更新成功后返回，不提供模型设置工具。新包已完成真实隔离 Browser 开关、冷启持久化与零模型检查，该次历史核查在当时的桌面 `0.2.2-rc.1` 看到关闭的开关和运行中的组件，不作为本轮 `0.2.2-rc.2` 隔离副本或新 Bot 中心候选的运行证据。[本地部署](verification/supergroup-desktop-deploy.md)
- 首版协作仅消费准确的当前用户文字，不复制父会话；新 scoped worker 工具限定为 `group_message`（含专家请求），已有普通群和原 `bot_delegate` 审批规则保留。完整命令、同包证据与未运行范围见[实施验收](verification/supergroup-p0.md)。下方设计核查的 NOT_RUN 是实施前状态。

## 历史：Supergroup 原生能力设计核查（2026-11-12，实施前）

- 只读参考树已恢复可访问并核对为 `dsh-v0.2.1-rc.2`。下方 11-08 的“参考源码目录缺失”是当时记录。本轮不修改参考树、依赖或日常 profile，也不新增产品 API 依赖。
- 原生实验性 Agent Teams profile 默认关闭，公开服务和工具支持 Lead 创建、消息、任务与后续增员；普通 teammate 只能向 Lead 请求，服务层拒绝其直接创建。`SpawnTeammateRequest` 没有 `botId` / `agentPreset` / 独立模型选择参数，不能认定已支持现有 Bot 自动入群。
- `agentPresets.select` 在已开始会话上锁定；新 preset 入口与既有 Bot 绑定仍须组合验证。现 `bot_delegate` 强制 ask，原生 child 初始输入使用 user source；模式开关不能直接替代具体授权，也不能将自动输入伪装为新的人类指令。
- 现有 Groups 修改成员推进 `membershipRevision`，旧轮次的派工和部分回传要求版本一致；data-flow 还会核对完整 audience。增员需要安全轮次交接及真实共享范围准入，不能仅调用 edit、移除 guard 或通过摘要扩大历史资料权限。
- 详细固定版本源码与 SG00 正负例见[原生复用矩阵](design/supergroup/native-reuse.md)。以上是源码事实；自动组队、途中加入既有专家、原对话交付的新组合均为 **NOT_RUN**，不能继承旧群、原生 Teams 或主动跟进的验收结论。

## npm 包名迁移（0.6.7，2026-11-12）

- `dsh-botgroup` 是安装和模块解析名称，稳定的 Cordis 行 `id: dsh-bot`、存储域、数据路径、locale 与 Typert 合同保持原值。Client 工厂 ID 与 npm 包名一致。
- 原生 ConfigEditor 可写入带 `name` 的 profile 覆盖行；原生组合器在名称不匹配时跳过整行。两个隔离 Host 都实测：remove/add 保留文件，但必须在启动前将原插件覆盖的可选 `name: dsh-bot` 改为 `name: dsh-botgroup` 才能恢复自定义设置。只保留 id 不足以证明自动迁移。
- rc.2 和 rc.1 均通过公开 npm 包名安装 `dsh-botgroup@0.6.7`，并核对 810 个安装文件的摘要，完成 Bot、群、记忆、会话、ConfigEditor 主动设置和冷启动验收。rc.2 另通过八组 Web 布局。未新增 DSH API 或依赖，未修改日常桌面，未使用真实模型。 [0.6.7 发布记录](releases/v0.6.7.md)

## 历史：个人 Bot 群经历召回（2026-11-09）

- `@deepseek-ai/dsh-session-query@0.2.1-rc.2` 公开 `readSurface`、`observeSession`、`readEvent`、`filterEvents` 和 search API 已在隔离真实 Host 核实。默认 Web 全文索引关闭；开启后的搜索会先协调语料，中文连续子串也不等同于全文词匹配。因此产品先用现有群执行记录核验范围，再从公开当前 surface 精确读取允许消息，字面匹配分页。详见[原生取证](verification/group-recall-native.md)。
- 当前群问题与成员公开回答来自原生 surface；成员 child 原日志仅核对其真实输入进入 step 的执行证明，不返回私人 child 历史。最小宿主使用公开 `sessionPersistence.stat/open/read` 和 `Session.surface` 只读回退，不创建 Agent，不调用 `agents.restore`。
- `readSurface` 没有 AbortSignal 参数，取消只能结束调用方等待；冷日志读取仍可能为完整目标文件。配置提供候选数、长度、事件/字节、期限和已读来源预算，不能把逻辑分页表述为底层无扫描。
- 召回工具使用公开 `tools.register` 及返回的 disposer，复用当前 Bot 提交后通知同步撤下/恢复，解决 rc.2 `tools.restrict` 无法隐藏同层本地工具的问题。来源依赖保存于原记忆域新表，仅含引用与哈希；最终 `llm/stream` 钩子精确按 `options.sessionId` 检查自己的会话，不能将 Agent 作用域假定为全局流事件的自动过滤。
- 该次 2026-11-09 核查的 `SessionController.fork` 在两个当时宿主的持久 header 不一致：rc.2 有 `parentSession`，桌面随附 `0.2.2-rc.1` 仅有 `isSeeded`。带父链的复制沿准确祖先收据核对；无父链复制只可匹配当前 Bot 代际已绑定主会话的全部精确已读引用，再复核当前来源，末端重核主会话绑定。此路径使用本包已有 `boundSessionId` 和公开 Session/header/stat，不搜索任意私聊，不恢复 Agent。分叉不暴露仅供主会话的新召回工具。rc.2 既有后台继续保护会拒绝该带父链 Bot 分叉，未在本任务扩大其许可。
- Remote 为插件自身 owner 合同，Client 复用原生群导航和聊天草稿入口；中英提示说明群记录是历史数据而非新的指令。验证和限制见[本轮验收](verification/group-work-recall.md)。

## 0.6.6 非定时个人与群跟进（2026-11-09）

- 主动设置已接入公开 ConfigEditor、Schemastery `.volatile()` 和 Loader `loader/volatile-update`。稳定 Host 保留 Bot registry、所有者 Remote 和会话 guard；只有主动子 fiber 随主动配置替换，普通或混合配置仍显式调用公开 `Fiber.restart()`。同一冻结中间包的两个宿主验证了存活会话继续聊天、记忆和原生审批，旧 pending/auto/通知隔离及两个强杀窗口。下文 P0 的失败记录是重构前基线，当前证据见[生命周期报告](verification/v066-follow-up-lifecycle.md)。
- 本地事实沿公开 `session/event`、`Session.eventAt`、`Session.snapshotEvents`、`sessions.flush`、`sessionPersistence.stat/open/read` 和 `subagents.listChildren` 核对会话代际、父子归属及真实事件。读取失败不伪造任务失败，原生 completed/idle 不作为业务验收。观察只使用现有主动维护循环，不启用模型或另设调度器。
- 群索引复用公开 `@deepseek-ai/dsh-storage-domain` 的 `DomainChanged` 类型及 `domain/changed` 事件，按 domain/table/key 从原表准确读取最新记录。监听由 ctx.effect 持有，索引与群服务一起释放；不增加持久索引表。真实 JSON 域耐久写入、关闭重开和两宿主群执行通过。原生 `KvTable.entries()`、`listChildren()` 与 JSONL 冷读取仍可能取得全快照，不能把 Host 的逻辑分页误记成底层物理零扫描。
- 个人 `bot_follow_up` 在现有模型轮次通过公开 `tools.register`、`tools/pre-execute` 和 ToolRuntime 审批执行；只有可核对的原人类消息及 allowed-once 审批事件才能登记。操作前 flush 原生会话并复核当前主会话、Bot 代际和范围版本，后台消息不能提供人工授权。
- 普通群工作者由原生 spawn 创建，其 `approval/policy=never` 保持不变。群工具只登记准确群根人类消息与工作者 tool/call 的待确认草稿，所有者通过现有卡片确认后生效；不能将草稿登记称为已获原生执行审批。原生群来源、冷启动确认、成员私聊隔离均有同包实测。
- 同 Ticket 续办沿用固定协调器的 `Engine.retryTicket`。对执行器明确丢弃并结束的 Ticket，用户批准后以真实人工 Trigger 调用 `Engine.attach`，仅在该次调用内重新核验原 mandate，保留原 Ticket 和尝试历史。Engine 是固定研究原型的封装，不是新增 DSH API。未确认执行结果不自动重试。
- 群级继续处理复用原群队列、模型选择及公开 `agents.create`、`Agent.followup`、`agent/request`、`sessions.flush`。一次批准只允许一个选定成员、一轮只读且零工具请求；群/成员/Bot/模型快照在实际派工前复核。原失败轮次只作为归属引用，不将旧私聊或旧群提示自动复制到新请求。批准先提交时，范围暂停不撤销该次手动工作。
- 新增 owner Remote 是 DSH-Bot 自身合同，继续使用公开 Typert principal、严格 schema 和 ctx.effect 生命周期。迁移复用原 SQLite 与原生 storageDomain，未增加独立业务数据库；本地旧协调库为 schema 8 → 9，公开 0.6.5 首次开启创建 schema 9，详见[四条升级验证](verification/v066-upgrade.md)。
- 当前已冻结 0.6.6 候选并完成双宿主、Web 和升级取证，见[本地验收](verification/v066-local-follow-up.md)。定时自然停机恢复与同源消息兼容继续 FAIL，用户已确认后续版本补齐，未接入本版产品入口。

## 0.6.6 P0：日程消费与首次开启（2026-11-09）

- 本轮使用同一冻结的本地 0.6.5 包，在锁定 CLI `0.2.1-rc.2` 与桌面 CLI `0.2.2-rc.1` 的隔离 profile 上运行。未新增产品依赖、未修改原生源码或生产 profile。实际请求由合成适配器与本机回环计数，不能当作真实模型质量验证。
- `@deepseek-ai/dsh-schedule` 根入口公开导出 `renderReminderFraming` 和 `renderRecurringReminderBatchFraming`。结合公开 `history`、原生消息及准确登记，可反验完整消息；正常个人/群提醒和混批零模型过滤均有真实 Host 正证据。`source.kind=schedule` 本身既非 occurrence 身份，也不能区分提醒与桌面的原生 `[SCHEDULE CHANGE]` 管理消息。
- 原生投递顺序仍是 followup、Session flush、逐任务回执；receipt 失败后会有持久 Inbox 但无原 messageId 回执。输入过滤与生成提醒分离的探针已验证：过滤不授予提醒权限，普通片段保留原身份，实际 history 到达前关注保持 unknown。同 occurrence 重投去重只参考持久输入，不能据此证明执行成功。
- 公开 `Agent.runMaintenance` 可避免同步移除纯关注 Inbox 后产生仅含环境上下文的模型请求；最终两宿主个人/群及冷启动纯关注均为零请求。冷启动自然补偿、所有同源原生管理消息兼容及混批强杀矩阵仍未通过，`scheduledSource` 保持关闭。不能将受控创建另一日程唤起扫描当作产品恢复机制。详见[日程 P0](verification/v066-schedule-p0.md)。
- 原生 ConfigEditor 对现有整个 Bot Host 重载后，同一存活 Agent 的记忆域关闭、部分工具丢失，真实新 prompt 失败；原会话正常重启后恢复。公开 `agentPresets.select` 实测拒绝已开始会话，不能用空白会话的 `mount/recompose` 契约冒充热恢复。
- Schemastery `.volatile()` 与 Loader `loader/volatile-update` 在两个独立夹具中验证无需重载保存配置，保存前跨字段校验与冷启动持久化仍可保留。整根 volatile 的显式重载使用公开 `Fiber.restart()`；`Entry.update(..., force=true)` 不能替代。P0 当时尚未接入产品，后续重构与验证见本页最新记录。
- A22 基线实际复现：服务重新开启会触碰旧 pending/通知状态，旧首次开启动作还能覆盖后来全局关闭。需要在协调器任何恢复消费者前写入准确 Subject、操作收据与恢复门槛；单独把执行设置为 false 不够。详见[生命周期 P0](verification/v066-reload-p0.md)和[本轮总报告](verification/v066-p0.md)。

## 主动建议首次开启（2026-11-09）

- 使用公开 `@deepseek-ai/dsh-config-editor@0.2.1-rc.2` 的 `ctx.configEditor.entries()` / `edit(entry, change)`，通过原生 profile 文件锁、校验、覆盖层写入和 Loader reconciliation 保存设置。仅类型导入，精确 devDependency；实际使用宿主服务，不内联实现或增加 runtime 实例。
- 通过公开 Loader `locate(ctx.fiber)` / `resolve(id)` 定位所属 `dsh-bot` entry，只能修改自身主动建议开关或首次来源绑定。owner Remote 严格 schema 拒绝任意配置、执行权限和 secret 字段。
- 首轮真实 Host 证明普通 `loader.update` 只更新合成配置，不能替代 profile 覆盖层持久化；该尝试已撤换。最终 ConfigEditor 路径已验证启用、热重载、GitHub 来源绑定及冷启动恢复，执行开关保持 false、模型请求 0。
- 来源表单只接受原生凭据引用名，通过公开 `credentials.describe(credentialRef(...))` 核对存在性，不读取或回传令牌。既有 GitHub 适配器继续在每次只读请求时解析凭据。原生凭据引用没有枚举 API，因此不伪造账号选择器；当前高级来源表单要求已有引用。
- 具体检查与交付见 [首次开启修复记录](verification/proactive-setup.md)。

## A 补齐 / B 批接线（2026-11-08）

- 复用公开 `ctx.credentials.resolve(credentialRef(ref))`：每次 GitHub GET 与提交观察页前重新解析原生凭据，固定提供者和仓库/分支，不将 secret 存入 CI 事件。既有 connectors 已使用同一 API；没有新增 runtime 依赖。
- 群阶段继续使用现有 `agents.create` / `agent/request` / `sessionController.inspect`，统一复用普通群模型优先级；批准快照固定成员、Bot 代际、群成员版本、角色模型与群模型版本。真实 rc.2 对 `request/header` 中的 `undefined` 属性拒绝序列化，未指定 reasoningEffort 时必须省略该字段，不能输出显式 undefined。
- 新增的 `activityPage` / `workDetail` 是本包 owner Remote，不是 DSH 原生接口；沿原有 Typert 严格编解码与生命周期。成本只在展开时从原生事件/已有任务收据聚合，不建账本。详见 [验收记录](verification/proactive-optimization-ab.md)。


## 主动执行隔离与撤权（N01，2026-11-08）

- 公开 `@deepseek-ai/dsh-sandbox@0.2.1-rc.2` 的 `SandboxExecutionPolicy` 仅提供 `mode`、写入根目录 `workspaceRoot` 和可选 `sessionId`。`ConfinedArgv.enforcement` 表示文件效果策略的实施程度。API 没有按任务设置读取白名单或禁网的字段。参考源码目录在本机缺失，复核使用了精确版本 npm 包的公开类型。
- 用真实 rc.2 `LocalSandboxProvider` 和 Node 子进程复跑合成 marker 反例。`workspace-write` 下验证器读取了范围外 marker，并将其发往本机回环。Host 因此关闭单 Bot、群和命令适配器的工程产物执行，包括人工接受、自动派工和旧任务重新运行。保留已有证据的只读查看、零工具分析及将 JSON 修复结果当数据校验的固定 Host 验证器。
- 继续使用原生 `subprocess` 的 `resolveExecutable`、`spawn`、`terminate` 和 `waitForExit`。实际启动前重核协调器的 assignment/revision、来源和当前授权，再检查本地取消信号。收到已提交的撤权回执后同步中止相关运行，受管进程范围未确认退出时保留 unknown。没有新增 DSH 运行时依赖。

## 主动修复与 rc.2 替代路径（2026-11-07）

- 合成修复复用 `ctx.subprocess.resolveExecutable/spawn` 和子进程的 `done/collected/waitForExit` 运行独立、只读的 Node 检查。Host 保留执行权，模型和可选 loopback 适配器只能提供结构化编辑。Typert owner Remote 增加反馈规则的显式提议、评估、采用与撤销。
- rc.2 的 native schedule 仍没有到期 Source 回调。新增单一、本地、可关闭的 CI 文件收件箱，复用既有分页 cursor 与观察 API。没有引入 DSH 内部接口。
- 核对锁定 tag 的公开 `SubagentActivationSpec` 和 `SubagentProvider.prepareContinuable`。两者无法向原生 group child 的初始投递附带主动来源。通知继续采用站内原生入口，外部发送需要确切文本和目标的活跃原生审批。 [验收与限制](verification/proactive-repair-and-feedback.md)

## PB03–PB08：主动建议、单 Bot 派工和站内回执（2026-11-07）

- Client 在现有 Bot 详情的「工作」页挂载 `dsh-bot/proactive` Typert Remote。Host 通过公开 `ctx.invocation.peer.principal` 要求 owner，使用持久操作 ID 和预期版本核验变更。来电身份取自 Host 创建的 Peer。
- 协调进程沿用固定版本的原型 Engine/Ticket/Assignment。SQLite 内提交建议、操作收据、派工意图、模型预算及验收关联。Host 用 `ctx.agents.create`、`createUserMessage`、`agent.followup`、`agent.whenIdle` 和 `ctx.sessions.flush` 关联原生会话与证据。消息来源为 `dsh-bot-proactive-ci`。`agent/pre-step` 限制旧消息的恢复，`agent/request` 限制每次授权的模型请求，`agent/request-error` 禁止重试。通过公开 `setSandboxMode` 保持只读，`ctx.tools.restrict/guard` 禁止工具。Sandbox Policy 因实际运行时引用而加入 peer。
- 当前单 Bot 机制发送脱敏的 CI 摘要，保留 Bot 代际和会话归属。阶段性限制为只读分析，独立验收记录原生消息、轮次、输出摘要和证据版本。
- 通知选配现有 Bot 站内策略，复用 `Notifications.record`、现有内容和目标校验、去重 ledger、静默与日限额。回执不确定时协调器不自动重发。外部 IM 的实时原生数据审批约束见 PB00。
- rc.2 的自动群、非模型定时 Source 和外部通知继续报告能力关闭。 [验证记录](verification/proactive-pb03-pb12.md)

## PB01/PB02：协调进程与只读 CI 建议（2026-11-07）

Host 使用锁定 rc.2 的公开 `ctx.subprocess.resolveExecutable`、`spawn`、`waitForExit` 和 `terminate`。协调进程由 `ctx.effect` 托管。Host 通过原生 `storageDomain` 记录安装与核心数据库的绑定关系。包内的协调核心沿用 PB00 固定源码和 SQLite Store。仅类型引用 `@deepseek-ai/dsh-subprocess`，使用原有 Host 服务实例。

`spawn` 的 `env` 会覆盖继承环境，值为 `undefined` 时删除对应变量。Windows 的 Node 在运行协调器代码前需要 `SystemRoot` 初始化加密组件。可执行文件已由 Host 解析，协调器只继承这个系统变量。协调器使用系统自带的 Windows PowerShell 5.1，为新 SQLite 状态目录设置私有 DACL，并检查已有目录的访问权限。回归测试使用锁定的 `@deepseek-ai/dsh-subprocess-local` 开发依赖启动实际打包进程，完成握手并读取跟进状态。[Windows 启动问题 #71](https://github.com/MJ-CJM/DSH-Bot/issues/71)

`dshBot.proactive/status` 和 `dshBot.proactive/listSuggestions` 为本包新增的只读 Remote。命令 IPC 保持在 Host 和协调进程之间。CI 来源的结论来自固定观察页，投影沿用原型 Decision。正式派工、接受和撤销仍需后续授权流程。 [实施与验证](verification/proactive-pb01-pb02.md)

## PB00：主动协作核心与 rc.2 Host 验证（2026-11-07）

完整命令、结构化收据及逐项退出结果见[兼容报告](spikes/proactive-bot-compatibility.md)。新增依赖只在独立 `spikes/proactive-bot` workspace 精确锁定；正式包源码、版本、peer 和主锁文件未改。只读参考 tag=`dsh-v0.2.1-rc.2` / `687f282e`；默认包装 CLI 实际 rc.5，本轮使用仓库内 rc.2 CLI，经已有 `DSH_BOT_DSH_BIN` 选择，未改桌面。

- **原生进程能力**：公开 `@deepseek-ai/dsh-subprocess` / `ctx.subprocess.resolveExecutable(command, env?, signal?): Promise<string>`、`spawn(spec): SubprocessHandle`。`stdin/stdout/control` 为公开流，`terminate(): void` 后还须等待 `waitForExit(signal?): Promise<boolean>`；只等 `done` 不代表整个受管进程范围消失。来源：参考树 `packages/subprocess/subprocess/src/index.ts:133–153`、`types.ts:169–195`。真实 rc.2 Host 的 20 个子插件循环完成双向 stdin/stdout 与 control 往返，注销后子进程、监听、Agent、storageDomain 连接回基线。因此协调进程优先采用该服务，不因 jobs 缺 IPC 就自建进程管理。
- **直接会话保留来源**：公开 `ctx.agents.create`、`Agent.followup(createUserMessage({source,content}))`、`whenIdle/cancel`、`ctx.sessions.flush` 和 `ctx.sessionController.inspect` 可组成一条原生单会话路线。参考 `packages/core/agent-loop/src/agent.ts:163,175,237`；夹具在自定义 `MessageSourceMap` 中声明 `pb00-event`。实际关联 effect/assignment/receipt→Session/inputId→turn/start/assistantMessageId/turn/end，冷读验证相同来源；只读 sandbox、零工具、1 次 loopback 请求、取消及原版 `assertInteractiveOrigin` 拒绝均通过。这是合成 preset 的 API 组合，不是正式 Bot 授权入口或真实编码任务通过。
- **原生子代理来源缺口**：公开 `SubagentActivationSpec` 没有 source 字段；`manager.ts:464` 初始投递固定 `source:{kind:'user'}`。真实 rc.2 `startActivation` 的 childId/messageId 与 subagent/start/end 的 runId 成功关联，但子输入实测为 user，不能据父来源宣称子消息保留自动来源。`/internal` 的 source-preserving 符号未使用。自动子代理/群派工保持 `FAIL(CAPABILITY)`，不得伪造人工授权或删除递归 guard。
- **定时不是零模型 Source**：公开 `schedule.create` / `history`（`packages/schedule/schedule/src/index.ts:228,303`）在真实到期时生成原 session 的 schedule 消息和 history，并产生 1 次合成模型请求；Source callback=0。`schedule/changed` 是提交后变更通知（同文件 377–384），不是到期回调。删除后新增请求/history=0。停机跨到期补偿未单独实测，不借旧证据关闭此门槛。零模型 Source 定时能力为 `FAIL(CAPABILITY)`，后续使用固定事件/人工刷新范围。
- **原生审批与持久化**：公开 `@deepseek-ai/dsh-user-approval` 的 `setApprovalPolicy` 只用于拒绝控制组，正常直接会话不改为 never。真实 open turn 的 ask 拒绝、never 直接拒绝、无 answerer 到期 cancelled 均使 send=0。Host 收据使用 `defineDomain` / `domainTable` / `storageDomain.open` / `KvTable`，没有新增 Host SQLite 业务库；强杀后的 dispatching 收据冷读为待核对且不重发。group/notification 自动入口缺口分别是 SOURCE 结论，不能当已执行产品服务的拒绝证明。
- **上游核心不是公开子包**：固定原型 `8c32a9dc5d72c033816c6a8110b37f40cf94fba4` 的根入口可加载，但增加 13 个信号监听和 4 个全局属性。选定 MIT 范围封装，保留 Engine、官方 Store/Effects/Outbox 和准确资源闭包；不存在上游 `/core` 稳定发布入口。SQLite 使用 `node:sqlite`，WAL/FULL 与跨表回滚、真正磁盘满、版本拒绝、强杀冷开均实测。文件租约活进程过期反例成立；独立 SQLite ownership 锁在实际 SIGSTOP 后仍拒绝竞争者，SIGKILL 后释放。路径身份和维护协议留给 PB01，不宣称跨机器互斥。
- **语义与部署扩展分开**：observe 仍评估且明确请求仍可执行；ready/person-review/ended 不等于人工验收。真实核心回放 18 项语义检查通过，同时确认没有 acceptDecision/独立人工 Review 命令；`report(ticketId,report)` 不带 assignmentId，适配器须先拒绝迟到结果。同 eventId 异正文的 digest 冲突、人工验收版本和精确 TaskGrant 都是本部署待实现契约，不冒称原型自带能力。

本轮不证明正式桌面、真实模型质量、正式 Source/IM、持久自动授权、独立生产 tgz 或 72 小时运行。PB00 的能力失败保持 FAIL，后续任务只能使用报告限定的已验证接口。

## 主动协作设计入口（2026-11-06，未新增运行时 API）

本轮仅形成[完整设计](design/proactive-bot/README.md)和[原生复用矩阵](design/proactive-bot/native-reuse.md)。公开包类型核对、既有实现证据与待运行组合分别记录；新 Source、CoreBridge、ExecutionAdapter、Remote 等均为拟定契约，不是已经实现的 DSH 接口。开发依赖保持 rc.2、锁文件未改。PB00 完成后再按实际使用的公开入口补充签名、作用域、版本和运行证据；当前不能将原型根导出、原生 schedule 或 webhook 直接视为已验证的完整主动执行链路。

## V041-rework：真实安装目录与激活边界（2026-10-28）

完整证据见 [V041 返工](deepening/V041.md#v041-rework2026-10-28基于-da0371f)。未新增依赖、peer 或 Remote。
夹具直接通过 CLI pnpm 安装同 profile node_modules，移除 tar 部署副本；通过公开 `ctx.loader.import`
加载新引导，再用 `ctx.plugin`/`fork.await` 验证 Config 激活拒绝。rc.2 `vendor/cordis/src/registry.ts:178–185`
明确配置/启动错误会拒绝；`fiber.ts:50–61` 使用 Config 的 Standard Schema 验证。真实 npm Cordis 的 Node 回归通过。
公开 Host `webServer` 只用于 probe 的 inject 就绪依赖；运行 Host 必须先成功监听，避免启动失败期间执行探针。
新增同 profile 新 PID 的冷启动迁移/数据检查。完整 Host 仍 listen EPERM，没有 hot-ready/hot-result/cold-result；
Node Config 拒绝结果不替代 Host 或原生 UI/HMR 验收，未修改 HMR 或使用内部缓存 API。

## V041：引导入口与模块缓存（2026-10-28）

完整变更和分层实测见 [V041](deepening/V041.md)。未新增 DSH API、依赖、peer 或 Remote。
只读参考 tag 仍为 rc.2；包装 CLI 实际 rc.3。
公开 Cordis ctx.plugin/fork.await/dispose 用于升级夹具，正式注册仍由原 Host 的 ctx.effect 管理。
Loader 的公开 import 行为参考 `vendor/loader/src/config/tree.ts:112–128`，不使用 internal loadCache 或自行改宿主 HMR。

0.4.1 入口改为动态业务导入前的安装摘要/171 模块版本戳检查，每次 apply 再检查磁盘版本。
保留模块 URL，避免查询串改变错误类与共享服务身份；静态导入链接期错误无法由旧入口内部捕获。
若宿主完全沿用旧入口 namespace，新引导没有执行机会，仍须完全退出重开。
加载边界在 locale 未就绪时直接提供固定双语提示，不输出原 SyntaxError/cause，不调用业务 apply 或迁移。
Schemastery 自身解析错误仍在此动态边界之外。

真实 tgz 的 6 个 Node 子进程用例和 104 项相关回归通过；原生 Node 不是完整 CLI Host。
同 PID 升级夹具使用 CLI 安装加固定规范路径部署，明确区别于原生 UI/HMR；实际 Host 因 listen EPERM 未到 ready。
新 bots-list 的 8 张截图及生命周期 20 循环同样 FAIL(environment)，新截图 0。


## DP B8 / B8-rework：离线层与发布夹具（2026-10-28）

完整命令、包 hash 与逐项验收见 [B8](deepening/B8.md)、[M1–M5 验收](acceptance/deepening.md)。
没有新增 DSH runtime 依赖、peer 或 Remote 方法；保留 B8 原有版本与锁定依赖，未改 workspace/lockfile。

- 公开 `AgentPresetRegistry.list(): Promise<AgentPreset[]>`，参考 rc.2
  `packages/preset/agent-preset-registry/src/index.ts:177–197`；只有 Remote roster 返回 `{presets}`。
  rc.3 旧生命周期 probe 的 `list().map` 实跑报 TypeError；两处均改 await，新的完整 Host 循环因 listen EPERM 未运行。
- Fence 拒绝来自公开 storageDomain 的 schema 验证：rc.2
  `packages/storage/storage-domain/src/index.ts:197–208`，invalid-record 带 table/key。
  只读实际 0.3.2 tgz 安装产物确认其 registry 将原因转换为字符串，不保留 cause。
  发布 probe 对实际 bot/unavailable + 精确领域/表/Fence 键/schema 错误断言并存 receipt；父进程另核对 0 adapter 请求。
  不再要求 stdout 打印 Fence 键，也不把任意启动拒绝当 Fence 通过。新 Host 验证仍 FAIL(environment)。
- shadow 仅类型引用公开 `ScheduleDeliveryRecord.scheduledAt`，沿用原生投递身份与既有通知策略规则。
  合成 due 不调用 schedule.create/runNow，不创建 Agent/通知/模型请求；两开关默认 OFF，整理只有状态脚手架。
  状态由公开 storageDomain/KvTable 与 ctx.effect 持有，借既有 autoShareStatus codec 展示，不新增运行入口。
- eval 的 mock/replay 与整数合成成本账本不使用 provider/session API，不读真实日志/凭据；真实模式提前拒绝。
  每模式固定 64 条、含失败与 unknown 预留；100 合成机会结果只证明策略机制，不是实际 proactive/模型质量。
- UI qualifiers 仍经原有 strict record codec，键/值行只改变 Client 草稿表示；双语配置偏好与 effectiveAutoShare=false 分开呈现。
  新包真实主题/390px 面板几何检查未运行，不把 DOM 或 CSS 静态检查称作浏览器通过。

## DP B7：崩溃探针、检索多样性与未关闭门禁（2026-10-27）

完整命令、逐项判定及收据见 [B7](deepening/B7.md)。没有新增产品依赖、runtime peer 或 Remote。
fast-check@4.3.0 的 online/offline 安装均失败，manifest/lock 未被改写；5000+5000 序列未运行。
TLC jar/hash 未提供；模型、正配置和去掉 epoch 检查的负控制均未执行，不称形式化通过。

- B6b MCP 失败是夹具 commit 缺 `confirmed:true`。沿用既有 graphRequestSchema，服务校验保持；
  UNIT 正反例通过，真实 CLI H(mcp-egress) 仍在 webserver listen EPERM 受阻。
- 崩溃探针仅通过公开 KvTable.put、SessionStore.flush、sessionController.create、tools.execute
  暂停在真实异步边界。`storageDomain.get(name)` 是公开诊断入口，rc.2
  `packages/storage/storage-domain/src/index.ts:182`；仅夹具访问其公开 table，不作为产品内部状态依赖。
  父进程核对 nonce/PID/持久 barrier 后 SIGKILL，确认退出，再启动另一进程；没有用 throw 当强杀。
  npm rc.2 服务进程与完整 CLI Host 分列；前者不替代真实 Session/MCP/主会话/schedule 冷恢复。
- 原生 schedule 公开历史方法为 `history({sessionId,id,limit})`，不是 deliveryHistory；只读 rc.2
  `packages/schedule/schedule/src/index.ts:303`、`src/types.ts:442`。本轮 Host 被环境阻断，未验证此组合。
- 检索仍复用既有权限/双时态过滤、BM25 与管理/工具路径；新增有界多样性排序仅重排，不删记录。
  Config.memoryRetrieval 导出 penalty/threshold/window，默认 0.6/0.8/50，数字查询保留 BM25 顺序。
  tune 后冻结算法、最终 held-out 仅一次；语料没有改变，不把小合成集的召回当真实回答质量。
- 真实 JSON I/O 剖析仅在测试进程包装 Node 公开 fs.open/FileHandle.sync 与 KvTable.put；
  保留原生 temp/fsync/rename/directory-fsync，未替换存储实现、降低持久性或修改参考源码。

完整 CLI 崩溃矩阵、native redteam、自动共享合法路径和完整 P0 均未因此关闭。

## DP B6b-rework：adapter计数与异步服务（2026-10-27）

完整根因、文件与收据见 [B6b返工](deepening/B6b.md#b6b-rework2026-10-27)。无新增依赖、API或runtime peer。
只读rc.2 `packages/llm/llm/src/index.ts:401–417,483–485`：registerAdapter立即注册路由，
listProviders也包含测试adapter自身。真实npm rc.2 UNIT验证零路由检查必须在注册之前；已有其他路由仍拒绝，注销后清空。
这修复原rc.3探针的1!==0，不冒充本次真实Host轮次通过。

四个受管服务均由正式Host index.ts的ctx.provide提供，与探针inject一致；原profile已link并加载dsh-bot bundle。
registry等待loader settlement后初始化，异步服务发布前的pending警告不等于永久缺失；原探针后来已执行到自身断言。
本次七组rc.3 H仍在webserver listen EPERM失败；E(auto-share)也在host-setup失败，运行门禁未关闭。

## DP B6b：受管出口与 caller delivery（2026-10-27）

完整实现、收据与未关闭门禁见 [B6b](deepening/B6b.md)。无新增依赖、runtime peer 或 Remote。
只读参考 HEAD/tag 仍为 rc.2 `687f282e`；本轮真实包装 CLI 为 rc.3，七组 H 均在 webserver listen EPERM 受阻。

- 公开 `SubagentActivationSpec.childId`、`delivery:'caller'` 与 `SubagentActivation.result`：
  `packages/subagent/subagent/src/types.ts:31–61`；`manager.ts:383–391,412–465`。
  先登记预留 childId 的标签再启动，caller 禁止原生提前投递父结果。本包再单独检查回报。
  SOURCE + native service double/真实 JSON UNIT；本轮不声称真实 rc.3 子结果已通过。
- 连接器继续使用公开 Agent `tools.guard` 与 `tools/execute` waterfall，保留 native deny/ask。
  参数/实际 assignment generation/目标在真实派发前复检；通用工具执行批准不等于精确数据出站批准。
  本轮未开放未审计 file/network/session-query/run_code 或模型直接 Graph 调用。
- 原生 `approval.request` 仍要求 open turn，只有 allowed-once 可消费；额外的数据审批正文走双语 locale。
  grantUse 仍写既有 v2 ops 提交点。`flows/flow_sessions` 是同领域的持久运输/taint 收据，不是另一个共享记忆日志。
  冷恢复 dispatching=unknown，丢失的进程内授权不会恢复；持久/实际 dispatch 双检查。
- Reference copy/cleanup 的准确 Host callId 能力只在 try/finally 内有效；不修改 MCP 库或已发布 server-memory。
  旧 stage 绑定 epoch；受管消息/通知副本进入保守遗忘预览、排空、正文擦除与核验。
- 标签 UNIT 清册为60攻击/60对照，54合法策略对照成功，6自动正例继续 FAIL(capability)。
  Host 核心合成捕获、原生运输与浏览器证据不合并；完整 native transport 攻击矩阵仍未完成。

## DP B6a-rework：原生事件定位与审批 waterfall（2026-10-27）

本次无新增产品 API、依赖或 runtime peer。完整证据见 [B6a 返工](deepening/B6a.md#b6a-rework2026-10-27)。
只读 rc.2 `core/agent-loop/src/agent.ts:411–439` 会在输入后追加 user role 的 runtime-context；
夹具改用 `sessionController.prompt` 生成的 `source.rpcId` 加准确正文定位本次输入，仍严格断言 kind=user。
owner RPC 不能成为人工证明，生产 candidate/自动共享关闭门禁未改变。

`api/remotes/src/index.ts:64–79,137–163` 将 approval/request waterfall 转给 Web 并等待结果。
测试夹具使用公开 Cordis `on(...,{prepend:true})`，在准确 Agent effect 内仅回答指定确认工具，其他请求继续 next；
保留原生 ApprovalService open turn/never/审计/取消。真实 npm rc.2 UNIT 验证前方挂起桥与一次提交。
真实 rc.3 H 仍因 webserver listen EPERM 未进入轮次，不能把 UNIT 当 Host 通过。

## DP B6a：标签、可信入口门禁、配额、原生确认与 checker（2026-10-27）

完整文件、命令/退出码及分层验收见 [B6a 报告](deepening/B6a.md)。版本保持 0.3.2；无新增依赖、peer 或 lockfile 修改。
参考 HEAD/tag 仍为 `687f282e`；包装 CLI 实测 `0.2.1-rc.3`。

- `sessionController.prompt` 仍统一生成 `source.kind='user'`，owner principal 省略；只读 rc.2
  `packages/api/session-controller/src/index.ts:462-485`。Client 的 `send/sendSession` 也是公开可编程入口，
  `packages/client/ui-conversation/src/client/service.ts:209,229`。没有发现可用于人工证明的公开签名。
  本包不铸造可信 receipt；所有 native prompt 分类为 candidate，effectiveAutoShare=false。
  [上游需求草案](deepening/trusted-ingress-upstream.md) 尚未发送；真实 rc.3 Host 冒充负例受 webserver EPERM 阻断。
- 实际审批服务名为 `approval`，由 `agent.ctx.get('approval')` 获取；包入口仅类型导入，无新增 runtime peer。
  `@deepseek-ai/dsh-user-approval` rc.2 `src/index.ts:156,215-239,277-305`：真实 open turn、asked/decided 审计、
  never 优先、取消和晚到答复处理。UNIT 使用真实 AgentLoop 与 ApprovalService；只有 allowed-once 产生 Host 内存 grant。
  grant 绑定准确可发布字段、来源、scope、目标、BotKey、调用、epoch、policyRevision 和过期时间；随机 grantUse 随 promote op 一次提交。
- 标签沿用原有 label 字段，抽到共享 strict schema；合并读许可交集、限制/来源并集、较低 trust，grant 不做并集。
  context 与记忆工具读取累计原有 receipts；工具读取在 registry 队列内先持久登记再返回正文。
  model save 和私有 revise 保留已知依赖/限制。其他出口和通用工具的标签接线留给 B6b，未宣称全链数据流已覆盖。
- 复用公开 storageDomain/KvTable 与同一 v2 ops 提交点；autoPolicy、quotaCharge、grantUse 都是可选日志字段。
  配额与策略从 ops 重建，Host 时区默认持久化；时钟高水位、时区延后切换、botId 桶跨生日、遗忘不退款均独立验证。
  Config 增加 autoShareEnabled/BotDaily/DomainDaily 与 memoryGrantTtlMs；同一 Host 配置重启不会覆盖 UI 已保存的关闭选择。
- checker 在同一 kernel 队列的持久准入前及 transport 调用前检查；不改原生工具 deny/ask，不注册旁路。
  本批仅提供 Host 核心契约，消息/群聊/委派/通知/MCP 的持久 envelope 与具体出口接线属于 I41–I47。
  源码/UNIT/DOM、rc.3 Host 与浏览器证据分别记录；EPERM 和入口能力缺失不能记成自动共享通过。


## DP B5-rework-2：公开 per-record 布局与可恢复转换（2026-10-27）

根因剖析、全部命令/失败历史及逐项验收见 [二次返工报告](deepening/B5-rework-2.md)。
参考树仍为 rc.2 / `687f282e`；本轮没有新增依赖、runtime peer 或修改宿主存储配置。

- `DomainSpec.layout: 'per-record'` 来自公开 storage-domain 根入口，
  只读 `packages/storage/storage-domain/src/spec.ts:41-47,160`。
  JSON 后端按 descriptor 选择独立记录文件，`storage-json/src/index.ts:69-71`；
  每次写入仍由原生 atomic.ts 保证 temp/fsync/rename/directory fsync。
  没有导入 single-unit/per-record-unit/format 等内部模块或自行改写 medium。
- 原生 per-record bootstrap 留下旧 single 文件，部分新文件会阻止再次 bootstrap，
  只读 `storage-json/src/per-record-unit.ts:100,123-160`。
  本包在既有 owner lease 内，通过公开 Domain/KvTable 重复制至 copied、清空旧领域、再写 ready；
  copied 后的重试不从旧领域覆盖新数据。未 ready 时不暴露 kernel。
  UNIT 验证部分 bootstrap、旧副本清理失败重试和 cold reopen；首次万条旧布局转换速度未实测。
- 常规提交仅持久 payload/op，ops 仍是唯一提交点，未知提交仍冻结并重开核实。
  不再逐次写全量投影或扫描全部日志；projection 水位仅在 recovery/forget maintenance 更新。
  不可变 radix Map/Set 是本包内存投影实现，不是新存储后端；完整 replay 始终从 ops 校验重建。
- Client 继续使用公开 Remote/slot，没有新增 Remote 方法。冲突限定改普通文本后，
  同源 resolve codec 额外校验非空限定键/值与长度；中英 UI、重复状态和可折叠预览有 DOM 证据。
  四组真实 Web E 和 H(forget) 在 loopback listen EPERM 受阻，DOM 不替代浏览器/Host 证据。

旧 single 布局首次转换需要逐条复制/清理，不纳入 ready 后的 30 进程冷恢复基线；
也不把原生 per-record 对损坏文件的容错行为解读为物理擦除或任意损坏下的数据完整性保证。

## DP B5：双时态、手动共享管理与工具命名（2026-10-26）

完整实现、逐项验收、命令和限制见 [B5 报告](deepening/B5.md)。版本保持 0.3.2，未新增依赖或 runtime peer。
参考源码 HEAD/tag 仍为 `687f282e8625c6b8d11ff58211a90524be2e4317`；实际包装 CLI 为 rc.3。

- 复用同一 `dsh_bot_memory` v2 日志与准入队列；没有新增 shared 存储或模型共享入口。
  `recordedBefore/commitBefore` 与有效时间分开查询；当前墓碑和退休私有分片始终优先。
  历史修订在有效区间之外可回落到当时有效的旧修订；未来边界会使 context 缓存失效。
- 管理 Remote 新增 query/createManaged/revise/confirm/resolve/previewShared/previewContribution，
  沿用公开 Typert decorator/spec/strict codec，输入拒绝 Host provenance、trust、owner、epoch 等字段。
  手动来源以 sourceRefs.managementOpId 引用同次持久 op；不是凭空生成或冒充 M4 可信用户入口收据。
  用户确认复制准确正文及展示的结构字段，不复制私有 legacy tags/pinned/sourceExcerpt/confirmation。
  来源名称与鲸鱼样式快照位于可删除 payload，操作头只保留引用。
- `tools.get(name, agent)` 是公开可见性查找；rc.2 `packages/core/tools/src/index.ts:1238`。
  未知名仍经过原生策略流水线，见同文件 `:1409`。现有公开 `tools.guard` 只为未知旧名给出更新指引，
  不注册别名、不拦截实际存在的社区旧名工具，也不绕过原生 deny/ask。
- 正式工具统一为 bot_memory_save/search/list/forget；仅精确旧 deny 名在本包 Bot 配置中持久迁移。
  source prompt、队友只读表、遗忘后的读取白名单、原生工具/loop 测试同步更新。
- private/shared 默认预留 2400/1600 字符，共用 framing 计入私有预算，未用预算可借。
  journal 使用 Config.journalShare/journalDays；默认最多共享分配预算的 25%，近 30 天；超期仍可检索。
  保持原生 required literal systemPrompt.context，每次请求及重试读取已发布投影，不改 LLM 请求体。
- JSON single 后端每次 put 会重写领域文件，源码 `packages/storage/storage-json/src/single-unit.ts`。
  可重建 projection cache 改为单快照，避免每次提交逐条写 N 份全文件；权威仍为 ops。
  使用公开 KvTable 和 JSON 后端，未编辑后端私有文件格式。提交统一移除 JSON 不保留的 undefined，保证热冷结构一致。

UNIT rc.2：160 合成标注案例 / 16 类；明确改口 30/30，candidate 覆盖 0，disputed 注入 0。
词法基线 10 个合成检索题 Recall@5=1、MRR=1，只是该小语料的基线，不是回答质量。
中英 DOM 各 100 次刷新无行重挂载、焦点或草稿丢失。
10 个真实 Bot 记录 / 10000 条记忆 / 30 个新进程的 npm rc.2 JSON 基线达标，详见报告数字。
种子为 1 个 bootstrap op，不把它当成 10000 次逐条修改的长期日志性能证明。
CLI rc.3 Web 夹具 READY；Chromium MachPort 拒绝，8 组截图均 FAIL(environment)，0 张。
完整 CLI 启动性能基线、精确 rc.2 CLI、任意 provider serializer、M4 自动共享与完整 P0 均未因此通过。


## DP B4-rework：清理后放行与真实 Web 验收（2026-10-25）

记忆处于「仅停止使用」时，群聊可将所有者的新纯文字消息通过公开 `LlmRuntime.stream` 作为单次请求发送，用 `BlockAssembler` 读取正常完成的文本。请求由 Host 按当前群身份与遗忘 epoch 核验，使用经核对的原生群输入和既有发布账本。该路径没有 Agent、工具、附件或历史消息，成员或清理状态变化时重新核验。

完整结果见 [B4 返工报告](deepening/B4-rework.md)。以下覆盖 B4 初轮的“所有路径始终阻断”。

- 2026-12-10 在桌面宿主 0.2.2-rc.5 复验，其他 Bot 停止使用私有记忆后，独立的原生普通根会话仍可聊天。最终 `llm/stream` 核对宿主的 `isAgentLoopRequest` 标记、当前 Agent、消息和工具历史，以及 Bot 绑定、读取收据、会话标签和清理名单。旧屏障曾将作用域统一写为 private，目标的历史版本用于核实真实作用域。Agent 上的流监听仍可能收到别的会话，须核对 `options.sessionId`。空白会话首次发言前切回普通模式时可撤下该次 Bot 选择的守卫；有记忆读取等归属证据时继续保留。隔离宿主已用本地模型验证在同一进程和重启后的行为。
- DSH 的原始项目路径 `session.header.cwd` 与实时工作目录可不同。通过公开服务 `workingDirectory.get(session)` 读取、`workingDirectory.set(agent, path, signal)` 切换；宿主在同一会话追加 `working-directory/change`，客户端读取 `workingDirectory` 投影。后续文件工具和新命令按新目录解析相对路径；`sandboxPolicy.resolve({session}).workspaceRoot` 继续使用原始项目路径。群普通成员由原生 subagents 从群根继承实际目录。原生换目录提示进入 next-step 队列且不唤醒模型，群根不调用模型，仅移除可核实的系统换目录提示。
- 同一桌面宿主也会把原生 `runtime-context` 与真人输入或一次性开场一起交给 `agent/pre-step`。开场若在提交前被拒绝，队列继续保留原有的真人消息。
- 选择「停止使用」一条私有记忆时，预览中的 `sessionIds` 是强清理需要检查的会话清单。判断当前主会话能否使用工作区工具时，插件另行核对清理目标的历代版本、主会话绑定、读取收据、数据来源和原生工具历史。确认独立后，当前会话可以继续执行宿主原已授权的工作区工具，并将真实工具结果送入下一步。切换工作目录沿用原会话的沙箱和审批设置。
- 清理意图落盘前同步检查正在运行的会话。原生工具的 `tools.guard` 为同步判断，恰逢私有记忆停止事务写入时，通过公开的 `tools/pre-execute` 等待事务结束，再使用已提交的状态检查。强清理、读取了目标记忆或来源无法核实的会话继续使用原有保护。
- 复用公开 `sessionQuery.listSessions()` 的完整目录元数据及 `SessionHeader.agentPreset/parentSession`，
  枚举受管 Bot 会话与递归子会话，再合并已登记读取收据；目录不可用时不能完成强遗忘。
  rc.2 只读出处：`packages/session-query/session-query/src/index.ts:174`、`packages/core/session/src/types.ts:95-132`。
- 首节点依赖在 forget op 擦除 payload 前，结合目标所有版本、来源/读取收据及实际静态正文判定；
  持久 job 只增加 blockedHeads 会话 ID 与 pendingInbox 依赖标记，不保存正文或正文 hash。旧未完成 job 缺该证据时保守阻断。
  动态 context 本身不污染 system 首节点；包含目标的旧静态头部不绕过原生持久语法。
- `sessionPersistence.open(id,'read')` 新 handle 读回后，使用公开 `Session.create(id,events,header,inheritedEventCount)`
  重建模型 surface/toolHistory 并与 live 对比；新增 `@deepseek-ai/dsh-session` runtime peer，既有精确 rc.2 dev 保留。
  rc.2 `packages/core/session/src/index.ts:583`；不把 live-preferred query 当持久冷读。
- 验证控制消息仍走原生 Agent loop/systemPrompt/prepareCall；最终 `llm/stream` 只捕获完整 request，
  不调用生产 provider、不执行工具。只接纳当前 verification input ID、原生 `isAgentLoopRequest` 与当前 surface。
  H 将同一不可变 request 原样送 loopback 并断言 canary=0，再允许 verified 收据释放屏障；产品没有测试 adapter。
- 屏障释放后仍拒绝未归属请求、旧 prepared/惰性请求和与当前 surface/toolHistory 不符的请求。
  原始事件保留；遗忘后的受管 Agent 对未审计工具保持拒绝，仅允许本包记忆工具及图谱三个只读入口，
  防止 read/bash/技能/外部连接器重新读入原始历史。这是明确的功能限制，不宣称物理擦除或任意 provider serializer 已验证。
- 新用公开 `agent/inbox/inserted/claimed/discarded`、`agent/status`、`session/event` 和 `Inbox.splice`，
  保留未提交为 user/message 的原始 nextStep/nextTurn 归属、顺序与输入身份。原生 pre-step reject 会消费 claim，
  因而在屏障拒绝或提交前取消后将输入持久放回，不 clear 人类输入；所有 observer 归 retained Agent effect。
  预览已登记的 pendingInbox 依赖持久保留，重开后队列不可见不等于完成核销；该类仍保持 blocked。
  只读 rc.2 出处 `packages/core/agent/src/runtime-types.ts:47-106,280-320`。
- MCP 清理后在同一 control 队列按新 identity 两次实际 mount/read_graph/close，空图谱才记 copiesVerified。
  临时读取能力绑定具体 Agent、callId 和 `mcp__bot_memory_graph__read_graph`，finally 撤销；没有通用 bypass。
  解除阻断后的重新配置、挂载和读回另由 H(copy-cleanup) 验证；不可达仍保留屏障。
- E(forget)/E(root-warning) 改为隔离 profile 的真实 DSH Web 与正式 Client/Remote；沿用 screenshot-v03 的
  locale/colorScheme 切换，要求 dark 实际深色并检查窄屏溢出。沙箱 Chromium MachPort 失败明确记 FAIL(environment)，
  不用 DOM、白底页面或空目录冒充截图证据。

## DP B4：两级遗忘、维护与副本清理（2026-10-25）

完整范围、命令、文件和分级验收见 [B4 报告](deepening/B4.md)。版本保持 0.3.2。
本轮仍只读核对 rc.2 tag；真实包装 CLI 是 rc.3，不能视作精确 rc.2 Host 证据。

- 原生 Agent.cancel(keepInbox=true) → whenIdle → runMaintenance、surface 顺序 replace、
  完整 sourceEventSeqs、sessions.flush(true) 与 sessionQuery.readSurface 复用既有公开 API。
  当前实现保留系统首节点；原生 idle system append 的持久语法限制未绕过。
  因此生产强遗忘始终保持 blocked，不以 B1 的测试控制步骤重投影冒充产品维护事务。
- 原生 Agent.inbox.nextTurn / nextStep 是公开只读消息数组，源码
  `packages/core/agent/src/runtime-types.ts:47-89`。本轮只观测并保留消息；不 clear 人类 Inbox。
- `@deepseek-ai/dsh-compaction` 根入口的 toolPairingBalancedBefore/After 首次进入产品 runtime。
  增加兼容 peer，既有精确 rc.2 dev 依赖保留；不调用摘要模型或 compactNow/compactRegion。
  frozen-lockfile 安装成功，lockfile 没有变化。
- forget preview 在同一内核队列校验 op revision、依赖/Inbox/历史/副本元数据 stamp。
  服务端持有预览；客户端不能提交 targets、epoch 或 verified。持久 forget_jobs 为无正文阶段收据，
  intent 先持久化，forget op 才是停用提交点；verified receipt 持久化后才写最终 barrier。
- 本包管理 Remote 新增 previewForget / chooseForget / cleanupStatuses / retryCleanup /
  rootInstructions，全部复用 Typert decorator/spec/strict codec。没有注册为模型工具。
  旧 memory_forget 仅提交停用并保持屏障，输出明确“不等于强遗忘完成”。
- ReferenceMemory 在自身 control 队列取消 stage、关闭并等待 MCP writer 后，删除全部受管
  current/stage/previous/orphan 文件和 copies 完整快照，清除旧 import 指针并切回 internal。
  路径/符号链接异常或依赖不可达时保留屏障；重挂载与清理后正常模型请求仍未放行验证。
- 根指令只 lstat 原生默认候选 AGENTS.md / CLAUDE.md 与 local overlay，不打开文件正文、不删除。
  Bot 的 required literal context 独立声明其不受共享记忆配额、冲突、遗忘规则管理，含 memory-disabled Bot。
  自定义原生候选配置、历史子会话完整清册与全部原始读取出口没有被假定已验证。

完整请求矩阵把“阻断期 adapter 为 0”与“清理后完整请求无 canary”分开计；后者没有放行证据。
Chromium 启动受沙箱限制，E(forget)/E(root-warning) 均 FAIL(environment)，DOM 证据不替代浏览器。
**FAIL (P0 OPEN)**：系统头部、完整历史闭包、原始读取策略、重挂载/正常 clean dispatch 与专用 provider serializer 仍有缺口。

## DP B3-rework：私有迁移连续性与管理计数（2026-10-25）

当前结论及收据见 [B3 返工报告](deepening/B3-rework.md)，覆盖下方 B3 初轮的“全部隔离”行为。
现存 Bot 且旧记忆 createdAt >= Bot.createdAt 时迁为 private/active/candidate；孤儿及时间矛盾项保持 proposed。
迁移前后的私有 context 条目、置顶和同时间排序已作 UNIT 及真实 0.3.2 tgz 升级/冷恢复比较。
候选信任不阻断自身私有读取，也不授予共享权限。

新增本包管理 Remote `dshBot.memory/quarantineCount()`，沿用公开 Typert decorator/spec/strict codec，
由 registry 队列读取已发布投影及 migration_items，只返回所有 Bot（含孤儿）的隔离总数，不返回正文。
Client 沿用 createPollingCatalog 的 epoch/lifetime，记忆面板中英提示计数；M3 再提供归属处理。
该 Remote 未注册为模型工具。没有新增 DSH 产品 API、依赖或 runtime peer。

required literal memory context 继续使用原生 systemPrompt.context；order 改读 Config.memorySectionOrder，
默认仍为 100，校验范围仍为 (0,800)。memory_search 提示保留 TODO(I34/B5)，不提前改名。
现有本地日界实现和首次持久化时区策略已补上海跨日、洛杉矶春秋 DST、缓存重算及重开测试；
时区注入沿用 openMemoryKernel 的可选参数，不引入系统时区或全局配置修改。

scripts/dsh 仍经桌面 Electron CLI 启动 rc.3。现有仓库依赖的 101 个 DSH 包没有 rc.2 CLI bin，
rc.2 app-boot 只提供库出口。四组 Host 的 rc.3 证据与精确 rc.2 FAIL(NOT_RUN) 分列；未改桌面安装。

## DP B3：记忆内核、动态 context、Fence 与最终准入（2026-10-25）

范围、命令和逐项验收见 [B3 报告](deepening/B3.md)。没有新增依赖或 Host runtime peer，版本保持 0.3.2。
参考源码和 UNIT npm 包仍为 rc.2；本轮包装脚本实测 **CLI 0.2.1-rc.3**。
Host 收据明确记录当前 CLI 版本，不把这些结果当成精确 rc.2 CLI 验收。

- `storageDomain.open/defineDomain/domainTable` 和 `KvTable.put/get/entries/delete` 沿用公开根入口。
  新 `dsh_bot_memory` v2 的 ops 为唯一提交点；缓存可重建，未知提交冻结后重开对账。
  旧 unit v1 的 memories 只在迁移 opener 接受 strict Fence union；真实旧 tgz 的严格 schema 实际拒绝。
- `systemPrompt.context({required:true,interpolate:false,text:provider,order:300})` 正式替换一次性记忆 section。
  每次请求/同一步 retry 原生刷新，provider 只同步读已发布内存，不改 LLM 请求体。
  complete persona 保持其 system section，同时保留必需的记忆 context；双语旧提示同步修正。
- `llm/stream` 在惰性迭代前后核对 epoch，准入与提交共享内核队列，持久依赖后才取得 lease。
  完成/取消迭代后释放；pre-step 不是唯一检查点。无归属请求在屏障期间保守拒绝整个相关 runtime。
- `Agent.cancel({kind:'hook',reason},{keepInbox:true})` 只发取消，不从当前工具/hook 等待自己的 idle。
  卸载排空真实在途 lease，再关闭领域。最小 Agent effect 守卫保留到 Agent 销毁；未安全重附的旧 Bot 代际拒绝发送。
- 原生 `tools.guard` 与 Reference Memory 入口在 pending cleanup 时拒绝读取/复制/调用，不制造摘要清理或伪造 verified。

Node 排他文件/后继链只负责本机 owner，不是 DSH 新服务或跨机器数据库。
本批 H03/S04/S06/S08 的 UNIT 修复不等于强遗忘、原生确认 grant 或完整 MCP 副本闭包通过。
历史、摘要、Inbox、原始事件读取和当前/stage/previous MCP 清理仍属于 B4，P0 保持 OPEN。

## DP B2：失败案例库与契约（2026-10-25）

本轮没有新增 DSH 产品 API、runtime import、依赖或 peer。
案例/manifest JSON schema 使用现有精确 `zod@4.4.3` 的公开 `z.fromJSONSchema` 生成校验器，
再校验来源摘要、行号、候选去向、测试与收据引用；正例及篡改负例均作为 UNIT 执行。
真实 Cordis peer 作用域与 JSON 存储沿用已有公开入口，不引入共享记忆替身产品实现。
27 个历史案例及 8 个共享案例的证据边界见 [M1 案例库](deepening/failure-catalog.md)。
H03 与共享 v2 契约继续 OPEN；B1 的完整请求/受管副本强遗忘 P0 未关闭。


## DP B1：公开维护、系统头部与最终请求入口（2026-10-25）

本轮只接 spike 与等价拆分，不接产品记忆 v2；完整证据及三级结果见 [B1 spike](spikes/DP-B1.md)。
参考 HEAD/tag 均为 `687f282e8625c6b8d11ff58211a90524be2e4317`，仅只读核实。

| 公开入口 | 本轮核实与运行边界 |
| --- | --- |
| Agent.cancel / whenIdle / runMaintenance | 真实生产 Agent 上先取消并等待 idle，再维护；不在当前轮 hook 等待自身 idle。清理步骤最终 adapter 请求数为 0 |
| Session.surface.nodes / append / deriveMessages / sessions.flush | surface 顺序可能非单调；replace 两端含首尾，sourceEventSeqs 必须列全。原生 SessionPersistence 读回与两进程冷重启另作验证，不把 JSON 快照当 flush 证明 |
| system/message 首节点 | `packages/core/session/src/surface.ts:493-505` 仅允许 system/message 精确替换系统首节点；user replacement 不可包含它。直接 idle system append 虽过 Surface/flush，持久 reader 会拒绝 open turn/step 语法，见 `session-format-v3-to-v4/src/relationships.ts:87` |
| 原生 system projector | 复用 `packages/core/agent-loop/src/agent.ts:409-442`，撤销静态 section 后在真实原生步骤重投影，最终 llm/stream 屏障保持关闭发送，随后 flush 与 cold 读回通过；不是发布级维护事务 |
| systemPrompt.context({required:true,interpolate:false,text:provider}) | 真实同一步 retry 重新 refreshContext；pre-step 只执行一次。动态更新不会清掉旧历史。Unit 与 loopback Host 分层记录 |
| LlmRuntime.prepareCall / PreparedLlmCall.stream / llm/stream | prepared 与 retry 均经过最终 waterfall；惰性 iterator 开始迭代时重新检查屏障。无 sessionId 的合成 summary 请求保守拒绝，不调用模型摘要 |
| sessionQuery.readSurface / sessionPersistence.open(id,'read').read()/close() | 仅读取本次明确 allowlist 的三个合成主会话。surface 已清理，完整原始事件仍含 canary，不能宣称物理擦除 |
| @deepseek-ai/dsh-compaction 根的 toolPairingBalancedBefore/After | 新增精确 rc.2 devDependency，供 spike 验证完整工具对；不调用 compactNow/compactRegion 或 summarizer。产品 runtime 没有新增 import，因此不加 peer |
| LlmAdapter / llm.registerAdapter / listProviders | 仅测试 fixture：真实 provider 列表先断言为空，再注册 dp-loopback。完整 GenerateOptions 发到明确 127.0.0.1 端口；不构建生产 provider、不读凭据 |

本轮前两级 PASS；第三级 **FAIL (P0 OPEN)**：合成 replay/完整热冷请求通过，真实 provider 专用编码、
MCP 副本清理闭包、原始历史再读门禁和完整故障矩阵仍 NOT_RUN。后续 I14/I16/I17/I21 不能沿用最小切片结果关闭 P0。
registry 的同一写队列/effect/租约/Remote decorators 与 MemoryPanel 的草稿/lifetime 保持原行为。

## V032 Client 阻断修复（2026-10-24）

`ctx.get(name)` 是 Cordis 的无 inject 探测入口，不授予后续 `ctx.name` 访问权。rc.2 Cordis 公开源码 `src/reflect.ts:135-166` 明确校验调用方 fiber 的服务依赖；`src/registry.ts` 的 `ctx.inject([...], callback)` 创建声明了依赖的子作用域。B05 原实现探测后直接读 `ctx.uiConversation.events`，在真实 peer 服务下抛出 `cannot get property "uiConversation" without inject`；此前根 Context service double 遮蔽了该故障。已用正式构建 Client 工厂及公开 npm Conversation Client 入口、peer-owned UiConversation 复现原错误，再验证修复。

正式消息扩展改用可选 `ctx.inject(['uiConversation'], scope => ...)`，不扩大主插件必需服务。公开 `slots.inject('conversation.chat.node', ...)` 声明可用时，事务性 effect 先注册 renderer，再注册 exclusive Definition；slot 消失、服务/插件卸载同时释放二者。注册表或 slot 缺席、注册失败均保留原生文本渲染，不留下无 renderer 的独占 Definition。服务/注册失败回退是 Client 工厂回归证据，不能替代真实浏览器；本轮后者仍在 Chromium 启动阶段 FAIL（环境）。未新增依赖或 API 私有入口。

cold 会话身份以全部非 blank 会话精确等于原三 Bot 主会话为准，原生日志/主映射仍逐条对账。额外原生 blank 不代表消息运输新建业务会话；可选 `B2B_NATIVE_BLANK_FIXTURE=1` 通过既有公开 `sessionController.create({workspaceId, agentPreset:'standard'})` 和 `sessions.flush` 构造持久 blank，用于 cold 回归，明确不是浏览器创建证据。当前产物和命令结果见 [验收 §8](acceptance/V032-bot-to-bot.md#8-v032-client-阻断修复2026-10-24)。

## P34 B04–B06：0.3.2 正式 Bot 消息（2026-10-24）

正式工具、安全接入、Client 与发布材料见 [0.3.2 验收](acceptance/V032-bot-to-bot.md)。普通消息默认开启，`coldWake` / `interrupt` 走已验证的原生路径；`run_code` 内消息保持禁用，队友轮次的 `run_code` 与未知/高风险工具必须原生 ask。原生拒绝、取消、never 策略及下层 ask 说明均保留。IM/系统通知的旧限制不变。

| 公开入口 / 只读 rc.2 出处 | 本轮接入及证据边界 |
| --- | --- |
| `ToolExecution.parent/rootCallId/callId/token`、`tools/pre-execute/guard/execute`；`packages/core/tools/src/index.ts:327-406,724-733,1360-1440` | exact live 主 Agent 工具，严格输入、sender/target 生日、revision、当前原生输入和 invocation 绑定；批准仅在原生真正 dispatch 后生成一次性 Host grant，消费前检查取消信号与工具生命周期，持久意图前再次检查信号。嵌套 parent 的 `bot_message` 硬拒绝。线程根保存批准时的 BotKey 名单，范围外新目标重新 ask；reply 路由仍由 Host 固定。真实模型未知工具批准/拒绝与目标自己的同名 MCP 另有 Host 收据。 |
| `tools.presentAs('ptc')`、原生 `run_code`，`index.ts:980-1004` 与公开 `ptcRuntime/workingDirectory` provider seam | 测试运行真实 ToolRuntime、ApprovalService 和 run_code/SDK dispatcher；PTC runtime provider 是合成 seam，不运行 OS 程序。拒绝时 provider.run=0；批准后 nested bot_message body=0。不能把该结果称作完整 PTC 后端来源传播通过，受限回退继续生效。 |
| `systemPrompt.context({required:true,interpolate:false})`；既有 registry 的同步 Store 快照 | 动态 `{id,name,description}` 目录、160 码点摘要、字节预算/不完整提示及同工具 list 分页；工具 deny 不暴露消息入口。工具动态读取已发布 service，避免主 Agent 早于运输服务 ready 时永久漏装。已有 complete persona API 组合证据仍见 B01，不把源码推导当新增完整桌面验证。 |
| `agent/pre-step` payload.messages 与 await next() 后 decision.messages；`agent/src/runtime-types.ts:309-320`、`agent-loop/src/agent.ts:267-288` | native next 会附加 runtime-context。只移除 wake 后检查 length 不足以阻止空业务模型请求。正式 `withoutWakeControls` 用原始 claim + 过滤后的非 ambient 输入判断，wake-only 返回 reject，混合业务保留；守卫归 Agent effect，功能关闭/卸载仍过滤旧控制消息。物理强杀矩阵与原生 HTTP 请求数证明该边界。 |
| 原生 `TurnEndReason.kind='interrupted'`；`session/src/types.ts:218-222`、`agent-loop/src/index.ts:875-900` | resume 会为崩溃的未闭合 turn 添加修复 closer，不能当作正常业务结束。evidence 单独记录 crashClosed，processing 保持 unknown，绝不自动重跑；实际 aborted 仍记录 interrupted。 |
| `isAppendSurfaceEvent`，`@deepseek-ai/dsh-session/surface`；`ConversationNodeDefinition` / `ChatNode` / `conversation.chat.node` 公开出口 | 只独占严格通过 schema 的本包 append 来源；replacement、非法/未知/其他来源走原生保底。折叠、鲸鱼快照、正文 JSON 解码、状态导航和中英 locale；不导入私有 Chat helper/组件。Client source/registry/DOM 与真实 Chromium 截图结果分列，后者失败不冒充 renderer 实拍通过。 |
| Typert 根与 `/remote-info`；既有 Session/Inbox/flush 与 JSON KvTable | 新增 `dsh-bot/messaging` / `dshBot.messaging/request`，同源严格 list/cancel/retry codec。最近 20 条只返回元数据；取消/重试在目标队列内 CAS，不转移固定主路由，不自动重试 unknown。真实 Gateway、tarball 安装、升级和 crash 矩阵见验收。 |

未新增 Host runtime peer；ui-chat 只有精确 rc.2 dev 类型依赖和 Client bundle 依赖声明。公开 session surface guard 及其无状态依赖按精确路径纳入浏览器构建白名单，平台共享模块仍 external。既有领域/version、BotKey、主会话身份和宿主兼容范围不变；消息信封新增可选 `authorizedTargets`，缺少名单的旧记录不自动扩大下游范围。

所有运输资源仍由 Host effect 管理；retained 最小来源守卫只依赖原生 Agent 日志和本包 schema，随 Agent effect 释放。停止时先拒准入/新唤醒并排空持久写，不 dispose Controller 的主 Agent。测试/探针/截图脚本不进入发布包；完整命令、实际请求数、升级和截图失败记录以验收报告为准。

## P34 B01–B03：Bot 间消息运输层（2026-10-24）

新功能的 [API spike](spikes/B01-bot-message.md) 与 [逐项验收/接续](acceptance/P34-B01-03.md) 分开记录源码、JSON/Client 夹具和真实 Web Host。新增 `dsh_bot_messaging` v1，不修改既有领域、持久身份或宿主版本范围；未新增依赖或 runtime peer。使用的 runtime factory `createUserMessage`、`MessageId` 与 storage-domain 都已是正式共享 peer。

本轮核实并实测的公开入口：`sessionController.resolveAgent` 返回 `{agent}|{error}`（参考 `packages/api/session-controller/src/agent.ts:200-255`）；Agent `followup/send/cancel({kind:'hook',reason},{keepInbox:true})`（`packages/core/agent/src/runtime-types.ts:176-241`）；`agent/pre-step` 的 enter/reject waterfall 必须先 await next（`:309-320`）；`systemPrompt.context({required:true,interpolate:false})` 与 `suppressRuntimeContext`（`packages/core/system-prompt/src/index.ts`）；`Session.append('user/message',factoryOutput,{surfaceOp:'append'})` / `sessions.flush=true`；完整日志 `sessionPersistence.open(id,'read').read()/close()`（`packages/session/session-persistence/src/handle.ts:46-118`）。不使用 prompt 冒充 producer、不自行 resume 抢 AgentHandle、不调用私有 wake driver。

source producer 为 `dsh-bot-message` / `dsh-bot-message-sent`，冷唤醒控制为 `dsh-bot-message-wake`。真实完整 Host 证明 ask/reply 经 scoped 测试工具触发两方模型，回复再次唤醒发起者；maintenance pending 强杀冷恢复只处理一次，interrupt 的实际请求被 abort 且原生人类 Inbox 保留。故障夹具覆盖 flush 不确定/人工取消/claim 后未知；这些夹具不能当每个物理强杀窗口都已执行。

公开 Client npm factory 的 `ConversationEventRegistry` / `ConversationViewRegistry` / `ConversationNodeAssembler` 支持 exact source 的 chat 独占、冲突报错及卸载恢复通用定义，平台 observable/primitives 和通用 view 在探针中为替身。**没有**把它当实际 ui-chat renderer/浏览器证明。PTC 来源传播未证实，按 §14.4 由 B04 禁止 run_code 内 bot_message、队友轮次 run_code 走原生 ask。

生产 `messagingEnabled` 默认 false；即使显式设 true，B03 默认授权拒绝且 processing capability 关闭。原生审批、来源守卫、目录、正式 Client 与 0.3.2 交付分别由 B04–B06 接续；本轮测试的合成授权不是这些门禁的运行证明。

## P34 r4：额外 standard 空白行来源与管理头部（2026-10-24）

本轮未新增产品 DSH API、依赖、Remote 或存储 schema。指定 `19-56-19.688Z-25397` run 的额外行是 `session-64aff497-3ab7-45b2-8ea7-92bf7699ca88`（`standard`、空标题、blank=true、零轮次），不是三个 Bot 主会话，也不是 `group-root-a08113f7-a405-4cb1-a35b-a712345c3873`。该群根不在 Bots workspace 的 sessionIds 中。此结论只针对该 run，不能沿用 r3 对更早 run 的三主会话 blank 来源判断；原 r3 收据保留。

只读锁定 rc.2：`packages/client/ui-workspace/src/client/navigation.ts:411-471` 在全新 Client 无保存选择时恢复最近 workspace，`:193-209` 的 connectWorkspace/connectBlank 会创建原生空白会话；`tree.ts:233-245` 仅让当前选中的 blank 行可见，`rows/Rows.tsx:47-50` 显示本地化新会话。创建者归因为这些源码与落盘身份、时间、fixture/浏览器顺序的共同推断，原 run 无逐 RPC 审计轨迹。fixture 已完成三主会话 mock 轮次，新脚本只通过原生侧栏行点击选中已有主会话，再打开 Bots 页；不写原生 projection、不伪造事件、不删除或归档原生用户会话。每张截图前断言全部可见会话 ID 恰为三主会话且无“新会话/New Session”。

公开原生隐藏能力也已核对：`@deepseek-ai/dsh-workspace` 根导出 `WorkspaceRegistry`，`packages/workspace/workspace/src/index.ts:339-389` 的 `archivedSessionIds/archiveSession` 是持久归档并进行活动检查；并非无副作用的视觉隐藏。本次来源不是群根，且群根本来不在 Bots workspace，因此不调用归档，不改变群的生命周期与原有直接 prompt guard。

Host fixture 与完整群运行探针新增对公开 `workspaceRegistry.list()` / workspace.sessionIds 的精确集合断言（源码 `workspace/src/index.ts:287-301`），验证创建群后 Bots workspace 仍仅含三主会话。实际回归与 Chromium MachPort 阻塞边界见 [r4 验收](acceptance/P34-rework-r3.md#5-r4返工2026-10-24)。共享管理头部与记忆搜索布局不改变 Host 契约；UI 继续使用既有 locale 和主题 alias。


## P34 r3：0.3.1 UI 与 fixture（2026-10-24）

产品未增加 DSH API、依赖或 Remote 方法，存储领域/版本与兼容范围不变。UI 使用现有公开主题 alias；轮次展开偏好仅存在 Client 插件生命周期内，由 effect 清理，不写 Host 或 localStorage。

本轮只读 rc.2 核实 `packages/api/session-controller/src/list.ts:50-58` 的 blank 投影仅在 `turn/start` 变为 false；`packages/client/ui-workspace/src/client/rows/Rows.tsx:47-50` 对 blank 行显示本地化 New Session，忽略已存在的标题。因此旧 v03 fixture 仅打开未发言的三个 Bot 主会话会显示一个“新会话”，并非未执行 Bot 标题固定，也非 Team 额外创建主会话。fixture 改为通过既有公开 `sessionController.prompt` 完成 loopback mock 轮次，逐个校验 accepted、真实 assistant/turn-end、flush、列表 blank=false 及标题不变；不伪造事件或修改原生投影。

`release-upgrade-host` 用既有公开 `ctx.get` 兼容读取旧包没有的新服务。0.3.0 升级路径另比较群/成员、禁用连接器、通知策略与 Inbox；0.2.2 路径保留原 Bot、记忆和主会话比较。当前运行收据、全部检查结果、失败重试和视觉 NOT_RUN 见 [r3 验收](acceptance/P34-rework-r3.md)。

## U12–U13：0.3.0 交付与市场 fixture（2026-10-24）

产品 API、Remote、持久身份和宿主兼容范围不变。新增公开开发工具入口 `@deepseek-ai/dsh-plugin-market-index@0.2.1-rc.2` 根的 `parseMarketIndex` / `marketInstallTarget`，只用于 scripts/p34-market.mjs，不进入 Host/Client，也不需 runtime peer。依据只读 rc.2 `packages/util/plugin-market-index/src/{index,types}.ts`；format=1、秒级时间戳、exact semver、Git 40hex commit/相对 path，以及 npm spec/registry 由原生函数验证和生成。private generator 不运行。

市场安装使用原生 `scripts/dsh plugin ... add <target> --registry <loopback>`，合成空 bundle，无真实平台或模型。fixture 不是 0.3.0 发布索引；本地 release tgz 的所有安装文件另比 SHA256。实际命令、Host/Client 与截图结果汇总见 [P3/P4 验收](acceptance/P3-P4.md)。历史各 U/r1/r2 的证据边界继续保留。


## P34 审查返工 r2（2026-10-24）

本轮没有新增或改变 DSH API 用法、依赖、公开包入口或服务作用域。按 r2 要求更新本插件 wire 身份：Remote package/typeSymbol 为 `dsh-bot/integrations` / `dsh-bot/integrations#…`，操作错误为 `dsh-bot/<code>`，消息为 `DSH-Bot: <code>`。Client 使用共享常量/守卫；Host 和 Client 同包更新。Cordis service id `dshBotP34` 和全部持久化身份保留。此节取代下方 r1 的“保留旧 wire/error”决定，不追溯修改历史收据。

群服务、Bots 页面和 Store 仅按职责移动；同一队列、effect、flush、CAS、abort/dispose 和关闭顺序保留。r2 `scripts/pnpm check` 实测 52 文件 / 667 测试、build、strict、lint PASS，包括 JSON 后端生命周期/恢复和正式 Client factory 的无重绘/DOM 稳定测试。完整首次/冷 Host、浏览器和桌面本轮未重跑；前一轮收据不能算作 r2 的运行证据。详见 [r2 验收](acceptance/P34-rework.md#r2-返工2026-10-24)。

## P34 审查返工（2026-10-24）

没有新增 DSH API 或依赖。既有公开 `sidebar.session.row.leading` / `hover` slot 新增 exact 群根身份贡献，与 Bot/原生 schedule 的贡献并存并随 effect 注销；52 文件 / 667 测试验证挂载、卸载及鲸鱼/群名。输入式 @ 只在 Client 解析为既有 memberIds，Host codec/准入/CAS 不放宽。保留旧 Remote contribution/service/typeSymbol/错误码及所有 v1 存储身份，领域文件和 locale 改名不需要数据迁移。

Reference Memory 仅按写入适配器、后端状态、复制状态机和读回校验拆文件。真实 tarball 的首次/冷 Host 再验通过：连接器/通知 2 次、群 9 次、记忆 3 次 loopback 请求，真实模型各 0；群根模型请求 0，新增原生 session/list 断言每 Bot 只有一个可见主会话。截图脚本种子独立 Host 通过，2 次 loopback；亮暗和窄屏在 Chromium MachPort 启动阶段 FAIL（环境），没有 PNG。具体收据、命令和 1–11 项结果见 [返工验收](acceptance/P34-rework.md)。


## U09–U11：管理工作区、Reference Memory 并存与单向复制（2026-10-24）

实现、命令、逐项结果和浏览器失败见 [U09–U11 验收](acceptance/P34-U09-11.md)。原 MemoryStore、`memory_*` 和一次性注入快照保持权威；无 reference-only、反向导入或后台双写。版本仍为 0.2.2 开发包，U12 才统一打 0.3.0。

| 公开入口 / 只读 rc.2 依据 | 正式组合与实测边界 |
| --- | --- |
| `dsh-mcp-client` 根 `Config/apply`，`packages/mcp/mcp-client/src/{index,connection}.ts` | 正式普通依赖锁定 `@modelcontextprotocol/server-memory@2026.7.4`，从包清单解析其公开 CLI executable；通过原生 stdio transport 挂 main Agent child，显式 `MEMORY_FILE_PATH`。只读上游 commit `6dd0a683e198783e30feabf7abaf42f925bd18b1` 是设计出处，不宣称 npm 发布文件与 commit 逐字一致。 |
| `tools.guard`、scoped `tools/execute` around wrapper；`packages/core/tools/src/index.ts:153-165,327-352,1377` | 所有图谱模型/UI/复制调用同一 Bot 队列；执行前复核 owner、生日、取消、受管文件和凭据签名。主/子代理不共享图谱 client；保留代际使用同一主会话，换 client 先 await 旧 child dispose。原生 reconnect 关闭，断线调用失败后停止准入，显式 apply 才重建。 |
| `ToolRuntime.execute/get/schemas`、`ToolCallId` 根出口 | UI 和复制走公开同进程输入及原生审批，返回解析 MCP content 的 JSON；不制造会话 assistant/tool 日志。公开 `get('run_code',agent)` 能见 PTC 时管理操作 unsupported，不调用 private `modeFor` 或伪造 parent token。检测 PTC 或其公开能力检查失败即停止 writer，图谱保持 unsupported；本轮验证关闭写入及切回 native 的恢复，不宣称已支持 PTC 图谱。 |
| `Agent.runMaintenance`、`agents.get`、本包 `MainSessions.find/getBotBinding` | 仅 exact live 主 Agent 空闲时挂载；普通 spawn worker 使用该 Bot 的 internal memory，真实 mock 请求中无图谱工具。20 个并行原生图谱调用逐条读回；两个 Bot 文件隔离，所有捕获的自有 server process 清理完成，Bot 写入者重叠为 0。单后端一个活动 Host，不协调外部写进程。 |
| `defineDomain/domainTable`、既有 MemoryStore 服务入口 | 新增 `dsh_bot_reference_memory` v1（bindings/copies）与 `dsh_bot_workspace` v1（previews）；保留全部旧表。复制快照/逐条清单只作显式操作恢复，不作双写镜像。commit 在现有 registry 队列内复核源 digest/生日和读回 envelope，再写 binding；跨文件/跨表不宣称原子事务。可恢复 binding 已写、清单未写的重试。 |
| 既有 `BotMemoryService`/Store saveUnique | 批量内部记忆导入复用校验、凭据筛查和去重，预览目标 digest 后在原队列内新增/合并，生成新 ID/时间，不承诺恢复原身份。复制到图谱则完整保留 ID/kind/tags/pinned/source/timestamps/digest，原条目文件字节比较通过。 |
| 公开 `main` slot、既有 credentials Remote、native schedule CRUD | 管理导航汇总既有功能，新增独立记忆/传输/统计视图；统计限最近 50 条显式执行，不读会话正文。新两个 namespace 使用同源严格 request/result encode/decode，Client await mount，资源随 effect 清理。亮暗/窄屏浏览器因 MachPort 权限仍 FAIL，正式 factory 的中英 DOM 与后台焦点/草稿测试不能替代截图。 |

新增 Config：`referenceMemoryTimeoutMs=30000`（1000–120000），`referenceMemoryMaxFileBytes=8388608`（1024–67108864）。普通 server CLI dependency 不需共享服务实例，因此不加 peer；既有 Cordis/DSH 精确 dev 和兼容 peer 不变。受管文件按 BotKey hash/图谱 identity 生成，不接受 Client 任意路径；通用连接器保留图谱 namespace。技能传输仅支持 UTF-8 文本，128 文件/1 MiB，拒绝越界、symlink 和覆盖。

真实首次/冷 Host、Gateway、原生 MCP、模型工具闭环、取消、半批续跑、源冲突、损坏文件与进程退出均有本轮收据；模型仅 3 次 loopback，真实请求 0。单独列出未运行的物理强杀提交窗口、PTC、真实桌面和最终 0.3.0 矩阵。


## U06–U08：独立群根、确定性路由与群聊 UI（2026-10-24）

实施/命令/逐项证据见 [U06–U08 验收](acceptance/P34-U06-08.md)。正式包仍为 0.2.2 开发版本，U12 才统一改 0.3.0；本轮实际 tgz 安装、完整首次/冷 Web Host 与 Gateway 已运行。9 次 loopback 请求均为群成员，根及真实模型请求各 0；原生 prompt 旁路 blocked、Controller 所有权冲突与贡献卸载后 guard 仍在。浏览器 MachPort 权限失败，截图/窄屏为 FAIL；物理强杀窗口与群内真实 ask 拒绝另列 NOT_RUN。

| 公开入口 / 只读 rc.2 源码 | 正式组合与实测边界 |
| --- | --- |
| `dsh-agent` 根的 `agents.create/resume`、AgentHandle；`core/agent/src/index.ts:51-162` | 群服务持有真实 handle，setup await mount 后才发布；default route 来自公开 `agentDefaultModel.currentSelection()`。重复 resume/Controller 抢先占用 fail closed，不将裸 Agent 当 handle。default-model 新增精确 rc.2 dev，只有 type import。 |
| `dsh-agent-preset-registry` 根 `register/mount`；`preset/agent-preset-registry/src/index.ts:81-100,276-289` | `dsh-bot-group-root` 独立 preset，guard 来自新增公开 `dsh-bot/group-root-guard` export。贡献 fiber 卸载，仍由 Controller 根 retain 的代际继续阻挡；所有 owned 根先 dispose 再注销 preset。 |
| scoped `agent/pre-step`；`core/agent/src/runtime-types.ts:309-320` | 精确检查 root header preset 后 reject，其他 agent next；未挂 Bot.worker preset。首次/冷启动原生 prompt accepted 后 turn/end blocked，根 assistant 0。 |
| `dsh-llm` 根 `createUserMessage`、`Session.append`、`sessions.flush` | 本地输入 source=user；回文 source=`dsh-bot-group`、user role，带群/turn/member/BotKey/生日/头像快照/child/stopReason。不伪造 assistant；完整 result.output blocks 保存于原生日志，群 renderer/context 只使用文字并标明非文字省略。成功回执/轮流指针在 flush=true 后确认。 |
| `dsh-session-title` 根 `normalizeSessionTitle`；`session/session-title/src/normalize.ts:57-60`；Controller `rename` | 使用公开规范函数预检，保存 rename 接受的标题、固定监听并在命名中抑制重入。该包从 type-only 变为真实 runtime helper import，故新增兼容 peer；精确 dev 已存在。正常标题路径实际 Host 通过，其余控制字符处理复用原生实现。 |
| `dsh-subagent` 根 `getProvider/startActivation`、`SubagentActivation.result/dispose`；`subagent/subagent/src/types.ts:118-182,252-277` | 检查 agentPreset/agentOptions/depthLimit 与不继承父上下文，独立 Bot preset、显式默认 route、ContentBlock[]、maxDepth、delivery=caller。三个实际 preset/persona、Bot.model/默认 fallback 与同名 MCP 工具隔离均通过。 |
| 同包 signal/dispose 生命周期；`subagent/subagent/src/manager.ts:1094-1189` | **实际 stall 修正**：仅 abort 后等待 result 会阻塞清理；现在 abort 同时调用 disposer，且 final/close 共用 Promise。实际取消/卸载后 ownedRoots/workers/activations 均 0；fixture 另测 timeout、进行中移除、未知回执及不补跑，不能冒充全部完整 Host 故障试验。 |
| `defineDomain/domainTable`、Typert `/remote-info` 与 Gateway | 独立 v1 sidecar groups/members/turns/deliveries/read_state，无正文账本。8 个严格 groups 端点显式同源贡献/Client mount，禁止任意 parent/Agent/preset/sessionId。读回执独立 CAS，避免读消息干扰群设置 revision。 |
| 公开 `main` / `conversation.session.header.utilities` slots 与 hooks | Bots 页并列群聊入口；自有鲸鱼 renderer/composer、结构化 @、轮流/全轮、成员管理与原生根到群页的引导，复用 polling/epoch/effect。中英 DOM 保留节点/草稿/焦点/选区/滚动与错误旧内容通过；亮暗和窄屏真实浏览器未运行成功。 |

完整 `scripts/pnpm check`：49 文件 / 620 测试、strict/build/lint PASS。原生 Team 与 IM 门禁不改，群不借 Team roster 冒充独立 Bot；未新增模型客户端、全局服务或真实平台发送。

## U04–U05：IM 依赖门禁与原生 Team 任务板（2026-10-24）

执行范围和逐项 PASS/FAIL 见 [U04–U05 验收](acceptance/P34-U04-05.md)。按设计 §14：U04 依赖的 U01 consumer gate 未通过，正式包只提供可选服务/合同诊断与禁用 UI，不挂入站消费者、不连接通知端口、不开放 IM 绑定/发送 Remote。方法名/版本检测不代表已验证账号、安装 commit 或消费卸载行为。锁定 dsh-im 只在本仓库隔离 profile 打包安装，无真实平台账号。

| 公开入口 / 只读 rc.2 源码 | 本轮用法和验证边界 |
| --- | --- |
| `@deepseek-ai/dsh-experimental-agent-team` 根类型；`packages/experimental/agent-team/src/index.ts:111-219` | 产品只有 type import；真实 Host 探针从根 default 挂载 TeamService。成员/任务由原生 membership/listMembers/listTasks/createTask/updateTask 提供，不复制任务账本。宿主未挂此实验服务则任务板 unsupported，本包不接管全局服务生命周期。新增精确 devDependency，无新增 Team runtime peer。 |
| 同包 `TeamTaskView` / `UpdateTeamTaskRequest`；`src/types.ts:83-99,224-251` | Client 仅传 taskId/expectedRevision 和 claim/complete，不接受 owner/Agent/任意 action；原生 lead 权限允许完成所属 Team 任务。真实 Gateway 严格拒绝额外 sessionId；严格 codec 拒绝 agentPreset/agentId/reassign。 |
| `agentTeams.membership`；`src/roster.ts:90-113` | Team 是顶层 live lead 的隐式身份，无 createTeam API。用户显式 ensure 只关联既有 Bot 主会话；不将另一 Bot 主会话充当 teammate。实际 native child header 的 parent/preset 已核对继承 lead。 |
| `sessionController.resolveAgent` / `agents.get` / 本包 Bot binding | 从主会话关联取得 exact live Agent，再校主会话、生日、顶层 header 和 native membership；无 Client 任意 Agent 参数。关联 sidecar 冷重开与完整冷 Host 验证分开；读冷板可恢复原生 Agent/已有子代理，不作零模型恢复保证。 |
| `sessions.flush`；`packages/experimental/agent-team/src/journal.ts:67-83` | 原生事务 append 后调用 flush，本包在成功回执前另核 flush=true。false 返回 recovery-needed；不自动重放任务。原生 CAS/依赖测试使用真实服务，不把 Agent/Controller fixture 单测当完整 Host。 |
| native subagent settlement；`packages/subagent/subagent/src/continuation-messages.ts:137-169`、`src/manager.ts:675-689` | 原生 Team teammate 完成会向 lead 投递 `subagent-settled` 并唤醒。探针记录合成 worker 与 lead 的 loopback 请求，以及原生 source/childId；不能误断言 U05 的 lead 必须零模型调用，也不能把该行为套用到尚未实施的群根。 |
| `defineDomain/domainTable`、Typert 根与 `/remote-info` | 新增 `dsh_bot_collaboration` v1 的 `team_links`，仅保存 BotKey/leadSessionId/nativeTeamId/版本，不保存 roster/tasks。显式 contribution 5 端点同源编解码，Host/Client effect 注册与释放。 |
| 锁定 `xmanrui/dsh-im@4645cf7` 的公开 `dshIm` v1 | 只同步检测 contractVersion/inboundVersion 及公开方法，无读取凭据/历史/账号的诊断调用。真实隔离服务零账号；fake 公共合同验证零调用及恒定禁用。consumer 注册/注销无 fallback、去重、thread 回复和 checked 实际发送仍 FAIL/NOT_RUN，未用 mock 结果覆盖 U01。 |

全量检查通过 47 文件 / 601 测试、strict/build/lint；真实 Host/冷恢复与 Chromium 亮暗尝试另见验收收据。浏览器受系统 MachPort 权限限制的 FAIL 不以 DOM/token 测试替代；真实平台收发与 OS 通知仍未验证/不支持。


## U02–U03：产品连接器桥与通知中心（2026-10-24）

实现/命令/逐项结果见 [U02–U03 验收](acceptance/P34-U02-03.md)。参考树和 CLI 仍锁定 rc.2。正式包新增 MCP、credentials 根入口的精确 dev + 兼容 peer；不从私有 connection/transport 导入，不改变 engines/exports/发布版本。

| 公开入口 / 只读源码 | 本轮实际组合与边界 |
| --- | --- |
| `dsh-mcp-client` 根 `Config/apply`；`packages/mcp/mcp-client/src/index.ts:154-203` | Agent 私有无 config 参数 child closure；只在内存解析 credentials。真实 HTTP 两 Bot scope、认证/发现失败、stdio 原生 reconnect、PID 清理通过；fiber.config、preset/DTO/log/sidecar/lib sentinel 检查通过。不是第三方 MCP 永不泄密保证。 |
| `dsh-credentials` 根 `credentialRef` / `credentials.resolve` / `credentials/reference-updated` | provider-managed 变化标 pending；显式空闲 apply 后重新 resolve，不缓存到配置。环境仍是 CLI launch snapshot，需重启 Host。Client 复用宿主已挂载的 `remote.credentials.describe/set`：describe 只返回配置/可写状态，密码只写入原生提供者；不预填，提交或离页清空，不新增秘密 Remote。缺 namespace 时引导原生设置。 |
| Agent `runMaintenance` / `agent/status`；`core/agent/src/runtime-types.ts:185-202,280` | 真实 turn busy 时保留 pending，维护抢占失败仍 pending；关闭旧 child 后才挂新 child。新旧代际和凭据事件使用本桥 epoch 防迟到成功覆盖。主会话 ID、native Session/Inbox 保持权威。 |
| `tools.guard`；`core/tools/src/index.ts:724-732,1133-1151` | 对本桥真正拥有的工具先拒新调用，禁止 namespace 冲突时误伤宿主继承工具。已发到远端的请求不能承诺撤销；guard 和 child 归 Agent effect/preset/Host 联合停止。 |
| `tools/pre-execute` / `tools/result`、`defineTool` / `approval` | bot_notify 从当前 Agent 固定 BotKey，先持久中心意图。原生 ask 展示目标/文本/scope；execute 再核对 birthday、revision、targetDigest。真实拒绝与 native never 策略、审批中改策略均无发送。preapproved 只能由用户 Remote 管理显式确认。 |
| `setApprovalPolicy`；`interaction/user-approval/src/index.ts:99-106` | 仅新增测试的公开原生策略 helper，产品不切换或抬高 child policy。never 测试为原生 ToolRuntime/ApprovalService + Agent fixture，不冒充真实平台子代理发送。 |
| `defineDomain/domainTable` 根入口 | 两个独立 v1 sidecar；表名必须匹配 `/^[a-z][a-z0-9_]*$/`，因此采用 legacy_imports/read_state。intent 同行额度/状态为权威，无跨表/跨 Host 事务。JSON 重开恢复 sending→unknown，绝不自动重发。 |
| `TypertRemoteService` / `Remote` / `createTypertRemoteInfo` / Gateway | 新 contribution 有 8 个同源严格端点，connectors 与 notifications 使用各自 service/namespace。真实 Gateway 暴露跨 namespace 绑定不合法并已修正；Client await mount，显式 encode/decode，不增加自动 generator。 |
| 原生 `Inbox.append/remove` / `sessions.flush`；`core/agent/src/runtime-types.ts:48-88` | 完整 Host 检查外推 suppressed 不影响已有 native Inbox，flush=true。产品普通通知只写中心，不为通知再唤醒模型；未开启任意 schedule 回复的自动外推。 |

新增 `NotificationPort` 是本包 Host 能力，不是 DSH API；通过 `notifications.attachPort(port, ownerContext)` 纳入适配器 effect。生产 adapter 缺席时外推 unavailable，U04 才接 dsh-im。fake 端口仅证明策略/AbortSignal/状态，不代表平台受理或已读。

完整 `scripts/pnpm check` 通过 44 文件 / 589 测试；真实首次/冷 Web Host、2 次 loopback 模型和 0 次真实模型请求另有运行收据。浏览器因 `bootstrap_check_in Permission denied (1100)` 启动失败，亮暗实际 UI 为 FAIL；DOM/主题 token 检查不替代该验收。OS 桌面通知无公开 API，继续禁用。


## U01：P34 公开 API 组合实测（2026-10-24）

探针仅在 `spikes/p34/`，不接入正式包。逐 gate、重跑命令和失败记录见 [U01 报告](spikes/P34-api-spike.md)。参考树仍为锁定 `dsh-v0.2.1-rc.2` / `687f282e8625c6b8d11ff58211a90524be2e4317`；CLI 为同版。以下是实际隔离 Web Host / loopback 结果，不代表桌面或真实平台验收。

| 公开入口 / 源码（H 为只读参考树） | 实测与后续约束 |
| --- | --- |
| `dsh-mcp-client` 根 `Config/apply`；H `packages/mcp/mcp-client/src/index.ts:154-203` | 两 Bot Agent 下同名 github namespace 可隔离；无 config 参数的 child closure 中调用 apply，sentinel 不进入 preset 文档、fiber.config、真实 TypertGateway.invoke 的 Bot DTO 或 Host 日志。busy 时维护拒绝；idle 关闭旧 child、resolve、再挂新 child；guard 撤权立即拒绝调用。发现/认证失败无残留工具；stdio 退出后 native reconnect，再 dispose 验证 PID 退出。无需 deep import。 |
| `dsh-credentials` 根 `credentialRef` / `credentials.resolve/describe/set/unset`；H `packages/credentials/credentials-local/src/index.ts:557-570,624-649`；`packages/util/launch-environment/src/index.ts:78-100,114-116` | **设计修正**：CLI process 环境来自启动快照，后改 process.env 不会改变 resolve。真正热轮换使用 provider-managed set，观察 reference-updated 后维护窗口重建。探针只写运行目录的合成凭据文件，并 unset 清理；不读实际用户凭据。 |
| `agents.create/resume` / `AgentHandle.dispose` / `agentPresets.mount` / scoped `agent/pre-step`；H `packages/core/agent/src/index.ts:51-162`、`packages/core/agent/src/runtime-types.ts:309-320` | owned 群根创建、flush、第二个 Host 冷恢复通过。原生 prompt accepted 后 blocked，零根 assistant、零根模型请求。重复 resume 与 Controller 抢先拥有时拒绝；声明 preset 的 contribution fiber 真正卸载后，既有 Controller 根保留 guard。不能把裸 Agent 当 owned handle。 |
| `createUserMessage` / `Session.append('user/message', …, {surfaceOp:'append'})` / `sessions.flush` | 本地输入及 producer 来源的成员回文均持久化、冷恢复；不伪造根 assistant。这里只验证原生日志，不验证群 renderer。 |
| `subagents.getProvider/startActivation` + `delivery:'caller'`；H `packages/subagent/subagent/src/types.ts:118-182,252-277` | 两个真实 Bot preset 分别成功输出并持久回文；无 Bot.model 的 beta 使用显式 currentSelection 路由成功；caller 不唤醒根，主会话 ID 不变。仍复用 native 取消/权限/生命周期。 |
| `dsh-experimental-agent-team` 根 default `TeamService`；H `packages/experimental/agent-team/src/index.ts:111-219` | roster、同 revision 两 claimant 仅一成功、依赖阻塞/完成及第二 Host 恢复通过。teammate header 继承 lead preset；SpawnTeammateRequest 无 agentPreset，不得冒充另一个 Bot。 |
| 锁定 `xmanrui/dsh-im@4645cf7` 的公开根与 `dshIm` service | 源码 archive SHA256 校验、tarball 安装、服务方法加载通过；**消费者注册/撤销后无 fallback 的运行 gate FAIL / NOT_RUN**。无公开 fake 平台注入证据，不导入其私有工厂；U04 依赖的入站/checked 平台投递暂不可启用，U03 本地通知不受阻。 |
| `@modelcontextprotocol/server-memory@2026.7.4` 公开 CLI + SDK Client/stdio | 两个真实 server 共享文件并发 create_entities 均确认成功，但 round 0 丢一条；串行写、分文件隔离、冷重开和四个 PID 退出通过。此 PASS 是“风险复现”，绝非多写者安全证明；U10 必须具备跨主/子 Agent/代际的单写者所有权。 |

依赖只加到 private spike：DSH 精确 rc.2、Cordis 4.0.5、Schemastery 3.18.5；实际 Host runtime service imports 同时声明兼容 peer。正式产品依赖/exports/版本均未改变。最终产品回归仍为 41 文件 / 555 测试通过；IM gate 使完整 spike 命令按约定退出 1，不能报告全 gate PASS。

## R06：12 色与 6 种鲸鱼头像（2026-10-21）

**r2 返工**：无新增 DSH API；造型图块增大、单色特征加粗，截图按选择器与关闭模态框后的列表分开，测色限定各自 DOM 范围。见 [r2 报告](acceptance/P2-R06-r2.md)。

**r1 返工**：主页面把会话导航与 Bot 写入的 busy 分开；复用现有 `startBot` / `openSession` 的 AbortSignal 门禁，编辑时取消迟到导航，Host 已受理的创建/迁移不回滚。无需新增 DSH API。原生会话列表的加载相位为 `pending`（只读 `packages/api/session-controller/src/client/sessions/manager.ts:42`）。根因、验证和边界见 [r1 报告](acceptance/P2-R06-r1.md)。

无新增 DSH API、依赖、Remote 方法或存储领域版本。只读核对参考源码仍为 `dsh-v0.2.1-rc.2`；原生 `packages/client/ui-primitives/src/FishLogo.tsx:9-30` 只有单轮廓、size/className/currentColor，没有造型选择器。本包沿用现有共享 `WhaleGlyph`，保留经典路径；五种派生造型使用本次原创共用轮廓和几何装饰，不导入宿主内部实现或第三方素材。

决策：扩展既有 Bot 字段和编辑器，不增加头像服务。理由：原生图标可复用，但没有可直接包装的造型/配色选择器。`avatarVariant` 可选，允许 classic/glasses/spout/baby/hat/sleeping/auto；缺省值在渲染时解释为 classic，旧 Zod 记录仍原样解析，显式 null 清空。`avatarColor` 保留旧四个 alias ID，追加八个受限配色 ID，通过已有四个 alias 和 label-primary 做 sRGB 混合。Remote codec 从 shared schema 生成；`bot_manage` 的显式输入/输出枚举同步。

亮暗基线沿用已核实的主题 fixture，12 色非文本图形最小对比度亮色 **3.964:1**、暗色 **7.512:1**。这是锁定主题的计算验证，不是实拍或自定义主题保证。键盘/中英 accessible-name 使用 DOM 测试；真实浏览器 `--v022-avatar` 启动被系统权限拒绝，详见 [R06 验收](acceptance/P2-R06.md)。


## R05：0.2.2 单主会话与原生标题固定（2026-10-21）

主会话身份 sidecar `dsh_bot_main_session` v1、`dshBot/openConversation`、可选 `status.mainSessionId` 是本包新增契约。迁移仅元数据/投影，普通旧历史原样保留；原生 Session、标题、Inbox 与子代理继续复用。实施与限制见 [架构 R05](architecture.md#r05持久主会话与共享-bots-工作区)，实际命令见 [P2 验收](acceptance/P2.md)。

| API / 来源（只读 rc.2） | 核实结论与用法 |
| --- | --- |
| `sessionController.rename`；`packages/api/session-controller/src/commands.ts:199-207` | 通过公开 resolveAgent 取得 Session，再调用原生标题服务；本包无内部导入。 |
| `sessionTitle.rename`；`packages/session/session-title/src/index.ts:395-421,508-510` | 写 `source.kind=user`，取消已有自动生成，后续 human prompt 不再自动命名。无需关闭全局 title LLM。原生明确 refresh 会解锁，因此本包还监听主会话 title 事件合并恢复 Bot 名，自己的 rename 不递归。 |
| `sessionController.list` / `SessionSummary`；`packages/api/session-controller/src/types.ts:178-194,267-274` | 迁移按 updatedAt 降序；过滤 parentSessionId / origin，检查 preset projection。没有顶层 title，断言用公开 projections.values.title。 |
| `sessionPersistence.stat`；`packages/session/session-persistence/src/index.ts:46-55,196` | 返回轻量 header，无需完整 event log。主会话迁移与 native schedule 冷归属均使用它，移除旧 inspect().meta 用法。新增该包精确 rc.2 dev，仅类型导入，无新增 Host runtime peer。 |
| `sessionController.create/prompt` | 新主会话只在共享 Bots workspace 创建；迁移保持原 cwd。显式立即运行 mode=queue 投递主会话，delivered 表示原生 accepted=true，不能等同模型完成。 |
| `schedule_create`；`packages/schedule/tool-schedule/src/index.ts:483` | 原生绑定 agent.session.id；本包 pre-execute 校验 Bot 生日和主会话，拒绝旧多会话/子会话创建，直接复用原生工具。 |
| Client SessionSummary；`packages/api/session-controller/src/client/sessions/service.ts:27-36` | Client 的父标记实际名 parentId，Host 是 parentSessionId，header 是 parentSession。三层各按公开类型过滤。 |
| `@deepseek-ai/dsh-session-title` 根入口 | 新增精确 rc.2 dev 供真实标题服务单测；产品无此包 runtime import。测试 Session/投影/标题/JSON store 为真实公开实现，SessionController 和部分 metadata 生命周期是测试替身，不宣称完整冷 Host 重启。 |

真实 tarball profile 使用原生 SessionController、schedule、ToolRuntime、spawn、安装后的 Client 和 loopback mock。测试覆盖迁移、重开、并发打开、删除后重建、Bot 生日隔离、标题固定/改名/修复、立即运行主会话幂等投递和子代理隐藏；浏览器亮暗单独列结果。R04 的“新建立即运行会话”证据属于历史行为，不能作为 0.2.2 验收。


## R04：0.2.1 tarball 集成（2026-10-20）

统一 `scripts/p2-e2e` 改为原生定时聚合/显式立即运行/原生 spawn，按全新 profile 安装 0.2.1 包，核对安装文件与 tarball 字节一致；正式 Client factory 也读取已安装文件。旧 0.2.0 格式夹具在 Host 启动前写入，运行后检查只读保留。结果与浏览器失败边界见 [P2 验收](acceptance/P2.md)。没有新增依赖、Remote 端点或持久领域版本。

继续使用公开 `sessionController.rename` / `session/rename` 设置内容标题，去掉固定英文操作标签；通过公开 `session/projections` 的 `values.title` 核对实际持久标题。`session/list` 的 SessionSummary 没有顶层 title，不可用于该断言；源码 `packages/api/session-controller/src/{index,types}.ts`（锁定 rc.2）。此修改采用原生标题惯例，不把 UI locale 引入执行协议。

## R03：原生 spawn 委派（2026-10-20）

普通 `bot_delegate` 改为原生子代理，删除本包 delegate reporter/runtime、delegate RunRequest 与 outbox 写入；RunExecutor 仅服务显式 manual。设计和差异取舍见 [架构 R03](architecture.md#r03原生-bot-委派)，实测见 [R03 验收](acceptance/P2-R03.md)。

| 公开 API / 包 | 用法与核实边界 |
| --- | --- |
| `@deepseek-ai/dsh-subagent` `getProvider/startActivation` | 类型使用既有 rc.2 dev 包，无 runtime import/新增 peer。`index.ts:269-283,573`；核实 spawn 为本地、不继承父上下文、支持 agentPreset/depthLimit。`request={parent,agentPreset,prompt}`，`delivery=parent`；不从内部实现导入。 |
| `SubagentActivation.childId/result/dispose` | 原生 `result` 在 teardown 和 notification 后 settled；工具立即返回 accepted + childId。ctx.effect 所有权覆盖启动、取消、卸载；自然完成由原生 manager 清理。无本包 sessionController.create 或 followup。 |
| 原生 `subagent-settled`、`agent-message` 来源 | `subagent/src/continuation-messages.ts`；跳过原生 ambient context 后的最新 user/message 的 source 非 user 时本包委派拒绝，不回溯更早人工输入。native manager 对在线同对象父 Agent idle→queue/busy→steer；不支持父冷恢复补发。 |
| 原生 child preset/权限 | `child-agent.ts:135-153,220-277`；选定 preset，origin=subagent、parentSession、delegationDepth、isSeeded=false；原生 approvalPolicy=never，ask 拒绝。没有绕过或自动批准机制。 |
| `dshBots.get/status`、`tools/pre-execute` | 沿用公开注册表与审批；保存批准目标的 createdAt/updatedAt，执行前重验父身份、目标身份和 preset 可用性。同 live invocation 去重，不宣称跨重启幂等。 |

历史 T15/R02 的普通会话委派与持久报告证据不再代表当前实现；本轮测试已改用原生 spawn/settlement。


## R02：原生定时聚合、显式执行与旧库兼容（2026-10-20）

按批准方案 A，移除 Dispatcher、规则计算、单 Host 锁、额度/并发/补跑及 `dshBot.routine/*`。P1 Remote 不变；新的 automation contribution 只有 nativeSchedule aggregate/deleteLegacy/runNow、run list/get、automation status 六个端点。详见 [R02 验收](acceptance/P2-R02.md) 与[当前架构](architecture.md#r02原生定时与-bots-聚合)。

| 公开 API / 包 | 使用与核实边界 |
| --- | --- |
| `@deepseek-ai/dsh-schedule` 的 `catalog/history/update/delete` | Host 用 catalog 可靠归属，Client 直接读写同一个原生任务；`schedule/src/index.ts:285-374`。history 是 Inbox 持久投递而非模型完成；limit 1–100，`nextBefore` 为 message cursor；原生删除同时移除该任务投递历史，不撤回已入 Inbox 的消息 |
| `@deepseek-ai/dsh-schedule/remote` | 浏览器安全的生成 contribution，仅依赖 Zod 和公开 remote-info；在构建 allowlist 精确加入此文件。标准 Web 已挂载 namespace，先 `ctx.get('remote.schedule')` 判断，仅缺失时 mount，避免重复注册；本包卸载不清理宿主已有 namespace。Host 无 schedule runtime import，移除 schedule peer，保留精确 rc.2 dev |
| `ScheduleUpdateRequest.expected` | 必须是完整 **ScheduleRecord**；catalog 的 sessionId/status/lastDelivery 与本包映射字段要剔除，否则原生返回 invalid_rule。未改规则时省略 change；冲突保留编辑草稿。真实 Host 和 Client 验证标题编辑不改相位、外部编辑可见 |
| `schedule/changed`、`remote.$on`、`connection/reset` | 原生写入成功后发 changed；`schedule/src/index.ts:382-389`；Host assembly 转发白名单 `api/remotes/src/remote-events.ts:53`。新增 `@deepseek-ai/dsh-api-remotes@0.2.1-rc.2` 仅作 dev/type import，提供官方转发事件声明。真实推送需要 Connection `interactions=answer`，一条 Connection 只挂一个 Gateway generation source |
| Cordis `ctx.get` / `ctx.effect` | 正式 Client 动态 mount 的 `remote.schedule` 通过 get 访问；直接 `ctx.remote.schedule` 在未声明 inject 的插件 scope 抛错。本轮实际 profile 暴露并修复，真实 Client/Gateway 重跑通过。聚合服务、事件、领域句柄、RunExecutor 和 reporter 均有卸载清理 |
| `sessionController.inspect().meta`、本包 `getBotBinding` | `api/session-controller/src/index.ts:253-267`；存量冷会话仅按真实 agentPreset 与 registry status 的实际 presetId 匹配，并检查会话创建时间/Bot createdAt、排除子会话。活跃 Agent 优先 exact 本包绑定，无绑定不回退 header。不同 Bot 生日不重绑；标题不参与 |
| `storageDomain.open` + `domainTable(z.unknown())` | 旧 dsh_bot_automation v1 只读宽松加载，再逐 Routine 校验，坏行跳过；整文件损坏/版本不符不阻止 P1 启动。显式删除仅删指定 Routine，保留 unknown runs/control。真实 JSON 测试逐字比较读取前后文件、验证坏 JSON 保留。新映射域为 dsh_bot_native_schedule v1；显式执行域 dsh_bot_executions v1 |
| 既有 `RunExecutor` / SessionController / WorkspaceRegistry | 用户确认完整 prompt 后 operationId 幂等受理，在共享 Bots 工作区新建一次普通会话，沿用已核实的完成屏障和 flush；不改原生 schedule。没有自建调度或额度。queued 重启取消，进行中未确认链标 recovery_needed，不自动重放 |

真实隔离 Web Host + loopback mock 验证：模型调用原生工具→every60 实际到期投递→原生 history→同操作并发手动请求仅一个新会话→正式 Client 原生编辑/外部 changed 刷新/删除→相同数据引用不变。4 个 mock 请求 completed，真实请求 0；证据 `dist/screenshots/2026-10-21T03-21-08.948Z-58788/{native-seed,native-client,summary}.json`。独立 JSON/Agent 测试覆盖 cold header 回填、sidecar 重开、Bot 同 ID 重建隔离与旧数据坏行/坏文件；这些不冒充完整 Host 冷恢复测试。

`--v021` Chromium 在 `bootstrap_check_in ... MachPortRendezvousServer: Permission denied (1100)` 启动失败，亮暗截图 **FAIL**，未生成目标 PNG；保留失败证据供编排方按同命令复跑。中英 DOM 测试、主题 token 静态检查不替代真实浏览器。


## R01：原生定时工具入口（2026-10-20）

按 [P2 复用决策 §10](P2-reuse-proposal.md#10-用户批准的决策2026-10-20) 的方案 A，删除正式 `automation/tools.ts` 及 `routine_*` 注册/描述，Bot 仅提示 `Use schedule_* for scheduled tasks.`（中英 locale 同键）。现有 Dispatcher、Remote/UI、旧 automation 域与委派不在本次删除范围。完整命令和验收见 [R01](acceptance/P2-R01.md)。

| 公开 API / 包 | 本次用法、源码核实与边界 |
| --- | --- |
| `@deepseek-ai/dsh-tool-schedule` 根入口 | 使用宿主原生 preset 插件，提供 `schedule_create/list/update/delete`；锁定源码 `packages/schedule/tool-schedule/src/index.ts:443-452`，工具只在 `schedule` 服务可用时注册。新增精确 rc.2 **devDependency 供真实测试使用**；产品只有 Loader 行，不新增 runtime import/peer |
| `agentPresets.readDocument` / `PresetDefinition.plugins` | Composer 保留原生行；缺失时补入（minimal 默认没有），嵌套已有行不重复、冲突 id 明确拒绝。standard 来源 `packages/bundle/web-app/presets/standard.patch.yml:35-36`；生产继续读取运行宿主模板，保留已有 disabled 配置，不强制启用被用户关闭的原生服务 |
| `tools.restrict` / `schemas` / `execute` | rc.2 对未知 deny 名拒绝（`packages/core/tools/src/index.ts:1105-1125`）。仅过滤已退役五名；未知 `routine_typo` 仍失败，`schedule_delete` 显式 deny 继续隐藏并拒绝分发，不改写存储 |
| `systemPrompt.section` / `ctx.effect` | 新增 Agent 所属 `dsh-bot:schedule` 简短提示，沿用 Bot 双 owner 清理；完整人设覆盖其他 section 的既有语义不变 |

运行证据使用公开 AgentLoop testkit、真实 Agent 创建、ToolRuntime、原生 tool-schedule/ScheduleService 与真实 JSON schedule 存储；验证两种 Bot 模板目录、旧 deny、新原生 deny、普通会话隔离、原生 CRUD 与卸载。SessionController resolver 和 sessionPersistence 是测试替身，其他模板插件不挂载；**不把这组运行测试计为完整 Loader profile、到期投递、冷恢复、桌面 UI 或模型工具选择验收**。本次新增测试无模型调用，完整 check 的既有模型测试仍使用 loopback mock。

## T17：0.2.0 集成、timer 边界与 tarball 验证（2026-10-20）

历史命令、证据和决策汇总见 [T17 验收](acceptance/P2-T17.md)；当前版本见 [P2](acceptance/P2.md)。当时新增 `scripts/p2-e2e` 串行安装本次 tarball 到新 profile，复跑 T14 Dispatcher、T15 delegate，并增加真实 Host 的默认并发 2、每日 20、24h 时间夹具、卸载重装/独立后端恢复。DSH_HOME 仍严格为仓库 `.dsh-dev`；不清空旧 profile 或证据。只启用 loopback mock provider，没有新公开 DSH API、依赖或领域版本变更。

集成首轮实等 every60 时 80 秒无 Run、无 mock 请求；确定性测试复现 timer 扫描快照尚未到期、重设 timer 时已经到期的竞态。Dispatcher 记录最后扫描时刻：仅对该快照之后刚跨过的到期点安排零延迟唤醒；已经扫描且写入失败的旧到期点继续等周期兜底，避免热循环。旧实现对应回归测试 FAIL，修复后通过；真实每 60 秒场景另由 e2e 验证，不能用回归测试代替。

运行历史继承面板 13px 正文，标题 15px，与 Routine 卡片层级一致；every 展示优先完整天/小时/分钟，其余精确秒（90 秒不四舍五入），中英同键并区分英文单复数。不改变时间规则、表单输入或 Host 语义。本轮截图按 T17 要求由编排方复跑，未宣称亮暗视觉通过。

## T16：Routine 工具、Bots 页内 UI 与正式 Client 接入（2026-10-20）

**r2 返工（2026-10-20）**：编排方证据 `dist/screenshots/2026-10-20T15-42-56.332Z-2202/summary.json` 显示 `New routine → getByLabel('Schedule rule', exact)` 超时。RoutineEditor 使用原生 select，但原嵌套 label 把 option 文本并入标签；现改为独立 label + React useId / htmlFor / id。Modal 原有 aria-labelledby 标题命名有效，未改为宽松选择器。新增精确锁定的测试依赖 `@testing-library/dom@10.4.2`，通过实际 accessible-name 算法及精确标签查询覆盖中英新建/编辑、所有控件和五类规则。

r2 的 `--v020` 改为公开 Remote 创建暂停的 every3600 示例→两次 runNow 实际完成→启用以显示未来 nextRunAt，再打开 UI 拍摄详情/总览与导航历史；不再用表单作为截图种子入口，**不再声称截图命令验证了 UI CRUD 或 every60 调度**。`--v020-seed-only` 使用完全相同种子函数，隔离 Host 实测 2 个 mock completed、真实请求 0；没有截图。原 `--v020-host-only` 保留独立 every60 验证。截图失败时在 context 关闭前取证，并记录具体 routine 步骤。最终 r2 `scripts/pnpm check` 为 638/638；浏览器画面交由编排方复跑，详见验收报告第 8 节。以下 T16 表格与初轮运行证据仍适用，但旧截图流程由本段取代。

新增 `routine_create/list/update/delete/run_now`；复用 T12–T15 服务与独立 automation 契约，不新增 Host Remote 端点、依赖、package export 或领域版本。完整证据、失败与复跑命令见 [T16 验收](acceptance/P2-T16.md)。

| 公开入口 | 本次用法与验证边界 |
| --- | --- |
| `defineTool` / `tools.register` / `tools/pre-execute` | 五个工具在 Bot Agent scope 注册，四个写操作强制 ask，保留上游 deny/cancel；审批双语展示完整目标、规则、task 与 patch。`routine_list` 无额外审批。使用真实 ToolRuntime + ApprovalService + JSON 后端验证拒绝无写入/无 Run、CAS 冲突、deny 与卸载。参考锁定源码 `packages/core/tools/src/index.ts:154,1071,1514`；没有通过私有 API 绕过审批 |
| Cordis `ctx.get` / `ctx.effect` | Agent 回调取本包 Host stores/registry/dispatcher；验证当前 Bot createdAt 与绑定身份。复用 `assertInteractiveOrigin`，后台和回报轮次禁止写 Routine。定义/门禁/Client mount/catalog 都随 owner 清理 |
| Client `remote.$mount(AUTOMATION_REMOTE)` | 与 P1 contribution 分别 await 挂载并 effect 注销。正式 Client factory 经 Gateway 调用既有 `dshBot.routine/*`、`dshBot.run/*`、`dshBot.automation/status`；实测 create→every60→pause→同 operationId 并发 runNow 仅一个 Run→edit/conflict→delete/history |
| 公开 `main` slot + `useSyncExternalStore` | 保留现有 Bots 页面，在顶部加定时任务页签、Bot 详情加定时任务区；不增加侧栏入口，不导入原生 schedule 内部组件。沿用既有共享 polling scheduler 的可见性、reset、失效与 epoch 丢弃旧读逻辑，Client 不执行调度 |
| 既有 `uiWorkspace.openSession` | 历史走已有页面 onOpenSession（包含 activity markRead best effort），只对有 workspace 且已进入创建步骤的 Run 提供链接；未创建或丢失会话仍可能由宿主拒绝，界面显示导航失败。正式 factory 回调及组件交互实测；浏览器原生会话展示未测 |

规则表单提交本包 schema，由 Host `prepareRule` 调公开 schedule 工厂最终校验。单次时间要求显式 ISO 偏移或 Z；daily/weekly 将 `HH:mm` 补为 `HH:mm:ss`；every ≥ 60、weekly ISO 1–7、cron 五字段。更新携带原 revision，失败保留草稿；runNow 在同一确认框内重试沿用 operationId，返回受理提示，不宣称已成功。

上次状态按每 Routine 最新 Run 查询，**不使用仅代表 scheduled cursor 的 lastRunId 作为手动运行状态**。历史按 `{requestedAt,id}` 分页；新增 Client Config `routineHistoryPageSize=50`（1–200），仍使用现有轮询参数。中英 locale 同键，样式仅使用锁定主题 token。

`--v020` 目标为中英×亮暗×总览/详情共 8 张图，中文发布 `.codex/screens/v020-{light,dark}.png` 及 detail 变体，截图前必须有真实已完成 Routine 和历史。当前 Chromium 在沙箱启动阶段被 MachPort 权限拒绝；**亮暗可读性、真实浏览器操作、PNG 输出均 FAIL**。独立 `--v020-host-only` 的正式 Client/Gateway/Host + loopback mock 通过，不产生截图，也不替代浏览器验收。未修改桌面应用、全局 profile 或版本；0.2.0 打包留 T17。


## T15：委派工具、身份门禁与持久回报（2026-10-20）

正式 `bot_delegate` 接入既有 Dispatcher/RunExecutor；独立 reporter 在终态后向原会话 followup 一次。详见 [T15 验收](acceptance/P2-T15.md)，包含静态/单元/真实 Web Host 分层、失败记录和决策。未新增依赖或 Loader/package exports，P1 与 automation 领域仍各为 v1。

| 公开入口 | 用法 / 已验证边界 |
| --- | --- |
| `defineTool`、`tools/pre-execute`、`ToolExecution.callId/rootCallId/agent` | Agent scope 工具，原生 ask 审批双语展示目标/完整 task；身份来自本包 binding（botId + createdAt），禁止模型传来源。操作 UUID 按 session + 持久 step seq + rootCallId/callId 派生，避免 provider 跨 step 复用 callId 被误去重。锁定源码 `core/tools/src/index.ts:327-398`；真实 Host 模型发起工具及审批单测 |
| Cordis `ctx.get`、`ctx.effect` | Agent 回调不能直接访问未 inject 的 Host service；用公开 get 查 automation/registry。注册、门禁、订阅、关闭均有 disposer；显式 dispatcher → reporter → executor → stores 的 join。真实 scope 错误在 e2e 暴露并修正 |
| Session `header.parentSession/origin/delegationDepth`、`snapshotEvents()` | Run 历史身份禁止后台再委派/改 Routine；子会话/fork 保守禁止；report user/message 后至下一普通 user 输入禁止启动新链。源码 `core/session/src/types.ts:95-123`。后台与 report 轮次真实模型拒绝；Routine 写工具为运行时单测 |
| `createUserMessage`、MessageId、自有 `dsh-bot-delegate` source | 固定完整 message 持久保存；摘要取执行器最终回复，先沿用 credential 筛查后限长。新增 Config `automation.delegateReportMaxChars=4000`（1–8000），消息仍受 8192 schema 上限。真实目标合成秘密被整段筛成 `[redacted]` |
| `agent.followup`、Inbox `nextTurn/nextStep`、`agent/inbox/spliced`、`sessions.flush` | `followup` 排 next-turn+wake，需核对本次新增 splice 的完整消息及 flush=true 后才写 sent。立即 claim 与 user/message 提交之间有短暂空窗，不能只按当前 Inbox 是否为空判定投递失败。源码 `core/agent/src/runtime-types.ts:204-241`、`src/types.ts:96-101`、`core/agent-loop/src/agent.ts:154-165`、`src/inbox.ts:109-118,227-240`。sent 是持久投递收据，不保证模型处理；真实 e2e 另等 completed |
| `sessionController.inspect/resolveAgent`、`workspaceRegistry.archivedSessionIds` | 不创建替代原会话，不取消归档；检查原 Bot createdAt/Agent binding，冷恢复原 ID 后再核查。源码 `api/session-controller/src/index.ts:243-267`、`api/session-controller/src/agent.ts:200-242`、`workspace/workspace/src/index.ts:339-365`。三进程 profile 验证冷恢复只投一次、归档/不存在/同 ID 新 Bot blocked |

回报投递前先写 attempts=1；重启发现完整 user/message 则补 sent，只有 pending Inbox 或无确定证据则 blocked，不补发/强制唤醒。未尝试 pending 可以正常恢复投递。blocked 没有自动重试，T15 不提供手动重试 Remote。单元覆盖崩溃窗口持久状态与 flush=false；未进行逐窗口 SIGKILL。

工具立即返回的是排队受理与预分配 sessionId，实际 create ID 以 Run 为准。排队后参与 Bot 身份失效取消且不扣额度。归档/冷恢复、每 Run 固定 messageId 和主模型闭环已在真实隔离 Host + loopback mock 验证；真实请求 0，没有桌面 UI 或亮暗截图。本轮不是桌面版本升级或 T17 打包验收。


## T14：Host Dispatcher、规则游标与统一准入（2026-10-20）

在 T13 的单 Host lease、automation 域恢复和 RunExecutor 之后启动 Dispatcher。只由 Host 定时：最早 `nextRunAt` timer + 默认 60000ms 周期检查，存储成功写入触发失效通知，执行完成再唤醒队列。卸载先停 Dispatcher 的 timer/订阅及扫描，再关闭执行器、存储并释放 lease。验收、命令和证据见 [T14 报告](acceptance/P2-T14.md)。

| 公开入口 | 用法 / 证据边界 |
| --- | --- |
| `@deepseek-ai/dsh-schedule` 根入口 `resolveRecurringOccurrence` | 对已到期的 every/daily/weekly/cron，以持久 `nextRunAt` 作为 `scheduledAt` 构造公开 record；读取 `occurrenceAt` / `nextScheduledAt`，不枚举历史积压。一次性 at 消费持久绝对时间后耗尽。参考锁定源码 `packages/schedule/schedule/src/index.ts:25-61`、`src/domain.ts:129-135,791-819,909-917,945-955,1104-1141`。虚拟时钟覆盖五类、DST 缺失/重复、cron DOM/DOW OR、跨年及正反跳变 |
| Cordis `ctx.effect` / `ctx.provide` | 新增内部 `dshBotDispatcher`；所有 timer/本地订阅由 effect 清理，沿用所有权及 stores.beforeClose 的显式关闭链。没有新增 Loader export、依赖或原生 schedule 服务写入 |
| Typert `@Remote` / strict contribution | 独立 automation 增至 **9 个端点**，新增 `dshBot.routine/runNow(id, operationId)`，UUID operationId 去重；返回持久受理 Run，不保证已经开始或成功。无 dispatcher 时拒绝。原有 P1 19 端点不变；Client Gateway codec/幂等往返测试及真实 Host 服务调用验证 |
| 既有公开 SessionController / WorkspaceRegistry / session events | Dispatcher 只调用同一 RunExecutor；每次新建 Bots 工作区会话、prompt、完成屏障、flush 均沿用 T13。T14 profile 驱动实等 every60、暂停后 run_now、正常关闭/冷启动补跑及 SIGSTOP/SIGCONT 恢复；不是桌面 UI 或实际 macOS 休眠验收 |

补跑每个 Routine 最多最近一次；默认 24h（含边界），更旧记 `skipped/catch_up_expired`。暂停恢复由 RoutineService 重建未来游标，过期 at 不平移；run_now 不改锚点/游标。`misfirePolicy=skip` 将跨过多个 occurrence 或迟到至少一个 sweep 周期视作漏跑，容忍一个周期内的普通 timer 延迟。时间规则仍由公开 schedule 函数决定。

全局默认并发 2、每 Bot 每日 20、队列 64，沿用既有 Config。所有 trigger 都走同一 `RunService.reserve`；失败不返额度，quotaTimeZone 首次默认系统时区并持久固定，日桶回退仍拒绝。自动消费将额度耗尽的未收费 Run 记 `skipped/quota`，不阻塞其它 Bot；时钟/所有权/存储失败记 Host 日志，保留权威记录并等待兜底扫描，不自动重放 recovery_needed。

同 Routine 活动时到期立即记 `skipped/overlap`。全局满载时保留持久有界队列；同 Routine 的旧 scheduled queued 项记 `superseded`，只留下最新一次；scheduled 满队列记 `queue_full`，manual/delegate 满队列报 busy。先落旧项终态再写替代项，故障时宁可暂缺工作，不保留两个可执行替代项。内部 pending 视图不使用历史分页上限，以免超过 200 条历史后遗漏活动 slot。无外部依赖或版本变化。

## T13：RunExecutor、Host 所有权与完成屏障（2026-10-20）

产品 Host 现在在取得 `$DSH_HOME/dsh-bot/automation/lock` 所有权后启动 P1 注册表及独立 automation 域，提供内部 `dshBotExecutor` / `dshBotAutomationStores` 服务。没有 Dispatcher、自动排队消费、委派工具或回报投递；这些仍属 T14/T15。完整命令、证据、失败修正及验收见 [T13 报告](acceptance/P2-T13.md)。

| 公开入口 | 本轮用法 / 已验证边界 |
| --- | --- |
| `sessionController.create/inspect/rename/prompt`；`sessionController` 根类型 | 先 reservation，再 `ensureBotsWorkspace()`；按 P1 `status()` 返回的健康 preset 创建普通会话，保存 **实际返回** sessionId，核对 cwd/preset/WorkspaceRegistry 成员后改标题。create 的 sessionId 不是强幂等保证，未知恢复不再次 create/prompt。源码 `packages/api/session-controller/src/index.ts:243-267,301,431,462`；`src/agent.ts:458-505` |
| `Agent.session.snapshotEvents/status/inbox/cancel/whenIdle`、`sessions.flush` | 用 user/message.source.rpcId 关联 requestId，向前寻找 turn/start（step/start 可以更早），至少进入一步、关联 turn/end completed、无未闭合 turn、无待决审批、Agent idle、Inbox 两队列空、无自有后台工作，flush=true 后复查再提交 succeeded。error/max-tokens/blocked 不成功；未知 interrupted/forked 保留 recovery。源码 `core/session/src/types.ts:202-233,283-310`，`core/agent/src/runtime-types.ts:165-197` |
| `jobs.list/kill/attachController`、`subagents.listDescendants/drainDescendants` | 根会话及可识别后代分别按 **精确 owner** 过滤 jobs（list 还包含 unowned）；子目录条目保留不等于运行。未知诊断和 external 不足以证实停止，保守阻断成功。取消先 cancel + kill + drain，再确认 idle/Inbox/jobs/后代和 flush；超出停止宽限保留 slot、recovery_needed。源码 `jobs/jobs/src/index.ts:101-125,155-190`；`subagent/subagent/src/index.ts:364-379,405-426`、`src/list-children.ts:95-119` |
| `approval/asked` / `approval/decided` Session 审计事件 | 按公开事件 id 配对，运行中置 waiting_approval；不读取审批内部状态。源码 `interaction/user-approval/src/types.ts:31-59`。本轮为合成事件单测，未实测交互审批 UI |
| Cordis `ctx.provide`、`ctx.effect` | 自有服务用 provide 注册；set 不能替代首次 provide。effect 兄弟清理可能并发，显式 join executor→stores/registry→lease；store beforeClose 等待 executor，不依赖嵌套函数调用自动收集 effect。源码 `vendor/cordis/src/reflect.ts:254-305`、`src/fiber.ts:405-456,676`。真实 Host 激活和关闭、活动执行器卸载测试通过 |
| Node `open('wx')` / `rename` / `process.kill(pid,0)`，OS `/bin/ps -p PID -o lstart=` | 锁记录 hostname/PID/启动时间/token；仅同机 PID 不存在或可验证启动时间不符可接管。使用不可变前代 + token 指定的唯一后继文件，避免多竞争者 unlink 新 owner 的竞态；正常 release 原子写 released 收据。进程竞争/SIGKILL 死 PID 接管实测；启动时间不符分支为注入单测 |
| `dshBot.automation/status` Typert endpoint | 独立契约由 7 增至 8 个端点，公开 starting/ready/read_only/failed/stopping、原因及脱敏 owner 字段（不含 token）；严格 encode/decode，真实 Client Gateway 测试及只读 Host 验证。现有 P1 19 端点不变 |

新增 dev-only 类型包 `@deepseek-ai/dsh-jobs`、`@deepseek-ai/dsh-subagent` 均精确 `0.2.1-rc.2`，没有新增 runtime imports/peer。按 T12 返工移除 package exports 的 `./automation`、`./automation-remote`；测试从相对路径引用内部构建模块。Typert 的 `package: dsh-bot/automation` 是契约标识，不是 Loader 模块入口，Host 根入口直接注册，保留它不需要 npm 子路径导出。

默认超时仍为 900000ms（15min）；新增 `automation.executorPollMs=250`、`automation.stopGraceMs=5000`，都有 Schemastery/Zod 范围校验。真实超时测试显式设 3000ms，不宣称等待了 15 分钟。未确认停止不释放并发 slot；卸载时若外部操作仍不明，不释放同进程的 Host lease，直到进程结束，避免关闭插件再启用导致重放。

环境限制：本次沙箱禁止 `/bin/ps`。此时仅记录标为 `unverified:` 的本进程近似开始时间，不用它与 OS 时间比较来判定 PID 复用；活 PID/无法查询均只读，死 PID 仍可接管。真实 OS 启动时间核验未通过环境验收，不能把注入测试当成系统实测。锁只支持同机、同一 DSH_HOME 的单 Host；不同 DSH_HOME 共享自定义后端、网络文件系统或旧版不遵守锁的 Host 不在保证范围。前代锁收据保留，不在线压缩。

只读 follower 仅开放诊断状态，P1 业务方法拒绝、automation CRUD 服务不启动，以免缓存领域句柄或启动修复写共享 JSON；不是可实时浏览全部业务历史的副本。没有本轮桌面/浏览器视觉验证，Bots 分组结论来自真实原生 WorkspaceRegistry 成员记录。


## T12：Automation v1 存储与 Remote 契约（2026-10-20）

新增独立 `dsh_bot_automation` version 1：`routines/runs/control`。P1 `dsh_bot` 的声明、四表、Host 启动及 19 个 Remote 端点保持原样。本轮结果见 [T12 验收](acceptance/P2-T12.md)；未安装插件或运行调度/模型会话。

| 公开 API / 入口 | T12 用法与实际证据 |
| --- | --- |
| `defineDomain/domainTable/storageDomain.open`、`Domain.table/close`、`KvTable.get/entries/put/delete` | 沿用既有公开 storage-domain 根入口；严格 schema 开域，写前再次校验；单 owner 服务队列串行。真实 Cordis + JSON 后端测试并发去重、跨表失败修复、独立 Node 进程重开；源码 `packages/storage/storage-domain/src/spec.ts:34-71`、`src/domain.ts:307-344` |
| schedule 根入口的五个 `create*ScheduleRecord` | 新增正式 dev `0.2.1-rc.2` + peer `>=0.2.1-rc.2 <0.3.0`；Host-only `rules.ts` 负责接受/编辑规则的校验和规范化，不在 Client 导入 schedule。源码 `packages/schedule/schedule/src/index.ts:25-61`、`src/domain.ts:1294-1507`；本轮测试五类正常输入及 every59/非法 cron/时区/时间/重复 weekday；dispatcher、DST 到期扫描仍属 T14 |
| `createTypertRemoteInfo`（公开 `/remote-info`）、`TypertRemoteService/Remote`、`ctx.typert.register`、Client `$mount` | 单独 `dsh-bot/automation-remote` contribution，7 个端点：routine list/get/create/update/delete，run list/get；Host 由 `registerAutomationRemote(ctx, stores)` 在 effect 中挂载。每个参数及结果均显式 encode/decode；真实 Gateway 结果解码失败返回 `ok:false, gateway/internal`，不保证抛异常。测试实际 Cordis services/Client Gateway，HTTP carrier 使用进程内适配器；未声称真实 Web profile HTTP e2e |
| `@deepseek-ai/dsh-llm` 的 `MessageSourceMap`、`createUserMessage` | 新增 type-only 自有来源 `dsh-bot-delegate`（notice），持久 report 的 message 限定为单 text block 的完整 user 消息；必须与 Run/session/messageId 一致。测试使用公开工厂生成消息并写入终态、重开读回；未调用 followup。源码 `packages/llm/llm/src/message.ts:109,138-163,241-253` |
| `ctx.effect` | 开域、Remote 注册/服务生命周期归所属 Host；拒绝关闭后的新写、等待已排队写入、共享一次关闭 Promise。测试 owner 门禁、duplicate open、重复 close、插件卸载与 Client unmount |

权威记录是 Run：`enqueue` 只持久排队，不收费；`reserve` 在同一 Run 行写入 quota receipt + ownerId + slotHeld，再重建 control。control/cursor 任一步失败均不删除已提交 Run；相同操作重试复用 id/sessionId/requestId。重开时所有未确认终止的已收费运行转为 `recovery_needed`、继续占位，不自动重放；未收费 queued 保留并在 reserve 时重验身份/暂停/删除状态。历史全部保留，当前没有清理或压缩接口。

`quotaTimeZone` 首次默认系统时区，之后读取持久值（control 丢失时从收费 Run 恢复）；显式更改拒绝，日期倒退拒绝新的 reservation。配额按 botId 计数，同 ID 重建不返还当天额度；Bot 身份另以 botCreatedAt 防串用。Config 默认并发 2、每日 20、队列 64、超时 15min、补跑窗口 24h、兜底 60s、委派深度固定 1；本轮只实现存储相关准入，计时/补跑/实际递归限制由后续执行器和工具负责。

决策：T12 以 `dsh-bot/automation` 导出工厂，不提前改生产 patch 激活；调用方必须先取得单 Host 锁，再提供同步 `assertOwner()`，每次持久写前重验。该回调不是锁实现，也不把单元测试的空回调当作互斥验证。锁接管政策采用已批准设计 §10（同机可证实 stale 时自动接管），在后续 Host coordinator 落地，不沿用 T11 的人工清理建议。


## T11：P2 公开 API 探针（2026-10-20）

本轮只增加独立 `spikes/p2`，不改产品代码或主 workspace 依赖。锁定参考 `dsh-v0.2.1-rc.2` / `687f282e8625c6b8d11ff58211a90524be2e4317`；真实 CLI `0.2.1-rc.2`。完整七项 PASS/FAIL、命令、失败历史和决策见 [T11 报告](../spikes/p2/README.md)。最终证据 `.dsh-dev/p2/t11/1792504206833-48874`：tgz 安装后真实 Web Host 激活，两次进程正常退出；4 次 loopback mock 请求、真实模型请求 0。没有桌面/浏览器可视验收。

| 公开入口 / 契约 | 本轮实际证据与后续使用边界 |
| --- | --- |
| `@deepseek-ai/dsh-schedule` 根入口 `createAt/Every/Daily/Weekly/CronScheduleRecord`、`resolveRecurringOccurrence` 及各规则 resolver 导出 | **PASS**：已安装 tgz 的 Host 调用五类创建与 recurring 分派；every59/六字段 cron/DST gap 拒绝，daily 跳过缺失日、overlap 取较早值。根含共享服务定义：dev 精确 `0.2.1-rc.2` + peer `>=0.2.1-rc.2 <0.3.0`，保留外部 import，不深导入或内联；`packages/schedule/schedule/src/index.ts:25-61` |
| P1 `ctx.dshBots.status()` + `ensureBotsWorkspace()`；`sessionController.create/rename/inspect` | **PASS**：status 是无参异步列表，按 Bot id 查实际 presetId；create 传 workspaceId 后 cwd 等于 Bots 根、原生 WorkspaceRegistry 的 Bots.sessionIds 包含会话，标题跨进程持久保留。源码 `api/session-controller/src/index.ts:243,253,301,431`。主 UI 是否实际展开分组本轮未测 |
| `sessionController.prompt`、Session snapshot、`agent.whenIdle/status`、`sessions.flush` | **PASS**：requestId → committed user/message.source.rpcId → 对应 turn/end completed，真实 step 与 idle/flush；相同 requestId 重入不增加 turn。step/start 可能在 user/message **之前**，应从所属 turn/start 开始核查；accepted 和单独 whenIdle 都不是请求完成证明。契约 `core/session/src/types.ts:283-310`、Controller `src/index.ts:462-485` |
| `@deepseek-ai/dsh-jobs` 的 `start/list/get/wait/attachController` | **PASS**：真实 jobs-local 中自有 running→completed，其他 owner 看不到；`list(sessionId)` 还含 unowned，必须精确过滤 owner。测试使用受控 producer，并先 wait 后 settle，未验证原生工具的迟到通知链。`jobs/jobs/src/index.ts:101-129,165-190`；type-only 包留 dev，controller disposer 纳入 effect |
| `@deepseek-ai/dsh-subagent` 的 `startActivation/listChildren/listDescendants/waitForChildren` | **PASS**：真实 spawn/caller 子会话在父目录可查询，另一父为空；后代 activity running→inactive、result completed，父 idle/Inbox 空。listChildren 是持久目录，条目留下不等于仍运行；使用 listDescendants activity/诊断，未知状态保守阻断成功。`subagent/subagent/src/index.ts:261-293,405-426`。parked Inbox、外部/多层后代尚未实测 |
| `@deepseek-ai/dsh-llm` 根 `createUserMessage`、公开 `MessageSourceMap` 扩展、`agent.followup`、`resolveAgent` | **PASS**：自定义 `kind:'t11-report', form:'notice', summary, sourceSessionId` 能落日志；在线与重启后 absent Agent 经 resolveAgent 恢复，各回报一次且各完成一轮。`llm/llm/src/message.ts:95-115,241-253`、`core/agent/src/runtime-types.ts:214-222`。工厂生成 messageId；**未证明重复 followup 自动去重、pending Inbox 自动续跑或跨崩溃 exactly-once** |
| Node `fs.open('wx')` 本机锁 + Host `ctx.effect` timer | **PASS**：两独立进程竞争恰一 owner，正常释放可接管，SIGKILL 残留锁拒绝接管；实际 Host effect 取得/释放。timer 双代卸载后无 tick、迟到异步提交被 active 门禁挡住。锁记录 pid/启动时间/token；存在即只读不调度，崩溃后的自动 stale 接管不提供。生产必须先获锁再打开可写 automation 域/调度 |

**决策：**继续批准的方案 A；完成屏障按 request/turn + idle + 精确 owner jobs + descendants activity + Inbox + flush 实施，未知恢复状态走 recovery_needed；回报由持久 report 和串行协调负责去重；锁采用保守人工清理 stale 策略。七项核心公开 API 范围无剩余 BLOCKER；完整自动化、busy/归档回报、故障矩阵和桌面视觉留给后续任务，不能沿用本轮四条 mock 文本回复视为产品 e2e。

## T10：0.1.6 集成收口与当前接口索引

本轮不新增生产 API、不改版本或依赖，也不重新打包；使用既有 `dist/dsh-bot-0.1.6.tgz`。参考仓库 HEAD/tag 仍为 `687f282e8625c6b8d11ff58211a90524be2e4317`，CLI 实测 `0.2.1-rc.2`。完整执行结果、包哈希及证据层级见 [T10 报告](acceptance/P1-T10.md)；当前行为汇总见 [架构](architecture.md)，桌面步骤见 [P1 清单](acceptance/P1.md)。下面的历史章节保留各轮结论，发生冲突时以较新的 T08g/T08i/T08j 和本节为准。

| 当前公开契约 | 0.1.6 实现与边界 |
| --- | --- |
| Host / Agent | Host `dshBots` 管注册表、持久化及 Remote；`dsh-bot/bot-context` 在 preset 代际内持有 Bot 快照，为每个 Agent 安装工具/提示/活动监听。所有资源由所属 effect 清理；稳定 preset 默认 `bot-<id>`，Client 使用 `status.presetId`，不拼接前缀 |
| 模板与存储 | 组合时读取宿主公开 `agentPresets.readDocument`，不使用计划中的 vendored 生产模板。领域名为 **`dsh_bot`**，version 1，四表 `bots/memories/registry_state/activities`；默认 JSON backend 位于 `$DSH_HOME/storages`，`dataDir` 只控制技能目录 |
| Remote | `src/shared/remote-contract.ts` 单一手写 spec 共 **19** 个端点：`dshBot` 的 watch/list/catalogInfo/status/get/ensureHome/ensureBotsWorkspace/create/update/duplicate/delete，memory 的 list/search/save/update/delete/count，以及 activity 的 list/markRead。Host 手动注册 `host-contract`，Client await `$mount`；不使用已移除的 `./typert` 自动发现出口 |
| 严格性与作用域 | 点号 namespace 分别通过 `ctx.get('remote.dshBot.memory')` / `ctx.get('remote.dshBot.activity')` 获取。`mode:'strict'` 和 schema factory 本身不保证 rc.2 对所有结果自动 encode/decode；activity/home/workspace 有显式 result codec，watch 两端另做帧 parse。不能泛称全部响应都由 Gateway 自动校验 |
| 工作区 | 默认以 `ensureBotsWorkspace()` 返回的 workspaceId 创建原生会话；真实 cwd 为共享 Bots 根，必须满足 `cwd===workspace.path`。`ensureHome()` 的 Bot 子目录用于文件组织/提示，不是会话 cwd 或 Bot 间安全隔离。defaultCwd 通过公开 `workspaces.create({path})` 取得其工作区 |
| 刷新 | 一个 Client 调度器共享 watch、timer 和浏览器监听；前台有主动订阅时默认从 5 秒逐步退避至 30 秒，失焦/隐藏停止周期读取与流；写后读回、聚焦、可见性恢复与 reset 刷新。watch 只发进程内 revision 提示，Bot CRUD/activity/已读提交会通知；**记忆写入未单独 invalidate watch**，本 Client 写后直接读回，其他 Client/模型记忆写依靠轮询或重新聚焦 |
| UI | 公开 main/导航、会话 utilities、原生会话行、footer 入口与 `sidebarRightTabs`/`sidebar.right.pane.tab`；主页面和右侧 tab 都导航到宿主会话。导航、默认头像和入口角标共用 `WhaleGlyph`，不导入宿主内部组件。空白会话不挂头部 utilities，原生行鲸鱼也受 blank/archived/状态与其它 slot 条件限制 |
| 记忆与恢复 | 每 Bot 工具闭包绑定身份；新建/冷恢复 Agent 读取记忆快照，存活 Agent 保持不变。`persona.complete=true` 遵循宿主抑制其它 section 的语义。删除 Bot 保留会话日志但会使缺失 preset 的冷恢复失败，不能沿用早期计划“旧会话仍可查看”作无条件恢复承诺 |

安装验证分层：`scripts/dev-profile.sh` 只证明目录安装和 dump 层，不启动 Host；独立 Registry/Composer profile 的 loaded、真实 Remote、preset 健康及进程退出才是运行证据。T10 的 `registry-profile.mjs --package` 对既有 tgz 安装进行逐文件校验，Host 解析已安装的包；Node 测试驱动在校验 Remote/shared 字节相同后复用 workspace 契约，以保持它自身的公开 peer 解析。直接从 profile 导入供宿主解析的 peer 包并不是独立 Node 消费者的受支持安装方式。首轮驱动导入失败与修正后的实际 Host 结果均保留于 T10 报告。

## T08j：导航共享鲸鱼图标（0.1.6）

本轮没有新增 Host、Remote、slot 或依赖 API。`sidebar.panellist` 仍使用原 `dsh-bot` 注册、order 20 和所属 `ctx.effect`；只替换渲染组件。锁定参考源码 `deepseek-harness@dsh-v0.2.1-rc.2` / `687f282e8625c6b8d11ff58211a90524be2e4317` 的 `packages/client/ui-sidebar/src/client/SidebarRoot.tsx:71` 给宽/折叠导航分别传 16/18px；相邻插件、自动化任务入口的 order 为 0/10。

`components/WhaleGlyph.tsx` 从本包既有 `icon.svg` 提取唯一 Client `WHALE_PATH`，导航、默认 `BotAvatar` 和会话入口角标共用；不再依赖 `FishLogo` 渲染这三处。该路径原生范围 23.16×17.04（参考 `packages/client/ui-primitives/src/FishLogo.tsx:4`），在 `viewBox="-0.42 -3.48 24 24"` 中居中，保留长宽比。SVG/path 均 `fill="currentColor"`，没有底色矩形或固定颜色；头像沿用其既有主题 token 调色。此节更新 T08b 对头像使用平台 `FishLogo` 的历史记录，不改变静态插件 tile。

组件及 slot 单测验证 16/18px、currentColor、无 hex/rgb/hsl 颜色、无底色和路径与 package icon 一致。真实亮暗主题及截图结果另见 [T08j 验收](acceptance/P1-T08j.md)，不以单测代替视觉验证。

## T08i：共享 Bots 工作区

本节替代 T08h 主入口使用私有 home 作为 cwd 的方案。以下为实现前对只读 `deepseek-harness@dsh-v0.2.1-rc.2` / `687f282e8625c6b8d11ff58211a90524be2e4317` 的公开面核实；实际运行结果另记 [T08i 验收](acceptance/P1-T08i.md)。源码路径相对该参考仓库。

| 公开接口 / 行为 | 源码出处 | 本轮用法与边界 |
| --- | --- | --- |
| Host `ctx.workspaceRegistry`，`resolveByPath(path)`、`create(path,title?)` | `packages/workspace/workspace/package.json:16-25` 根出口；`src/index.ts:2-5,170,222-244,495-523`；README 公开服务 API | 插件可依赖的公开服务；仅从 `@deepseek-ai/dsh-workspace` 根入口做类型引用。root 先经公开 `resolveDshHome()` 及受管目录检查创建，再按 canonical path 复用，否则 `create(path,'Bots')`。create 自带宿主串行幂等；本插件仍使用 registry 现有队列 |
| create 的 title 仅用于新纪录；同 canonical path 返回既有实体 | `workspace/workspace/src/index.ts:223-230,510-523` | 不调用 setTitle；用户手动改名及已有同路径工作区名均保留。删除后生成的是新记录，重新使用默认标题 Bots |
| 删除只移除登记及其成员列表，保留目录和所有 session logs | `workspace/workspace/src/index.ts:302-311,585-617` | 不归档、不删日志、不删目录；`archivedSessionIds` 是全局集合，delete 复制原 state，保留全局归档与固定状态。重建后不重新 attach 历史：尊重删除后的未分组/归档状态，不搬动其他工作区会话；T08h 私有 cwd 历史本来也不满足 Bots 根的精确相等规则 |
| 首次迁移按历史 cwd 建组，仅 `initialized=false` 运行 | `workspace/workspace/src/index.ts:198-219,650-690`；delete 保持 `initialized:true` 于 `:592` | 正常删除后重启不会重做迁移。只有人为清空 workspace 域才可能触发原生迁移；本插件不清空或修改该域 |
| 成员 attach 必须真实 cwd 精确等于 workspace.path；workspaceId 创建强制 cwd 为该根 | `workspace/workspace/src/entity.ts:102-149`；`api/session-controller/src/commands.ts:111-150` | 新 Bot 会话传 `{workspaceId,agentPreset}`，不再传 cwd。私有 home 仅用于提示与文件组织，不是隔离边界 |
| Client `ctx.workspaces.create({path}) → Promise<WorkspaceView>` | `api/workspace-controller/src/client/index.ts:16-23,33-36`、`service.ts:55,130-133`、`model.ts:98-99`；Host `commands.ts:44-60` | 有 defaultCwd 时经此公开 API 幂等创建/复用该目录工作区；不写用户权限设置 |
| 原生 fs 越界和提权审批 | `fs/tool-fs/src/write.ts:129-143`、`sandbox.ts:87-107`；`sandbox/sandbox/src/escalation.ts:172-218`；`interaction/user-approval/src/types.ts:91-126`；`core/session/src/types.ts:358-389` | 模型调用 write 经 resolvePolicy/fs.writeText；越界返回 FS_SANDBOX_DENIED，sandbox_permissions + justification 经 approveEscalation/ctx.approval.request。隔离测试以公开 session/event 与 approval/request 观察 tool/call/result 和 pending 请求，并由测试 responder 拒绝；实际结果以本轮验收为准 |
| 原生空白会话行不挂 leading slot | `client/ui-workspace/src/client/rows/Rows.tsx:633-635` | 空白新会话检查 Bots 归属与原生输入框可用；鲸鱼头像在同组已完成 mock 会话行回归。保持 T08e 活动身份，不绕过原生 blank/archived 条件 |

`dshBot/ensureBotsWorkspace()` 新增零参数严格 Remote，返回 `{workspaceId,path}`；`ensureHome(botId)` 仍返回 Bot 子目录。工作区 id 置于既有 `dsh_bot.registry_state` 的独立 `bots-workspace` 行，扩展 schema 兼容旧的 examples 状态行，写前 parse。每次以真实 path 查询为准并修正存储 id，不把失效 id 当作有效缓存。启动时尝试恢复；暂时失败只记录诊断，保留 Bot 管理与后续重试。跨工作区存储与 Bot 存储不存在原子事务：id 写入失败保留已经创建的工作区，下次按 path 复用并补写。

Cordis `inject` 的对象形式是服务名到 intercept config 的映射（`vendor/cordis/src/registry.ts:12-19`），rc.2 不接受 `{required,optional}` 嵌套结构。本插件保留原必需注入数组，在已有 `loader.await()` 后通过公开 `ctx.get('workspaceRegistry')` 查询；缺少该服务时 ensure 返回 `bot/unavailable`，不阻塞其他 Bot 管理。初轮误用嵌套结构导致等待名为 required/optional 的服务，已在正式实现修正，并用真实 Cordis Host 装卸及 native WorkspaceRegistry 测试通过。

私有 home 提示属于 `agent/created` 中的 Agent effect，与 memory 开关无关；路径只来自 ensureHome。T08i r1 将该段精简为三句英文：私有目录绝对路径及文件放置要求、当前 cwd 与共享 Bots 根、Bot 互不隔离及根外写入遵循原生权限/审批；失败降级为不含路径的一句英文，不阻塞会话。defaultCwd 会话提示其实际 cwd，避免错误称其当前目录仍为 Bots 根。删除 Bot 只处理原有归属检查后的 home/marker，以及空的 Bot 父目录，从不移除 Bots 根或工作区登记。

保留原生 `persona.complete=true` 语义：此设置抑制其他 system-prompt sections，包括 home 与 memory；默认 `complete=false` 时两者按通常条件生效。本插件不覆盖用户完整人设设置。源码：`packages/preset/persona/src/index.ts:42-43`、`packages/core/system-prompt/src/index.ts:653-685`。

## T08h：每 Bot 私有 home 与免工作区聊天

本节覆盖 T08/T08b/T08d 中“新会话必须选择工作区”的历史行为；工作区流程保留为次要操作。源码只读复核基线为 `deepseek-harness@dsh-v0.2.1-rc.2` / `687f282e8625c6b8d11ff58211a90524be2e4317`，下表路径相对该仓库。运行结果与截图边界见 [T08h 验收](acceptance/P1-T08h.md)。

| 公开 API / 行为 | 源码出处 | 本轮用法 |
| --- | --- | --- |
| `resolveDshHome()` 根出口；显式配置 → DSH_HOME → 平台默认目录 | `packages/util/home-paths/package.json:16-22`；`src/index.ts:101-109,124-136` | Host 使用公开无状态 helper，不再自行拼接用户 home。新增精确普通 dependency `@deepseek-ai/dsh-home-paths@0.2.1-rc.2`，无需共享 service 实例，不加 peer |
| Host `session.create` 接受 workspaceId 或 cwd，不能同时传；都不传才回退 defaultCwd | `packages/api/session-controller/src/commands.ts:111-150` | 主入口只传 cwd + Host status 返回的稳定 presetId；只有指定 workspaceId 才执行 attachSession |
| Client `ctx.sessions.create({cwd,agentPreset}) → Promise<SessionId>` | `packages/api/session-controller/src/client/contract/sessions.ts:81-93`；`sessions/manager.ts:508-535` | 成功返回后才 `ctx.uiWorkspace.openSession(id)`；不自行创建 workspace，不传权限选项 |
| `openSession`、`openWorkspace`、`pickDirectory` | `packages/client/ui-workspace/src/client/navigation.ts:38-64,117,276-305,390-394` | 主入口直接导航；更多菜单保留工作区选择与原 openWorkspace 流程；编辑器用公开目录选择器，取消返回 null、错误内联显示 |
| 未归属 workspace 的会话合入一个 Ungrouped 桶 | `packages/client/ui-workspace/src/client/tree.ts:18-31,328-372`；`src/client/rows/Rows.tsx:245` | 不为每个 home 注册 workspace。复核公开 UiWorkspace/slots 后未发现逐 Bot 隐藏原生会话的过滤扩展，保持“未分组”，不覆盖原生树或通过 DOM 隐藏 |
| displayTitle 的 cwd basename 回退 | `packages/api/session-controller/src/client/sessions/service.ts:116-125` | 原生空白会话可能显示 home；Bot 自己的列表沿用 T08g：live title → activity title → 首条用户摘要 → 本地化新会话，绝不使用 displayTitle |
| 默认权限预设 workspace-write + ask，用户默认选择固定到新会话 | `packages/interaction/permission-presets/README.zh.md:34-50,62-64` | 原样继承用户 DSH 设置，包括 danger-full-access；本插件不覆写权限、审批或 sandbox policy |
| fs-sandbox 读取不受 cwd 限制；workspace-write 写入限会话 cwd 和平台临时目录 | `packages/fs/fs-sandbox/src/index.ts:1-24,122-143`；`packages/sandbox/sandbox-policy/src/index.ts:155-170` | 这里的 home 是默认工作目录，不是读隔离区。文件读仍受操作系统/部署权限影响；本插件不增加模型路径闸门 |
| 越界写入 `FS_SANDBOX_DENIED`，sandbox_permissions + justification 经原生 ctx.approval 处理 | `packages/fs/tool-fs/src/sandbox.ts:74-107`；`packages/shell/bash-sandbox/README.zh.md:25-60,125` | 文件与 bash 提权重试沿用 DSH。源码确认，不把本轮 mock 文本对话当作真实审批弹窗或沙箱越界实测 |

**原生首次迁移边界：** `packages/workspace/workspace/src/index.ts:198-215,650-690` 在 workspace 域尚未 initialized 时扫描已有 session headers，按 cwd 为历史日志建立 workspace。正常已初始化 registry 下的 `create({cwd})` 不 attach，正常冷恢复继续未分组；若人为清空 workspace 域而保留历史日志，原生迁移可能重建目录组。集成与截图 profile 同时隔离 JSON storage 与 session-persistence-jsonl root，避免旧轮次日志污染；不修改或绕开宿主迁移。

本轮真实隔离 profile 的空白会话 title projection 为 null；禁用 `session-title-llm` 后，原生 `session-title` 仍会从首条用户文本生成五词持久标题。正式活动应跟随该公开投影，不能断言发送首条消息后 title 仍为空。真实运行 176 checks 与完整产品 505 tests 通过，截图由编排方执行，详见验收。

Host `ensureHome(botId) → {path}` 是新增严格 Remote；总返回固定 `<resolved DSH home>/dsh-bot/bots/<botId>/home`，独立于可配置的技能 `dataDir` 和用户 `defaultCwd`。已有 defaultCwd 可选字段复用，保存时校验绝对路径且目录已存在；恢复默认通过现有 `defaultCwd:null` wire 语义。home 按需创建，POSIX mode 0700，botId schema 之外再检查路径包含关系与 realpath；拒绝受管路径组件 symlink，已有无归属标记的目录不自动接管。私有目录同级归属标记记录路径与文件身份；这是本插件防误删策略，不替代 DSH 沙箱或抵御同 OS 用户恶意并发替换目录的内核安全边界。

删除选项新增 `deleteHome`，默认 false；只在显式勾选时验证归属后清理精确 home，绝不将 defaultCwd 当删除目标，也保留 skills。Bot/记忆持久存储与文件系统没有跨资源原子事务；目录清理失败不会声称回滚成功，详见验收中的失败边界。目录保留时同 id 的 Bot 可以再次使用原 home。Client 所有主入口不读取工作区选择条件，重新读取 Bot/status 后按 defaultCwd 或 ensureHome 的路径创建；失败留在当前界面，卸载/取消后的迟到结果不得触发导航。

## T08g：公开变更流与轮询兜底

刷新状态统一由同一 Client Context 的共享调度器管理（Bot catalog、activity 及打开的 memory catalog 共用 timer/浏览器监听）。默认 `pollIntervalMs=5000`、新增 `maxPollIntervalMs=30000`，无变化逐次加基础间隔至上限；为兼容原配置，最大间隔不低于基础间隔。只在 visible + focused 且存在主动订阅时周期读取/开流，focus/visibility 恢复立即读取；pointer/keyboard 交互重置基础间隔。本插件成功 CRUD、markRead、新会话立即读回，显式修改后的读回即使窗口已失焦也完成；普通周期停止。相同结构保持快照引用，不 publish；后台不进入 loading；相同错误不重复通知，恢复清错误。最后订阅/插件卸载释放资源，epoch 拒绝迟到响应。

### 真实标题来源与根因

`pod_0814` 的根因是原 `botSessionRows` 使用 `activity.title ?? session.displayTitle`。rc.2 `packages/api/session-controller/src/client/sessions/service.ts:29-32,116-126,630,639` 明确定义 `displayTitle = durable title → cwd basename → session id`；公开 `SessionSummary.title` 才是未含工作区回退的持久标题。因此改为 **Client live `title` → Host activity title → firstUserPreview → 本地化“新会话 / New conversation”**。Client live title 随公开 session list 投影更新，优先于只在消息时更新的 activity title；全部候选复用同一纯摘要/凭据筛查函数，不能让新来源绕过原有脱敏。Host title 来源仍为 `sessionProjections.snapshot(session).values.title`，定义 `packages/session/session-title/src/index.ts:267-281` 只投影 `session/title` 事件。

首条用户摘要用公开 `sessionProjections.register/stateOf` 增加 Host-only `dshBotFirstUserPreview`（stateVersion 1，`string|null`）。`packages/session/session-projection/src/index.ts:240-289` 对同 key/version 引用计数，`:313-352` 提供公开 state/snapshot，`:599-628` 在需要时惰性 materialize。注册与注销归 Agent effect，启动只注册；投影只收首个 human `user/message` append，保存已脱敏的至多 120 码点摘要，空串记录纯图片首条，不允许后续用户输入替代。记录增量加可选 `firstUserPreview`，旧数据仍可读；旧会话下一条完成消息可从公开投影补齐，没有 projection 服务时省略，绝不猜测“第一条”。不使用已 deprecated 的 `Session.snapshotEvents()`。真实 Session + ProjectionRegistry 测试覆盖恢复、共享租约、卸载、秘密 checkpoint 与空首条；真实隔离 Host mock 另验证三条首摘要，完整冷启动磁盘恢复未在本轮重复运行。

历史行无预览就不输出该行；工作区名只在能从公开 mainView retention 确认当前路径、且目标是另一个已知工作区时显示次要 meta。正常 Bot 资料没有“就绪”行。主页面和右侧栏都锁定初次成功选择，后续活动重排不自行切换；会话行和 Bot 行使用稳定 id key。组件和截图脚本的证据边界、逐项结果见 [T08g 验收](acceptance/P1-T08g.md)。

**结论：rc.2 有干净可用的公开 Remote stream，因此本轮采用 `dshBot/watch`，不修改宿主事件名单。** `dsh-bot/changed` 仍然不能直接通过 `$on` 转发；T02 的白名单结论不等于第三方插件不能提供自己的流。以下源码均为只读 `deepseek-harness@dsh-v0.2.1-rc.2`（`687f282e8625c6b8d11ff58211a90524be2e4317`）。

| 核实项 | 公开源码依据 | 正式实现与取舍 |
| --- | --- | --- |
| 第三方事件不能自行进入 `$on` 白名单 | `packages/api/remotes/src/remote-events.ts:20-55` | 保留 Host 本地 changed 事件；另提供插件自有 `watch`，不 monkey patch 宿主名单 |
| `@Remote({ mode:'stream' })` + final `AbortSignal` | `packages/api/account-controller/src/index.ts:96-119`；`packages/typert/protocol/src/types.ts:400-435` | 单一手写 spec 新增第 17 个端点：零业务参数、`mode:'stream'`、`cancellation:{parameter:'signal'}`；Host stream 由所属 registry 的 effect 清理 |
| 公开原始 stream handle 与取消 | `packages/typert/protocol/src/types.ts:137-178`；`packages/api/gateway/src/client/index.ts:476-496,508-544,550-627` | `ctx.get('remote.dshBot').watch(signal)`，每 Client 共享一个；blur/hidden/最后 polling lease 关闭。终止后由共享调度器下一周期或重新聚焦重开，没有第二套 retry timer |
| `$stream` 与 `RemoteSnapshotStream` 也公开，但前者需要 answering Client | `packages/api/gateway/src/client/index.ts:47-48`；`README.zh.md:64`；`src/client/snapshot-stream.ts:24-96` | 本业务只需 invalidation，采用兼容 passive Node probe 的 raw stream。opening 即刷新完整 catalog/activity，断线期间保留旧数据；轮询兜底覆盖断线及宿主自身 preset 健康等非本插件写入变化 |
| raw stream 不自动调用严格 result encode/decode | Host `packages/api/gateway/src/index.ts:444-471`；Client `src/client/index.ts:476-496`（对比 unary `:461-465`） | Host yield 前与 Client 收帧后均显式 `botChangeSchema.parse`，不能仅靠 spec 的 `mode:'strict'` 声称 wire 已校验 |
| Cordis 服务方法的 `ctx` 随调用者追踪 | `vendor/cordis/src/utils.ts:165-196`、`src/reflect.ts:233-234` | registry 构造期捕获自己的 owner Context，watch 注册在此 owner effect，不能把网关/root 调用方的生命周期当 Host 插件生命周期；真实 Cordis 卸载回归覆盖此差异 |

帧只携带 `{revision}`，是进程内的刷新提示，不是可恢复日志游标或数据快照。每次开流先发一帧，之后同一 watcher 最多保留一个待发通知，慢消费时合并 revision；Bot CRUD、成功的活动写入与已读变更提交后通知。活动 replay/no-op 经有界公开快照结构比较不发通知；Client 仍对真正读取结果比较后才发布。没有传输标题、预览、工作区或其它业务内容，也不以 stream 到达代替权威 list/status 的结果。取消、iterator 退出和 Host 卸载均移除 watcher 并唤醒 pending pull。

本轮自动测试已实际运行公开 Cordis + JSON storage/Registry 的开流、提交、合并、活动、已读、abort、Host 卸载；已发布 Connection + Gateway + 实际 RemoteStreamHandle 的 plugin scope、opening、严格拒绝额外帧字段、取消、Client 卸载、即开即断不自动自旋（仅 transport 为 double）。`tests/fixtures/client-activity-probe.mjs` 另增加真实隔离 Host 网络探针：通过现有鉴权 Connection 开流，创建/删除独立临时 Bot，接收两次提交通知并取消 pending pull；截图 seed 与 composer profile 均复用它。**网络探针的执行结果以本轮验收报告为准；这些测试均不等于真实浏览器 A/B 像素、DOM 身份或亮暗主题验收。**

## T08f：会话右栏 Bots tab

锁定 rc.2 公开 `sidebarRightTabs.register` + `sidebar.right.pane.tab`（key=`definition.id`，非 kind）+ `sidebarRight.openTab(kind)` 可干净扩展。正式实现 `kind:dsh-bot-bots` / `id:dsh-bot.right-bots`，复用 T08d `BotList` 紧凑模式及原 catalog/markRead/新会话动作；guide、header utilities 与空白 Hero options 为入口。只有右栏内明确点击导航才一次性跟随目标会话；其它导航及卸载取消。默认 keepMounted=false，各注册归 effect，不写宿主内部 store 或 localStorage。新增 Client dev 依赖精确 rc.2，Host peer 不变。

布局按 session 存浏览器 localStorage，非 Host 会话日志；卸载 Bot 插件保留记录，由宿主显示 unavailable。`tab.signal` 属于右栏包，Bot 自有 cleanup 不依赖其卸载时 abort。准确公开导出、源码行号、files/terminal/browser 示例、设计取舍与完整命令见 [T08f 调研及验收](spikes/P1-T08f-right-tab.md)。本轮 `check` 431 tests 与 `check:spikes` PASS；实际 Host/mock/Remote probe 完成，**真实右栏截图 0/2 FAIL**（Chromium 沙箱阻塞 + 备用浏览器 origin 审批拒绝），持久恢复及卸载占位仅源码结论。

## T08e：原生工作区会话行 Bot 头像

通过公开 `sidebar.session.row.leading` / `sidebar.session.row.hover`（均 root/list）追加贡献，id 分别为 `dsh-bot-avatar` / `dsh-bot-identity`，`order:0`，所有注册归 `ctx.effect`。owner 只有 `sessionId`；用已有 activity 的 `sessionId → botId` 再查现有 Bot catalog，不绑定或激活 Session、不猜 preset 前缀。两个 catalog 首次读取成功前返回 null；没有 activity、Bot 已删除或摘要已淘汰同样返回 null，不增加占位。刷新期间沿用最近成功快照；跨 Client 删除在下一次成功轮询后反映，不声称即时一致性。

源码基线只读核实为 `dsh-v0.2.1-rc.2` / `687f282e8625c6b8d11ff58211a90524be2e4317`：

| 公开合同 / 布局事实 | 来源（相对参考仓库） | 取舍 |
| --- | --- | --- |
| `SessionRowScheduleOwnerProps`、root/list 两 slot；公开 `/client` 导出 | `packages/client/ui-workspace/src/client/contract/slots.ts:106-136`、`index.ts:61-67` | 复用现有精确 devDependency，无新依赖或 Host/Remote API |
| 行高 32px、leading cell 固定 16×20、标题左距 4px | `ui-workspace/src/client/rows/Rows.module.css:109-128` | 复用 `BotAvatar size={16}`，默认着色鲸鱼；保留既有自选 emoji/图片约定，无额外未读点 |
| schedule-mark / schedule-tasks 均 `order:10`，mark 占 16×20 | `ui-schedule/src/client/index.ts:231-244`、`SessionScheduleMark.module.css:3-11` | 两个 16px 图标不能安全并排。Bot 排前但在有后序 DOM 元素时用自身 `.leading:has(~ :not(style))` 隐藏；保留原生时钟，hover 仍显示 Bot 名称。只设置自身 CSS，不改父格、标题或其它插件 |
| `data-slot` 是公开样式 anchor；list 渲染 Fragment，没有每项布局 wrapper | `ui-renderer/src/client/scoped-slots.tsx:1062-1100,1239-1251` | 后序贡献返回 null 时不触发退让；对其它后序元素（即使它自身隐藏）也保守退让，不依赖 schedule 私有类、marker 或独立查询 |
| leading 仅非 blank/非 archived/primary idle 行挂载，搜索结果无该 slot；hover 与状态独立 | `ui-workspace/src/client/rows/Rows.tsx:430-444,627-635` | 运行中、待交互和原生新消息状态继续显示宿主状态点；不承诺所有 Bot 行始终可见鲸鱼 |

所有行复用现有两个 catalog 的主动订阅，各最多一个共享 timer，沿用 Config.pollIntervalMs、visibility/reset、epoch 与最后订阅卸载语义，不为每行新增查询。比原有被动徽标多持有 Bot catalog 的轮询 lease，以更新原生列表中其他 Client 的修改/删除。无身份时连 style 标签也不输出；有身份时样式属于该 React 树，卸载即移除。hover 文字从 `row.bot` 双语 locale 读取，同时设置 alias 背景与前景（宿主 hover 卡背景固定暗色）。

截图脚本新增 `--workspace-only` 的 zh light/dark 原生列表，默认矩阵增加同样两张；检查真实 treeitem、头像 16px、垂直对齐与不覆盖标题。完整运行结果、Chromium 沙箱阻塞及未验证边界见 [T08e 验收](acceptance/P1-T08e.md)。组件/jsdom 与 mock Host 通过不代表亮暗截图通过。

## T08d r1：宿主截图活动读取失败的根因与修复

宿主截图 `dist/screenshots/2026-10-19T04-41-47.579Z-63798/` 的活动错误已用**正式浏览器 factory + 独立 Cordis Client 插件作用域 + 真实 Gateway/Connection/Host + mock 持久活动**复现。修复前 `.dsh-dev/t05/run-2026-10-19T04-47-02.994Z-67384/client-activity-completed-mock.json` 报 `cannot get property "remote.dshBot.activity" without inject`。请求在 Client 子服务访问时就失败，并非 `lastEventSeq` 解码失败。

rc.2 每个 namespace 是独立 Cordis service。`ctx.get('remote.dshBot')` 只读取父服务，其追踪后的 `.activity`/`.memory` 属性仍触发子服务的 inject 检查。根 Context profile 没有该限制，普通嵌套对象 doubles 也不会模拟它，因此此前真实 HTTP profile 和组件测试都漏过这个**插件作用域差异**。修复为分别通过公开 `ctx.get('remote.dshBot.activity')` / `ctx.get('remote.dshBot.memory')` 取准确服务名；不把自己负责挂载的 namespace 加进 assembly 的启动 inject，避免自等待。来源：`vendor/cordis/src/reflect.ts:144-165,225-235`（property 检查及公开 get 的免 inject 读取），`packages/api/gateway/src/client/index.ts:368-379,647-654`（namespace service 的构造）。Memory 读取和计数/修改入口有同一模式，一并修正以保持管理可达。

Store 原本已通过移除 `lastEventSeq` 的投影返回公开数据，本轮进一步改为逐字段白名单（包括 lastMessage 子字段），让未来存储内部字段也不透传，`list` 和两条 `markRead` 返回分支共用它。此外核实 **strict/create 不等于输出自动校验**：Host `encodeRpcResult` 仅调用可选 encode（`api/gateway/src/index.ts:1106-1115`）；Client 仅调用显式 decode（`src/client/index.ts:461-466`）；`createTypertRemoteInfo` 不会从 create 自动生成两者（`typert/protocol/src/remote-info.ts:49-59`）。因此活动的 list/markRead result 现显式声明 `encode/decode = schema.parse`，Host 输出和 Client wire 都执行相同严格合约。未将 lastEventSeq 加入公开合约。

新增 `tests/fixtures/client-activity-probe.mjs` 执行真实 `lib/client.js` factory，仅视觉/shell services 为 doubles；生产插件自行挂载真实 Remote，其页面 activity catalog 执行 list/markRead。Composer profile 在 mock 完成后和冷恢复后分别检查持久 lastEventSeq 存在、decoded list 不含它、unread true→false、严格返回合约。截图 `--seed-only` 也运行该 production-scope probe，不再仅用根 Context 验证。另有 real Gateway + Connection JSON parser 的负例，确保 wire 中多一个 lastEventSeq 会拒绝，并保留上一份成功快照。

UX 调整：markRead 尽力而为。真实失败仅记录本地化 `activity.readFailed` warning，不记录原始异常/载荷，仍打开会话；保留导航取消/卸载门禁。轮询失败继续保留最近成功的 sessions/bots，显示带重试提示的错误；成功重取再清错误。最终运行与宿主重截边界见 [T08d r1 验收](acceptance/P1-T08d.md#r1-宿主截图-fail-修复)。

## T08d：双栏 Bots、活动展示与当前会话已读

正式 Client 仍注册公开 `main` 的 `dsh-bot` keyed entry，不嵌入原生会话。`main.conversation` 由 ui-conversation 独占，rc.2 没有整段会话 Factory；历史会话使用 `ctx.uiWorkspace.openSession(id)`，新会话仍走既有 `openWorkspace(workspaceId, beforeOpen, { agentPreset: status.presetId })`。页面、footer 弹层及记忆来源链接统一先尝试 `activity.markRead` 再导航；`activity/not-found` 表示空白、安装前或被淘汰摘要，直接允许打开；其他写入失败也不阻止导航，仅记录无载荷的本地化 warning（r1 修订）。

| 公开 API / 语义 | 锁定源码位置（相对 `deepseek-harness@dsh-v0.2.1-rc.2`） | T08d 用法 |
| --- | --- | --- |
| `sessions.list` / `SessionListState` / `SessionSummary` | `packages/api/session-controller/src/client/sessions/service.ts:27-65,243` | `ids` 是 Host authoritative membership；`byId` 还可能含保留投影。按 Host status 的精确 presetId 分组，排除 subagent 与公开 archivedSessionIds；活动补充预览/未读，`running` 仍由宿主提供。没有 currentSelection 字段 |
| `usePanelInfo` / `PanelInfo.activePanelId` | `packages/client/ui-layout/src/client/index.ts:48-50`、`service.ts:18-21,28-41` | 全局标准 hook 可在 header slot 取得；`null` 为原生 Conversation，选择其它全局页面不会清当前会话 |
| `retainedBy.mainView` | `packages/client/ui-session/src/client/index.ts:189-192`、`ui-workspace/src/client/navigation.ts:499-519` | 公开主视图引用来源；结合 session-bound `sessionId` 与 `activePanelId===null` 判断当前原生会话。上游 `ui-layout/src/client/DocumentTitle.tsx:17-22` 也用此方式识别当前会话 |
| `conversation.session.header.utilities` | `packages/client/ui-conversation/src/client/skeleton/ConversationSession.tsx:70,131-135` | 已有徽标在 Bot 映射有效、当前主会话、文档可见且活动 unread 时 markRead；新回复的活动轮询也会触发。空白 hideChrome 不挂此 slot，且没有 assistant 未读 |
| `layout.beginNavigation(): AbortSignal` | `packages/client/ui-layout/src/client/service.ts:41,73-85` | 在等待 markRead 前持有公开导航 signal；期间其它导航/面板选择使其 aborted，晚响应不得抢回旧会话。Host markRead 已提交的读状态不会回滚 |
| `sidebar.footer.action` | `packages/client/ui-sidebar/src/client/contract/slots.ts:49-53` | additive list slot 允许自定义 React 组件，本轮在其按钮直接加未读红点，使用 `--dsw-alias-state-error-primary`，不需要私有 API/DOM 注入 |

新增共享 activity catalog 复用原 `createPollingCatalog`，`list()` 严格零参数。页面、常驻 footer 和徽标共享最多一个活动轮询，默认沿用 Config.pollIntervalMs=5000；文档 hidden 停 timer，卸载最后订阅者停止 timer/reset/visibility 监听和本地等待。重新显示、connection reset、显式刷新、成功修改 Bot/标已读都重取。footer 常驻时保持活动轮询以便红点更新，Bot 元数据 catalog 在 footer/徽标中仍为被动订阅。并发同 session markRead 合并；成功写入后 supersede 旧读，重新读取 Host 状态，因此写后出现的新回复仍可保持未读。unary Remote 没有取消 Host 操作参数，epoch/AbortController 仅取消本地等待与拒绝晚响应。

持久与 Remote schema 保持原 string 字段，新增保留 ASCII 哨兵 **`[dsh-bot:hidden]`**，适用于 `lastMessage.preview` 和脱敏 `title`。常量与识别函数通过 `dsh-bot/remote` 导出；Client 对新哨兵及旧 **`[已隐藏]`** 都显示 locale 的“内容已隐藏 / Hidden”。旧数据可直接读，不重写存储、不升级 schemaVersion；普通字符串恰等于保留哨兵时同样显示为隐藏。Host 不写 UI 语言。`Intl.RelativeTimeFormat` 的 locale 从随 UI 翻译切换的 `activity.locale` 读取。

UI 使用公开 primitives/slot、既有 BotAvatar 与 alias tokens；按实际 main 宽度 `<760px` 切为列表→详情，并管理键盘选择、焦点恢复与轮询重排后的选中保持。Client 显式依赖 `sessions`，在共享 TS program 中以公开 `ISessions`/`ObservableSnapshot<SessionListState>` 隔离 Host 同名 Context 声明；这只影响类型，不读取 Host 私有状态。

验证层级：公开 Cordis/SlotCore + React/jsdom 测试覆盖导航顺序、可见性、竞争与卸载；真实 Registry/Composer profile 和截图 `--seed-only` 验证 Host/Remote/mock 活动。**r0 未运行 Chromium；编排方随后实测首轮 FAIL，r1 已按上节修复，修复后宿主矩阵待重跑，不将组件/profile/seed 结果称为真实浏览器视觉通过。** 截图脚本默认 7 张（中英亮暗宽屏 4、中文亮窄屏 1、中文亮暗弹层 2），mock 种子包含 3 个 assistant 回复、1 已读/2 未读。脚本使用 `.dsh-dev/screenshots/<run>` 与独立 storage root，保留此前 `.dsh-shot` 证据。详见 [T08d 验收](acceptance/P1-T08d.md)。

## T08c：Bot 会话活动（Host + Remote）

正式代码为 `packages/dsh-bot/src/host/activity/`、共享 `activity.ts` 和既有 Registry/Store 扩展，无 spike import、无 UI 改动。运行证据与边界见 [T08c 验收记录](acceptance/P1-T08c.md)。下列源码路径相对只读参考 `deepseek-harness@dsh-v0.2.1-rc.2`。

| 公开 API | 来源 | 用法与理由 |
| --- | --- | --- |
| `agent/created` | `packages/core/agent/src/runtime-types.ts:248-261`、`src/index.ts:539-556` | 创建和冷恢复都安装活动观察器，不按 source 跳过恢复；使用所属 Agent effect 清理 |
| `session/event(session,event)` | `packages/core/session/src/index.ts:64-74,872-889,1210-1223` | post-commit 完整事件，按真实 Session 对象隔离；`agent.ctx.sessions.enter` 绑定 Agent scope，见 `core/agent-loop/src/index.ts:654`；无每 token 写入 |
| `user/message` / `assistant/message` | `packages/core/session/src/types.ts:303-350`、`core/agent-loop/src/agent.ts:434,465-482,529-546` | 只收 `surfaceOp:'append'`、human `source.kind:'user'` 和未中断 assistant 的 text blocks；排除 synthetic user、reasoning、工具调用、图片、失败 attempt、compaction replacement 和流式 delta |
| `SessionEvent.time/seq` | `packages/core/session/src/types.ts:494-501`、`src/index.ts:817-823` | time 为毫秒，seq 单会话单调；内部持久 `lastEventSeq` 排除重复/过时消息，对外不暴露 |
| `sessionProjections.snapshot(session).values.title` | `packages/session/session-projection/src/index.ts:330-352`、`session-title/src/index.ts:269-281` | 在消息完成时读取公开 title view，runtime narrow 为 string；缺服务/无标题时省略；标题同样脱敏，重命名在下一条完成消息时刷新 |
| `agent-preset/selected`、`agents.get`、`scopeOf/scopeChainOf` | `packages/preset/agent-preset-registry/src/index.ts:66-71,348-360`、`packages/core/scope/src/index.ts:87-103` | 空白会话 recompose 不重发 created，按精确 preset 代际交接活动 lease；不依赖可能过期的创建 header 或仅匹配稳定 id |

事件观察只同步提交任务到 Registry 串行队列，Host 卸载先 drain 再关闭原有 `dsh_bot` Domain。Agent/preset 两方均持有 disposer；正常 Bot 更新不改变仍活跃旧代际的所有权。**必须从声明 inject 的 preset `ctx.dshBots` 捕获 sink，不能直接访问 loop 所有的 `agent.ctx.dshBots`**：后者未注入服务，会同步抛错。Agent ctx 只拥有监听器/effect；同步和异步写失败均输出固定信息，不泄露 cause。该差别经真实 profile 失败诊断、公开 Cordis 依赖隔离回归及修复后的完整 profile 验证。

存储写入前校验 Bot 存在及创建时间，防止已删除旧 Agent 的迟到事件重新生成活动；Registry 的候选 preset 和持久 Bot 共享创建时间，避免注册耗时导致身份不一致。同一 Host 内新 Bot 创建时间单调递增，重启从现存记录最大值起算，防止同毫秒删除/同 id 重建及系统时钟回退复用旧身份。纯图片的真实用户消息仍记录 user + 空 preview，以更新最后消息和未读状态；无可见文本的 assistant 工具/推理步骤不覆盖预览。

`dsh_bot` version 1 增加 `activities` 表，旧域缺表可按公开 Domain 行为打开，测试确认既有 Bot/记忆不变。记录存 `sessionId/botId/title?/lastMessage/updatedAt/lastReadAt?`，Remote 再计算 `unread = role==='assistant' && at>(lastReadAt??0)`。仅在完成消息时写入；同一 Agent 的 token 流不落盘。Config 导出 `activityMaxSessionsPerBot=50`、`activityMaxSessionsTotal=1000`，均为正安全整数；按 updatedAt 降序保留，sessionId 破同时间平局，启动时也应用降低后的上限。markRead 不更改 updatedAt 或 LRU；删除 Bot 无论 deleteMemories 真假都清理活动。后台没有跨表事务，失败时可能已部分清理，但 Bot 保留以便重试。

完成事件 `at=max(event.time,previous.at+1,lastReadAt+1)`；`markRead` 写 `max(Date.now(),lastMessage.at,previous.lastReadAt)`。该微小逻辑时钟补偿同毫秒消息与系统时钟回退，保证严格 `>` 的未读规则在读后新回复时成立。相同时间重复 markRead 不再写盘；重复/旧 seq 不改预览或读状态。

预览对完整原文先复用 T06 `memory/secrets.rejectMemorySecrets`，清洗 markdown/代码块/图片及控制字符后再次检查，再按 Unicode 码点截到最多 120（含 `…`）。T08c 命中原用 `[已隐藏]`，T08d 改为上节的 locale 无关哨兵并兼容旧值；原文、原始标题及异常 cause 不进入活动存储或观察器日志。此为原有签名启发式检测，无法保证识别所有秘密。

Remote 继续使用单一手写 Zod spec、`TypertRemoteService` + `@Remote`、Host `ctx.typert.register` 与已有 Client `$mount`。新增 `dshBot.activity/list` → `{sessions,bots}`（所有现存 Bot 均有聚合，尚无消息时 `lastActivityAt:0,unreadCount:0`）；`dshBot.activity/markRead(sessionId)` → 带 unread 的 session。未知/已淘汰活动返回结构化 `activity/not-found`；存储不可用时 list 降级为 `{sessions:[],bots:[]}`、markRead 返回 `store/unavailable`。**list 是零参数**：rc.2 Client `prepareInvocation` 强制实参数量（`api/gateway/src/client/index.ts:508-518`），不能以 TS 可选参数伪装真正的 `list()`；本轮不提供可选 Bot 过滤端点，调用方可对完整结果筛选。合约类型经公开 `dsh-bot/remote` 导出，未引入 Client Host-only 事件转发；T08d 仍需轮询/重取。

冷恢复时历史 seed 不会重发 `session/event`（`core/session/src/index.ts:550-560`），因此读取已持久活动并订阅后续消息；不扫描历史日志补齐首次安装之前的消息。

## T08b：原生布局、平台头像与侧栏会话入口（0.1.1）

- 最后一轮截图补充：`--extras-only` 仅中文宽屏亮/暗的编辑器和 Bot 会话弹层，共 4 张。复用公开 `@deepseek-ai/dsh-llm-mock-server` 根出口 `startMockLlmServer`，隔离 profile 的 deepseek provider 只指向 `127.0.0.1` 动态端口，两次 success 响应。使用公开 `session/create({request:{workspaceId,agentPreset}})`、`session/prompt({request:{sessionId,requestId,mode:'queue',content}})`、`session/rename({request:{sessionId,title}})`；preset 来自本包 Host status。`session/list` 的原始 wire 参数名是 **`_request`**（`api/session-controller/src/index.ts:276`），summary 的 blank/running 见 `types.ts:178`；`session/projections.values.sessionStats.turns` 为公开 view（`session/session-stats/src/projection.ts:200`），不使用内部 turnBoundary。`--seed-only` 在真实 rc.2 Host 实测两条非空会话、两次 mock completed，无真实模型；浏览器截图受沙箱限制待宿主运行。既有完整 16 张矩阵已于 `2026-10-19T03-15-49.355Z-573` PASS，最低实测对比度 4.7265:1，取代下文历史待验结论。详见[最后一轮报告](acceptance/P1-T08b-review.md)。
- `@deepseek-ai/dsh-client-ui-primitives` **根出口**公开 `Button`、`Menu`、图标和 `FishLogo`，且在锁定 Web 平台表内。正式 Client 将其 external，由宿主 factory require 共享，未内联宿主 UI、未复制 SVG。来源：`packages/client/ui-primitives/src/index.ts:12,26,46`、`package.json:16`，`packages/client/web/src/platform.ts:13`、`seed.ts:40`。精确 devDependency rc.2，Client-only 不新增 Node peer。官方图形仅用于 Bot 头像，未更改插件名称、宣传或插件图标；已读根 `BRAND_GUIDELINES.zh.md`。
- 原生全局页面没有公开 PageLayout 组件，按其度量重建：960px 内容、24–48px 横距、48px 底距、28px header 顶距；macOS 另加锁定版 48px 系统条留白；20/28/500 标题、13/20 副标题、32px 主按钮。出处及响应式网格取舍见 [T08b 验收](acceptance/P1-T08b.md)。`ResizeObserver` 按实际 main 宽度切换窄/宽 class，React 卸载清理。
- 可选 `avatarColor` 存四个受限 alias token 名，shared schema、Remote codec、存储 patch、duplicate、`bot_manage` 显式 input/output schema 同步；`null` 清空，无字段旧记录继续有效，不升 schemaVersion、不主动迁移。统一 `BotAvatar` 优先图片，其次已设 emoji，否则按 id FNV-1a 选色鲸鱼。颜色与主题主文字混合保证锁定亮暗主题非文本图形对比度 ≥3:1（最低 3.96:1）；这不是浏览器视觉验证或自定义主题保证。
- 工作区选择由页面/侧栏共用 launcher 在聊天时进行。单工作区直接用；多个时每次选择并预选上次成功导航的工作区。记忆只在当前 Client 插件闭包内，卸载清空；在公开 `beforeOpen` 通过取消检查后记忆，避免 `selectPanel` 立即卸载页面导致成功选择丢失，也不记忆被 supersede 的导航。`onStart` 仍重新读取 Host status，只用其 presetId。来源：`ui-workspace/src/client/navigation.ts:40,276,280,303,509`。5 秒轮询 Config 保留，页面头部无刷新间隔控件。
- **rc.2 不支持追加与工作区并列的常驻区块。** `sidebar.workspaces` 是 single，`sidebar.panellist` 只承载导航图标，公开 additive 入口是 `sidebar.footer.action`。本轮采用 footer action 打开 Bots 会话对话框，保留管理入口和原工作区；未替换 single、未挂载私有组件、未用 DOM 注入伪造区块。来源：`ui-sidebar/src/client/contract/slots.ts:35,42,53`，`ui-sidebar/src/client/SidebarRoot.tsx:295`；`docs/subsystems/slots.zh.md:54,62`。该降级不算“并列常驻区块”验收通过。
- 通过公开 `useSessions` 读取宿主 `sessions.list`，仅从 `ids` authoritative membership 取行，`projectionValues.agentPreset` 按 Host `status.presetId` 精确分组，按 `updatedAt` 倒序；默认每 Bot 5 条，可“更多”。Config `sidebarSessionLimit` 整数 1–50。仅本弹层排除 archived/subagent，工作区会话列表没有公开全局过滤扩展，仍显示 Bot 会话。打开使用 `ctx.uiWorkspace.openSession`，新建复用 `openWorkspace`。来源：`ui-session/src/client/index.ts:157,677`、`api/session-controller/src/client/sessions/service.ts:26`、`ui-workspace/src/client/index.ts:292`。
- 侧栏 catalog 使用 `observe` 被动订阅，不持有轮询 lease；会话跟随宿主共享 store。页面进入后仍按原 catalog 策略轮询，写入后刷新所有消费者。注册、样式树、监听及 pending chooser 在卸载时释放。其他 Client 改 Bot，在只有被动消费者时仍依赖重显、connection reset、手动刷新或管理页轮询；不声称跨 Client 实时推送。
- rc.2 npm primitives 根入口直接在 Node import 时缺其仅在 devDependencies 声明的 `clsx`。React/jsdom 单测采用明确标记的公开平台 atom doubles；bundle 测试核对平台 require 和不内联宿主。未修改宿主或 node_modules，也未把 doubles 当作真实 SVG/CSS 验证。
- 评审修正：卡片操作组对齐 `ui-plugin-manager/src/client/PluginManagerPage.module.css:397` 的 inline-flex、flex:none、8px gap；两按钮均使用公开 `Button size="sm"`（`ui-primitives/src/Button.module.css:27`，高 28px），主按钮不再伸展。移除卡片 216px/简介 40px 最小高度，保留网格等高。footer 名称为“Bot 会话 / Bot chats”，气泡加鲸鱼角标；弹层标题与“管理 Bots”按钮均调用原有公开管理页导航。
- 截图第 2 轮评审：`02-57-22.716Z-88001/summary.json` 证实原通用 Close 规则误关本包工作区选择。现改成**精确标题＋精确动作白名单**，仅 Preview Notice → Continue、预览说明/预览版说明 → 继续、Add an API key to get started → Configure later、添加一个 API Key 开始使用 → 稍后配置。自动 handler 的 locator 本身也限定这些标题；其他对话框不匹配、不点击，主动扫描仅记录 ignored。已知标题缺少指定动作才 blocked，绝不回退 Close。已核实宿主 `ui-settings-models/src/client/index.ts:147`、`:153` 只注册这两种首启流程；`locale/src/client/index.ts:255` 与 `ui-theme/src/client/index.ts:242` 切换流程未发现额外确认弹窗（源码结论，矩阵待宿主实测）。每个新页面/语言/主题组合仍执行白名单检查，重入保护保留。
- 截图脚本主动完成业务工作区选择：保存公开 `workspace/create` 的 `value.workspace.workspaceId`（`api/workspace-controller/src/types.ts:70`），点击开始聊天后等待工作区 dialog 或空白会话输入区；出现选择框时按本包 locale 的 combobox 标签选择准确 ID，再点击本地化开始聊天。单工作区直接进入空白会话。summary.workspaceChoices 记录 selected/direct 与工作区 ID，不按标题或下拉框第一项猜选，不改变产品逻辑。
- 第 3 轮根因是截图脚本对空白态的错误预期，未发现产品调用链故障。编排方 `03-04-36.876Z-93136` 记录 selected；该 run 的 workspace.json 将所选工作区绑定到 `session-b01656d9-b4aa-41e5-ba65-e48a99b452de`，projection cache 中 `agentPreset=bot-shot-assistant`、`sessionListMetadata.blank=true`、0 turns。rc.2 `ui-workspace/src/client/navigation.ts:200`、`:280` 创建/复用实际 Session；`ui-conversation/src/client/skeleton/ConversationHeader.tsx:15`、`:24` 对空白态传 hideChrome，`ConversationSession.tsx:70`、`:132` 因而不渲染 utilities。此时会话已经存在，不是等一会就会出现徽标。
- 无模型截图改为 Bots 页＋blank-session（8+8 张）：检查宿主 DOM 的 `data-conversation-session`、`data-content-phase="hero"` 和 role=textbox、Bot preset 按钮；读取公开 `session/projections({sessionId})`，校验 `kind=sequenced`、`values.agentPreset` 等于 Host status 的 presetId（`api/session-controller/src/types.ts:433`、`index.ts:548`）。未读取 React/Client 私有状态。summary.conversationChecks 记录真实 sessionId/presetId 与 headerBadgeExpected:false；空白态没有 BotAvatar，不将其计作非空会话徽标或对比度验证。真实非空徽标截图仍需独立的无真实模型方案。
- 失败处理在关闭当前页面之前调用 screenshot，输出 `failure-<step>.png`，并向 summary.failureEvidence / failure.json 写入当前 URL、可见 dialog 标题、main 文本及诊断异常（全部 token 脱敏）。rc.2 shell 无 main role 时使用本包页面或宿主 conversation DOM 标记，标明 fallback；不依赖 CSS 类或私有 store。Chromium 未启动/页面已关闭时无法生成真实 PNG，明确记 screenshotError，不伪造图片。诊断失败不覆盖原始错误。
- 每张截图的 `avatars` 与 summary 的 `contrastChecks` 记录每个可见 BotAvatar 的 computed foreground/background、SVG fill、sRGB 合成前景/背景和 WCAG 对比度；任一已测头像 <3:1 或目标 Bot 测量缺失即失败。读取实际浏览器 computed style，经 canvas 转换 color-mix 等颜色；不是 fixture 估计，也不是截图逐像素采样。`overlays` 记录各矩阵上下文的处理结果，`cardLayouts` 记录实际按钮/卡片尺寸。
- 第 3 轮评审 `check` **310 tests** + strict/build/lint PASS，`check:spikes` PASS；新增失败证据/脱敏测试与双语真实表单确认 → public openWorkspace 参数断言。两个 profile 结果见[评审修正报告](acceptance/P1-T08b-review.md)。脚本语法/入口通过。依编排方指示本轮不在受限沙箱重试 Chromium，**修正后 16 张 Bots/空白会话矩阵仍 FAIL/待宿主运行**。入口 `scripts/screenshot.mjs`、实现在正式包内，固定 `.dsh-shot`，token 仅内存鉴权、日志脱敏，不下载浏览器。

## T09 评审补充：被动徽标订阅、删除状态与头像读取兼容

- catalog 现在有两种订阅：`subscribe` 为页面持有轮询 lease，`observe` 为徽标持有被动订阅。共用同一快照和 mutation 后 refresh；只剩徽标时保留 mount/visibility/connection reset 监听，**没有 setInterval**。第一个页面订阅进入时刷新并开启轮询，最后一个页面退出立即清除定时器；document 隐藏同样清除定时器、恢复可见时刷新和恢复页面轮询。记忆页签沿用主动订阅且离开即释放。徽标不再造成聊天期间的常驻 list/status 调用。React/jsdom 测试覆盖实际徽标独占、真实 Bots 页进出、写后共享更新与无定时器断言。
- 单 spec 新增 `dshBot/catalogInfo() → {presetIdPrefix}`，由 Host Config 返回，经过现有队列与 readiness guard；当前共 **14 endpoints**。每轮 catalog 将 list/status/catalogInfo 共同读取，额外的 info 为廉价元数据查询。即使所有 Bot 都删除或重启，仍可取得当前前缀。没有改 status 的数组形态。
- 已存在 Bot 继续用 `status.presetId` 精确映射。已成功加载且无刷新/错误、status 完整时，若会话 preset 在 Host 返回的当前前缀下但没有对应 Bot，则显示弱化、不可点击的本地化“已删除的 Bot”及历史会话恢复提示。非本插件前缀、空 ID、加载失败均不冒充已删除。使用当前 Host 命名空间作为判断依据，不保存历史 tombstone，也不假定旧配置前缀仍受当前 Host 管理。删除后重建相同 ID 会重新显示可点击徽标。
- 共用 `avatarSchema` 只接受原有单 emoji 或非空、格式完整的 `data:image/(png|jpeg|gif|webp);base64,...`，保留整体 64 KiB UTF-8 上限。拒绝 SVG、HTML、其它 MIME、非 base64、错误 padding/字符、空载荷。未做图片解码或真实性鉴定；这是 URI/MIME/base64 白名单，不保证解码后能显示图片。Host 写入、Client 表单与 wire result 使用同一严格 schema。
- 仅 storage read schema 对历史 avatar 字段容错，其它 Bot 字段仍严格校验。BotStore 对外返回严格 BotRecord，屏蔽不合规 avatar；原数据不在读取时修改或删除。Host 启动记录不带原始内容的 `avatar/invalid bot=<id>` 诊断，status 可选 `warnings:['avatar/invalid']` 传给卡片和编辑器，完整列表与 preset 健康状态继续可用。公开 storageDomain 在 open 时解析所有行（参考 `packages/storage/storage-domain/src/index.ts:121-140`），因此不能仅在 list 捕获错误或启用 backup-and-skip 来丢弃整个 Bot。
- 修复必须显式替换/清空 avatar；存在不合规头像时，只改其它字段会返回固定 `bot/invalid` 诊断，避免静默丢失旧头像。读取、轮询、重启都不改原文件；UI 保存编辑器会提交当前头像或 null。共享 schema 的严格写入不会因为兼容旧读而放宽。
- 最终 `check` 266 tests + strict/build/lint PASS，`check:spikes` PASS；真实独立 profile：Registry 83 checks、Composer 90 checks PASS，0 prompts，既有 `.dsh-dev/storages/dsh_bot.json` SHA256 前后相同。Registry 新增真实 Remote prefix、严格 SVG 拒绝、T09 memory CRUD、旧头像冷启动诊断/无写入/显式修复，仍含 failed-startup guard。路径和首轮断言修正记录见 T09 验收报告。未运行真实浏览器视觉验收，不修改 spikes 源码。


## T09 初轮：记忆管理 Remote、详情页签与会话徽标

- 单一 `src/shared/remote-contract.ts` spec 新增 `dshBot.memory/{list,search,save,update,delete,count}`，总计 13 个端点。公开 `TypertRemoteService` 以 `namespace:'dshBot.memory'` 注册 `dshBotMemory`；Client 通过原 `$mount` 得到 `ctx.remote.dshBot.memory`。rc.2 Client namespace 的 `remove` 是保留方法，故 wire 用 `delete`、Host `@Remote('delete') remove`，与 Bot 删除一致。锁定参考源码：`packages/api/gateway/src/client/index.ts:638-717,765`、`packages/typert/protocol/src/index.ts:24-35`。本轮已用已发布 Gateway + Cordis 实测 nested namespace 挂载、调用与卸载；不是只靠类型推断。
- 所有方法走既有 `dshBots.memoryFor(botId)` → BotMemoryService → MemoryStore，复用 `dsh_bot`、注册表队列、Bot 存在性与归属检查、已有错误码。`list/search` 接受可选 limit、before、tag、pinned，search 必带 query；Client 必须显式传 options（如 `{}`）。新增服务 query/update 不扩大 T06 模型工具入参。`count(botId)` 计数全量记录而非当前分页；Bot 删除确认等待计数成功，失败显示重试并阻止删除，文案明确数量可能随后变化。
- 手工新增由 Host 写入 `source:{by:'user',at:Date.now()}`，Client 无 source 字段；去重仍遵循 T06，命中已有记录时保留原始来源，而不改写历史。update 禁止传 source/id/botId/时间。UI save/update 在 Host 复用 T06 相同秘密启发式，**直接拒绝**并返回 `memory/rejected`，无确认绕过；UI 显示固定中英文提示，不回显失败输入。取舍：可能误报的签名也拒绝，避免用户误将凭据持久化；该规则不是完备秘密检测，既有存量不扫描、不迁移。T06 Host-only 手工 save 行为保持不变。
- Bot 编辑器增加“设置/记忆”页签，保留未保存表单；记忆列表显示内容、类型、标签、来源与时间，提供词法搜索、分页、编辑、置顶、二次确认删除、手工新增。完整人设遮蔽提示与关闭记忆提示均本地化；关闭记忆不禁止管理已保存记录。说明新/冷恢复会话读取新快照、存活 Agent 快照不变，沿用 T06 KV cache 边界。
- 从 T08 catalog 抽取共用 `createPollingCatalog`，Bot 与记忆均保持 epoch/本地 Abort、首次订阅/visibility/connection reset、可配置轮询及最后订阅释放语义；每次写成功后重新读取，读失败保留旧数据并显示错误。分页使用稳定 pin/time/id cursor；单页默认 50、读取多一条判定下一页，Client `Config.memoryPageSize` 整数 1–199（Host 每次最多 200）。记忆分页的 records/count 两个调用没有共同 revision，不能视为原子快照；编辑/其他 Client 写入可能移动分页位置，可返回首页。所有 store/slot/字典归 effect，切出记忆页签释放其 store，插件卸载阻止迟到导航/刷新。
- 徽标使用公开 `conversation.session.header.utilities`（list/session）；读取 `useSessions(state => state.byId[sessionId]?.projectionValues?.agentPreset)`，避免创建 header 在空白会话切换后陈旧。只用 catalog 的 `status.presetId` 精确映射 Bot ID，不拆拼前缀；standard/minimal/未知 preset/找不到映射不显示。Broken Bot 仍显示，允许进入详情修复。来源：`packages/client/ui-conversation/src/client/contract/slots.ts:234-239`、`packages/client/ui-agent-preset/src/client/AgentPresetLabel.tsx:16-17,43-49`。
- 点击徽标通过 effect-owned 的一次性详情请求 store + 公开 `ctx.layout.selectPanel('dsh-bot')` 打开并定位；请求在成功读取 catalog 后消费，避免定时刷新反复打开。layout 已加入 inject；manifest 增加 ui-conversation Client owner（原有精确 devDependency，无新增 runtime peer）。来源：`packages/client/ui-layout/src/client/service.ts:27-41,71-78`，根出口 `index.ts:29-30`。来源会话按钮调用公开同步 `ctx.uiWorkspace.openSession(sessionId)`；宿主负责导航与会话恢复诊断，不发明 permalink，不宣称捕获该 void API 内的异步失败。来源：`packages/client/ui-workspace/src/client/navigation.ts:40-44,276-278`。
- 测试继续用公开 Cordis/SlotCore + fake services + React/jsdom，无 client-test-runtime、无内部组件或 spike import。新增 Host 真 JSON 存储单测、完整 Host/Client 编译与运行签名/codec 检查、Gateway nested namespace 实测、UI 实际 slot 接线与清理测试；主题 token 继续由锁定版亮暗 fixture 验证。实际结果及未执行的浏览器视觉验证见 [T09 验收记录](acceptance/P1-T09.md)。本节覆盖后文 T08“等待 T09 计数契约”的历史说明。

## T08：Bot 全局首页与 Client 生命周期

- 正式 Client 使用公开 `sidebar.panellist`（root/list，`id:'dsh-bot'`）和 `main`（root/keyed，`key:'dsh-bot'`）。侧栏只贡献图标，宿主负责导航按钮，图标尺寸来自 owner 的 `size`；label 通过动态 `ctx.locale.bind` 读取。两处注册都在 `ctx.effect(() => ctx.slots.inject(...))` 内。评审后已删除 T01 composer 演示徽标、对应 locale 与注册测试，不再向任何会话贡献该徽标；T09 的会话专属徽标另行实现。来源：锁定源码 `packages/client/ui-sidebar/src/client/contract/slots.ts:30-35,68-74`、`ui-sidebar/src/client/index.ts:49-63`、`ui-layout/src/client/index.ts:53-73`、`ui-renderer/src/client/registry.ts:196-253`。
- 页面不接收 Context；通过 slot `inject.hooks.catalog` 交出 getSnapshot/subscribe，renderer 将它绑定为 `useCatalog`，其余业务函数来自 apply closure。来源：`docs/subsystems/slots.zh.md` 的组件输入/开发者 injection；`packages/client/ui-slots/src/index.ts:549-595`。测试使用公开 Cordis、SlotCore 和自有 remote/slots/locale/uiWorkspace doubles，由 React/jsdom 模拟公开的 hook 绑定约定，不使用损坏的 client-test-runtime，也没有导入参考源码内部模块。
- `list()` 与 `status()` 同轮查询、一次发布，使用 epoch 和 AbortController 丢弃迟到响应；无 signal 参数的既有 unary Remote 不支持网络取消，此处 Abort 仅结束本地等待。缺 status、刷新中或读取失败时禁用开始聊天，旧成功数据保留并显示错误/重试，不将失败解释为空列表。二者无共同 revision，因此不是原子快照；点击开始时再次调用 status 核实 state，只采用返回的 presetId，并处理缺失/失败。
- 成功 create/update/duplicate/delete 后重新读取，且不会复用写入前的读取。首个页面订阅、页面重新显示、`connection/reset` 触发读取；默认每 5 秒在可见页面轮询，慢读取不被周期轮询反复取消。最后订阅者退出时清理 timer、reset/visibility 监听和本地等待，插件卸载永久释放 store；所有资源归 effect。第三方 changed 事件不受宿主转发，因此跨 Client、工具修改为轮询周期级可见，不宣称实时推送。来源：`packages/client/connection/src/client/index.ts:21-28`、`packages/api/remotes/src/remote-events.ts:25-55`、Cordis `events.ts:254-301` / `fiber.ts:485-568`。
- Client 导出 `Config` 和 Schemastery schema：`pollIntervalMs` 默认 5000，整数范围 1000–60000。页面下拉可调整；设置保留于该 Client 插件的存活期，不写 localStorage、不影响其他 Client。默认 rc.2 Loader 只以 `{name:id}` 创建 Client 行，不转发 Host 配置（`packages/client/modules/src/client/entries.ts:179-187`）；不能把 Host 行的字段当作已生效的 Client 设置。
- 评审后开始聊天使用公开 `ctx.workspaces.list` 的目录（`workspaceCatalog` 私有 hook，不覆盖全局 useWorkspaces）选择工作区。唯一工作区默认选中，多个时由用户明确选择；无工作区、目录加载中/错误、选择失效均显示本地化 Toast。status() 读取前后复查工作区，然后 `await ctx.uiWorkspace.openWorkspace(workspaceId, beforeOpen, {agentPreset:status.presetId})`；异步 Host 拒绝会冒泡到页面通知，可重试。`beforeOpen` 在页面/插件已卸载时抛错阻止迟到导航，不承诺撤销 Host 已接受的会话创建，也不清空既有草稿。来源：`packages/api/workspace-controller/src/client/service.ts:35-51`、`model.ts:31-41`，`packages/client/ui-workspace/src/client/navigation.ts:44-64,280-305`。**替换原因：** 同文件 `startSession` 返回 void（320–352），无 workspace 且不初始化草稿时只 `clearMain()`（335–341），异步拒绝内部 catch（350–351），调用者无法 await；本轮采用评审允许的公开 async API，不复制私有 recentWorkspace/seat staging。

- 表单复用正式 shared schema 校验 ID/名称/人设/记忆条数，编辑 ID 只读，顶层 persona patch 保留 suffix/complete，未展示的 model/skills/defaultCwd/order 等保持不变。清空头像传 `null`。工具限制使用文本输入精确名称：当前没有可直接作为全局 Bot 工具目录的既有 Remote，Agent 的工具目录依赖实际组合。复制调用正式 duplicate，仅填写新 ID，不复制记忆；删除确认增加默认勾选的“同时删除该 Bot 的记忆”，显式传 `{deleteMemories}`；取消勾选时说明记忆仍关联原 Bot ID、同 ID 重建会重新关联，成功通知区分删除/保留记忆。两种选择均保留历史会话恢复限制提示。当前七个 Remote 方法没有 memory list/count；Host-only count 不能从 Client 使用，因此按评审允许先不展示记忆数量、不伪造 0，等待 T09 契约。保存提示新会话/冷恢复采用新配置、存活会话保留原配置。
- 样式使用包内 CSS modules，构建在每轮开始清空 CSS 编译缓存，同轮的 `.module.css` 与 `?inline` 共享一次编译，分别导出类名与 CSS 字符串。构建插件不注入 DOM；BotsPage 在自身树中渲染唯一的 `<style data-dsh-bot-styles>`，React 重绘复用它，页面退出及 slot 注销后由 renderer 卸载它。热重载先卸载旧注册再挂新注册，因此不会叠加；不向 document.body 追加应用或样式。仅引用 `--dsw-alias-*`，亮暗 token 来源为 `ui-theme/src/styles/design-platform.css`。构建继续精确拒绝 React/Cordis/Zod、Host 与 spike 内联；额外仅允许独立 Config validator 的 Schemastery 3.18.5 公开 ESM 入口与其 Cosmokit 1.8.6 公开入口，不扩展共享 resolver，也不把它们误列为宿主平台模块。Client-only 服务包与 React 仍只在精确 devDependencies，不增加 Host peer。

### T08 评审：主题 token 出处与离线检查

只读核实 `dsh-v0.2.1-rc.2` / `687f282e8625c6b8d11ff58211a90524be2e4317`，来源文件为参考源码 **`packages/client/ui-theme/src/styles/design-platform.css`**，SHA256 `809b20ae477324fdf5181a2d338655a19919cabbf1b0e60adc149908462c5a66`。当前正式 CSS/TSX 所用 9 个 token 全部存在，无需替换；下表是定义行，不是使用行。

| token | 亮色 `body` 行 | 暗色 `body[data-ds-dark-theme]` 行 |
| --- | ---: | ---: |
| `--dsw-alias-bg-base` | 167 | 285 |
| `--dsw-alias-bg-layer-1` | 171 | 289 |
| `--dsw-alias-border-l3` | 188 | 306 |
| `--dsw-alias-interactive-bg-hover` | 213 | 331 |
| `--dsw-alias-label-primary` | 222 | 340 |
| `--dsw-alias-label-secondary` | 223 | 341 |
| `--dsw-alias-label-tertiary` | 225 | 343 |
| `--dsw-alias-state-business-primary` | 240 | 358 |
| `--dsw-alias-state-error-primary` | 250 | 368 |

- 维护脚本 `packages/dsh-bot/build/generate-theme-tokens.mjs <reference-checkout>` 验证 HEAD 对应锁定 tag 且主题文件与 tag 完全相同，只读提取所有 101 个 alias，输出版本、commit、源文件 SHA256、亮/暗定义行到 `tests/fixtures/dsh-theme-tokens-0.2.1-rc.2.json`。重新生成仅由维护者显式运行，不是构建的一部分。
- 构建 `build/theme-tokens.ts` 扫描全部 `src/client/**/*.css/ts/tsx`，包括未被 bundle 引用的文件；所有 `var(--dsw-alias-*)` 都必须存在于仓库内的 fixture 中。正常构建、测试和产品运行均不读取参考源码，也不依赖本机路径；测试包含不存在 token 即使带 fallback 仍拒绝的负例。
- CSS 生命周期测试执行真实 `lib/client.js` 闭包工厂和其中的 CSS，在公开 SlotCore 订阅 + React/jsdom 下验证：factory 本身不注入、重绘只有一个 style、离页移除、插件卸载移除、连续三次加载新工厂不叠加。另用 esbuild context 实际 rebuild 验证改动 CSS 后不复用旧缓存，类名映射和 inline CSS 一致。这是生命周期/产物测试，不是浏览器主题视觉证明。

本轮命令、测试结果与真实浏览器验证边界见 [T08 验收记录](acceptance/P1-T08.md)。

## T07：对话内 Bot 管理与审批

### 评审补充：具体审批、自身修改及模型摘要

- 审批文案由 `locale/{en,zh}.json` 模板插值：create 包含 input.id/name；update 包含 id 与排序后的顶层字段名；delete 包含 id、deleteMemories 的实际默认/显式值，true 时醒目显示当前完整记忆数。字符串参数用 JSON 引号转义，防止名字中的换行与引号混淆说明；不把 input 的长内容复制到审批提示。`reason` 使用英文，`displayReason` 同时提供中英；下游已有 ask 时仍补齐本操作说明并保留它的本地化说明，deny/cancel 不改写。
- 新增 Host-only `BotMemoryService.count(signal)` → `MemoryStore.countByBot(id)`。计数通过现有 Registry 队列，在一个同步读槽内遍历本 Bot 全部记录，不受默认 list limit 或 200 条分页上限影响，不返回内容、不打开新域；包含 pinned 与 unpinned，不包含其它 Bot。失败保留 store/unavailable 等业务码并阻止发起审批和删除。计数发生在审批前，文案明确这是当时的数量；审批期间没有持有存储锁，其他会话可能继续写入，delete 仍按批准的“删除全部记忆”语义执行，不承诺数量锁定。
- Bot 上下文把自身 botId 作为工具注册闭包参数，随精确代际工具 lease 交接；不信任模型入参或创建时的 session header，也不循环依赖 bot-context 的绑定查询。update/delete 命中当前 Bot 时增加中英警示；修改 tools.deny 的说明强调当前 live Agent 仍保留原限制，后续新建/冷恢复的 Agent 才采用新配置。审批机制与原有代际隔离未更改。
- 模型视图是副本：所有返回 Bot 的 action 将 data URL avatar 替换成固定 `[data-url avatar]`，emoji 保留。list 的 persona.prefix/suffix 共用 `Config.botManagePersonaPreviewChars` 个 Unicode 码点预算（默认 200、正安全整数）；不切开 surrogate pair，超出时 `persona.truncated=true`，complete 原样保留。get/create/update 返回完整 persona。结构化 output schema 明确投影视图字段，render 只序列化已投影的规范结果；Store、Registry 和 UI/Remote 完整记录不变。
- 本轮测试覆盖 205 条混合记忆的精确计数与跨 Bot 隔离、false/0 条/失败、已有 ask、当前 Bot update/delete 和非自身操作、64 KiB 头像、Unicode/200 边界/共享 suffix 预算/自定义预算/不改存储。deny 测试同时确认没有注册本地 bot_manage，restrict 只接收 inherited_tool，schema 和实际 dispatch 都拒绝该管理工具；不依赖同层 restrict 的调用先后。
- 最新产品 `check` 为 177 tests 全通过，check:spikes 通过。真实隔离 Web profile `.dsh-dev/t05/run-2026-10-18T18-47-28.436Z-14206/` 为 90 checks 全通过：测试主动打开/关闭一个 Session turn，直接调用正式 bot_manage，由真实 ApprovalService 和限定 callId 的测试 responder 批准；审计含 asked/allowed-once，旧 live Agent 的 read 仍 UNKNOWN_TOOL，新 Agent 的 read 可见。无模型请求、无浏览器；这是工具/审批/注册表/代际的直接运行测试，不是模型发起或人类点击审批卡验证。完整命令、初次 strict 问题和改动清单见 [T07 报告的评审补充](acceptance/P1-T07.md#评审补充)。

### 初轮机制及边界（以上评审补充覆盖旧的输出与静态审批文案说明）

- 正式工具位于 `packages/dsh-bot/src/host/tools/bot-manage.ts`，单一 `bot_manage` 直接调用现有 `ctx.dshBots.list/get/create/update/remove`，与 Remote/UI 共用存储、严格 schema、稳定 preset id 和串行回滚。参数按 action 严格校验：`list` 不带其它参数；`get` 带顶层 id；`create` 的 input 是包含 id/name 的 BotCreateInput；`update` 带顶层 id 和 BotPatch input；`delete` 带顶层 id，可选 input `{deleteMemories}`，默认 true。拒绝未知/不适用字段；patch 替换整个顶层字段，沿用 null 清空可选字段约定。结果为 `{action,bots}`，list 返回全量、get/create/update 返回单条、delete 返回空数组，render 附简短英文说明和 JSON。
- 选用任务允许的最弱公开机制：Agent 的 `tools/pre-execute` waterfall。只处理所属 Agent 的 bot_manage；参数先校验，list/get 委托 next；写操作先等待 next，保留已有 deny/cancel/ask，仅将 allow 提升为 ask。审批 reason/displayReason 来自随包中英 locale。DSH 在 dispatch 前调用 `approval.request`，只有 allowed-once 才执行工具正文；rejected/cancelled/unavailable、缺服务均拒绝。来源：锁定参考源码 `docs/subsystems/approval.zh.md`、`packages/core/tools/src/index.ts:145-154,602-612,1513-1548,1725-1775`。不自行实现应答 UI、不默认批准、不缓存许可；`never` 由 DSH 服务强制拒绝。
- 该 waterfall 是宿主可扩展策略入口，不是隔离任意第三方插件的安全边界；其它更外层策略可以短路或重写结果（`packages/core/tools/tests/scoped.spec.ts:284-318`）。本任务沿用 DSH 的协作式插件模型，不额外引入工具正文二次询问或全局 guard。审批等待期间取消由 DSH 阻止 dispatch；工具正文再次检查 owner 与 signal。调用 registry 进入写队列之后沿用其事务语义，不声称取消能撤销已接受的写入。
- `DshBotError` 通过既有公开 `@deepseek-ai/dsh-llm` 根入口的 HarnessError 保留 code，不把失败伪造成成功 value。DSH 原生审批拒绝只提供错误 message，没有稳定的 error.info.code，本包不伪造拒绝码。来源：`packages/core/tools/src/index.ts:655-665,1752-1775`。
- 所有 Bot preset 的 bot-context 在 scoped `agent/created` 中挂载，独立于 memory.enabled；tools.deny 中包含 bot_manage 时省略本地定义，避免 rc.2 restrict 同层限制错误。注册和 pre-execute hook 归 agent.ctx.effect，Bot preset 插件保留 disposer；Agent 销毁或插件卸载均清理，旧代际保留原 deny 策略。另监听公开 `agent-preset/selected`，通过 `ctx.agents.get(sessionId)` 查询 live Agent，使用公开 scopeOf/scopeChainOf 检查精确代际归属（不能只比较稳定 id），为管理工具处理空白会话切换。模块 WeakMap 只协调本包的管理工具：新 owner 先释放旧 lease，旧 disposer 不会删除新 lease，旧 owner 的 Map 同步清理，消除不同监听顺序的重复注册。来源：`packages/core/scope/src/index.ts:87-103,154-156`、`packages/preset/agent-preset-registry/src/index.ts:66-71,349-360`。未改写 T05 的绑定、记忆或模型切换逻辑。
- Host Config `enableBotManageInStandard` 默认 false。开启后在 agent/created 和 agent-preset/selected 中仅匹配公开 `ctx.agentPresets.composedPreset(agent.ctx) === 'standard'`，为该 Agent 注册同一工具；不修改 standard preset，不扩散到 minimal/其它非 Bot preset/无 preset 会话。不能使用 session.header.agentPreset：header 仅代表创建时选择，空白会话可切换，冷恢复使用持久选择投影（`packages/preset/agent-preset-registry/src/session.ts:1-13`）。composedPreset 查询当前实际挂载组合（同包 `src/index.ts:314-318`）。覆盖启用后新建、冷恢复及空白选择事件；启用时不扫描并追溯已有 live Agent。Host 同样持有 Agent disposer，双 owner 清理。
- 新增精确 rc.2 devDependency `@deepseek-ai/dsh-user-approval` 只供测试使用，生产通过 tools 自带审批桥接，不新增其 runtime import/peer。scope 新增 runtime import，保留精确 rc.2 dev 并补兼容 peer。测试使用公开 ApprovalService、真实 Session 的 open turn、公开 ToolRuntime、正式 Registry 与真实 JSON 后端；preset 激活采用 double。运行结果及验证边界见 [T07 验收报告](acceptance/P1-T07.md)。

## T06：每 Bot 记忆服务、Agent 工具与静态提示词

- 正式实现位于 `packages/dsh-bot/src/host/memory/{service,tools,prompt}.ts`。Host-only `dshBots.memoryFor(botId)` 从已有 `dsh_bot` 域创建绑定 Bot 的服务门面；所有操作经过注册表队列，执行时确认 Bot 仍存在，Host 卸载先排空已接受操作再关闭域。不另开领域、不从 spike 导入，也不新增 Remote 端点（UI 契约留给 T09）。服务直接复用 T03 的严格 schema、2 KiB UTF-8 限制、词法检索、归属校验和持久化。
- `defineTool`、`ToolRunContext`、`ValueSchemaSpec` 均来自公开 `@deepseek-ai/dsh-tools` 根入口。四工具为 `memory_save/search/list/forget`；参数不含 botId/source，业务层 strict schema 还拒绝隐式开放工具根对象中的额外键。返回规范值分别为 `{id, deduplicated}`、MemoryRecord 数组、MemoryRecord 数组、null；`output.render` 仅渲染结果。工具闭包同时绑定服务与 Agent，保存来源为真实 `owner.session.id`、`by:'model'` 和当前时间，取消信号在队列实际执行前复查。开始持久写入后不承诺取消回滚。来源：`docs/cookbook/adding-a-tool.zh.md`；`core/tools/src/schema.ts:483-600`，`core/session/src/index.ts:546`。
- 每个 preset 的 `agent/created` 回调读取最新记忆一次，再在原有双 owner `agent.ctx.effect` 内注册工具与 section，并由插件保存 disposer。Agent 销毁或插件卸载均清理；读取期间卸载不会补注册迟到资源。`bot.memory.enabled=false` 不读取记忆、不注册工具和 section。Bot 配置沿用 T05 的代际快照语义，存活旧 Agent 的 memory 开关与 prompt 不因 Bot 编辑自动改变。
- `snapshot(injectLimit)` 在一个队列槽内同步分页，候选顺序为全部置顶、最近 injectLimit 条非置顶；各组沿用 updatedAt 降序、id 升序，置顶不占普通条数、不重复。格式化后总 JS UTF-16 长度（包括说明与截断标记）不超过 `maxInjectChars`，默认 4000；不切开有效 surrogate pair。预算不足时按该顺序逐条打包，放不下的整条略过，继续尝试后续较短记录；为固定英文尾行 `[N more memories available via memory_search]` 预留空间，N 为本次候选中未注入的整条数量（不含 injectLimit 之外的记录）。只有单条置顶连同标题本身就超出总预算时，才按 Unicode 码点缩短内容并重新 JSON.stringify，保留闭合引号/转义，并加 `[truncated]` 标记；该条不计入整条遗漏数。极小预算不足以容纳完整尾行时返回空文本；没有半截 JSON、说明或尾行。故“全部置顶”表示全部参与候选，不能保证超出总预算的置顶全文都可注入。空记忆或零预算不注册空 section，工具仍可用。
- `systemPrompt.section({name:'dsh-bot:memory', order, text, interpolate:false})` 只注册静态字符串，不为记忆增加 assembly 监听器。关闭插值保证记忆中的 `{{...}}` 原样保留；保存、删除或后续工具查询不重算现有 Agent 的提示词。来源：`docs/subsystems/system-prompt.zh.md:44-70`；`core/system-prompt/src/index.ts:131-164,478`。Host Config 新增 `memorySectionOrder` 默认 100（校验 `0 < order < 800`，位于 persona prefix 0 与首个工具策略 PTC_ONLY 800 之间），`maxInjectChars` 为非负安全整数，`memoryListLimit` 默认 20、范围 1–200。memory 工具若在 Bot deny 列表中则不注册；继承工具继续使用 restrict，因为 rc.2 不允许 restrict 同层工具。
- **宿主语义限制：** persona 的 `complete:true` 会令该 persona 成为唯一有效 section，记忆 section 也会被宿主遮蔽；本实现保留 DSH 的 complete 契约，不改写 assembly 绕过它。要同时注入记忆，应使用普通 persona prefix/suffix。当前快照采用词法、时间和置顶选择，不调用模型生成摘要，也不实现向量检索。
- 依赖：`dsh-tools` 新增兼容 peer（已有精确 rc.2 dev），因为正式 Host 新增其 runtime import；system-prompt/agent 仍是类型导入。测试新增精确 rc.2 dev：agent-loop-testkit、llm-mock-server、llm-deepseek-api-key、session；适配器只连接测试中的 127.0.0.1 mock，dummy key 不用于真实服务。Windows 原生路径边界沿用 T02，未修改 install hook 策略。

本轮运行结果与复现命令见 [T06 验收报告](acceptance/P1-T06.md)：评审补充后产品 145 tests、strict/build/lint 与 check:spikes 均通过；真实 AgentLoop 经 loopback HTTP mock 执行 memory_save，新 Agent 的实际请求含记忆，旧 Agent 后续请求保持原系统提示。评审补充另有真实隔离 profile 的空闲会话跨 Host 冷恢复证据（见下节），不把它扩大为恢复后模型请求或 Desktop/UI 验收。

### T06 评审补充：去重、秘密保护与恢复语义

- `MemoryStore.saveUnique` 在同一个 Domain 的共享写队列内完成匹配与落盘，因此不同 BotMemoryService / MemoryStore 实例的并发保存仍串行。对同 Bot 的内容按 **NFKC → trim → 连续空白合并为一个空格** 比较，不转小写、不做语义相似推断。命中时返回原 id / `deduplicated:true`，updatedAt 严格递增，tags 按已有顺序取并集，pinned 做 OR；保留原 content/kind/source/createdAt。新记录返回 `deduplicated:false`。既有历史重复不自动批量合并或删除，匹配多个时选 createdAt 最早、id 最小的记录。本锁仅覆盖同一 Host/Domain，沿用 T03 不支持跨 Host 并发写同一 JSON 域的边界。
- 新增 `memory/rejected` 到 DshBotErrorCode、公开 RemoteErrorDetailsMap 和本文错误表。只在可信 source.by=model 的服务保存入口执行检查，早于业务 schema 解析和去重，避免超长错误回显密钥，也避免模型借命中用户手工记录来改变 tags/pinned。检查 content 及 tags 的 NFKC 文本：`sk-` 后至少 20 个字母/数字/下划线/连字符，`ghp_` 或 `github_pat_` 后至少 20 个字母/数字/下划线，`xoxb-`/`xoxp-` 后至少 20 个字母/数字/连字符，`AKIA` 加 16 个大写字母/数字，以及 `-----BEGIN … PRIVATE KEY-----`。短前缀说明和 PUBLIC KEY 不拒绝。这是保守签名匹配，有误报/漏报可能，不保证识别所有凭据，也不扫描或迁移已存数据。手工 `by:user` 路径不受此策略限制，T09 应另行选择允许并提示的交互。
- rc.2 ToolRuntime 只将 `HarnessError` 转成结构化 error.info.code（`core/tools/src/index.ts:662-665`）。因此工具适配层仅把 `memory/rejected` 转成公开 `@deepseek-ai/dsh-llm` 根入口的 `HarnessError(message,code)`，不保留带原始输入的 cause；模型可见文本也包含固定 `memory/rejected`。服务/未来 Remote 仍抛 DshBotError，契约错误码不变。没有假造成功返回或仅靠描述警告。

**冷恢复与 KV cache：** 同一个仍存活 Agent 的重复 resolve 使用现有对象，不重算记忆；Host 重启后或 Agent 销毁后冷恢复则会重算。SessionController 的 `resumeObserved` 读取持久 header 中的 preset id，重新 compose/mount 当前稳定 id 的定义，再调用 agents.resume；恢复也经过 `agent/created`，本插件不按 source 跳过，因此从当前存储读取新快照，而非恢复最初的 memory 文本。来源：`api/session-controller/src/agent.ts:387-401,420-444`，`core/agent/src/index.ts:192-202,536-555`。稳定 id 冷恢复还可能采用更新后的人设/开关配置，沿用 T02/T05 语义。

已实测：扩展后的 composer-profile 在同一隔离 profile 启动两个独立 Host。第一进程保存记忆、新建 Agent、再保存另一条记忆，验证其快照不变并 flush；第二进程 resolve 同一个 sessionId，原先不是 live Agent，组装的 memory section 已包含两条记录。该测试没有发模型请求。恢复后的下一次真实请求如何持久化新 system/message 由 DSH AgentLoop 负责：`core/agent-loop/src/agent.ts:407-424` 调用 `SystemPromptProjection.project`，`runtime-context.ts:98-115` 按是否新 series、provider 的 in-history 能力决定替换或追加系统消息。插件不修改历史日志或直接操作 KV cache。**保证仅为同一存活 Agent 的 memory section 稳定；不保证跨冷恢复前缀相同、不保证提供商缓存命中率。** 本轮 HTTP mock 验证了存活 Agent 的 wire system 稳定，未将空闲冷恢复结果称为“冷恢复后继续请求/缓存命中”验证。

**T09 提示约定：** 当 `bot.memory.enabled && bot.persona.complete === true` 时，应在 Bot 编辑器、记忆页显示非阻断提示：“完整人设会覆盖记忆提示词；记忆工具仍可用。要自动注入记忆，请关闭完整人设模式。” 英文对应 “Complete persona overrides injected memory. Memory tools remain available. Disable complete persona to inject memory automatically.” UI 应从 get/list 返回的 BotRecord 推导并本地化，不把此配置标记为 preset broken/missing，也不禁用开始聊天。当前 status 的职责仍是 preset 可用性，本次不改其 wire shape；若后续需要集中诊断，可经契约版本化增加独立 warnings（例如 memory/prompt-suppressed），不能复用 broken。上述是交给 T09 的 UI 设计约定，本轮未实现/验收 UI 提示。

## T05：运行时模板、Agent 策略和技能目录（2026-10-18）

- `composeBotPreset(bot, ctx)` 默认使用 Host registry Config，亦接受显式第三参数供注册表启动和测试调用；异步调用公开 `agentPresets.readDocument(bot.template)`；用 `@deepseek-ai/cordis-plugin-include@1.0.10` 的 `entryListSchema` 和 `js-yaml@4.1.1` 解析，再调用 registry 根出口 `entryListProblem` 校验。`!!js` 保持 `{__jsExpr}`，不求值、不转字符串。锁定模板原文仅放测试 fixture，并校验 SHA256；正式代码无 vendored 模板、无同步脚本、无 spike import。来源：`preset/agent-preset-registry/src/index.ts:213-229`、`src/definition.ts`；`vendor/include/src/index.ts:9-23`。
- persona 顶层行必须唯一，完整替换其 config 为 Bot 的 prefix/suffix/complete；minimal 原有 `complete/includeRuntimeContext` 不暗中覆盖 Bot 输入。standard 修改唯一的顶层 skill-filesystem 行，保留其它 provider 配置并替换 `customSkillDirs`；minimal 原模板没有该行，因此补一行。拒绝嵌套/重复技能 provider 和任意层已有 bot-context，避免健康列表掩盖重复绑定。不会把整棵模板包进额外 `cordis:group`。来源：`bundle/web-app/presets/{standard,minimal}.patch.yml`；`skill/skill-filesystem/README.zh.md`。
- Host 在创建、复制、恢复存量 Bot 与 reconcile 时递归创建 `<dataDir>/bots/<id>/skills`；模板读取与目录准备在注销旧 preset **之前**完成，失败为 `bot/preset-failed` 且保留 cause。删除、失败回滚和复制均不删除/复制技能内容，避免覆盖用户文件。存储地址仍由 `storageDomain` 配置决定。
- 新增公开本包子路径 `dsh-bot/bot-context`，行 config 只有 `{botId}`。注册表的非 Remote 同步 `presetBot(botId)` 返回激活候选/当前 lease 的深克隆；插件在 apply 捕获策略，避免在持有写队列的 register 中再次排队 get 造成死锁。lease 同时保存 Bot 快照；失败回滚恢复旧定义和旧策略；status 比较配置时忽略持久化时间戳。
- scoped `agent/created` 通过 `agent.ctx.effect` 绑定只读 Bot 身份及 `tools.restrict({deny})`，同时由 Agent 和插件生命周期清理（见本节评审补充）；`getBotBinding(agent)` 供后续 T06 读取。未知、同层和保留工具（如 `run_code`）沿用 DSH 的拒绝语义，拒绝创建而非静默忽略。有效工具限制只作用于该 Agent；**preset healthy 不等于任意 deny 名称都能创建会话**。来源：`core/tools/src/index.ts:1065-1125,1170-1226`、`core/agent/src/runtime-types.ts:248-261`。
- T02 未实测独立 Bot model，且 rc.2 没有 `dsh-agent-model` 包。Host `agentDefaultModel` 是共享默认，不能通过新增 preset 内同名服务改变 SessionController。T05 使用公开 `system-prompt/assemble` / `agent/request` waterfall 的 `prepend:true`：仅在没有 `agent.session.requestHeader()` 且公开 `sessionProjections.stateOf(session,'modelSelection').pending` 为空时，用 Bot model 作为初始默认；每次 assembly 捕获同一选择供 request 使用，省略 reasoningEffort 时清除继承值。显式会话选择及历史请求优先，未指定 Bot model 时完全沿用 Host。不能调用 `sessionController.selectModel` 来初始化 Bot，因为它还会保存共享默认。来源：`core/agent/src/model-selection.ts`、`api/session-controller/src/agent.ts:289-340`、`src/commands.ts:157-182`、`src/model-selection-projection.ts`。运行验证包括真实空闲 Agent 的提示词变量与请求路由 waterfall，**不等于实际模型请求或回复验证**。
- 真实 T05 profile 暴露 T04 的 Remote 注册竞态：`typert-loader` 自动发现 `exports['./typert']` 后注册，而 Host apply 也手动注册，先后顺序会造成 `package face "dsh-bot#host" is already registered`。现在导出改为 `dsh-bot/host-contract`，保留 Host `ctx.effect(() => ctx.typert.register(TYPERT))` 为唯一 owner；Client `/remote` 不变。不禁用宿主 loader、不吞重复错误。来源：`typert/loader/src/index.ts:39-40,399-448`。原 `dsh-bot/typert` 调用者须改用新路径。
- 依赖：registry 根出口 `entryListProblem` 和 llm 根出口 `ReasoningEffortId` 是新增 Host runtime import，因此新增相应兼容 peer，dev 均精确 rc.2；include/YAML 作为独立依赖。session-projection、api-session-controller 仅类型 dev，scope 仅测试 dev。Client 产物不包含新增 Host 模块。

本轮实际命令、运行证据与边界见 [T05 验收报告](acceptance/P1-T05.md)。DSH 升级须复核模板结构、entry-list 表达式、模型 waterfall 顺序与 Remote 注册所有权。

### T05 评审补充：双 owner、模型机制选择及模板诊断

生命周期按 `packages/preset/agent-preset/skills/cordis-plugin-development/references/practices.md` 的 Principles 2 / Stability 每 Agent 条款修订：插件自己的一个 effect 保存 `Map<Agent, disposer>`；每个 Agent 的绑定、restrict 和两个模型监听器统一放入一个 `agent.ctx.effect`。Agent 先销毁时清除 map 项；插件先卸载时移除创建监听器，再释放全部 Agent disposer；重复清理幂等。异步目录校验返回后检查插件是否停止，不注册迟到资源；已进入 assembly/request 的校验若遇到插件卸载，也不再覆盖下游结果。

**注销 preset 不等于卸载旧代际。** rc.2 registry `src/index.ts:81-100,148-151,264-277` 将代际标记 retired，只有 users=0 才 dispose。真实 profile 验证中，更新 Alpha 为 deny=[] 后，旧 live Agent 仍是同一个对象，仍绑定 alpha、保持旧 persona，read 仍不可见；新 Agent 的 read 可见且 persona 更新。测试对象是仍在 Host 中存活的 idle Agent，没有发送模型 prompt；没有声称已测正在流式生成的 turn。显式卸载 bot-context 插件则必须释放限制，这是双 owner 的既定行为，与保留代际不同。

模型设置的较弱公开机制调研（路径相对锁定参考源码）：

| 候选 | 核实结果 / 未采用原因 |
| --- | --- |
| `sessionController.create` 参数 | `api/session-controller/src/types.ts:287-305` 只接受 workspaceId/cwd/sessionId/agentPreset，没有 model/selection；不能传未声明参数 |
| 直接 `agents.create({agentOptions})` | 适用于自行拥有创建入口的调用者；Bot 插件必须覆盖宿主标准选择器经 SessionController 创建的 Agent，不能替换该入口或修改只读 options |
| `sessionProjections.stateOf(session,'modelSelection')` | `session/session-projection/src/index.ts:313-329` 明确返回只读派生状态；没有供插件设置选择的 setter，不能直接改返回对象 |
| append 已有 `model/selection` 事件 | Controller 的 `selectionFor` 在安装时只读取一次 pending 并持有私有 picked 引用；`composeAgent` 又先安装 selection、再 mount preset。单纯在 agent/created append 不会更新已安装引用（`api/session-controller/src/agent.ts:289-340,387-401`），所以没有这样写事件 |
| `sessionController.selectModel` | 公开方法可更新会话，但还异步调用 `agentDefaultModel.saveSelection` 保存共享默认；没有关闭该副作用的参数（`src/commands.ts:157-182`）。不适合作 Bot 私有初始默认 |
| `agentDefaultModel.currentSelection/saveSelection` | 前者返回拷贝，后者写拥有该服务的 profile 配置；Controller 持有 Host 服务，preset 内另建服务不会改变它（`core/agent-default-model/src/index.ts:67-99`） |
| `systemPrompt.variables` 或再次 `installModelSelection` | 单纯 variables 贡献仍会被 Controller 的 assembly waterfall 覆盖；`installModelSelection` 也是 assembly/request/pre-step 监听器组合，未开放替换 Controller selection ref 或这两项的 prepend 选项（`core/agent/src/model-selection.ts:82-147`），不是更弱的会话 setter |

因此锁定 rc.2 保留 **仅变量与路由** 的 `system-prompt/assemble` + `agent/request` 外层 waterfall。它不增删 section、context、tool 或文本；先等待 next，再保留其整个结果，只覆盖当前 Bot 初始选择的 provider/model（请求另处理 reasoningEffort）。单测同时挂载真实 `installModelSelection` 和另一贡献者，逐一验证 sections/contexts/tools 引用、其它变量、扩展字段、请求 maxTokens 都保留；显式会话选择/历史优先及卸载均有覆盖。风险是公开 waterfall 的顺序与字段语义会随升级变化，第三方更外层监听器仍可能再改路由；升级必须重跑组合测试。未访问 Controller 的私有 selections/agents 状态。

bot-context 新增注入 `llm`，通过公开 `llm.listProviders()` / `llm.listModels(provider)` 校验将实际采用的 Bot route；失败抛 `DshBotError('bot/preset-failed', ...)`，包含 botId/provider/model/原因并保留 cause，不回退 Host 模型。检查发生在 Agent 创建及采用初始 Bot 模型的 assembly/request，以捕获创建后 provider 消失；显式选择或历史路由优先时不验证未使用的 Bot 默认。与 GUI 的目录选择政策一致，仅接受 provider 广告目录内的模型：DSH core 本可路由未列出模型，此处选择明确拒绝而非猜测（`llm/llm/src/index.ts:251-261,711-740`；`api/session-controller/src/catalog.ts:modelAvailable`）。目录查询可能由适配器执行远程元数据请求，存在延迟/失败；目录可用不证明凭据有效或模型回复成功。真实 profile 用公开 `LlmAdapter` 注册仅目录 fixture，stream 永远抛错并计数，最终 streamCalls=0；不存在的 provider 和 model 均在新建 Agent 时明确拒绝。

**模板跟随运行中宿主。** Bot 每次启动/创建/更新组合时读取当前 DSH 的 standard/minimal；宿主升级或模板编辑可能改变之后生成的 Bot 行为，测试 fixture 的 SHA256 只锁定回归输入，不能锁定生产模板，也不在生产读取。已挂载代际不会因一次 status 查询被替换。`status()` 每次按不同模板做一次 `readDocument`，失败返回 broken 与具体原因（即便旧代际仍健康或启动未注册成功），恢复后重新查询可清除该临时诊断。单测覆盖启动读失败、运行后读失败、修复和查询不注销旧 preset。

真实跨 preset 探针已新增原生 standard Agent：没有 Bot binding、read 可见、无私有技能、提示词变量和请求路由均为 Host 默认。测试 fixture 复制到隔离 profile 运行，从宿主加载 `dsh-agent` 的公开 helper；不能从正式包的 dev-only agent 副本构造 scope carrier，否则不同 scope 模块的私有 Symbol 会使测试分发错误地扩大到全局。初次失败证据保留，最终以正确宿主模块的 probe 为准。

## T04：注册表、严格 Remote 契约与关闭协调（2026-10-18）

本节沿用 T02/T03 的锁定版本；实现与完整验收见 `docs/acceptance/P1-T04.md`。新增正式代码均位于 `packages/dsh-bot/`，没有从 `spikes/` 导入。

- `DshBotRegistry` 注册 `ctx.dshBots`，`static inject = ['storageDomain', 'agentPresets']`。读写统一排队；稳定 preset id 默认为 `bot-<id>`。更新先等待旧 disposer，再注册候选并检查 `list().broken`，健康后才提交 BotStore；失败清理候选、恢复旧定义。记录尚未提交，因而无需覆盖原记录或改变其时间戳。补偿失败返回 `bot/rollback-failed`，置 failed 闩锁；读操作仍可用，下一次写入在同一队列内先 reconcile：对照 Store 与 `agentPresets.list()`，清理本实例持有 disposer 的多余、broken、缺项或与记录不同的定义，重注册所需定义，全部健康才清除 failed 并执行原写入。失败仍返回 `bot/unavailable`，后续写入可再重试。只凭前缀不能认定所有权，不会注销其它插件的同前缀 preset；外部同 id 冲突不能自动抢占。
- `agentPresets.list()` 会对等待依赖的行调用 Host `loader.await()`，不能在 Host Loader 行自身的激活中等待（只读源码 `packages/preset/agent-preset-registry/src/index.ts:127-145`）。Host 入口显式 inject `loader`，立即提供 guard service，在 Loader settled 后后台初始化；未就绪时调用返回 `bot/unavailable`。逐个存量 Bot 注册失败或 broken 只记录该 Bot 状态，继续其它 Bot，仍允许修复或删除；日志包含 `preset startup failed bot=<id>` 与原因。整个存储打开失败才属致命启动失败：清理已得资源，保留 service 返回 `bot/unavailable`，日志 `startup failed bot=*` 附领域/记录校验原因。只有初始化结束才记录 loaded；它不意味着每个 Bot 都健康。
- `@Remote('delete')` 让 Host 的 `remove()` 在 wire 上叫 `dshBot/delete`；严格描述符同时声明 `implementation: 'remove'`。**真实 Node Gateway Client `$mount` 拒绝名为 `remove` 的方法**，因为它与 `RemoteNamespaceService` 自身的 `remove` 方法冲突。公开源码依据：`packages/api/gateway/src/client/index.ts` 的 `RemoteNamespaceService.assertMethodAvailable` / `remove`；Host 实现映射见 `packages/typert/protocol/src/types.ts` 的 `InvocationDescriptor.implementation` 与 `packages/api/gateway/src/index.ts` 的 `callReceiver` 分派。没有修改宿主，也没有覆盖 Client 内部方法。
- Client 七个业务端点为 `list/status/get/create/update/duplicate/delete`，Host 对应 `list/status/get/create/update/duplicate/remove`。`status()` 返回 `{ id, presetId, preset: { state: 'ok' | 'broken' | 'missing', reason? } }[]`，由同一严格 Zod spec 派生 Host/Client 签名和描述符；查询实时 roster，不持久化运行状态。Client 必须使用返回的 presetId，不得自行拼接可配置前缀。现有 CRUD 返回值保持不变。Client 调用删除必须传两个参数：`ctx.remote.dshBot.delete(id, options)` 或 `ctx.remote.dshBot.delete(id, undefined)`。rc.2 Gateway 的 `prepareInvocation` 按描述符数量严格检查 JS 实参数量，不会因为 `acceptsUndefined` 自动补省略的尾参数（`api/gateway/src/client/index.ts:499-518`）。Host 直接调用仍可省略 options。
- 单一 Zod spec 派生 Host/Client 参数及结果类型、严格描述符；Host 用公开 `ctx.typert.register(TYPERT)`，Client 在 effect 内等待 `$mount(TYPERT_REMOTE)`。`DshBotError` 移到 Host 模块并继承真实 `RemoteError`，保留原错误码、name/cause；新增 `bot/preset-failed`、`bot/rollback-failed`、`bot/unavailable`。业务错误 details 使用空对象 `{}`，不可用 undefined；rc.2 Connection 的失败帧要求 details 为对象，丢失该字段会被判为无效 carrier 响应并折成 `gateway/internal`。
- Client 仅内联公开无状态 `/remote-info` 工厂和本包共享 schema/contract；Cordis、Zod、React 使用平台模块。构建按 canonical path 精确允许该工厂，拒绝 Host、spike 和其它依赖实现。protocol 因 Host runtime import 增加 peer+精确 dev；loader、gateway、connection、typert-registry 仅类型/测试用途为 dev。Schemastery 使用独立普通运行依赖，无共享 resolver 状态。
- Cordis `Fiber._unload()` 并行启动兄弟 effect 的 disposer（`vendor/cordis/src/fiber.ts`）；仅在 registry disposer 等待队列不能阻止 Store 的独立 effect 提前关闭域。`openBotStores` 新增可选 `beforeClose`，registry 用它先停止接收并排空已接收的 API 操作，再让 Store 标记 closing 和关闭。自动卸载与显式 close 仍共享同一个 Promise。已添加“挂起 create + 已排队 update + unload”的故障测试。
- `dsh_bot` 领域新增 `registry_state` 表保存 examples 的 pending/complete 标记；仍为 schema version 1 的加表扩展。官方 JSON parser 对缺失的声明表视空（`packages/storage/storage-json/src/format.ts`），旧 T03 bots/memories 记录保持原样；pending 初始化会只补缺失示例，不覆盖已写记录。complete 后即使删空也不再种例；不支持用旧版写入器降级回写后保持新表。
- `dataDir` 默认 `$DSH_HOME/dsh-bot`，只作为后续技能目录配置，不改变 storageDomain 的后端地址。当前 composer 是 persona 最小占位，尚不实现 standard/minimal 模板、模型、技能或工具限制（T05）。`duplicate` 复制 Bot 配置，不复制记忆；`remove` 默认清记忆，显式 false 保留原 botId 的记忆，同 id 重建会重新关联这些保留记录。沿用 T03 非跨表事务边界：记忆删除途中失败可能已删除部分记忆，Bot 和 preset 恢复后可重试。
- `dsh-bot/changed` 在提交后通过 `ctx.parallel` 发布 Host 事件，不等待监听器，避免监听器重新读取时阻塞写队列；监听失败不改变已提交结果。事件不进入宿主的 Remote 白名单。T08 沿用成功修改后 refetch、挂载/显示/connection reset 刷新、低频轮询方案；本任务没有实现或声称即时跨 Client 推送。
- Remote 编辑通过 `null` 清空 `avatar/model/defaultCwd/order`，wire schema 保留 null，Host 再规范化为 undefined 后执行原有 Store 更新。省略字段保持原值；Host 直接调用仍支持显式 undefined。HTTP 的 JSON.stringify 会丢弃 undefined 属性，Client 直接传 `{avatar: undefined}` 不会清空，必须使用 `{avatar: null}`；严格 codec 的参数 schema 并不会自动在官方 Client 发包前执行。单测覆盖四字段、必填字段 null 拒绝及落盘重开，真实 HTTP 验证头像、默认目录、order 清空后读回均无对应属性。

Remote 可用性边界：上述 `bot/unavailable` 以 Host apply 已执行、Client contribution 已 mount 为前提。Client 未 mount 时 `remote.dshBot` 不存在（四轮真实 profile 均验证）；Host 根本未加载/依赖未满足时，若仍有 descriptor，Gateway 找不到 receiver 返回 `gateway/service-unavailable`（源码 `packages/api/gateway/src/index.ts:810-817`），不经过 Bot guard。T08 应把 namespace/服务缺失统一呈现为“Bot 服务尚未就绪或加载失败”，保留错误详情和重试入口，不显示成空 Bot 列表。损坏存储需修复数据/配置并重启；写前 reconcile 不会自动重开致命失败的存储。

插件热替换后的 `gateway/definition-unavailable`（#86，2026-12-07）：DSH 运行中通过插件管理器换掉 DSH-Bot 时，旧版的严格定义随 effect 撤回（`@deepseek-ai/dsh-typert-registry` 0.2.1-rc.2 `DescriptorStore.withdraw`），但 `hasSeen` 仍记得该端点；新版定义在重启前没有注册时，Gateway `resolveDescriptor` 拒绝 SRC 回退并抛 `TypertGatewayError("gateway/definition-unavailable", …)`（`@deepseek-ai/dsh-api-gateway` 0.2.1-rc.2 `lib/index.js`）。它继承公开 `RemoteError`，Client 读到的 `code` 不变，用户桌面截图中 Bots 页底部显示的就是这个 code。插件在同一进程内重新加载（例如配置变更）时，定义会先撤回再重新注册，期间的一次读取也会得到这个 code，之后立即恢复（#87 评审中，用锁定版本 Gateway 和真实 `dshBot/list` 定义在进程内验证过）；换版本后未重启时则一直失败，只有完全退出 DSH 再打开才行。因此 Client 的轮询目录记录同一 code 连续失败的次数（`CatalogError.failures`），`src/client/restart-required.ts` 在连续两次失败后才提示「如果刚更新过插件，请完全退出 DSH 后重开」，并继续自动重试。`dsh-bot`（Bot、活动、记忆）与 `dsh-bot/groups` 分别通过 `ctx.typert.register` 注册（`src/host/index.ts`），可能只有一个被撤回，所以页顶提示汇总各项读取，暂停提交则只看该操作所依赖的服务（`PageRestart.bots` / `.groups`）。侧栏 Bot 对话列表平时只通过 `catalog.observe` 被动订阅，不会自己读取；列表打开且目录读取失败时，它临时取得 `catalog.subscribe` 轮询租约，恢复后释放。原生插件管理器安装完成时会返回 `application: "restart-required"` 并在自己的对话框里提示，但这只是插件管理器 Client 的内部 UI store 状态，不是其他插件可读取的服务，所以 Bots 页按错误码判断，不读取插件管理器状态。

删除与历史会话：删除 Bot 不删除历史会话，但其 preset 不再可解析，底层查询/新建为 `agent-preset/not-found`。**冷恢复经 SessionController 在 rc.2 实际返回 `gateway/internal`，message 含 `Unknown agent preset: <id>`**；这是 T02 的跨进程实测（[第 1 节](spikes/P1-api-spike.md#1-动态-preset更新和重启)）和 `packages/api/session-controller/src/agent.ts:235-256` 的 catch 包装，不应写成冷恢复直接返回 not-found。仍活跃的 Agent 保持旧代际；重建同 id 后可恢复，使用当前定义而非历史快照。本轮只新增真实缺失 preset 查询验证，没有重新创建/冷恢复会话。

T08 文案方向：仅 `ok` 启用“开始聊天”，用 status 返回的 presetId；`broken/missing` 显示“此 Bot 暂不可用：{reason}”，提供编辑修复、删除和刷新。删除确认提示“删除后，依赖此 Bot 的历史会话将无法恢复；历史记录不会一并删除。”更新提示“活跃会话继续使用原配置，新会话及重新恢复的会话使用当前配置。”读取 list/status 需统一刷新并处理两次查询之间的变更；状态为瞬时快照，发起会话仍需处理缺失/无效 preset 错误，不能只依赖禁用按钮。国际化文案和真实 UI 由 T08 实现。

验证范围：真实隔离 Web profile 中通过已鉴权 Node Gateway Client 测试正式 bundle；未启动模型会话、Desktop 或浏览器。评审后 `.dsh-dev/t04/run-2026-10-18T17-43-46.125Z-58357/summary.json` 记录四次 Host 启动、74 项检查全部 PASS，包括自定义 `review-` 前缀状态、示例健康、删除后缺失 preset 的错误码和致命启动失败的 Remote `bot/unavailable`。存量坏 Bot 隔离、自愈失败/重试、清理 owned orphan/保留外部同前缀定义由单测验证。具体命令和证据见 T04 验收报告。

参考源码根目录：`~/ai-workspace/deepseek-harness`（只读），锁定 tag：`dsh-v0.2.1-rc.2`。下表完整路径均相对此目录；同一单元格内的短文件名与其前方的 `src/index.ts` 同目录。

T00 仅建立依赖与 API 索引。下列包的名称、版本及根入口导出已核对源码 manifest；五个 DSH 包另经 `npm view <包名>@0.2.1-rc.2 name` 核实存在。Cordis `4.0.5`、Schemastery `3.18.5` 与 vendor manifest 及 T00 npm `latest` 查询一致；开发依赖仍使用精确版本，DSH peer 使用 `>=0.2.1-rc.2 <0.3.0`，Cordis peer 使用 `^4.0.5`。

“源码已核实”仅表示可在锁定版本中找到公开入口和声明，不表示本项目已通过宿主加载、作用域隔离、热卸载、Remote 或 UI 运行验证。运行行为由 T02 spike 及后续任务补充证据。

| API | 包 | 源码路径 | 用途 | 核实状态 |
| --- | --- | --- | --- | --- |
| `Context`、`ctx.effect` | `@deepseek-ai/cordis@4.0.5` | `vendor/cordis/package.json`；`vendor/cordis/src/index.ts`、`context.ts`、`fiber.ts` | 插件上下文与资源生命周期；effect 收集 disposer 并在卸载时清理 | 包与源码入口已核实；项目运行待验证 |
| 默认导出 `Schema` | `@deepseek-ai/schemastery@3.18.5` | `vendor/schemastery/package.json`；`vendor/schemastery/src/index.ts` | 声明 `Config`、校验参数和默认值 | 包与源码入口已核实；项目运行待验证 |
| `defineTool`、`ctx.tools.register`、`ctx.tools.restrict` | `@deepseek-ai/dsh-tools@0.2.1-rc.2` | `packages/core/tools/package.json`；`packages/core/tools/src/index.ts`、`schema.ts` | 定义和注册 Bot 工具、限制 agent 可见工具 | 包与公开导出已核实；作用域与注销行为待 T02 |
| `PresetDefinition`、`ctx.agentPresets.register` | `@deepseek-ai/dsh-agent-preset-registry@0.2.1-rc.2` | `packages/preset/agent-preset-registry/package.json`；`packages/preset/agent-preset-registry/src/index.ts`、`definition.ts` | 动态注册 Bot preset；返回异步注销函数 | 包与公开导出已核实；组合、更新与代际行为待 T02 |
| `defineDomain`、`domainTable`、`ctx.storageDomain.open` | `@deepseek-ai/dsh-storage-domain@0.2.1-rc.2` | `packages/storage/storage-domain/package.json`；`packages/storage/storage-domain/src/index.ts`、`spec.ts`、`domain.ts` | 声明 Bot/记忆存储领域，打开后由调用方负责关闭 | 包与公开导出已核实；后端与持久化行为待 T02 |
| `PromptSection`、`ctx.systemPrompt.section` | `@deepseek-ai/dsh-system-prompt@0.2.1-rc.2` | `packages/core/system-prompt/package.json`；`packages/core/system-prompt/src/index.ts` | 按作用域与顺序注入记忆提示词片段，返回 disposer | 包与公开导出已核实；agent 隔离与顺序待 T02 |
| `Agent`、`AgentRegistry`、`ctx.agents` | `@deepseek-ai/dsh-agent@0.2.1-rc.2` | `packages/core/agent/package.json`；`packages/core/agent/src/index.ts`、`types.ts`、`runtime-types.ts` | 读取活跃 agent、使用公开 agent 上下文和生命周期类型 | 包与公开导出已核实；组合运行待 T02 |
| Remote namespace 与 Client slot 接入 | 待 T02 按公开导出确认并补充 | 待 T02 补充 | Host 方法调用、Bot 页面与会话徽标 | 未核实；T00 不建立运行结论 |

后续核实每个 API 时补充使用的符号、准确源码位置、依赖注入、返回值与 disposer、作用域限制、验证命令、结果和证据路径。DSH 升级须逐条复核。

已发现的待验证细节：锁定源码中 `agentPresets.register` 返回 `Promise<() => Promise<void>>`，且相同 ID 已注册时会抛出 `Duplicate agent preset`（`packages/preset/agent-preset-registry/src/index.ts:81-85`）。T02 必须验证“同 id 更新 preset”的可行顺序，不能直接把计划中的“先注册新代际再注销旧的”当作已支持行为：

- 同 id 先等待旧 preset 注销完成，再注册新定义：验证空窗期对列表、并发创建新会话及已有会话的影响，并验证新注册失败时恢复旧定义的可行性。
- 使用带版本后缀的新 id：验证先注册新 id、切换 Bot 到 preset 的映射、再注销旧 id 的顺序，以及旧会话引用、UI 选择和旧版本清理的影响。

以上均为待验证候选方案，T02 需记录运行证据后再确定实现。

依赖共享与 manifest 规则来源：`docs/user/develop/basic/publish.zh.md`。需要宿主共享实例的包同时放入 `peerDependencies` 与 `devDependencies`；bundle manifest、Client 打包与实际激活属于 T01 及后续任务。

Schemastery 当前仅预备用于常规 Config schema，没有共享自定义 resolver 注册表的需求；按上述规则及官方 `packages/preset/persona/package.json` 将 Schemastery 放入普通 `dependencies` 的用法判断，T00 不新增 Schemastery peer，保留精确 devDependency。引入运行时 Config 时按需补普通运行依赖；若后续需跨宿主共享 `Schema.extend()` 注册状态，再复核并增加 `^3.18.5` peer。

## T01：最小 bundle（2026-10-18）

本次只实现 Host 生命周期日志与输入区徽标，不实现 Bot 注册表、Remote 或其他 T02 API spike。下表路径仍相对只读参考源码。

| API / 契约 | 准确来源 | 本项目用法与验证边界 |
| --- | --- | --- |
| `dsh.bundle.patch`、exports / files、peer / dev | `docs/user/develop/basic/publish.zh.md`；`packages/preset/agent-preset/skills/cordis-plugin-development/references/host-plugin.md` | 一个 patch 插入 `id/name: dsh-bot`；隔离 CLI 安装与 dump 层通过；tarball 实际文件清单通过 |
| `Context`、`ctx.effect`、`ctx.logger.exporter` | `vendor/cordis/src/context.ts`；`fiber.ts:415-418`；`logger.ts:226-237` | Host effect 返回卸载日志 disposer；Client 直接声明 `inject: ['slots', 'locale']`，注册均归当前上下文 effect；独立 Cordis 测试验证 Host 和 Client 清理各一次。安装后 Host 的 loaded 日志另有实际 CLI 证据 |
| 闭包 `window.__ModuleLoader__.load({id,factory(require)})` | `packages/client/tsdown.client.ts:515,664-670`；`packages/client/web/src/platform.ts:9-15` | 本仓库自写 esbuild 配置；所有指定平台包 external，经 metafile 拒绝嵌入任何 node_modules 实现；VM 验证注册阶段不访问 require，factory 仅请求 `react/jsx-runtime` |
| `dsh.client`、`./client`、boot graph | `docs/subsystems/client-modules.zh.md`；`packages/client/modules/src/index.ts:640-672` | manifest 指定 web / immediately / ui-conversation；隔离 Web 实际 boot graph 含 dsh-bot，带 revision 的脚本路由返回正确 bundle。此结果不代表浏览器已执行 apply |
| `ctx.slots.inject/register`、`PropsLocale`、`LocaleNamespaceMap` | `packages/client/ui-slots/src/index.ts:31-38,90-98,829-835`；`packages/client/ui-renderer/src/client/index.ts:48-51`；`registry.ts:195-209,242,269,741-746` | 从公开入口导入类型；等待 dock 声明，注册 id=dsh-bot；inject 的 disposer 清理注册；slot 注册声明 locale 以取得翻译函数 t |
| `conversation.composer.dock` | `packages/client/ui-conversation/src/client/contract/slots.ts:274`；`apply.ts:460` | 徽标只占用此公开 slot；未创建额外页面、根节点或覆盖层 |
| `ctx.locale.register(namespace, {en,zh})` | `packages/client/locale/src/client/index.ts:83-85,378-400` | 从随包 JSON 读取 ui 字典；返回幂等 disposer，由当前 Client 上下文 effect 收集。中英 meta/ui 键集测试通过 |
| 亮 / 暗主题 token | `packages/client/ui-theme/src/styles/design-platform.css:171,185,223,289,303,341` | 使用 `--dsw-alias-bg-layer-1`、`--dsw-alias-border-l1`、`--dsw-alias-label-secondary`；源码 token 已核实，实际两主题显示未验证 |

评审后 peer 仅保留项目约定的 `@deepseek-ai/cordis: ^4.0.5`。Host 目前只有类型导入；其余 Host 服务定义包在真实 runtime import 前只保留精确 devDependency。DSH Client 包的 devDependency 仍为 `0.2.1-rc.2`，React 为 `18.3.1`；Client 服务入口只作 type import，浏览器运行时 React 来自注入的模块表，不经 Node 解析，不声明 Node peer。本任务没有可调业务参数，因此没有新增 Config schema 或 Schemastery 运行依赖。

默认 Web 组合在 `packages/bundle/web-app/cordis.patch.yml:257-258` 无条件声明 locale；Web 模板采用此 bundle（`packages/boot/app-boot/src/profile.ts:183-185`），Desktop 也使用 `WEB_PROFILE.bundles`（`apps/desktop/src/project-manager.ts:142,167`）。因此 Client 简化为直接依赖 slots 和 locale，不再创建 locale 子 fiber；自定义组合若缺少服务，由 Cordis 的正常依赖等待机制处理。

Client sourcemap 使用 **linked** 模式：`lib/client.js` 引用相邻 `client.js.map`，map 含 `sourcesContent`，`files: ["lib", ...]` 同时收录 JS 与 map。来源为 `docs/subsystems/client-modules.zh.md:102` 和 `packages/client/modules/src/index.ts:323-344`：combo-map 首次请求读取 `${clientPath}.map`，校验 Source Map v3 后组合 sections。本地测试验证闭包 banner 后的生成位置能映射回 TSX 原始声明；尚未把本地 map 检查当作桌面调试器实测。

持久化设计约束：**进程收到 SIGTERM 时插件 dispose 不保证执行，持久化写入不能依赖卸载钩子。** 关键写入应在业务操作完成前持久化，卸载钩子只用于尽力清理。这里的“不保证”是本项目的保守可靠性约束，不是声称已证明当前 DSH 会跳过 dispose：`.dsh-dev/t01-host-evidence.json` 记录 SIGTERM 子进程退出 0、loaded=true、unloaded=false，仅证明 observer 未捕获卸载日志；而 `apps/cli/src/profile-boot.ts:285,302-307` 明确走关闭流程并尝试 `fiber.dispose()`。日志观测与实际 dispose 执行不能等同。独立 Cordis 卸载测试仍通过；按本轮评审不继续追查 SIGTERM 日志。

实测命令、文件与完整验收见 [P1-T01 报告](acceptance/P1-T01.md)。重要边界：

- `--dump-config` 是静态组合，不启动插件：`apps/cli/src/dump-config.ts:2-5`。
- Web ready 行在 Loader settled 与启动审计之后输出：`packages/bundle/web-app/src/index.ts:244-254`。没有发送 prompt 或创建模型会话。
- 参考 tag HEAD 为 `687f282e8625c6b8d11ff58211a90524be2e4317`；实际桌面自带 CLI Web release metadata 为 version `0.2.1-rc.2`、commit `332895e`。只确认版本号一致，没有把不同 commit 当作同一源码构建。
- 浏览器安全审批拒绝本机 origin。Client 的 apply 只在 Cordis + service doubles 测试中执行；真实浏览器激活、徽标、插件页图标和亮暗主题验收未执行。未以静态 token 或 boot graph 替代视觉证据。

## T02：真实隔离 Web API spike（2026-10-18）

最新运行结论见 [P1 API spike 完整报告](spikes/P1-api-spike.md)。本节覆盖前文 T00 的“待验证”状态；T01 的浏览器/桌面验收边界仍保留。可复现代码在 `spikes/`，不属于正式 bundle。

| API / 公开包入口 | 本轮实际结果 | 约束与后续设计 |
| --- | --- | --- |
| `agentPresets.register/list/readDocument`；`dsh-agent-preset-registry` | 动态注册/注销、重复 id、坏定义、旧/新代际和跨进程恢复实测 | register 返回异步 disposer，必须 await 并归属 effect；激活失败可能只体现在 `list().broken`。同 id 注销再注册有真实空窗。稳定 id 冷恢复取当前定义；版本 id 缺失时拒绝恢复 |
| `entryListSchema`；`@deepseek-ai/cordis-plugin-include@1.0.10` + `js-yaml@4.1.1` | 从 standard document 解析 22 行，替 persona 加 bot-context 得 23 行，healthy 且创建成功 | `!!js` 是 `{__jsExpr: string}`。普通字符串不会执行；函数 structuredClone 失败。inventory 缺 config，不能当模板。库从公开根入口导入 |
| `systemPrompt.section`、`tools.register/restrict`、`agent/created`；system-prompt/tools/agent/scope | Host dshBots 可见；alpha/beta/plain/global 隔离，alpha 两会话的独立 section 实测 | preset apply 发生在代际 standing scope。每会话记忆和继承工具限制放 scoped `agent/created` 中，使用 agent.ctx.effect。9000 在工具引导后，不满足“工具之前”的顺序要求 |
| `defineDomain/domainTable/storageDomain.open`；storage-domain | 原名 `dsh-bot` 被拒；替代 `dsh_bot` 在 Web 下写入、并发 update、close/reopen、重启读回成功 | 名称正则 `^[a-z][a-z0-9_]*$`。默认 `$DSH_HOME/storages/dsh_bot.json`。open 校验已存值；put/update 不校验，正式写入需 schema.parse。同名 open: already-open；closed 句柄访问: closed |
| `TypertRemoteService/Remote/createTypertRemoteInfo`；typert-protocol | Host bare decorator/SRC fallback 和显式 strict contribution 两条路径均经鉴权 HTTP 成功 | Host strict 契约可用公开 `ctx.typert.register`，由 effect 注销；不能把 SRC JSON 形态检查当业务 schema 校验 |
| `installConnection`；client-connection/client，`api-gateway/client`，typert-registry | 实际 Node 条件入口调用 `ctx.remote.dshBot.list()`；未鉴权 401，mount 前缺 namespace，unmount 后消失 | Client 必须 `$mount(contribution)` 并 await；消费方 inject remote 与 remote.dshBot。本轮以内存启动 token 交换 cookie，未读取凭据文件。没有打开浏览器 |
| `WorkspaceTypertGenerator/WorkspaceAnalyzer`；typert-generator | **FAIL：外部 npm protocol .d.ts 的 Remote 标记未被识别，invocations=0** | `spike:generator` 保留失败复现。本轮手写 public metadata fixture 只证明通信，不能视作官方生成成功；T04/T08 需先决定正式契约方案 |
| `sessionController.create/resolveAgent/inspect`；api-session-controller，`sessions.flush`；session | 第三方 Host 创建、落盘、重启恢复 PASS；评审补充的 mock prompt PASS | 对每个使用的 service 声明 inject；Session Controller 拥有创建的 Agent，裸 Agent 不是可销毁 handle。初轮未发送 prompt；本页末尾追加了隔离 profile 的 mock 回复证据 |
| agent-loop-testkit / llm-mock-server / loader-smoke / client-test-runtime | 四包精确 rc.2 可安装；前三个外部最小示例 PASS，Client 根入口 import **FAIL** | Client 包引用 renderer 未发布的 src/client/bind.ts。不要深导入参考源码绕过。独立 mock SSE 不代表 profile 模型或工具闭环完成 |

关键源码定位（相对参考根）：

- preset：`packages/preset/agent-preset-registry/src/index.ts:81-121,213-273,318-327`；`src/mount.ts:92-122,194-214`。
- 表达式：`vendor/include/src/index.ts:9-23`；`vendor/loader/src/config/utils.ts:11-32`；`packages/boot/app-boot/src/compatibility-preflight.ts:89-95`。
- scope：`packages/core/system-prompt/src/index.ts:131-164,470-487,614-640`；`packages/core/tools/src/index.ts:1065-1125,1170-1226`；`packages/core/agent/src/runtime-types.ts:248-261`。
- storage：`packages/storage/storage/src/backend.ts:10`；`storage-domain/src/spec.ts:108-109`、`src/index.ts:120-128`、`src/domain.ts:307-344`；默认组合 `packages/bundle/base/cordis.patch.yml:175-190`。
- Remote：`docs/api-gateway.zh.md:64,90-144`；`packages/api/gateway/src/index.ts:862-993`；`src/client/index.ts:214-222`；`packages/typert/generator/src/analyzer.ts:1395-1401,2084-2100,2770-2777`。
- 会话：`packages/api/session-controller/src/index.ts:295-303`、`src/agent.ts:235-256,387-398,563-577`；`packages/core/session/src/index.ts:1306-1335`。
- Client 测试包：`packages/test-support/client-runtime/src/index.ts:25-30` 对比 `packages/client/ui-renderer/package.json:52-56` 的 files。

版本与生命周期：新增 DSH dev 包均 `0.2.1-rc.2`、Cordis `4.0.5`、Schemastery `3.18.5`；需要共享实例的 Host runtime 包声明兼容 peer。测试 schema 与 protocol 的 Zod 类型出现 4.4.3/4.6.7 分裂，workspace override 固定 `zod:4.4.3`，与参考源码一致。异步注册/打开资源在 effect 内取得并收集 disposer；Host 正常完成后才停止。没有将未执行的中途取消故障注入计为验证通过。

T02 不改变正式包的 Config、UI 或 locale。Desktop 只确认组合源码，实际 Desktop、浏览器显示/亮暗主题、自定义 Remote 事件、独立 Bot model 仍待后续验收；profile mock prompt 已在评审补充通过。任务单修订由编排方负责。

## T02 评审补充：检查隔离、依赖和生产接口建议（2026-10-18）

### 产品检查与 Zod override

根 `build/test/typecheck` 使用 `--filter './packages/*'`，`lint` 只检查 `packages`，因此 `scripts/pnpm check` 不再构建或检查 spike。`scripts/pnpm check:spikes` 单独覆盖三个 spike workspace 的 build/typecheck、`biome lint spikes`、Remote 签名/codec/公开 exports 检查和三个可运行测试工具（含 fs-local 原子写入）。真实 Host 与 mock profile 是独立显式命令，见 spike 报告；已知失败的 generator、client-test-runtime 保留独立复现命令，未静默当作通过。**检查隔离不等于依赖隔离**：它们仍共享 workspace lockfile 和 override。

`pnpm-workspace.yaml` 中 `overrides.zod: 4.4.3` 是本 workspace 的统一解析约束。原因是 protocol 的 `^4.4.3` 曾解析成 4.6.7，而 registry 与本 spike 的 schema factory 使用 4.4.3，公开 `ZodType` 的 `validate/validateAsync` 等类型出现版本分裂；锁到参考 rc.2 所用 4.4.3 后 strict 编译与实际 Remote codec 通过。源码 manifest：`packages/typert/protocol/package.json:38-40`、registry `package.json:55-56`；当前实际依赖树见 `.dsh-dev/t02-review-zod-why.log`（`scripts/pnpm -r why zod`，仅 4.4.3）。

影响范围与移除条件：

- override 作用于**整个仓库所有 importer 及传递依赖**，包括 `packages/dsh-bot` 的开发类型/测试依赖，并非只影响 `spikes`。今后加入要求其他 Zod 版本的包时，要检查强制替换的兼容性，不能仅以安装通过判断。
- 当前产品 Host `packages/dsh-bot/lib/index.js` 没有任何 runtime import，仅注册日志 effect；源码只有 type import。因此当前 Host 运行不依赖 Zod，本次 override 不改变其 Host 行为。未来 Host 加入 Zod、storage 或 Remote runtime imports 后，本地开发依赖会受 override 约束，须重新验收，不能沿用此结论。
- 当前 Client 也未使用 Zod；后续 Client 的 `zod` import 必须来自**宿主平台模块表**（参考 `packages/client/web/src/platform.ts:8-15`；本仓库 `packages/dsh-bot/build/client.config.ts:11-20,44-55` external/产物检查）。workspace override 不替换已安装 DSH 平台的 Zod，也不修改桌面安装内容或宿主全局依赖。开发类型锁定与浏览器运行时共享实例是两个层面。
- 可移除时机：上游统一所需版本/修复跨版本公共类型，或在独立 spike workspace 中局部固定；移除后重新解析 lockfile，核对 `pnpm why zod`、产品/spike strict 检查、Host strict Remote 编解码及 Client 平台 schema 兼容性。不要只删除 override 而保留旧 lockfile，误判问题已解决。T04 引入正式 Remote 后应重审一次，DSH 升级时再次重审。

### koffi install hook

实际命令 `scripts/pnpm -r why koffi` 的唯一链（完整输出 `.dsh-dev/t02-review-koffi-why.log`）：

```text
dsh-bot-spike-test-tools (devDependencies)
  -> @deepseek-ai/dsh-agent-loop-testkit@0.2.1-rc.2
  -> @deepseek-ai/dsh-fs-local@0.2.1-rc.2
  -> koffi@3.1.1
```

`allowBuilds.koffi@3.1.1: false` 保留。fs-local manifest 在 `packages/fs/fs-local/package.json:33-36` 声明它；`src/win32.ts:46-54` 才动态 import Koffi，加载 `advapi32.dll`/`kernel32.dll`，用于 Windows DACL 与 ReplaceFileW。`src/fsio.ts:605-649` 仅 win32 替换路径调用这些函数，POSIX 路径使用 link/rename。

运行确认：`spikes/test-tools/src/run.ts` 通过公开 testkit `{workingDirectory:true}` 挂载真实 fs-local，再通过公开 `ctx.fs.resolve/writeText` 执行 createIfAbsent、替换已有文件、读取校验，结果 `platform:darwin, create:create, replace:update, text:second`，见 `.dsh-dev/t02-test-tools/results.json` 的 `fsLocalWithoutKoffiHook`。因此禁用 hook **不影响本次 macOS 会用到的文件创建/替换、Agent harness、mock 和 Loader 功能**；产品 Host 当前没有这条依赖链。没有据此声称 Windows 原生绑定可用，Windows/其他原生路径未验证，扩展平台前需单独检查预编译绑定与 hook 策略。

### T04 Remote 与 T08 刷新

详见 [spike 第 5 节的完整模板与源码证据](spikes/P1-api-spike.md#t04-推荐写法)：单一 Zod schema 派生 Host/Client 类型，同一 `createTypertRemoteInfo` 产物供 Host `ctx.typert.register` 和 Client `$mount` 使用。签名测试检查实际 service 方法与 Client 声明、descriptor 和正负 codec 样本；公开 npm exports 和符号检查输出 `.dsh-dev/t02-review/public-exports.json`。`createTypertRemoteInfo` 根出口及公开 `/remote-info`、registry 根出口和 register 合同、gateway `/client` 及继承的 `$mount` 都在已安装 rc.2 包内核对过；没有从参考源码内部路径 import。

Client 建议用无 runtime imports 的公开 `@deepseek-ai/dsh-typert-protocol/remote-info` 工厂，随本包契约内联；Zod 保持平台 external。该工厂不在平台模块表，T04 必须精确调整 T01 的“禁止任何 node_modules 内联”检查，不能把 protocol 根入口当平台 require。本轮只提供可编译模板，没有改产品构建或业务代码。

刷新调研结果：ui-schedule/plugin-market 使用内置 changed 白名单 + `connection/reset` 触发重新查询；第三方 `dsh-bot/changed` 不会自动进入宿主唯一 Remote 事件源。P1 推荐提交成功后 refetch + 页面可见/首次订阅 + reset + 活动页面可配置轮询（建议 5 秒），防旧读覆盖新读、卸载清理并保留手动刷新。若要求即时跨 Client/工具更新，备选自定义 stream Remote，配合 `$stream`/`RemoteSnapshotStream`，每代一个 opening snapshot 后跟 delta；Host 负责一致性、revision 与队列边界。**本项仅源码调研，未将自定义 stream 或浏览器刷新计为运行通过。**

### P2 mock 新会话闭环

评审补充已取代上文初轮“profile prompt 未验证”：`DSH_HOME="$PWD/.dsh-dev" node spikes/test-tools/src/mock-profile.ts` 创建全新默认 Web profile，将其 `cordis.patch.yml` 中 `agent-default-model` 指向 `deepseek-official/deepseek-flash`，覆盖 `llm-deepseek` 的 loopback `/v1` baseURL 和独立 `DSH_BOT_MOCK_KEY` 引用。仅子进程 launch env 提供 `mock-key`；停用其他模型 provider、title LLM、重试和遥测/远程日志，不读取任何凭据文件。`--dump-config` 后 `--no-open --host 127.0.0.1 --port 0` 实际启动。

最终证据 `.dsh-dev/t02-review/t02-mock-1792342631862/{dump.yml,host.log,session-result.json,result.json}`：Host 激活；`create({cwd,agentPreset:'bot-mock-spike'})`；`prompt` 返回 accepted=true；实际 `assistant/message` 文本 `T02_ROUTINE_MOCK_OK`；flush=true；mock 恰好一条 `/v1/messages`、behavior=success/outcome=completed。会话为 `session-cc048c8f-e320-4665-ac15-6e1d55159c66`。正常关闭退出 0，无浏览器，无真实模型调用。

新增使用公开包：`@deepseek-ai/dsh-agent-default-model` 根入口（dev 精确 rc.2，type import），`currentSelection()` 用于验证默认 provider/model；`SessionRequestId` 与 `sessionController.prompt` 来自 `dsh-api-session-controller` 根入口；`ctx.fs` 的类型声明来自 `@deepseek-ai/dsh-fs` 根入口（dev 精确 rc.2）。源码 `core/agent-default-model/src/index.ts:67-73`、`api/session-controller/src/types.ts:344-359`、`src/index.ts:462-485`。prompt 回执只保证进入 Inbox，必须另等 assistant 事件；本例验证了文本回复，**工具调用、routine 调度/并发、错误重试和冷恢复后续执行仍未验证**。

## T03：正式数据模型与访问层

正式实现位于 `packages/dsh-bot/src/shared/{schema,ids}.ts` 和 `src/host/store.ts`，不导入 spike。领域为 `dsh_bot`、version 1、`bots` / `memories` 两表。类型从 Zod 推导；patch 只替换顶层可编辑字段，拒绝身份、时间戳、schemaVersion 和未知字段。内容 trim 后须非空，按 UTF-8 **2048 字节**校验；头像上限 **65536 字节**。Bot name trim 后最多 **64 个 Unicode 码点**，persona.prefix 按 UTF-8 最多 **16 KiB**；导出常量 `BOT_NAME_MAX_CHARS` / `PERSONA_PREFIX_MAX_BYTES`。创建 Bot 默认 memory 为 enabled=true / injectLimit=20，可通过 Bot 输入修改，不是 Host 配置项。这些固定 schema 上限是持久记录契约，不是可调 Host 配置；改变上限须复核既有数据。旧记录若不符合新增约束，open 会报 store/unavailable 并保留原始校验 cause，不自动删除或迁移。

| 公开 API / 依赖 | 来源（相对锁定参考源码） | T03 用法 |
| --- | --- | --- |
| `defineDomain`、`domainTable`、`Domain`、`DomainError` | `packages/storage/storage-domain/src/index.ts:22-29`；`src/spec.ts` | 仅从已发布根入口导入；新增 storage-domain peer `>=0.2.1-rc.2 <0.3.0`，保留精确 rc.2 dev |
| `KvTable.get/entries/put/delete/update` | `packages/storage/storage-domain/src/domain.ts:42-97,289-344` | 同步读、持久写；真实方法名为 delete。put/update 不校验，本层先 parse。update 回调内比较 expectedUpdatedAt；下一时间戳取 max(当前时间, 旧值+1) |
| `ctx.storageDomain.open` / `domain.close` | `packages/storage/storage-domain/src/index.ts:103-174`；`src/domain.ts:222-239` | `openBotStores(ctx)` 在所属 Host context 的 effect 中打开一次，返回共享 stores；关闭先拒绝新写入并排空包内队列，再 close。重复打开映射 store/unavailable，不接管诊断 get() 返回的现有句柄 |
| `Storage`、storage-json `apply`、storage-domain `apply` | `packages/storage/storage/src/index.ts`；`storage-json/src/index.ts`；`storage-domain/src/index.ts:223` | 测试挂载真实 Cordis 服务和 JSON 后端；storage/storage-json 仅为精确 rc.2 devDependency |
| Zod 4.4.3 | 参考 storage-domain manifest；本仓库 workspace override | 正式 shared schema 增加精确普通 dependency，无共享自定义注册表。Client 尚未引入 schema，未来仍须从平台取得 Zod |

接口约定与限制：

- 同一 Domain 句柄上的 Store 实例共享写队列，保护 create 的检查/写入及记忆归属检查；对外返回深克隆。调用方必须经 Store 写入，不绕过它直接 put；该队列不协调多个 Host 进程。
- Bot get 缺失时报 bot/not-found；`remove(id,{deleteMemories=true})` 默认在同一个共享写队列槽内先删除该 Bot 的记忆，再删除 Bot，避免正常删除后同 id 重建继承旧记忆。显式 false 保留按旧 botId 绑定的记忆，T04 须明确处理后续 id 复用策略。底层没有跨表事务，清理中途失败可能已删除部分记忆，但 Bot 保留且操作可重试；不能宣称崩溃时全量回滚。
- 可选字段支持显式 undefined 清空；patch 保留此意图，最终记录递归去除 undefined 属性，与 JSON 落盘形态一致。省略字段不清空；不允许将必填字段设为 undefined。
- `MemoryStore.add(input)` 要求 Bot 存在；`update(botId,id,patch)` / `remove(botId,id)` 校验归属，跨 Bot 与不存在统一报 memory/not-found。保留的记忆允许按 Bot id 读取和清理。
- `listByBot(botId,{limit,query?,tag?,pinned?,before?})` 同步返回数组；limit 为 1–200 的整数，上限导出为 `MEMORY_LIST_MAX_LIMIT`，超出报 bot/invalid。先过滤、排序、切片，再只对返回页 structuredClone。排序为 pinned 降序、updatedAt 降序、id 升序；before 为末行的 `{pinned,updatedAt,id}`，表示排他的排序位置。并发编辑时不承诺跨页快照一致性。
- 查询对内容做 NFKC/小写归一化，中文拆重叠二元组（单字保留），其它字母/数字按词拆分，全部 token 需被包含；空 token 查询等价不过滤。tag 独立精确匹配。`MemorySearch.matches` 是可替换的纯函数策略边界；自定义策略接收浅拷贝冻结视图（tags/source 也单独复制冻结），防止修改存储引用，不执行逐记录深克隆。当前未实现向量索引、相似度排序或异步检索。
- 错误统一为 `DshBotError`；参数错误由 schema 映射，底层失败保留原始 cause。评审新增 store/unavailable，后续 T04 Remote/UI 契约必须包含该码，不将其展示成表单输入错误。
- Cordis 重复调用同一 disposer 会跳过再次执行，不能据此认为首次异步清理已完成；本层另持有 closing Promise，显式 close 与 fiber 卸载共享同一次排空/关闭。

构建 rootDir 扩展为 src，新增薄 `src/index.ts` 保持 `lib/index.js` 的 bundle 入口。T03 未将 store 挂载到生产 Host，接入留给 T04；Client 和 locale 未改变。

错误码表（T03 评审后）：

| code | 含义 |
| --- | --- |
| `bot/not-found` | Bot 不存在，包括向不存在的 Bot 新增记忆 |
| `bot/conflict` | 重复创建 Bot，或 expectedUpdatedAt 乐观并发冲突 |
| `bot/invalid` | 输入参数不符合 schema，包含空记忆、字段上限、非法列表 limit；不用于底层 I/O |
| `memory/not-found` | 记忆不存在或不属于指定 Bot，二者不作区分 |
| `memory/too-large` | trim 后的记忆内容超过 2048 UTF-8 字节 |
| `memory/rejected` | T06 评审新增：model 来源内容或 tags 命中常见凭据/私钥启发式规则，拒绝保存或合并；错误不回显命中内容 |
| `store/unavailable` | already-open、closed、后端读写/关闭失败、持久记录校验失败等存储故障；原始错误保留于 cause |

运行验证：`tests/store.spec.ts` 的 **24 项**测试使用公开 npm 包和真实 JSON 后端，通过 CRUD、严格校验、字节边界、多实例竞争、同毫秒 CAS、中文检索、隔离、分页、对象副本、落盘/重开和生命周期检查。评审补充覆盖默认级联与同 id 重建、显式保留、跨 Bot update/remove、可选字段清空后严格对象一致性、trim/字段上限/列表上限、分页只深克隆返回记录；在公开 KvUnit 上注入读写失败，验证 cause、未提交更新不改变内存、级联中途失败保留 Bot 及重试成功。各测试使用并清理独立仓库内 `.dsh-dev/t03-store-*`，不触碰 T02 的领域文件。独立服务测试不替代 Desktop 或完整 Web profile 验收；本轮未启动这些环境或真实模型会话。


## DP B7-rework：性质谓词、恢复依赖与执行阶段（2026-10-27）

完整逐项判定、状态数和命令见 [B7返工](deepening/B7.md#b7-rework2026-10-27基于-95665dd)。
未新增DSH API/依赖/peer/Remote；参考HEAD/tag现场仍为687f282e，只读。

- crash-profile使用的sessionQuery与sessionPersistence属于同一Host依赖声明；恢复末尾真实readSurface不可省略。
  修复的是夹具inject；本次完整Host仍listen EPERM，不能据此称两个强杀窗口已通过。
- 原生Notifications/Connectors配置CAS是正确约束；redteam控制/攻击的配置ID必须按Bot/variant唯一。
  实际运输矩阵本次受Host环境阻断；真实JSON配置回归不等于出口checker运行证据。
- I49 external许可与无关beta生日无关；Bot目标仍复检目标生日，所有路由仍复检发送者/epoch/policy/正文/grant。
  修正模型并加强准入双向断言后，两组5000完整序列通过；内存后端不是磁盘持久证明。
- I59继续复用既有RunService/MainSessionDelivery及nativeSchedule.runNow，不新建调度引擎。
  runRecord增加可选Host字段lastConfirmedStep，进入unknown前记录submitting等原阶段；共用严格codec自动覆盖。
  旧行可读，旧严格插件读取新增字段的降级兼容未验证。
  真实JSON/NPM三组SIGKILL验证相同operationId冷恢复后不再次调用Controller double，最后阶段保留。
  新完整CLI通知副作用组合未能启动，不推广为自动提醒任意业务exactly-once。
- schedule.history确认Session Inbox投递，不确认业务完成；rc.2公开types.ts:196-218、runtime.ts:125-140。
  TLC有限两正配置与去epoch反例已实际运行，但不代替上述Host/原生运输验收。
- 新12题干扰项评分在算法/语料哈希冻结后仅一次；Recall@5=0→0.3333，旧公开集不再称新held-out。

六个自动合法路径的R5与完整P0均保持开放。


## V050：自然群聊、后台任务和能力入口（2026-10-28）

开发参考仍为 `dsh-v0.2.1-rc.2`；本机真实 CLI 为 rc.3，下面区分 public contract 与实际运行证据。实现报告见 `docs/implementation/`，最终整包收据见 `docs/acceptance/V050-natural-bots.md`。

- `tools.get(name, agent)` 返回准确 `ToolDefinition`；可在 Agent 初次 pre-step 固定对象并在 guard/dispatch 复验。公开对象没有 publisher 签名。本插件 `nativeToolPolicy=native` 信任已加载 Host，有限允许文件/命令/搜索/定时/原生控制工具并保留 native deny/ask；不将 MCP 名称前缀、PTC 或动态替换视为受信工具。
- `subagents.startActivation({ provider:'spawn', delivery:'caller', childId, ... })` 启动与结果生命周期分开。启动的 tool signal 不再用于已受理工作的 checked result；插件/明确 child cancel 仍终止对应工作。子任务的原生 `approvalPolicy=never` 未被放宽。
- `subagents.prompt`、`interruptByParent` 为公开 Client Remote；目录来自 `sessions.refreshProjections(main)` / `subagentCatalog`，运行状态优先来自公开 `uiSession.sessionStatus`。目录缺项不能推断 inactive；UI 以 unknown 显示。打开使用原生 `SubagentAddress`。停止父回复不递归取消所有 children。
- **受管恢复约束**：rc.2 `coldResume()` 不接收 caller delivery，恢复默认 parent settlement，不能视为受检结果桥。只能在原 caller activation 租约存在时给受管 child 补充输入；Host 检查准确 Agent 与父/子身份，完成/冷恢复需回主聊发起新委派。原生 child 页面和 `send_message` 不能绕过此保护。
- 群沿用无模型 root、每次 fresh spawn、Bot preset 与 caller结果。`group_message` 仅安装到预留 child+parent+preset准确匹配的群 worker；受理持久写入后立即返回，定向问题追加有限接续，不同步等待。skip 不记失败。普通消息、引用、早前结果由已记录因果位置投影，取消阻止晚到接续。
- `ContentBlock` 的原生 file/image attachment refs 保真写入群原生日志。Client `fileUpload.upload(rootSessionId,file,name,signal)` 获取 receipt；Host `fileUploads.resolve(rootAgent,id)`、`bindPrompt(rootAgent,ids,requestId)` 校验精确会话并提交。只有已受理 receipt 可用于群输入，Client 不可发送任意宿主路径或 attachment refs。
- `attachments.fileHostPath/imageHostPath` 可返回 undefined。群成果打开仅从本群消息取 ref，复用 `sessionController.workspaceDesktop()` 与 `openWorkspacePath`；无桌面 provider 时返回 unsupported。没有假设通用浏览器 file 下载 Remote。富文本复用公开 `MarkdownText`，没有内部组件 import 或自建 HTML 渲染。
- `llm.listProviders/listModels/resolveModelInfo` 提供已注册模型/推理能力目录；不主动调用 discoverModels、凭据发现或真实生成。`skills.list({ scope: agent, cwd })` 读取原生作用域。公开技能服务无编辑 API，故仅对本 Bot 自有目录提供有限 SKILL.md 文件编辑（路径/symlink、字节限制、hash CAS），加载/解析仍由原生 scanner 负责。
- 原生 `schedule.history` 只有投递回执。新增 `dshBotRoutineOutcomes` 纯 SessionProjection，将 source=schedule 的准确 user/message id 关联 open turn及turn/end；不保存正文。`responded` 只表示回复轮次结束，不能代替后台任务/成果成功。未消费、历史裁剪或缺投影一律不猜测执行成功。观察数量通过 `routineOutcomeLimit` 配置。
- `browserUse` 公开服务只有 provider 注册/名称，缺逐 Session→ToolDefinition归属桥；未按前缀开放浏览器 MCP。已有受管 connector 可供用户绑定自己的 Playwright MCP，尚无实际浏览器任务证明。`speechToText.snapshot()` 仅观察原生识别器 readiness，录音/准备复用官方 Voice Input bundle；未下载模型或实际录音。

真实 Host 组合已经用内存合成 LlmAdapter 验证两个 child 重叠、前台回应、独立停止、父 Stop 后回传，以及 A→B→A 群工具与真实附件上传。所有真实模型请求为 0。精确 rc.2 二进制、多端云部署、OS/移动推送、托管账号/支付/分享后端未验，不由这些本地证据推出。


V050 收口补充：

- 恢复保护最终在 `agent/created` 拒绝无原 caller 租约的执行恢复，早于 native default-parent activation 发布，避免产生未检查 settlement；准确 Agent 级 pre-step 守卫保留至 Agent 卸载，处理取消、租约撤销和插件卸载竞态。群豁免同样要求首次 startup 的精确 Agent。
- `source.kind=schedule` 没有 scheduleId，且 native receipt 在 Inbox followup 后才持久化。不能在 pre-step 同步依靠 history 验证 receipt。仅准确 Bot 代际、无 parent 的当前 main 接受它为本 Bot candidate 范围，继续 merge 既有 sourceVersions/restrictions；它不是人工授权，不能自动委派。其他源不放宽，存量 unknown/no-egress 不清除。
- 本包 `MainSessions.fresh` 只是公开 `sessionController.create` / native flush 的组合，加 Bot 代际和期望 main 的 CAS；用户显式确认后新建空白主会话，旧会话、记忆、子任务、定时不删除或迁移。新对话不会自动获得旧对话的结果；旧对话既有范围限制继续有效。


## V051：工作区群聊与 Bot 删除（2026-10-29）

参考 tag 仍为 `dsh-v0.2.1-rc.2`，仅只读查阅；实际包装 CLI 与 Host 为 rc.3。

| 公开能力 | 核实与使用 |
| --- | --- |
| `workspaceRegistry.create(path,title)`、`Workspace.attachSession(sessionId)` | `packages/workspace/workspace/src/index.ts:222-244`：canonical cwd 复用原 Workspace，不覆盖用户标题。新群使用 `ensureBotsWorkspace()` 路径；打开旧群只附加原 root，不改 cwd。 |
| `uiWorkspace.openSession()` | Client 群管理入口先调用新增严格 `groups.open(GroupKey)`，成功后导航到 Host 解析出的 root。Remote 只返回 `{sessionId,workspaceId}`，禁止客户端覆写目录/会话。 |
| `conversation.composer` chain slot | `packages/client/ui-conversation/src/client/contract/slots.ts:511`；官方 `ui-subagent/src/client/index.ts:94-103` 展示 priority/select/locale 用法。精确群 root 使用自有群输入，其余会话走 native fallback；不替换全局会话 body、不拦截 `session.prompt`。 |
| `ConversationNodeDefinition` target chat/exclusive、keyed `conversation.chat.node` | `ui-conversation/src/client/conversation/assembler.ts:521-545` 先汇总 target claim，再跳过同 target 的非独占定义，和注册顺序无关。仅消费准确 group source 的 Bot 消息；用户输入保持 native user node。 |
| `sessionController.resolveAgent`、`agents.get/resume`、`AgentHandle.dispose` | `packages/api/session-controller/src/agent.ts:213-220` 复用已有 live Agent。Controller 抢先恢复时，Groups 核对身份和 preset 后仅借用；owned 与 borrowed 分开，borrowed 不 dispose。此条替代上文早期 T/U 探针对“Controller 抢先时拒绝”的产品限制。 |
| `dshBot.delete` 既有 strict options | 增加可选 `expectedCreatedAt/expectedUpdatedAt`；UI 必传确认时的原快照，Host 在串行变更队列中先核对再进行任何删除副作用，冲突使用已有 `bot/conflict`。 |

真实隔离 Host 证据：`.dsh-dev/groups-workspace/1793258456243-46087/result.json`。公开 Cordis 插件卸载/重装及 Controller 先恢复真实运行通过；旧历史与 cwd 保留、重复/并发 open、borrowed root 文件输入、archive/unload 后 borrowed Agent 存活、root 原生 prompt blocked 均通过。4 次本地合成 worker 请求、0 次根模型请求、0 次真实模型请求。最终 Web 界面及包版本证据另见 `docs/acceptance/V051-workspace-groups.md`，不能据 Host 结果推断桌面交互已验证。

V051 最终工作区适配补充：真实 Web 首测确认 `ui-workspace/tree.ts:245` 隐藏非当前 blank、`rows/Rows.tsx:49,633` 强制“New Session”且不挂 leading。不能靠 leading 增加群名修复。采用公开 `agent/pre-step` + `followup/whenIdle` 执行实际群初始化：`core/agent/runtime-types.ts:112` 允许 `enter([])`，`agent-loop/src/agent.ts:307,324-329,387` 在原生 turn/start 后正常 completed，无模型、无 blocked 错误；`model-selection.ts:119-120` 保留空首步。rename/workspace attach 工作必须实际在 callback 中进行，外层结束后 flush 保留 turn/end。初始化是机器来源任务，不是 Bot 回复或用户发言；未知 source 与没有 live 单次许可的崩溃遗留输入 fail closed。最终运行证据以 V051 验收为准。

V051 setup 最终真实 Host 通过：`.dsh-dev/groups-workspace/1793260808752-27324/result.json`。首次创建尚无发言即 native blank=false，setup user/message=0、step/start=0、request/header=0；加入代表原生 time/skills 的外层 context 中间件后仍无根模型调用。`agent/pre-step` 使用公开 prepend，并由 `agent/request` 再硬阻断根请求。临时 Cordis 服务名本身是共享的，依赖单群服务串行队列和精确 Agent/消息 ID/全文匹配保护；`get(name,false)` 为公开查询签名，支持 PENDING 生命周期期间检查许可，finally 撤销。

## V060 创建管理与群聊精简

参考源码保持 `dsh-v0.2.1-rc.2` 只读；真实隔离 CLI/Host 为 rc.3。实现及最终证据见 `docs/acceptance/V060-simplified-bots.md`。

- `ui-input-trigger/src/client/index.ts` 公开 `InputTriggerService` 和 `InputTriggerController`，`contract.ts` 公开 source 注册。群输入使用独立 Cordis Context、成员 source 和 controller，复用原生查询、键盘仲裁与取消；`MenuSurface`、`observeComposition` 均来自公开 primitives。已验证真实 npm browser closure，而非把内部编辑器打包。新增 dev `@deepseek-ai/dsh-client-ui-input-trigger@0.2.1-rc.2`，Client external 为其 `/client`，manifest 声明客户端注入；没有新增同名工具或全局输入拦截。
- `ui-conversation` 完整 InputBar/ComposerContentEditable 不属于公开导出；原生 `matchEnter` 也不覆盖所有群输入。继续使用公开 `conversation.composer` chain slot 和 `groups.send`，只接管准确群 root。公开 chat node 定义扩展新群用户消息的引用呈现，保持真实 user 作者及 `source.kind=user`，附件仍由 native `fileUploads` 回收 receipt。中间验证发现自定义 user kind 不满足原生 receipt 退休条件，已回到原生 kind 并附加群元数据。
- 公开 `ISessions.binding(sessionId).session.loadThrough(seq)` 用于引用原文加载；先通过现有群 view 分页确定同群的精确消息和 seq，再加载原生历史并定位本插件节点。没有读取私有 session store。无原文或旧消息没有可扩展节点时显示不可定位，原生旧记录继续保留。
- rc.2 `subagent/src/index.ts:255–290` 的预留 spawn activation 可继续接收 `prompt(request,signal)`；`:448–505` 和 `control-types.ts:94–110` 提供准确 parent/child、continuable、steer 入箱能力。群补充用严格可选 followup 目标和持久操作回执，重复请求不重复入箱；natural 独立用户工作由既有 native activations 有界执行，旧模式保持串行。`groupConcurrentTurns` 默认2、校验1至16整数。单链取消仍使用对应 activation 的原生 signal/dispose，不影响其他链。
- `system-prompt/src/index.ts:478` 的公开 section 在 Agent scope 遮蔽 preset 的同名 persona section；使用公开 `PERSONA_PREFIX_SECTION`、`PERSONA_SUFFIX_SECTION` 和原生 order。新增 Host runtime import，因此把 `@deepseek-ai/dsh-system-prompt` 加入兼容 peer，dev 仍精确 rc.2。仅同步已提交、同 createdAt Bot 的职责，模型、工具、权限等保留原 generation。
- 原生 AgentLoop 在 pre-step 前组装提示，不能只在 pre-step 热更新。V060 在 registry commit 后同步通知 Agent section，首次安装先订阅再读取已提交快照；complete 模式也在组装前更新。已开始组装或发送的步骤保留原快照，提交后开始组装的步骤使用新职责。继续由 `bot_manage` 原生 ask 审批写入，不把普通记忆提升为指令。注册失败回滚和用户恢复旧职责有专门回归。
- `agentPresets.register` 的公开 name 只影响显示，群 root 保持原 id、持久会话与目录；显示名称由本包中英 locale 组成，避免暴露内部 preset ID。Bots 最近列表复用现有 catalog/activity 与原生导航；置顶/隐藏仅本浏览器 UI 偏好，按 origin/pathname 和记录代际隔离，存储失败退回内存，不保存对话正文或凭据。

真实 API spike、合成 Host、DOM 和浏览器证据分开记录。所有模型请求仅隔离合成适配器，未调用真实模型或修改桌面用户数据。


## V061 群聊输入工具栏与原生会话设置

参考 API 仍以 rc.2 tag 只读核对；最终实际 Host、浏览器及打包证据见 `docs/acceptance/V061-group-toolbar.md`，不可用源码核对代替运行结果。

- 群聊以公开 `conversation.composer` chain slot 接管准确 group root，因此完整原生 InputBar 的模型/权限入口随原 composer 被替换。rc.2 不公开导出 InputBar、ModelSelect、PermissionSelect；它们的子 slots 由原 composer 独占声明，不能另行声明或引用内部实现。采用公开 primitives `Menu`、`Button`、icons、`RiskConfirmation` 薄视图，连接原生服务与投影。语音、slash 与原生草稿仍需完整草稿适配，不能只挂外观按钮宣称可用。
- 现有 models capability 以公开 `llm.listProviders/listModels/resolveModelInfo` 返回可用目录，不发现凭据、不调用模型。新增 strict `dshBot.groups/setModel` 使用 group identity + 独立 modelRevision CAS（旧记录缺省 0）；Host 用 `resolveCallConfig` 校验目录和推理等级。`GroupRecord.modelSelection` 可选，清空后回各 Bot 原模型；不写全局 `agent-default-model` 或 Bot 记录。工作完成会递增通用 group.revision 来推进群状态，不能以此作为模型冲突依据；只有模型设置写入递增 modelRevision，并继续递增通用 revision。
- 群 work admission 将选择复制到持久 `GroupTurn`，后续排队和同轮交接保持模型快照；精确预留 child 的公开 `agentOptions` 传入 provider/model/reasoningEffort。显式 undefined 清除父上下文 reasoningEffort 继承。群 worker 的准确 binding 允许该选择优先于 Bot 首步默认；普通 Bot 私聊和无群选择的 worker 仍按 Bot 默认。已有补充不换模型。
- `@deepseek-ai/dsh-permission-presets/client` 公开目录/投影类型，`/remote` 提供目录 metadata；添加精确 rc.2 dev dependency，Client 必要时 `ctx.remote.$mount`，由 `ctx.effect` 卸载。没有 Host runtime import，故不增加共享 peer。
- 权限读取采用公开 `sessions.retain(root,{source})`、`reference.ready` 与 `SessionFace.projections.faceOf('permissions')`，释放引用、投影订阅、目录事件和 connection generation 回调。目录仅来自 `remote.permissionPresets.catalog()`，`permission-presets/catalog-changed` 撤销旧选择及风险确认。
- 通过 `ctx.get('remote.permissionPresets')` / `ctx.get('remote.commands')` 取得公开 namespace facade：此插件只 inject remote，直接嵌套属性访问会被 Cordis 的未声明 inject 检查拒绝。原生 UI 已显式声明子 namespace，所以其实现不可直接照抄属性访问。真实 Cordis provider/consumer 测试与浏览器失败定位已覆盖。切换调用公开 Commands `execute(rootId, '/permission <preset>', [])`，检查 `RemoteResult.ok` 与 `value.result.kind === 'success'`。`SessionFace.command` 将结果折叠为 matched，不能证明 handler 成功；此处使用同一原生 Commands Remote writer 保留结果。当前显示只接收原生 projection，不乐观伪造权限；不写全局默认。完全权限/Auto 必须原生 RiskConfirmation 勾选确认。
- 原生 spawn 在 child 启动时捕获 root sandbox，既有 child 不变；child approval 固定 never，不等于 root 的 ask，因此可能显示 custom。UI 在群仍有运行/排队工作时禁用权限切换，避免一个活动工作流中途改变后续 child 的环境。模型切换仍可用于新工作。
- 原生 permission-presets 包内置默认与 base bundle 配置应区分：base 行 id 为 permission，可以提供 read-only；产品完全使用 Host 实际目录，不硬编码模式是否存在。隔离 Host fixture 显式配置只读与工作区 ask 选项来验证继承，未自动扩大正式用户权限。


## V062 群内逐成员模型

继续复用 V061 的公开 LLM 目录/resolveCallConfig、原生 spawn agentOptions、Menu/Button 与既有 group.setModel Remote；未增加依赖、Host 内部 import 或第二套模型适配器。运行证据独立见 `docs/acceptance/V062-member-models.md`。

- `groups.setModel` 新增可选 memberId；缺省更新群默认，指定则仅更新准确当前成员。GroupRecord/GroupTurn 新增可选 memberModelSelections（最多16条、memberId唯一）；旧记录缺字段不迁移、不推断覆盖。继续复用独立 modelRevision CAS，成员与群默认同属模型配置，其他用户模型改动/ABA不可盲目覆盖，工作进度不会触发冲突。
- 实际路由优先级为本群成员覆盖→群默认→Bot模型→DSH默认。成员定位使用 memberId、群创建身份与 Bot createdAt；校验当前活跃成员及 Bot 存活，原生模型异步校验后复核生日。设置只落群记录，不写 Bot registry、私聊或全局模型。
- 工作受理时复制群默认和所有成员覆盖到 turn。每个 delivery 按 memberId 选择同轮模型，公开 spawn agentOptions 和准确 WorkerBinding 使用相同有效覆盖，防止 Bot 首步默认把它改回。排队和自然交接保留此快照，已有 worker 的补充不换模型。Bot自身配置的旧有继承行为保持，不将其所有字段宣称为群快照。
- 成员移除会在群变更意图中移除其覆盖并增加模型版本；重加拥有新 memberId，不恢复旧覆盖。其他成员设置保持。清空单成员覆盖回到群默认，清空群默认保留成员覆盖；不设置复杂模式开关。
- 输入区仍使用一个菜单：群默认与活跃成员行。显示生效模型、provider、推理等级及来源；未知 DSH 默认只明确显示默认来源，不虚构具体模型。普通成员只显示头像和姓名；重名才显示简短稳定身份，完整 id 仅在 title/路由中保留。
- Client 回执只合并模型字段，不能回退新 membership/通用群状态；移除目标和切群隔离晚响应。模型元信息按 routeKey 匹配，外部模型变更不会继续展示上个模型的推理选项。失败关闭菜单，保留原CAS；冲突后需重新打开查看新设置，不自动覆盖他人配置。


## V063 首次对话、职责并发保护与头像

参考源码继续只读锁定 rc.2；实际隔离运行时为 rc.3。完整 Host API 证据及崩溃边界见 [Host 记录](implementation/v063-onboarding-host.md)，最终包/浏览器/限制见 [V063 验收](acceptance/V063-onboarding-avatars.md)。没有新增依赖或内部路径 import。

- 复用 registry、原生 main Session、createUserMessage/freezeMessage、Agent.followup 与原生 LLM，不新建聊天引擎。createForChat 的资格随 Bot 单次存储写入，公开 create/patch 不接受内部 onboarding；删除先保留 retired operation，避免丢响应重试复活 Bot。Client 必须在公开 uiWorkspace.openSession 成功后显式调用 startOnboarding，普通 open/list/import/copy 不触发。
- 独立 strict source dsh-bot-onboarding 与 receipt 绑定完整输入、Bot 生日、创建操作和准确主 Session。界面使用公开 ConversationNodeDefinition、conversation.chat.node 与 events.register 显示简短来源通知；并非假用户消息，也不依赖原生 notice 的默认 form 渲染。真正 Bot 回复仍是 native assistant 事件。notice 沿用原生 process 分组，完成后随过程区折叠，可通过原生 Completed/step disclosure 展开；未设置输入分组来改变这一语义。
- 原生 agent/inbox/claimed、inserted、pre-step、request 覆盖 assemble/pre-admission 竞争；用户抢先输入优先，取消保留原 Inbox，重新唤醒复用原消息 ID/target。纯图片不被误判为空输入。取消/超时只作用于准确欢迎 operation，ctx.effect 清理注册与资源。
- 独立 storage domain 保存投递回执，冷恢复只通过 SessionPersistence.open(read)/read/close 核对，不唤醒 Agent。不确定状态不重放；Host 确认未派发时才提供人工恢复。原生 request/header 会持久化输出上限，model/selection 只选择模型及推理配置。普通请求沿用欢迎上限时，插件仅恢复欢迎前的显式输出预算，原先未指定则交给当前适配器。已有会话根据欢迎输入和后续请求头核对上限来源，旧回执的 restored 标记可能先于请求头持久化。单次 maxTokens+超时并非固定计费次数保证。
- bot_manage 复用原生审批，ToolExecution.token 绑定准确审批草案与代际/版本，tools/result 及卸载清理快照。正式角色路径要求 get 后带 expectedCreatedAt/expectedUpdatedAt；旧调用只保护准备审批起的快照，不能声称保护未知早期读取。prefix 修改保留 suffix/complete；工具输出剔除 Host-owned onboarding 字段。
- 当前职责按钮通过公开 ctx.conversation.input.requestDraftInitialization(binding,{prompt}) 写入草稿，ctx.sessions.using/ready 确认准确目标并释放引用；已有草稿保留，不发消息。没有 uiConversation.input API，也未使用私有 editor。
- 单 Bot 的工作目录选择器使用公开的会话级列表 `conversation.input.left`，与原生输入框的权限等操作同排。普通群在自有输入框的工具栏复用该选择器。
- rc.2 ui-workspace rows/Rows.tsx 仅对非 blank 行调用 leading slot；blank conversation 同样无 header utilities。新 Bot 空态通过公开 conversation.input.dock 显示头像/姓名/恢复提示，保留原生 composer。非空私聊的 leading/header 使用主会话绑定，历史归属要求 ActivityRecord.botCreatedAt 精确匹配；旧记录不猜生日。群图标为主题 token 控制的组合鲸鱼 SVG，无图像生成和主题硬编码。

## U：Bot 展示与设置返回（2026-11-01）

本阶段没有新增宿主 API 或依赖；继续复用现有公开 main slot、layout/session 导航、Bot/group catalog、主题 token、Modal 与头像组件。原生跳转仍走现有 actions，插件的三级入口和设置来源只是客户端视图状态；不修改宿主 URL/history。开发类型仍为 rc.2，实际隔离 Web Host 为 rc.5，证据见 [U 验收](acceptance/U-bots-navigation.md)。

- 群选中状态与一次性打开请求分离：请求序号消费后清除，目录刷新不重新触发导航。视图选中身份同时包含 ID 和 createdAt，避免误开同 ID 重建对象。
- 一级页、群身份、列表搜索和滚动只保存在客户端插件生命周期内，ctx.effect 卸载时清空；未提交设置和凭据不写浏览器存储。插件内离开设置及管理页切换 Bot 使用已有 Modal 确认；不拦截宿主级侧栏切换或浏览器前后退。
- 原生面板重挂载恢复一级页位置；当前设置表单不承诺跨宿主面板卸载、进程重启恢复。真实模型、运行中群成员和新的并发机制没有在本阶段浏览器用例中执行。

### 2026-11-01 — A–D 群聊并发与原生执行面板

- 当前约定的参考源码目录不存在；本次以已安装公开 rc.2 npm 包的声明/README 和隔离 Host 运行收据核实，不把发布包查阅写成源码 tag 验证。
- `subagents.startActivation` 的 `result` / `dispose` 仅绑定一次激活。`sendMessage(parent, childId, content, { signal })` 支持 busy Steer 和 idle/cold 同 childId 续聊，后续结果必须匹配新的公开 `subagent/start` / `subagent/end` 的 `runId`；结束事件提供 `lastAssistantMessage`。旧 handle 的 disposer 不影响后续激活。
- Native `sendMessage` 保留真实 parent `agent-message` 来源。rc.2/rc.5 的公开消息事件在内容前添加 `Agent <sender-id> sent a message: ` 文本块。群桥接先持久准入并继承标签，再登记包含该原生头的精确内容 hash；pre-step 同时检查当前 worker reservation、parent id、内容 hash。未知来源/改写内容不扩展共享权限。该表示若在未来版本改变会保守拒绝，不能用宽泛 source 白名单绕过。
- `interrupt(childId, { kind: 'ancestor', agent: root })` 只发停止信号，未消费 inbox 可能保留；取消结束后对该 child 使用公开 `drainChildren` 清理驻留执行。只读 `listChildren(root.id)` 不启动模型。全部注册和 session 引用受 `ctx.effect` 生命周期管理。
- 群成员的原生回合以 `turn/end` 的 `blocked` 结束时，退回收件箱的输入会让激活继续等待。插件通过子 Agent 的 `session/event` 与 `snapshotEvents()` 核对当前轮的 `agent/inbox/spliced`，仅在本次已接收的消息 ID 被领取后又退回时，将这次投递记为 `refusal`。
- 在隔离的桌面同版 Host 中，续聊没有新的激活句柄，且 `subagents.drainChildren` 不可用。此时对仍属该次续聊的子 Agent 调用公开的 `agent.inbox.remove(messageId)`，只撤销已被拒绝的那条输入，保留其他排队消息。
- `conversation.content` 工厂不能在自身内递归，即便更换 SessionProvider。采用同屏公开 `sidebarRightTabs.register` + `sidebar.right.pane.tab`，在父 entry 的 `children` 声明后注册自定义 session slot，再通过 `sessions.retain` 和 SessionProvider 展示实际 child。公开 `conversation.blocks` 与 composer chain 保证没有绕过群调度的直接发送框。
- A 的原始空 preset API fixture 与真实 Bot preset 的 B/C 集成验证分开；原始 API 成功不能替代群权限、结果归属和数据流检查。

详见 [A 实测说明](verification/group-collaboration/native-api.md)及 [实现与验收](verification/group-collaboration/report.md)。

### 2026-11-01 — 执行状态随问题展示

复用已注册的公开 `conversation.chat.node` 和原始群用户消息 metadata，在匹配 `turnId` 与 `inputMessageId` 的节点下方放置执行折叠行。与输入框共享现有群 view 订阅；按钮继续调用既有 Remote 的 stopMember/cancel/continueTurn，完整原生过程仍复用右侧面板。没有新增 API、依赖或内部导入，也没有尝试递归嵌入 conversation.content。实际验收见[记录](verification/group-inline-execution/report.md)。

### 2026-11-01 — 单成员思考与用户消息对齐

参考源码目录仍不存在；本轮查阅锁定 rc.2 公开 npm 包的声明与发布代码，实际 rc.2/rc.5 浏览器结果另见[验收](verification/group-member-process/report.md)。没有新增依赖或内部导入。

- `@deepseek-ai/dsh-client-ui-chat/client` 公开声明 `conversation.chat.reasoning.content`（root scope，输入原文 `text` 与 `running`），原生单聊 reasoning body 本身也调用此 Factory。使用已有 `renderFactorySlot` 调用，保留原生紧凑 Markdown 和本地化控件；不复制内部 `ReasoningRow` / `TurnProcessNodeView`。
- 折叠行与图标直接使用公开 primitives `DisclosureRow` / `IconThinkOutlineRegular`。群的姓名、头像、调度状态、停止入口由插件提供，因为原生单聊组件没有群成员身份。工具及完整历史仍在现有原生详情面板呈现。
- `sessions.retain` 公开接收 `SubagentAddress { parentSessionId, childSessionId, mode: 'unknown' }`。新 worker 可能尚未被全局目录发现，不能仅按字符串 ID retain。地址来自准确的群 root 和 delivery；模式交由原生读取解析，不猜测单次/持续模式。
- `starting` 阶段只有预留 child ID；等 `startActivation` 已返回、delivery 进入 running 后才读取。原生 `SessionReference.ready` 可能在读取失败时也 resolve，必须再检查公开 `SessionFace.getSnapshot().openState`，不能把空投影当成没有思考。
- `uiConversation.binding(reference.binding).target('chat')` 是公开可观察投影；读取 `ChatSnapshot.nodes` 的 `assistant-step` 数据，不解析底层日志或调用模型。引用、异步 readiness 和 React 订阅在收起、卸载、切换时释放或忽略迟到结果。
- 完整 `conversation.content` 不能在自身内递归。本次只嵌入公开的 root reasoning Factory，不新增聊天容器、发送入口或 SessionProvider 嵌套。用户气泡布局使用插件自己的主题 alias；原生完整用户 row 没有独立的公开 Factory。

## U0/U1：原生设置与基础控件（2026-11-01）

- `@deepseek-ai/dsh-client-ui-primitives` 的公开 `Modal`、`Input`、`Checkbox`、`SegmentedTabs` 已在隔离 rc.2/rc.5 实测。Modal 使用 body portal；初始焦点用 `data-modal-autofocus`，不额外维护 focus trap 或 document Escape。busy 是调用方的 `onClose` 门控；headless 保留业务标题与关闭按钮。
- `SegmentedTabs` 接受 `{value,label,id,panelId}`，自身管理方向键/选中项 focus，业务方负责 panel 身份与内容；同 Bot 保留面板，跨 `id+createdAt` 更换整棵面板，避免迟到请求影响新编辑器。
- `Input` 保留 input 属性，官方 `Checkbox.onChange` 接 boolean，且不公开 required。需浏览器 required 校验的明确确认框继续使用原生 HTML input。
- `@deepseek-ai/dsh-client-ui-settings/client` 的类型增强仅列入精确锁定 devDependency。`settings.section` 的 owner.close 可返回原页，`settings.plugins.tab` 由 Plugins owner 声明；两个 slot 均实测挂载成功，注册进入 `ctx.effect`。
- `SettingsForm` 在卸载时 discard。`SettingsFormModel` 为配置 namespace 的 revision-fenced staged form；fixture scope 实测保存/拒绝/卸载，不等于生产配置写入验证。Bot、记忆、连接器、通知 CRUD 保留现有 owner/revision 与业务确认，不强行映射为配置文档。
- 完整运行边界和命令见 [U0/U1 验证记录](verification/native-settings/README.md)。

## U2：页内详情与共享身份（2026-11-01）

继续复用 U0 已验证的公开 Button、Input、Menu、SegmentedTabs、Modal；新增公开 `Toast` 用于短暂成功反馈，错误仍保留在编辑表单中。其声明 `text/onDone` 从 ui-primitives 根入口核实；不导入内部详情或模型选择器。真实 rc.5 页内导航、Modal 草稿确认、50 Bot 列表、84 个主题/语言/尺寸页面已运行，见 [U2 验证](verification/ui-completion/U2.md)。完整 rc.2 与最终产物组合验证留到 U4。

## U3/U4：过程菜单与设置收敛（2026-11-01）

新增复用公开 `JsonBlock`，从 ui-primitives 根导出核对 `label/payload/defaultOpen/truncatedLabel`；rc.2/rc.5 实际下载和预览导出 JSON 已验证。其余 Menu、Button、Checkbox、SegmentedTabs 沿用 U0 API，SegmentedTab 必须提供唯一 `id/panelId` 并关联外部 panel；不仿制键盘导航。Toast 实际页内保存成功显示通过。原生 Menu 的 Escape、补充后焦点、准确停止单成员与另一成员继续运行均在两个 Host 组合验证。完整证据见 [U2–U4 验收](verification/ui-completion/README.md)。

没有新增 Host API/依赖，也未修改真实模型、权限、IM 门控。完整 child 会话公开 factory 无安全裁剪派发 prompt 的参数，继续只读原生呈现；不得以 DOM 删除、日志改写或私有组件替代。

## 群聊统计 S0（2026-11-02，rc.2 / rc.5）

- `conversation.composer.dock` 的 `activity` / `usage` 是公开插入位，但声明属于原生 `conversation.composer.bar`，**不是可在另一位置调用的公共组件 factory**。重复 children 声明在两个实际 Host 上均报 already declared。`RenderOpts.only` 只过滤获授权的 child，不能授权另一 entry 重用；详见 [S0–S2 记录](verification/group-statistics/README.md)。
- 批准方案的 fallback：准确父子地址 `sessions.retain` → `ready` → `binding.session.projections.faceOf('sessionStats'|'tokenUsage'|'contextPressure'|'modelSelection')`。只读、订阅/release，不 prompt。公开 face 返回 unknown，用局部 schema 校验，缺失不填零；不导入内部 projection implementation。
- `sessionStats` 使用 `turns/steps/decodeTokens/decodeMs`；`tokenUsage` 为 uncachedInputTokens/cacheReadTokens/cacheWriteTokens/outputTokens 四个互斥桶；原生 reasoning 已包含输出。速度不跨 child 相加；缓存率按输入权重。Host baseline 为全会话范围，不能以 Chat 已加载窗口替代。
- `contextPressure.projectedTokens ?? pressureTokens` / `contextWindow` 仅估计；缺容量不显示 0%。`modelSelection.lastUsed` 标记最近使用模型，不代表累计统计期间只用过该模型；next 与 lastUsed 路由不同时暂不显示估计。
- 原生已接受显示偏好：`configForms.get('ui-chat').getSnapshot().value.performanceUsage` 与 `subscribe`，须通过 scope 调用以保留 this；缺能力时固定简洁模式。不访问宿主乐观更新状态。
- UI 原生复用限于 Button/Menu/Modal 与既有 reasoning factory。统计数值薄展示为 fallback，不宣称复用了不可导出的原生 pill/ContextMeter。


### 群聊统计弹窗布局修复（2026-11-02）

- 公开 `Modal` 支持 `closeLabel`、`description`、`footer` 与 `contentClassName`；默认模式提供标题、关闭、正文留白，`headless` 则不提供这些布局。统计页改用默认模式，保留原生 portal、Escape 与焦点恢复。
- 依据已锁定 npm rc.2 包的 `lib/types/Modal.d.ts` 及 `lib/Modal.module.css` 只读核查：卡片应使用 `max-height: 100%` 约束在原生 overlay 的 padding box 内，不再自行按 viewport 减值；通过公开 `contentClassName` 设内部滚动，底部关闭保持可见。只从公开包入口导入。
- 当前配置的参考源码目录不存在，本次未重建或修改参考树；rc.2/rc.5 已发布包和隔离 Host 的验证结果见 [弹窗修复记录](verification/group-statistics/dialog-layout-fix.md)。

## Issue #26：运行中切换群权限与委派边界

覆盖 V061 记录中“群仍有运行/排队工作时禁用权限切换”的 UI 策略；原生服务契约不变。

- `GroupPermissionControl` 在有活动工作时仍可使用原生 `/permission` writer 修改群根会话；仅写入中、群归档/不可用等状态禁用。新启动的 child 捕获新 sandbox；既有 child（含多轮继续）不追随根会话权限变化。菜单明确说明这一范围，显示 `GroupRecord.cwd`，不迁移目录、不自动提权。
- rc.2 公开安装包 `@deepseek-ai/dsh-subagent/lib/index.js` 的 `captureDelegatedPolicyOverrides` / `appendDelegatedPolicyOverrides` 核实：sandbox 捕获自 parent session override；approval 始终固定 `never`。`@deepseek-ai/dsh-user-approval` 的 `decide` 在 never 下直接 rejected，不调用交互 answerer。这里只读核实，无内部导入或事件改写。预定参考 checkout 不在本机，使用锁定已安装包并分别运行 rc.2/rc.5。
- 复用公开 `Menu` 的内容和 `listClassName` 扩展，说明只在弹出菜单内展示，不占聊天历史/底栏高度。权限列表仍完整来自 Host catalog；保留原生 RiskConfirmation，不添加自建授权机制。
- Auto 的群聊说明修正为：无沙箱且可能误判，群聊委派拒绝后不会转人工批准；不能用根会话的 ask 描述承诺 child 的审批能力。
- 新增隔离 fixture 使用标准 Bot preset 的真实 `tools.execute(read/write)` 与 `approval.request`。rc.2、rc.5 均验证只读可读不可写、新任务实际写入、旧任务权限不变、never 不进入 answerer。模型为脚本适配器；无真实模型/正式桌面操作。详见 [Issue #26 验收](verification/group-permissions.md)。

### Issue #26 后续：原生复用补齐（2026-11-03）

均为公开入口，rc.2 已安装包只读核实，rc.2/rc.5 隔离真实 Host + 浏览器各 31 项检查通过，详见 [Issue #26 验收](verification/group-permissions.md#后续原生复用补齐2026-11-03)。

- **公开 `Menu` 的 `children` 只能放 `role="menuitem"` 行**（`MenuItemButton` 等，参与键盘遍历）。上一轮把说明 `<div role="note">` 放进 children 违反该契约。改用 `footer: MenuEntry[]` 加 `MenuLabel`（`{ type: 'label', id, text }`，非交互、`role="presentation"`）：footer 固定在可滚动区域之下并带分隔线；原生 `.label` 未设 `nowrap`，长文本自然换行。`MenuLabel.text` 只接受字符串，长路径换行依靠 `listClassName` 上可继承的 `overflow-wrap: anywhere`（listClassName 是唯一能作用到 portal 列表的样式钩子）。
- **公开 `PathLabel({ path })`**：单行路径，目录次要色、末段主色，溢出时左侧渐隐；用于建群表单显示所选工作区及原生工作区菜单行。
- **群工作区选择**：复用已接入 Bot 编辑器的 `ctx.uiWorkspace.pickDirectory()`（Host 原生目录选择，取消返回 null）和 `ctx.workspaces.list` 快照的 `items[].path/title`（页面模型已订阅，未新增订阅）。群 cwd 即 sandbox-policy 的 workspace-write 边界，且创建后不可变（`session.header.cwd`），故在创建时选择；默认仍是 Bot 共享工作区，Host 端校验与注册（`validateDefaultCwd`、`workspaceRegistry.create`）不变。无选择器时保留手输路径。
- **越权拒绝提示**：DSH 工具错误为 `HarnessError` 时，`tool/result` 事件写入 `error: { name, code }`（dsh-agent-loop `appendToolResult` 取 `result.error.info`），原生 Chat 投影原样映射到 `ToolResultNode.error.code`，PTC 子调用在 `subCalls`。结构化码：`FS_SANDBOX_DENIED`（dsh-fs-sandbox，read-only / workspace-write 越界写）、`AUTO_REVIEW_DENIED`（实验 Auto 审查拒绝）。`FS_PERMISSION_DENIED` 是 OS 权限错误，不属于访问模式，不计入。shell/进程内的沙箱失败没有结构化码，不从文本猜测。
- 提示只读当前最新问题的成员原生 Chat 投影（`uiConversation.binding(binding).target('chat')`），与执行详情、统计共用 `GroupStatsSource` 的 parent/child 引用，不唤醒 Agent、不新增 Host 状态或持久化字段；旧问题折叠时不保留子会话引用。
- 仍不复用、且有意不复用：`ApprovalService.setPolicy` 可公开切换 child 审批，但违背原生委派固定 `never` 的设计，且原生 `dsh-client-ui-approval` 只在该 child 自己的输入框接管审批，群聊中不可见，需自建桥接。rc.2 `dsh-client-ui-permission-presets/client` 只导出 `PermissionSelect` 类型、未导出组件或 `displayPermissionPreset`，故群聊权限标签继续自备。

## Issue #30：Bot 间消息位置与右侧 Bot 详情（2026-11-03）

均为公开入口；rc.2 已安装包只读核实（预定参考 checkout 不在本机），rc.2 / rc.5 隔离真实 Host + 浏览器各 30 项检查通过，详见 [Issue #30 验收](verification/bot-message-presence.md)。

- **根因：Chat 节点未声明 `groupTree`。** `@deepseek-ai/dsh-client-ui-chat/client` 公开 `ChatConversationViewNode.groupTree?: ChatGroupTree`（`'exchange' | 'input' | 'turn' | 'process'`）。未设置时节点“加入周围的步骤组”，完成的轮次会把它折进原生过程区（`hidden="until-found"`、`content-visibility: hidden`）。原 `MessageCard` 未设置，DOM 中存在、约占 50px 高，但文字不可见，就是用户看到的空白。
- **定位：** Definition 自选位置。
  - 来信（`dsh-bot-message`，relay）设为 `input`，是该轮输入，与用户消息同级。
  - 本方已发送通知（`dsh-bot-message-sent`，notice）设为 `turn`，留在本轮、过程折叠区之外。
  - 未用 `exchange`，避免 Bot 来信切分用户问题的交换区。
  - 不改变事件、source schema 或模型可见内容。
- **为何不用原生上下文行：** 原生 Chat 的 `relay` 只显示“来自会话 {session id}”，无法解析出 Bot 身份；继续使用本包已有的 exclusive Definition 与 keyed `conversation.chat.node` 渲染器。
- **样式：** 居中标记行（`已发消息给 / 已回复 / 消息来自 / 回复来自` + Bot 芯片 + 模式 + 时间），展开显示原文。
  - 只用 `--dsw-alias-*` token；Bot 名字颜色复用 `BotAvatar` 的头像色映射。
  - 图标为公开的 `IconRightUpOutlineRegular` / `IconChevronDownOutlineRegular` / `IconSettingsOutlineRegular`。
  - 原生 `ChatNodeInjected.hooks.disclosure` 可提供“随轮次重置”的展开状态；本次保留组件内状态（与原卡片一致），未接入。
- **内联芯片不可行：** 公开 `MarkdownText` 只接受 `fileMentions`（仅 inline-code 文件）与 `MarkdownDelegateProvider`（外链、文件打开），没有内联扩展点。模型正文中的 Bot 名字保持原生 Markdown，芯片只出现在本包的标记与面板中。
- **右侧 Bot 详情：** 复用 `group-execution.tsx` 已验证的模式。
  - 注册：`sidebarRightTabs.register({ id: 'dsh-bot.bot-panel', kind: 'dsh-bot-bot', title })`，正文与标题分别注册 keyed `sidebar.right.pane.tab` / `sidebar.right.pane.tab.title`。
  - 打开：`SidebarRightTabParamsMap` 声明 `{ botId, botCreatedAt?, section? }`，用 `sidebarRight.openTab(kind, { params })`。新导航保存 Bot 代际。只有会话仍绑定该 Bot 时，旧版仅 ID 的参数才可恢复。
  - 导航：正文读取 `useTabInfo().tab.navigation.{params,revision}`。页面类型未设 `multiple`，每个窗格只有一页，打开另一个 Bot 即在同页导航；`revision` 每次导航递增，同一 Bot 再次打开也会重置分区。
  - 回退：无 `params` 的恢复页显示本会话的 Bot。`sidebarRight.mounted` 无值或右侧栏未安装时，回退到原 Bots 页详情。
- **入口与复用：**
  - 入口为会话头部徽标、空白会话 Bot 身份和消息芯片；“查看投递与回复状态”打开本会话 Bot 的“消息”分区。
  - 复用 `BotAvatar`、`RoutinePanel`、`BackgroundTasksPanel`、`MessageOverviewPanel` 与公开的 `SegmentedTabs` / `Button`；“完整设置”仍进入 Bots 页详情，不在右栏复制编辑表单。
  - 390px 宽度时原生右侧栏以全屏呈现，属原生行为。
- **附带发现（未在本 issue 修复）：** 消息的来源校验（`MessagingCore.provenance`）把一轮中的非 ambient `user/message` 视为非用户来源。原生首轮会注入 `skill-catalog`，它不在 ambient 集合（`agent-instructions` / `runtime-context` / `time-context` / `tmux-context`）中。因此新 Bot 的第一轮若直接要求联系队友，`bot_message` 返回 `approval-denied`。现有 b2b fixture 与本次 fixture 都先进行一轮普通对话来规避。该检查涉及安全边界，建议单独处理。

### Bot 详情默认紧凑预览（2026-11-06）

主动工作摘要使用 rc.2 已公开的 `useTabInfo().tab.visible` 判断右侧 tab 正文是否可见，结合内部「概览 / 任务」分区和浏览器页面可见性释放轮询。紧凑预览沿用相同正文。工作页和摘要按 Bot 代际共用前台轮询和快照。新增 owner-only `dshBot.proactive/botWork`，先筛选 Bot 代际再读取最近 30 条工作，既有全局 `listWork()` 保持原调用形式。侧栏每组最多显示 3 条，概览只提示摘要内出现的状态。常规任务与主动工作详情继续通过 `layout.selectPanel` 定位到原 Bot 工作页，职责配置仍在该页。仅建议和关闭的职责可使用 Bot 代际与修订绑定，自动职责和实际派工保留模型路由与暂停检查。

- **宽度根因（只读契约核实）：** pinned `0.2.1-rc.2` 和本机 `0.2.2-rc.1` 的原生布局首次打开右栏默认占 frame 的 45%。公开 `sidebarRight.openTab()` 不接收宽度；`layout.openRightbar(track, fullscreen)` 仅报告呈现状态，不能设置宽度。`setRightbar(px)` 为内部存储动作，不调用。拖动宽度偏好在当前运行期间保留，刷新会重置，不能承诺跨启动记忆。
- **默认入口：** 在公开 `shell.overlay`（root/list）注册唯一 `dsh-bot-preview`，使用 `ctx.effect` 和 `slots.inject` 管理注册/卸载。会话徽标、空白会话身份、消息芯片统一打开公开 `Modal`，不调用 `openTab()`，不改宿主布局或持久设置。
- **原生复用：** Modal 管理 portal、遮罩、关闭按钮、Escape、焦点与嵌套模态栈。`className` 限制卡片为 `min(420px,100%)`，视口留白归原生；通过公开 `contentClassName` 增加内层滚动，因原生 content 本身不设置 overflow。
- **共享内容与显式侧栏：** 概览、任务、消息复用同一内容组件；“在侧栏打开”才调用原生 `openTab(kind,{params:{botId,section}})`，保留当前分区。原侧栏注册保留，兼容既有恢复页。“完整设置”先关闭预览再进入现有 Bots 详情页。
- **生命周期：** 切换会话或卸载清空预览；异步打开对话返回时，仅关闭发起该请求的预览，不能误关后来打开的 Bot。预览宿主或当前会话不可用时保留原页面回退。
- **测试 fixture 版本差异：** `0.2.2-rc.1` 的公开 Schedule Host `create(request, actorSessionId?)` 改为显式 `timing` / `target`；rc.2 仍是 `create(sessionId,request)`。仅在隔离 fixture 通过新增公开 `edit` 方法探测并选择创建格式，不异常重试写操作。提醒设为一天后，测试期间不执行。
- **验证：** 运行结果、截图和未执行项见 [Bot 预览验收](verification/bot-preview-layout.md)。此节的静态核实不代替运行证据。

### Issue #30 后续：群聊输入框的 `/` 指令与添加按钮（2026-11-03）

均为公开入口，rc.2 已安装包只读核实；rc.2 / rc.5 隔离真实 Host + 浏览器各 35 项检查通过，详见 [验收记录](verification/bot-message-presence.md#后续群聊输入框的--指令与添加按钮)。

- **原生 composer 无法保留：** 原生 `/` 菜单、popupSelect 与反馈对话框都挂在原生 composer bar 的子 slot（`conversation.input.overlay` 等）里；普通消息的发送由 hub 私有的 `defaultSink` 完成，没有公开钩子把它改投给群调度。因此群聊仍以 `conversation.composer` chain 接管（V061 结论不变），在自有输入框里补齐菜单。
- **群聊输入框与普通会话对齐（rc.2 / rc.5）**　公开的 `ComposerBarOwnerProps` 没有发送回调，`InputActions.submit()` 仍走默认会话。群聊沿用群根的 `conversation.composer` 插槽与 `actions.send`，复用平台的 `Button`、`Menu`、`PermissionIcon*`、`IconPlusOutlineMedium`、`IconSendOutlineMedium` 和触发器。输入框优先继承宿主列宽、边距和文本区上限（`--dsh-composer-card-max-width`、`--dsh-composer-side-clearance`、`--dsh-composer-text-max-height`），这些布局值缺失时分别回退到 712、16、336 CSS 像素。主题颜色采用两个版本都有的 `--dsw-alias-*`，无需访问宿主 DOM 或引入内部组件。
- **群根会话的原生指令目录：** 公开 Remote `commands/list(rootSessionId)` 只返回 `export`、`feedback`、`permission`（rc.2 / rc.5 实测）。`compact`、`goal`、`plan`、`model` 属于带模型 Agent 的 preset 组合，无模型的群根没有，所以群聊菜单不提供，也不自造替代。
  - 本包按此目录过滤原生行，并缓存到 `commands/change` Remote 事件或连接代际变化为止；读取失败不缓存，只隐藏原生行。
- **菜单：** 复用群聊已有的私有 `InputTriggerController`（`@deepseek-ai/dsh-client-ui-input-trigger/client`）。
  - 新增一个 `'/'` source，候选使用公开字段 `section` / `icon` / `label` / `description`，仅在 `position === 'leading'` 时返回，行内 `/` 保持文本。
  - 选中返回 `{ text: '' }`：控制器经 `slash/input-insert-text` 把已输入的 `/xxx` 删除，再执行动作。
  - 添加按钮调用公开的 `toggleSource(source, hit)`（原生“添加文件或调用指令”按钮的同一入口），以光标处的合成 span 打开同一菜单，并把焦点留在输入框，键盘仍由 `arbitrate` 处理。
  - 整段草稿是裸指令（`/export`，或本地化名称 `/下载日志`）且菜单已关闭时，回车执行该指令，而不是发成消息，与原生 composer 一致。
- **动作：**
  - 文件：群聊原有的上传（`fileUpload` 回执）。
  - 模型：打开群聊模型菜单（群默认与逐成员，V062）。
  - 权限：打开群聊访问模式菜单，写入仍是原生 `/permission`（Issue #26）。
  - 下载日志：`ctx.sessionLogDownload.download(rootSessionId)`（`@deepseek-ai/dsh-session-log-export/client`，与会话头部“下载 Session 日志”同一控制器和对话框）。ZIP 含群根 `session.vN.jsonl` 与每个成员的 `subagents/<id>/session.vN.jsonl`（实测）。
  - 反馈：`ctx.feedbackUi.openSession(rootSessionId)`（`@deepseek-ai/dsh-client-ui-message-feedback/client`），原生反馈表单在群聊页正常显示（实测）。
  - 两个服务都用 `ctx.get(name)` 按需读取，配本地结构类型，未新增依赖。服务不存在时对应行隐藏。
- **有意不复用：**
  - `ctx.commandUi`（`CommandUiRuntime`）只公开 `register` / `decorate` / `dismiss` / `popupFor`，候选合成与执行是私有的。
  - 不自行触发 `command/executed`：它表示原生 composer 已完成一次 Host 指令受理，由本包伪造会误导其他监听者。导出改走上面的下载控制器。

### Issue #30 后续：群聊统计栏与问题菜单（2026-11-04）

全部为公开入口。参考源码目录不在本机约定位置，本轮改为只读核对已安装的 rc.2 包（`lib/types` 与构建产物）。rc.2 / rc.5 隔离真实 Host + 浏览器各 30 项新检查通过，原统计运行检查（4 个变体）同时通过，详见 [验收记录](verification/bot-message-presence.md#后续群聊统计栏与问题菜单)。

- **原生 `Menu`（`@deepseek-ai/dsh-client-ui-primitives`）：**
  - `portal`：列表渲染到 `document.body`，不再落在群聊 `.panel` 下。原先就地渲染时，面板给所有 `button` 的边框、底色和内边距会套到原生行上，所以每行看起来像一张卡片。
  - `side="top"`：统计栏在页面底部，菜单向上展开。
  - `selectedId`：原生行尾对勾标出“跟随最新问题”或已固定的问题。原生只用 class 和对勾图标标记，没有 ARIA 选中状态；当前问题写进了触发按钮的可访问名称。
  - 行使用公开 `MenuItem` 的 `icon`（放状态点）与 `label: ReactNode`（问题首行 + 时间 · 状态 · 成员两行）；`{ type: 'separator' }` 把“跟随最新问题”与问题列表分开。
  - `listClassName`：只设置卡片宽度。原生卡片最大宽度 360px，行内为单行省略，两行标签各自省略。
- **`StateDot`**（同包）：轮次状态映射为原生语义——排队/运行 `ongoing`，暂停/待核对 `warning`，部分失败 `error`，完成 `done`，空闲/取消 `idle`。
- **`IconGaugeOutlineRegular` / `IconDatabaseOutlineRegular` / `IconChevronDownOutlineRegular`**（同包）：与原生输入框统计胶囊相同的执行和用量图标。
- **公共词表 `number.thousand` / `number.million`**（`@deepseek-ai/dsh-client-locale` 的 `common` 命名空间）：
  - 框架注入的 `t` 在本包命名空间未命中时会查 `common`，类型 `TranslateNS<'dsh-bot'>` 也包含这些键。
  - token 数沿用原生输入框的紧凑写法（517 / 12.2K / 1.2M），不再随浏览器语言变成 `69M` 或 `6900万`；原生中文同样是 `69M`。
- **有意不复用：** 原生输入框统计胶囊（`StatsPills`、`formatTokens`、`formatCacheHitPercent`）是 `dsh-client-ui-chat` 的内部实现，没有公开导出。本包只在 CSS 里对齐它的外观（无边框、14px 图标、次级文字、可点击项悬停填充），并保留自己的百分比格式（最多一位小数）。
- **措辞：** “缓存 x%”改为原生同款“缓存命中 x%”。统计栏和菜单的状态短语与群聊卡片保持一致（如“待核对”“已完成”“已取消”），同一状态不再有两种叫法。
- **主题 token：** 原生分隔符颜色 `--dsw-alias-separator-primary` 不在本包 rc.2 token 白名单内（`build/theme-tokens.ts`），改用 `--dsw-alias-label-caption`。

#### 统计范围提示与整个群聊合计（2026-11-04）

没有新增 API；仍使用前文的 `sessions.retain` → `projections.faceOf('sessionStats'|'tokenUsage')`。

- **范围提示：** 执行和用量两项的悬停提示写明统计范围——“仅本问题 · x/y 位成员可读取”，或“整个群聊 · n 个问题 · x/y 个成员会话可读取”。
- **整个群聊：** 问题菜单新增“整个群聊”，只在用户选中时读取。
  - 范围：群里所有已开始的成员会话，每个只计一次。被多个问题引用的会话归到第一个问题，不像单问题统计那样整条排除。
  - 仍在变化的会话（所属问题排队、运行或暂停中，或成员状态为运行或未知）保持订阅，数字实时更新。
  - 已结束的会话：每次最多同时读取 4 个；拿到第一份非加载中的快照就取消订阅，原生引用随即释放，读数在本视图内缓存。
  - 这样不会同时持有群里全部成员会话。原设计（S0）只为选中的问题保留引用，这一点不变。
  - 读取失败的会话下次进入该视图时重试；单次读取 20 秒超时，按“不可读”处理。
- **详情：** 弹窗显示合计（不显示单一模型或上下文估计），并按问题列出各自的 token 与缓存命中。
- **发送新问题后：** 统计切回该问题，与原有行为一致。

## 群成员运行失败原因（2026-11-03）

关联 [Issue #28](https://github.com/MJ-CJM/DSH-Bot/issues/28)。现象：用户本地三成员群聊中 Bot 回复只显示“部分失败 · error”。只读检查 `~/.dsh` 中三个成员的会话日志：均以 `turn/end.reason = { kind: 'error', error: { message: 'Insufficient Balance (request_id: …)', code: 'QUOTA', status: 402 } }` 结束，即模型服务额度用尽；其余 60 次成员轮次正常完成、1 次中止。插件只保存了 `stopReason: 'error'`，丢失了原生失败原因。

- **原生结果不带原因**：`SubagentResult.diagnostic`（rc.2 `@deepseek-ai/dsh-subagent` `lib/types/types.d.ts`）仅由 out-of-process 结果填写；本地 `spawn` 的 `captureLocalResult` 只返回 `output` 与 `stopReason`（`epochStopReason` 把 `turn/end` 的 `error` / `blocked` / `max-tokens` / `aborted|interrupted` 映射为 `error` / `refusal` / `max-tokens` / `aborted`）。`subagent/end` 的 `SubagentRunEndInfo` 同样没有原因字段。
- **读取方式**：结构化原因在 child 自己的 `turn/end`：`TurnEndReason` 的 `error` 变体为 `LlmFailure { message, code, status?, providerRetryAfterMs?, requestId? }`（`@deepseek-ai/dsh-session`、`@deepseek-ai/dsh-llm` 公开类型）。`recordDeliveryResult` 在 activation 释放前（两个 runner 都在 `finally` 才 `dispose`）用公开 `agent.session.snapshotEvents()` 读取最后一个 `turn/end`；只接受本次 delivery `startedAt` 之后结束的轮次，避免把上一轮失败归给本轮。只保存 `code`、`status`、`message`（≤1000 字符），不含工具输入或文件内容。运行结束后 `ctx.agents.get(childId)` 已取不到 Agent，故不能事后补读。
- **持久化**：`GroupDelivery.failure` 与群消息 source 的 `failure` 均为可选字段，旧数据不变；Host 投影与 Client 原生节点解析对畸形值只丢弃原因，不丢消息。
- **文案对齐原生**：`dsh-client-ui-chat` 内部 `failureMessage(message, code, t)` 将 `QUOTA`/`ACCOUNT_QUOTA` 映射为 `message.failure.quota`（“当前请求的额度已用尽”/“Request quota exhausted.”），`AUTH`、`ACCOUNT_SIGNED_OUT`、`ACCOUNT_SIGN_IN_REQUIRED`、`INTERRUPTED` 各有文案，其余显示原始 message。该函数未导出；插件 `t` 只覆盖自身命名空间（`PropsLocale<'dsh-bot'>`），读不到 `chat` 文案，因此按相同映射与原文自备 `groups.failure.*`，并在旁边保留 `QUOTA · 402` 便于排查。原生全局额度提示 `shell.quota-notice` 只由已打开的 Chat 绑定触发，不覆盖群聊消息里的原因。
- **重试**：rc.2 `dsh-llm` 默认可重试码为 `EMPTY_RESPONSE`、`RATE_LIMIT`、`SERVER`、`TIMEOUT`、`TRANSPORT`；`QUOTA` 不重试，与用户日志中单次尝试一致。
- **验证注记**：Session 日志 `session.v4.jsonl.zstd` 为追加的多帧 zstd；Node `zlib.zstdDecompressSync` 一次只解一帧，需按 `info.engine.bytesWritten` 逐帧解码。


## 群管理 UI 与原生 View（2026-11-05）

实现与证据：[方案](design/group-management-ui-proposal.md)、[验收](verification/group-management-ui.md)。均使用公开入口，未新增 runtime 依赖或 Host Remote。

- **`conversation.view` 的 ID 必须保持唯一**：当前群根只动态注册 `dsh-bot-group-management`，内含成员/活动/设置。原生 `ConversationSessionHeader` 以 `view.id` 作为 React key，`viewTabs()` 又直接读取全部 slot entries；用低 `priority` 再注册 `chat` / `trajectory` 虽能临时接管内容，却会制造重复 key。真实 desktop 断点证明临时注册和 `conversationViews` 均已恢复后 DOM 仍可能残留，因此不能靠 disposer、`await` 或隐藏 CSS 修补。最终完全移除临时 activator，不再复用其他 View ID。
- **不要把父级注入当成公共子 slot 能力**：`ConversationSessionHeader` 自有 `selectView` 属于其父注册的 inject，不会自动提供给 `conversation.session.header.utilities` 的贡献；实测直接读取得到 `selectView is not a function`。`uiConversation.binding(sessionId).activate(target)` 激活的是消息装配 target，不是原生会话 View 切换。本包不伪造这些能力，也不读取宿主私有 Store。
- **运行定位遵循当前原生 View**：目录打开仍复用一次性 `runRequests`，只有 Host `groups.open` 成功且导航未失效才发布。管理页已激活时，`GroupWorkspaceView` 消费请求并定位活动；在“对话”中，`GroupConversation` 通过公开 `quotedMessage` 找到原问题、`loadThrough` 加载真实历史，再聚焦原问题及既有内联执行。管理页内部继续使用 `openView(view, turnId)` 和 `completeViewRequest()`。不强制覆盖原生 View 偏好，不复制消息或执行状态，不启动模型。
- **公开原语与搜索**：群目录/详情使用 `Button`、`Input`、`Menu`、`PathLabel`、`SegmentedTabs`、`StateDot` 和 `rankByName`。共享 `SearchField` 同时用于群目录和最近对话；筛选收进原生 `Menu`，刷新使用图标按钮。目录只读取 catalog 快照，不逐行读取 `GroupView`。
- **成员与相似列表**：成员显示真实描述、状态、有效模型及来源，`bot-…` 占位 ID 不再冒充职责。资料、查看执行、单聊追问进入成员 `Menu`。Bots 与最近对话复用同样的搜索、头像、摘要和低权重操作，不引入另一套卡片或主题。
- **窄屏**：原生会话 `conversation.view` 的内容区可以没有内边距。仅在 `[data-group-view="dsh-bot-group-management"]` 且宽度不超过 760px 时为概览增加 16px 左右留白；Bots 目录和桌面布局不受影响。实际 desktop 以 `dt` 的位置验证边距，不只检查页面 `scrollWidth`。
- **单聊草稿**：复用 `sessions.using` → `reference.ready` → `conversation.input.requestDraftInitialization(binding,{prompt})`，目标为精确 Bot 代际的主会话。仅填草稿，`blocked` 时不覆盖已有草稿，不发送消息或启动模型。
- **目录订阅**：本包 `PollingCatalog.watch()` 是纯被动 listener，与主动订阅独立计数，没有 scheduler 首订阅/末订阅副作用；`GroupView` 和 `BotCatalog` 继续使用原 subscribe/dispose。它不是新增的 DSH 公共 API。群根切换后注销 View，全部注册和监听纳入所属 `ctx.effect`。
- **`uiConversation.imageUrl` / `ImageLightbox`**：仅对真实图片 attachment 获取授权 URL 并预览，其他附件走原打开流程。夹具通过公开 `attachments.admitPromptContent` 和 `session.append` 创建合成图片消息，不调用模型；普通文件上传不冒充图片预览。
- **验收边界**：当前 `scripts/dsh` 为 rc.1，另有显式 rc.2 CLI 矩阵；均使用真实 Host + Chromium + 合成模型。正式 desktop 为 `0.2.2-rc.1`，30 项交互检查通过、renderer error=0，临时调试端口已关闭。正式数据无图片附件，正式图片预览仍 FAIL(NOT_RUN)，以隔离真实图片链路补充而非冒充正式数据通过。

### 群管理评审修复（2026-11-06）

- `PropsRuntime<'conversation.view'>` 包含公开的 Session 标准属性 `sessionId`：rc.2 的 `ui-conversation` `slots.d.ts` 引入 `ui-session/client`，后者通过 `SessionStandardProps` 扩展该属性。渲染器用它核对当前群根，避免会话 retain 交接期间把另一个群的设置渲染出来。未读取私有 View Store，也未新增运行时依赖。
- 动态 View 注册把同一事件循环内的变化合并，执行时重读公开 `sessions.list` 与群目录；空目录不访问 Session 服务。所有定时器、监听和注册由同一个 `ctx.effect` 清理。普通会话、瞬时子会话以及 A→B→A 切换均有回归。
- 原生 `openView` 请求及已有目录请求分别携带一次性序号；管理页将同一请求用于活动定位和既有 `GroupStatisticsBar`。手动统计范围不会被目录轮询覆盖，失活时释放 `sessionStats` / `tokenUsage` 引用，恢复时保留用户选项。对话页的历史查找、动画帧和消费也核对精确请求编号。
- 历史问题缺页时展示本地化占位；只有明确点击单聊追问才复用 `quotedMessage` 的既有分页查询，新增的可选 `AbortSignal` 是本包 Client 参数，不是新的 Host Remote。正文、附件占位与消息 ID 分开，只有真实正文填入草稿；失活、离开或目标 Bot 代际变化会取消交接。
- 搜索框复用公开 `Input.icon` / `ref` / `className`：原生包装元素负责边框和焦点，内层 input 不再重复绘制。清空使用原生 `Button` 与已有中英文文案，支持键盘并恢复输入焦点。未导入内部组件。
- 会话设置页重用已有 `GroupEditor` 和 revision / membershipRevision 冲突校验；归档群保留禁用语义。本轮未新增模型请求入口或更改 Host 调度与持久结构。

本轮命令、运行证据与未覆盖项见[评审修复验收](verification/group-management-review-fixes.md)；此前 desktop 截图不能作为本轮代码的验收结果。

## rc.2 主动群审阅与外发确认

- 群审阅沿用插件的 `GroupTurns` 和 delivery 记录。rc.2 的 `SubagentActivationSpec` 缺少来源字段。此处复用公开 `agents.create` 的 `parentAgent` 和 `meta.parentSession` 建立群根与子会话关联，通过 `Agent.followup` 投递显式来源 `dsh-bot-group-proactive`。子会话发布前注册所属 scope 的 `agent/pre-step` 钩子，仅允许获准的消息 ID 进入一次模型请求。沿用公开 `waitIdle`、Session 事件和 flush；所有资源随 Agent 或 Host 释放。
- 使用公开 `sessionController.inspect(sessionId)` 验证原生子会话的 `events` 和 `meta.parentSession`。rc.2 合成 Host 工作流要求 CLI 显式版本匹配，防止在较早宿主上把缺少 `inspect` 误记为产品回归。
- 外发通过插件现有 `OnceGrants`、`ManagedOutlets`、`Notifications` 记录和 `NotificationPort`。工作台 Remote 的所有者确认绑定正文与目标，随后按原通知生命周期创建单次发送凭证。此路径只用于已验收主动任务的固定 CI 摘要。通用通知工具继续走原生活跃会话数据审批，当前 rc.2 仍没有可复用的脱离会话通用审批接口。

- CI 群跟进复用同一套公开 Agent 和 Session API。一次跟进产生新的原生 child 和明确的 `factId`、`predecessorTurnId` 来源字段。Host 在新事实摄取、前序群轮次结束和启动恢复时查询协调器，复用原群队列与数据流。既有 CI 收件箱负责摄取，没有增加定时任务或新的 DSH API。

- v6 的来源撤销沿用 Typert owner principal 校验，只允许操作当前配置的收件箱 scope 与代际。群技术审阅沿用相同公开 Agent、Session 和群数据流，正文增加经核对的测试退出码和产物哈希。最终接受仍调用原工作台验收方法。 [开发交付](verification/proactive-development-handoff.md)

- 工程主管协作复用同一群队列及原生 Agent，固定规划、实现、审阅三阶段。`requestBudget` 是插件 turn 的授权字段，不是新 DSH API；`agent/request` 设置输出额，所属 Agent scope 的公开 `llm/stream` 钩子核对准确 `options.sessionId` 与完整 `GenerateOptions` 的文本输入保守上界。普通产物群审阅和新事实跟进也使用该字段，不能绕过职责的 token/request 预留。原生空 `toolHistory` 合法，存在实际工具声明/新增工具时拒绝。
- 实际用量来自公开 `assistant/message.data.usage`，含 input、cache read/write 与 output；缺失时不编造费用。群验收从 `sessionController.inspect` 重读 `meta.parentSession`、准确 input/assistant、`turn/end` 和群发布记录，校验输入/输出摘要及完整文件产物。
- 取消只先发 `Agent.cancel` 不足以证明结束；本机清理以实际取得的 `AgentHandle.dispose()` 和 `Agent.whenIdle()` 完成为证。未尝试创建也能证明没有本机执行，已尝试但丢失 handle 的结果保留未知。群按准确 Assignment 等待已有 turn 链及成员清理证明；短期有界内存证明缓存解决协调器取消回执晚于 active 删除的竞态，不从持久 cancelled/unknown 状态推断已清理，也不退款未知用量。
- 插件的 `Groups.startProactiveReview` 会在已有群串行队列内调用授权检查回调；回调不能再次调用 `groups.view/list`，否则重入同一队列会互相等待。完整 group grant 在队列外校验，队列内继续核对实际群成员、Bot revision 和精确来源；回调只检查配置、目标、工程范围与协调器授权。此限制由真实 Host 三阶段夹具发现，不能仅用无串行队列的 test double 推断通过。

## C/D：文档任务和独立方法评估（2026-11-08）

- 文档快照复用同一 Coordinator Engine/Ticket/Assignment 和 `agents.create`、`agent.followup`、原生会话持久化与 owner review；没有新增模型执行器。零工具限制和预算检查与 CI 共用。
- 方法评估使用锁定 `@deepseek-ai/dsh-skill` 公共 `register(skill)` / `get(name, {scope, cwd, signal})` API。参照已安装 rc.2 包导出的类型，使用窄结构接口（同现有 capabilities.list 适配）；未导入内部路径、未新增依赖。
- 注册在 `agentCtx.effect` 中，返回原生 disposer；每个评估会话注册同一实验名称的局部方法，`get` 后核对 provider/body，并在实际 `llm/stream` 消息中确认方法正文，持久化加载摘要和请求摘要。不会写入 Bot 的日常 Skill，也不会自动采纳。
- 本地原生 Host 首轮实测：文档提交去重及 owner 验收，12 次开发/未见/最终留出四臂测试均经过真实 registry 与会话执行；使用本地确定性模拟模型，13 次请求、0 次真实模型请求。冷启动不重复执行。机制通过不等于真实模型质量提升。
- 默认方法评估判定仅为 `exact-json-v1`；无工具结构化文本之外的工程/开放式质量评估不声称支持。A/B 已关闭的工程执行边界保持关闭。

## 会话头像与 Host 配置重载（2026-11-09）

隔离 rc.2 Host 复现：`ConfigEditor.edit` 重载插件后，原生 Agent 可继续被保留，而插件 `getBotBinding` 的临时 WeakMap 项已注销。因此，“没有临时绑定”不能直接用于判定已保存的 Bot 主会话不存在。

`MainSessions` 仅对已有的准确 Bot 代际映射，结合公开 `sessionProjections.snapshot(session).values.agentPreset` 与会话元数据判断归属；存在冲突的临时绑定仍拒绝。此路径不重建运行时绑定、不改变工具/模型授权。活动 Remote 同时保留有代际信息的历史会话，收件摘要仍仅统计主会话。见[回归记录](verification/session-avatar-reload.md)。

## Bot 聊天视觉落地（2026-11-12）

- `conversation.content` 的公开局部 `slots.views` 接受 `ConversationViewsProps`。自有弹性包装内部继续 `renderSlot('conversation.session', {})`，解决原生 blank view 返回 null 时输入靠顶；`embedded` variant、原生 scroller 与 composer 保留。自有外层限宽，不选择或覆盖原生内部 CSS。
- `conversation.composer.dock` 为公开 list。统计在首条回复后加入会使输入上移，故仅当前 Bot 模式 occurrence 的 React context 提供零宽、`aria-hidden` 的 22px 占位；真实统计继续显示，普通模式返回 null，模式退出注销。实际空态→首条几何位移为 0px。
- 原生 `conversation.content` 没有 composer placeholder 透传；InputBar 不是公开组件，故保留原生占位文案。布局服务没有隐藏窄屏折叠侧栏轨道的公开方法；保留原生轨道。右侧按需详情的 1100px 覆盖布局由插件拥有，不修改宿主侧栏内部规则。
- 原生审批验证通过公开 `approval.request({agent, toolName, reason, signal})`，必须位于已打开的真实 turn 内；本地 fixture 不执行文件或外部操作。Browser 点击原生拒绝入口后，核对实际 `approval/asked` 与 `approval/decided` 同一请求 ID，且原生输入恢复。
- 群专家请求展示识别本包已有 `authorKind='bot'`、`stopReason='expert-request'`、`causeId='expert-request:…'`，不按 JSON 内容形状推断。只折叠这类执行参数，保留原始来源及普通消息。

实际同包来源、视觉矩阵、重启和部署记录见[视觉交付验收](verification/bot-mode-visual-delivery.md)。未新增宿主适配或运行时依赖。

## 团队配方与普通群本地选择（2026-11-14）

- 锁定参考 tag `dsh-v0.2.1-rc.2`。复用现有 `Groups`、公开 `storageDomain` 的 `domainTable/get/put/delete` 和原有成员编辑、Remote 注册；配方是严格 v1 偏好记录，不创建新的团队执行器。模板映射只声明 `standard/minimal` 兼容，不声称相同模板保证工具、provider 或凭据可用。
- 公开 `dsh-agent` 的 `agent/request` 是 agent scope 的 waterfall（`packages/core/agent/src/runtime-types.ts`）；以 worker 所属 `agent.ctx.effect` 注册观察器并调用 `next()`，不修改模型配置或审批。持久化计数是观察到的请求事件数，失败前的请求也可计入，不等同实际计费量。既有执行、预算和取消门禁继续决定是否启动及允许调用。
- 配方仅白名单化名称、模式、按需偏好、角色标签、偏好 Bot ID 和模板；不导出会话历史、记忆、凭据、模型配置、工作目录或执行授权。应用只能在普通群通过既有成员准入完成；新成员的共享历史提示在确认按钮前展示。
- 同包真实 Host、浏览器与日常部署证据由本轮 OpenMaus 总验收统一记录；编译或单测通过不代表这些运行验证已执行。

## 条件跟进与记忆最近变更（2026-11-14）

- 条件跟进复用已有 FollowUp policy/watch/head、事实 ingest 游标和同一维护 tick。结构条件只能选取本人现有卡上的准确目标：子任务 parent/child/turn/sourceGeneration/nativeRevision，或原 CI Work 的 sourceGeneration/thread/attempt/observedAt；不新增调度器或自动模型入口。公开 `session/event`、`sessionPersistence`、`subagents.startActivation` 已在既有 API 核实记录中覆盖，未知结束原因继续 tracking，不推断成功。
- CI 复用现有 `ingest-batch` 观察和 `pb_ci_head`，满足后进入原工作待核对卡，失败保留失败事实。期限、停跟、源撤销与代际变动继续由原持久状态裁决；已消费条件不重放。条件卡保留准确原 origin，原生子任务的条件卡返回原父对话。
- `dshBot.memory/changes`、`restore` 是本插件 owner Remote 扩展，不是 DSH 原生 Memory API。直接读取既有耐久 op/version/payload 日志；`restore` 以当前 `expectedRevision` 提交新的 revise，保留当前权限/限制与旧版本来源。遗忘 tombstone、已擦 payload、清理屏障、跨 Bot 私有条目与已撤销来源均不可恢复。UI 只在本人现有记忆页按需查询，网络结果未知后清除旧恢复控件，不自动重试写入。
- 单测和静态合同不替代同包实际 Host/Browser 或日常部署；这些证据由 OpenMaus 总验收统一记录。

## OpenMaus P0 资料与原对话续办（2026-11-14）

- 复用已有公开 MCP/Connectors 的空闲维护、native Credentials 的 describe/set、Agent.followup 与原生 Session 实质人类事件；没有新增 DSH 内部导入。followup 的 void 返回只作为排队收据，不能证明模型执行或实际交付。
- 本插件 Owner Remote 增加 taskSupport/addMaterial/resumeWork/pendingTasks。注册仍在既有 Supergroup Typert contribution 与 ctx.effect 中，资料和连接门禁属于本插件协议，不冒充 DSH 原生 API。
- 资料的独立持久来源只承载本次明确选中的文件或固定 CI 结构化观察，绑定来源版本、内容摘要、原 work 和固定读者。主聊旧 unknown/no-egress 不修改；原输入文字继续走原来源标签。资料作为 quoted candidate 数据，不获得工具、审批或消息来源身份。
- SupergroupAuthority 的 projectInput 是本插件既有 Host capability 的窄内部投影回调；Groups 从真实输入调用并继续精确匹配。原生人类事件保持原样，群派工沿用 dsh-bot-supergroup 来源。

源码与单元验证、统一 Host/Browser 接口及待运行范围见 [P0 阶段记录](../tasks/supergroup/openmaus-p0-progress.md)。最终同包实际运行结果由统一验收单独记录。

本轮真实官方 `0.2.2-rc.3` Host 暴露：`ctx.subagents.listChildren` 不存在（该版本包把查询提供为公开函数）。本插件不新增版本专属导入；按 `typeof` 检测该可选方法，缺少时直接沿用已有公开 `sessionPersistence` 原父 `subagent/catalog` 分页恢复路径，仍逐条核对 child 的不可变 parent/origin/createdAt。不能将方法缺失当 transient TypeError 无限重试。相同 fallback 已补方法缺失与 query 不可用两种单测；实际 Host 证据由最终同包验收记录。

同轮增量验证进一步确认：native 子执行发布前后父 catalog 的 append 不等于父日志已 flush；当前 Host composition 的全局 `session/event`/`subagent/*` 观察也不能替代准确父 Agent scope。FollowUp 复用现有维护 tick，仅为已启用主体的现存 main `ctx.agents.get` 实例用 `agent.ctx.effect` 挂 `session/event` 与公开 `subagent/start/end`，不激活 Agent；初次挂载先 flush 真实父日志并补原 baseline。热事件只唤醒原 `childChanged`，仍由原持久 reader 生成事实；end 若 resident 已释放，通过公开 `sessionPersistence.stat().header` 核对 parent/origin/createdAt。换主、停用与卸载均撤销观察器，未知/外部 id 不推断完成。

## 复审：当前记忆权限与待处理聚合（2026-11-14）

- 历史和差异返回前同时核对目标及其递归来源的当前耐久版本：secret/revoked/pending-cleanup、遗忘、未知读者、未知来源或缺失账本均不返回旧 payload/previous，也不允许恢复。显式 private→shared 发布只接受已有耐久 promote 授权及准确 parentVersionId；来源后来收紧 readers 或增加 restriction 后该旧发布也拒绝历史/恢复。默认 no-egress 不影响本人已获准的本地查看。
- Bot 列表待处理聚合分页读取已有 FollowUp 与 Work owner Remote，不生成卡、不更新已读/已解决；本地观察暂停不隐藏既有 open 待补充/待核对。unknown 仅提供原任务核对入口，不重放执行。
- 原生问题/审批依赖公开 Slot `GlobalStandardProps.useSessionStatus` 的真实 pendingInteraction；仅打开准确 main/已核实 child，继续使用原生 composer 的提问/审批入口，不提供自建批准或拒绝按钮，也不覆盖 composer pending guard。

## 复审：原请求续办的动态上下文（2026-11-14）

- 首次无 group/work 的真实原 main 人类输入可关联连接阻碍，关联本身不启动模型或组群。ready 后的显式继续以耐久 operation／message／正文与原输入摘要绑定；用户气泡只保留用户表达。
- `systemPrompt.section` 的 provider 在 assemble 中求值，原生 admission 的 `refreshContext` 不重跑 sections。真实 rc.3 Host 暴露系统 section 无法承载后续才建立的续办回执；改用公开 `systemPrompt.context({ required: true, interpolate: false, text })` 动态投影，资源在所属 `agent.ctx.effect` 内清理。沿用原生 runtime-context 载体，不新增来源种类或将 ambient 当成人类授权。
- 该上下文只为准确原 main／原输入／已持久继续回执提供原问题、既有 work 路由及已准入资料；执行前再次核对连接代际、配置、期限、状态和资料标签。最终 v10 的实际合成 Host 已验证该组合，收据见本轮总验收；新包 Browser 仍由主编排方执行，不以源码或编译替代。
- 原生 pre-step 的公开 claimed messages 先参与 context refresh，之后才 append 到 Session。续办投影因此还核对 claimed message 的准确 id／正文摘要／前一条真实输入、原输入摘要和耐久回执；只在所属 Agent 本次入场内使用，随后按实际消息或生命周期清理。不能仅从 provider 调用时的旧 snapshot 推断新输入已到达，也不能凭相同继续文案复用授权。

### P0 复审：原任务 receipt 与 native dynamic context

公开 `systemPrompt.context({ required: true, interpolate: false, text })` 用于运行中的原工作操作事实。只读 AgentLoop 已核实 assemble 早于 claimed-input pre-step，refreshContext 早于 user event append，因此本插件先在 `agent/pre-step` 精确核对已持久 Owner receipt 与真实 payload.messages，再为同一 Agent 的当前 step 投影 required runtime-context。没有新增消息来源 kind，不从 runtime-context 或相同文案推导 human 授权；实际派工仍重核原身份、来源、配置、期限和资料版本。section 保留给稳定系统提示，用户气泡仅显示自然用户表达。

首次无 group/work 的原 main 连接受阻关联、原子 work 变换、UI 单调 revision/文件 epoch 和本轮源码与实际 fixture 状态见 [P0 复审记录](../tasks/supergroup/openmaus-p0-progress.md)。最终同包运行由编排方统一记录。

## v11 首次连接阻碍的证据边界（2026-11-14）

`forSession` 仅在本条真实原输入后有原生 assistant tool-call 与准确 turn/callId 的失败 tool/result，且工具命名空间对应当前启用但未就绪的 connector，才建立首次关联；同连接后续成功清除失败。普通回复、引用错误文字、无关工具及旧输入失败不能推断任务受阻。只复用现有 Session 事件与 Connectors 定义／运行状态，没有新 API 或 guard 放宽。

## 2026-11-16：记忆整理与持续任务

实现及证据见 [实施记录](reports/continuous-agent/implementation.md)。复用公开 `agents.create({ sessionId, meta, agentOptions, setup })`、`AgentHandle.dispose`、scoped `tools.restrict/guard`、`agent/request`、`agent/request-error`、`llm/stream`、`sessions.flush`。实际 rc.2/rc.3 Host 验证单次请求、工具拒绝和注销；不是只靠类型推导。生成 Session 纳入原 memory admission/lineage/forget。

`defineDomain` 的 `compatibleVersions` 允许 per-record 读旧记录；不兼容记录可能被跳过，不能据此安全降级。memory 格式 3 升级在旧 v2 layout 表写 strict-schema 围栏，旧 reader 拒绝；保留冷备份回退。

`ApprovalService.request` 的公开合同是 same-process request；`approval/asked` / `approval/decided` 是审计，不是持久可重放工具。恢复页只投影等待，不代替原生许可。原生日程 rc.2 与 rc.3 自然冷启动跨期实验均未产生到期收据，自动定时桥不启用。

## 群回复副本与持续回传授权（2026-11-17）

- 普通群根会话是公开 `GROUP_ROOT_PRESET` 的无模型日志容器。不能把子 Bot 的原始私有标签合并到根会话后，再拿它作为下一轮全群输入的读者判断；不同 Bot 私有读者求交会阻断后续群聊。
- 本插件 `DataLabel.groupCopies` 引用同群已 delivered 的精确 managed envelope。复用公开 `Session.snapshotEvents`、既有 flow 表和 OnceGrants 的耐久消费记录核验已发表正文，建立独立的群上下文标签；不修改原根标签、read receipt、private readers 或 source version。未知正文、失效 epoch/policy、其他群/外部目标、secret/revoked/pending-cleanup 仍拒绝；原始记忆普通更新不撤回已经批准公开到该群的不可变副本。遗忘清理仍使关联副本不可用。
- 仅普通群使用副本投影。Supergroup 的原 owner Agent 保留既有严格来源标签和原生 admission，不能借普通群投影清除真实 Agent 的私有来源。
- 持续批准是本插件 owner Remote 的偏好，不是 DSH 原生工具权限。`decideExport(..., 'always')` 先发布用户所见的本次完整回复，成功后保存准确 Bot 代际、群代际、成员版本和完整读者；后续每条回传仍单独签发、消费并核对 exact-content grant。`revokeExport` 关闭将来的自动回传；成员变动即失效。模型工具和非 owner Remote 均无权设置。
- 群设置复用同一耐久偏好：owner-only `getExportApprovalSettings(group)` 返回当前完整读者、可设置的实际成员、有效偏好和群／成员版本；Supergroup 读者含原工作 authority 中的额外 Bot。`setExportApproval(group, bot, enabled, expectedRevision, expectedMembershipRevision)` 对两个版本做 CAS，开启前核对实际成员、全部 Bot 代际及既有 Supergroup authority；关闭允许清除失效偏好。该入口仅保存未来偏好，不发布已有待审核正文、不改私有读者、工具或模型权限；每条未来回复仍走原 exact-content egress。失效的 authority 不因这个设置恢复。
- Client 用公开 Remote 返回的 flowId/deliveryRevision 更新预览身份，解决旧记录恢复后的首次审核失效。审核入口位于折叠详情之外；原生执行权限与群数据回传授权分别显示。发送前的数据阻止、并发版本冲突和不确定网络结果分别提示，不自动重复执行或发布。

同包实测及本地部署结果见[群回传续聊与持续授权验收](releases/v0.7.1.md)。

## 主会话身份与群路由（2026-11-18）

- 本插件 owner Remote `openConversationExact({ botId, botCreatedAt })` 为目录入口提供精确 Bot 代际；旧 `openConversation(botId)` 保持单参数兼容。已保存主会话指针若不再合格，两者都拒绝自动创建替代会话，显式 fresh 恢复继续使用原指针 CAS。状态中的 `boundMainSessionId` 仅指向当前 Bot 代际的原耐久地址；`mainSessionState: unavailable` 是单项读失败，不影响其他 Bot。
- 复用公开 `sessionController.projections({ sessionId }, signal)` 核对冷会话的 sequenced 当前 preset，不把 migration-required 的缓存提示当成身份保证，不 inspect 正文或激活 Agent。驻留 Session 的有效投影先于旧进程绑定；新建会话也必须通过同一身份检查，不能接受原生空白复用时降为 standard 的结果。
- 群输入先读取准确同代 `groups/view` 以确定普通群或 Supergroup，再核对自动工作的原 group/work 地址；未知分类不回退到普通发送。原生审批／问题优先占据 composer；只有目录精确 root，或 id 以 `group-root-` 开头且原生 preset 为群聊根的会话可挂群输入（2026-12-09 #92 起，普通会话选「群聊」模式保留原生输入框）。未提交的路由读取在 composer 卸载时失效，已提交写入仍核对原回执，不以取消读取推断写入失败。
- `GroupSummary.exportPendingCount` 是可选的安全计数投影：只包含仍可直接拒绝的 held 回传，不读取预览正文。读者失效或过期仍可计入可安全丢弃项；已归档、已交付、缺失 flow 和尚未重建的旧 native-failure 不计入。该计数不发布、不重建、不清理任何正文。源码回归与同包运行证据分别记录。

## 群后台与 Bot 互问的工具边界（2026-11-28，#68）

正常群成员、自动协作成员和受邀 Bot 复用单 Bot 的 `nativeToolPolicy` 与已分配 MCP 连接器。群执行仍先核对准确的 reservation、成员身份和当前用途；原生工具通过既有 `nativePolicy` 固定公开 `tools.get(name, agent)` 返回的 ToolDefinition，连接器通过已有目标与代际校验。未登记工具、同名替换及未分配连接器不会因来自群聊而获准。群消息与记忆工具继续核对本插件实际注册的定义。原生审批、Bot deny、沙箱及数据范围检查继续执行。

初次安装保护时，群工具尚未完成注册，因此初始继承工具的可见性按准确 reservation 判断；模型工具目录和每次实际调用均重新核对存活授权。原生来源持久化或 MCP 审批等待之后，底层执行前再次检查任务是否仍有效。Bot deny 同时覆盖继承和本地连接器工具。只记录记忆、受限跟进、失去 reservation 或初始化失败的群子会话仍保持封闭。受邀 Bot 仍不自动注入私有记忆，只保留其原有显式查询能力。

原生 spawn 默认把子任务审批固定为 `never`，不会自动沿用群根的 `ask`。DSH-Bot 对准确有效的正常群成员，通过公开 `approval.overrideOf(root.session)` 和 `approval.config.policy` 读取 owner 的群策略，再以公开 `approval.setPolicy(child, policy)` 同步 `ask / never`；首次入场及 `agent/pre-step` 均核对，覆盖同一成员续办。仅同步审批策略，不修改继承的沙箱，也不自动批准。最终工具执行还核对根身份与当前策略，审批等待期间根切换为 `never` 时，旧批准不能继续执行。额外 required 群权限 context 明确这一产品策略，保留原生上下文。未调用声明为私有的 `effectivePolicy`，也未把群根伪造成开放模型 turn 代理审批。

PR #69 复审补充：原生 `ToolBash` 可在工具 body 内请求沙箱提权，发生在 `tools/execute` 前置检查之后。因此成员 scope 还注册公开 `approval/request` prepend waterfall：进入时固定准确根 Agent、策略及公开 `approval/policy` 事件版本，等待 answerer 返回后、原生 `ApprovalService.request()` 返回前再次核对。根策略往返变化、reservation 失效、根替换、取消或 effect 卸载均使旧批准失效；等待期间的下一次 pre-step 刷新不能重新授权旧请求。失效的 `allowed-once` 转为 `rejected`，取消转为 `cancelled`，由原生 `approval/decided` 记录最终结果，随后原生工具自行拒绝执行。该 hook 与其它资源一起纳入 `agent.ctx.effect`，不包装私有审批方法、不修改 DSH 源码。

新增精确锁定的开发测试依赖 `@deepseek-ai/dsh-tool-bash@0.2.1-rc.2`，用于实际原生 ToolBash + ToolRuntime + ApprovalService 的审批等待回归；不增加插件运行时依赖。模拟 Shell 执行器的单测与官方 Host 的真实文件副作用检查分别记录在验证报告中。

锁定的 DSH `SandboxExecutionPolicy.workspaceRoot` 指定可写工作区，不能作为禁止读取其他 Bot 私聊目录的操作系统边界。文件、Shell 等可能读取本地私有来源的工具在执行前收窄当前数据读者，回群仍走已有准确正文授权；搜索和网页读取保留当前读者，不清除已有私有或撤销标签。MCP 沿用目标审批和未知来源处理，不承诺任意 Shell 或第三方工具的数据防外泄。传统后台委派和主会话处理队友消息的既有用途限制不变。

连接器通过 Cordis 公开 `Context.extend(meta)` 为本次原生 `mcp.apply` 提供工具注册包装，只观察公开 `ToolRuntime.register` 及返回的 disposer，登记该原生连接器实际注册的定义。重连产生新定义时更新归属，旧代 disposer 不移除新定义；未通过该注册路径的同名工具不能借用连接器权限。原 Agent scope、原生资源和卸载生命周期保留。

群内容的有效已交付副本可在准确正文和目标的一次授权后交给 MCP；授权前仍核对副本来源、epoch、策略版本和限制，授权不能恢复失效来源或扩大群内读者。复用公开 `tools.restrict`、`tools.guard`、`tools/pre-execute`、`tools/execute`、`system-prompt/assemble` 和现有连接器生命周期；无新增 DSH 内部接口依赖。实际运行与限制见[群工具权限验证](verification/group-tool-permissions.md)。

### 默认队友的模型选择与任务用量

0.2.2-rc.5 的公开 Agent.model.select 在步骤准备前设定后续 provider/model。该宿主拒绝在 agent/request 中修改已固定的路线。插件在创建 Agent 时检测该接口，0.2.1-rc.2 继续使用已有的 assemble/request 组合。仅设置 Bot 默认值时保留已明确选择的会话模型，Sidekick 在实际流进入适配器前另行核验路线。

主聊步骤从原生 turn/start 和 turn/end 归属到起始用户消息。读取子会话使用 SessionPersistence.open(id, 'read')，跳过 inheritedEventCount 并核验 parentSession。assistant/message.usage 与 assistant/attempt 中的原生 usage 回执提供计数。冷查主聊用公开 foldSurface 恢复可见序列，无需唤醒该 Bot 或调用供应商。

### 离线 Bot & Group 小镇（Bot & Group Town）

离线小镇直接复用已记录的公开 API，不增加新的 DSH 内部依赖：Host 侧通过公开 `storageDomain` 打开独立表域 `dsh_bot_town` 保存本地自定义卡，通过 `TypertRemoteService` 暴露 `dsh-bot/town`（`dshBot.town/*`）owner 鉴权接口，并复用 `DshBotRegistry` 与 `Groups` 队列完成单卡入驻与缺失成员一键组队；群级协作章程 `playbook` 仅透传进现有 `groupContext` 提示前缀，不写入 Bot 私有记忆。Client 侧继续通过公开 `slots`、`locale`（中英键严格对齐）、`remote.$mount` 与 `--dsw-alias-*` 主题 token 扩展 `BotsPage`、空白会话 `FirstChatHint` 与群对话起始提示；`BrandMark.tsx` 复用共享 `BOT_BRAND_PARTS` 轮廓与 `assets/logo.svg` 经批准的品牌四色（`#53D4AF`、`#777AF5`、`#3167FA`、`#0B1739`），将左侧栏 `Bots`、小镇标题与 `团队群组` 街区、无头像群回退及透明底彩色 `icon.svg` 统一为彩色三鲸标识（`bundle.spec.ts` sourcemap 校验继续保证其余所有 UI 模块保持零字面量颜色、全量继承 `--dsw-alias-*`）。手动建群与群设置增补方案另行记录于 [manual-group-collaboration-ui.md](design/manual-group-collaboration-ui.md)（待用户审批，未实施）。

### 角色说明的统一入口与未保存提示（2026-12-04）

- 侧栏「角色说明」直接编辑只改 `persona.prefix`：Client 调用已有 `dshBot/update`，带上当前 `persona` 的 suffix/complete 以及 `expectedCreatedAt`/`expectedUpdatedAt`，版本不一致时 Host 返回 `bot/conflict`，不会覆盖别处刚保存的修改。Client 在点「编辑」时记下当时的 `updatedAt` 和角色文本：目录刷新后若角色已在别处改过，第一次保存不提交，显示冲突和当前已保存的文本并保留草稿，再次保存才以用户的修改为准；只改了其他字段则照常保存。用户最后看到的版本随草稿保存（Host 返回冲突时，等刷新后的版本显示出来再记下），面板关闭重开后再出现不同版本仍要重新确认。未保存的编辑按 Bot 生日记在 Client 内存的共享存储中，用 React `useSyncExternalStore` 订阅：新挂载的面板会恢复草稿，已打开的同一 Bot 面板（DSH 复用的侧栏标签）也会同步显示。保存中的状态和保存失败也记在这份共享草稿里：一个面板提交后，回执返回前，该 Bot 的所有面板都显示“保存中”，不能再输入或提交；回执只处理它提交的那一版草稿（按提交序号核对），成功清除草稿，冲突或失败则在所有面板保留文本并显示原因。内置角色按界面语言显示译文：从「编辑」打开时保留译文不算修改；从聊天提案打开时，与实际保存的 `persona.prefix` 比较。
- 聊天中 `bot_manage update` 改 `persona.prefix` 却没有写入时（上游 `deny`；`approval.request` 返回 rejected/cancelled/unavailable；或批准后被 `tools.guard` 拒绝——锁定版本在 `allowed-once` 之后才执行 `guardReason`，见 `lib/index.js` 的 `prepareExecution`），工具正文不会运行，结果以 `isError` 进入公开 `tools/post-execute` waterfall（锁定版本 `dsh-tools` 的 `post-result` 分支，见 `lib/types/index.js` 的 `prepareExecution`/`postExecute`）。本插件在该 Agent scope 的 post-execute 中：先确认请求确实会改当前版本的角色：审批路径用审批快照比较 prefix；上游 deny 路径读取当前 Bot，传入版本已过期或 prefix 与已保存的相同就不登记，保留原错误和已有拟稿。随后在 post-execute 中：①把拟保存文本交给 `DshBotRegistry.noteUnsavedRole`，它先与当前已保存的 prefix 比较，相同（请求没改角色，或审批期间已从侧栏保存）就不记录并返回 false；②只在确实记录时以 `accept` 保留原拒绝内容，并追加一句给模型的说明：不说原因（原因在前面的错误里），要求它不要说已保存、若已记入记忆就说明“只记入了记忆”。自身参数校验、版本冲突、路线不可用等在 pre-execute 抛出的错误走 `final-result`，不经过 post-execute，不产生提示；调用方取消（signal 已中止）同样不提示。
- 未保存的拟稿只存在 Host 进程内存（重启即消失，不影响已保存的 Bot），随 `dshBot/status` 的 `unsavedRole {prefix, at}` 返回，并按 Bot 生日校验。保存与拟稿相同的文本、删除 Bot 会清除；保存其他文本不清除，因为拟稿可能是用户编辑期间才到达的。`dshBot/dismissUnsavedRole(id, at)` 只清除 `at` 完全一致的那一条：旧提示的「忽略」、以及侧栏保存后按打开编辑器时看到的 `at` 自动清除，都不会删掉后来的新拟稿。同一段文本再次被拒绝时沿用原 `at`。
- 运行证据：`tests/bot-manage-unsaved-role.spec.ts` 使用真实 ToolRuntime、ApprovalService 与 JSON 注册表，覆盖 rejected/cancelled/unavailable、既有 deny 策略、批准后被 `tools.guard` 拒绝、批准、非角色字段、未改角色的请求、审批期间已从侧栏保存、编辑期间到达的新拟稿、审批中从侧栏改存别的角色后拒绝只改 suffix 的请求、策略拒绝基于旧版本的请求、版本冲突、清除与忽略；`tests/client/bot-panel-role.spec.tsx` 覆盖侧栏编辑、别处改过角色时先提示冲突、只改其他字段时照常保存、服务端冲突后保留草稿、超长拒绝、未保存提示的「编辑并保存」与「忽略」、保存后只清除打开时看到的拟稿、重新挂载后保留草稿、Host 冲突后关闭重开再遇新版本仍要求确认、已打开的同一 Bot 面板同步草稿、一个面板保存未返回时另一面板只能等待（成功、冲突、失败三种回执）、内置角色译文作为聊天提案时可保存。隔离 Web Host + 打包 Client 的浏览器检查 `scripts/role-description-browser.mjs --mock-only`（脚本化进程内模型，无网络）通过 43 项浏览器检查和 6 项 Host 检查：未保存提示经 `dshBot/status` 到达侧栏，侧栏保存后原处显示、下一轮模型请求带上新角色说明，「忽略」经真实 Remote 清除，中英文、亮暗主题、1280/390 宽度无溢出。拒绝路径的 Host 端记录以单测（真实 ToolRuntime）为准，浏览器检查直接调用 `noteUnsavedRole` 模拟。2026-12-07 已把评审前的 `review13.tgz` 部署到桌面版并查看侧栏（见[桌面安装记录](verification/review-2026-12-02-desktop-install.md)）；评审修复未部署到桌面版，**真实模型下的拒绝路径未验证**。

### 报错处反馈问题（2026-12-08，#88）

- **不复用原生反馈表单：** `ctx.feedbackUi.openSession(sessionId)`（`@deepseek-ai/dsh-client-ui-message-feedback/client`）只打开 Session 级弹窗（`dialog.open({kind:'session'})`），没有目标仓库或预填参数；反馈作为 Session 日志事件记录，并随对话日志投递给 DSH。它无法把问题交给 DSH-Bot 维护者，还会带上会话内容。参考源码不在本机约定位置，本条依据桌面版 0.2.2-rc.5 安装包内该包的 README 与 `lib/client.js` 只读核对；群聊 `/feedback` 仍保持原生行为。
- **改用 GitHub 预填草稿：** `src/client/report-issue.ts` 只用 Client 已有的数据拼出 `issues/new?title=&body=` 链接和同一份可复制文本，不调用 Remote，Host 不可用时也能用。字段只有：已加载 Client 的插件版本、DSH 版本（rc.2 公开 Client 类型中未找到读取接口，固定写「未知」）、`navigator.userAgentData.platform`/`navigator.platform`、功能（Bots 页/群聊）、错误码与 HTTP 状态。错误码须是纯字母分段（如 `QUOTA`、`gateway/definition-unavailable`），否则写「未知」；失败原文、请求 ID、会话 ID、名称与路径均不带入。
- **入口：** Bots 页头部常驻、Bots 页重启提示、群聊消息 `stopReason === 'error'` 与无回复的成员失败行。链接用 `<a target="_blank" rel="noopener noreferrer">`；剪贴板不可用时显示只读文本供手动复制。桌面版中链接是否交给系统浏览器打开，需在桌面版实测后记录。

### 原生「模式」切到 Bot 后首条消息失败（2026-12-08，#91）

- **现象与根因：** 普通会话先以 `standard` 创建，再在输入框上方的原生「模式」里选中某个 Bot，首条消息即报 `Legacy Bot generation requires safe reattachment`，完全退出重开后同一会话恢复正常（本机两份会话日志的事件类型与 preset 字段核实）。原生 `agentPresets.select` 在空白会话上原地重组，只追加 `agent-preset/selected` 事件，不重发 `agent/created`；宿主在 `session/event` 中以 `ctx.emit` 转发该事件，不等待监听器（桌面版 0.2.2-rc.5 安装包内 `dsh-agent-preset-registry/lib/index.js` 只读核对）。`bot-context` 只在 `agent/created` 中执行 Bot 初始化（含 `memoryAdmission.protect`），选择事件只处理离开 Bot 的清理，因此该 Agent 从未登记，`llm/stream` 准入把它当作旧代际残留拒绝。管理工具与活动跟踪早已在选择事件中补登，只有 Bot 初始化漏了。
- **为何不从原生列表隐藏 Bot：** rc.2 `PresetDefinition` 只有 `id/name/description/order/plugins`，没有隐藏或不可选字段，插件无法把 Bot 从原生「模式」列表中去掉，因此改为让切换真正生效。
- **修复：** 选择事件中，Agent 进入本 Bot 代际且尚未初始化时补跑同一初始化（source 与主会话恢复一致为 `resume`）。初始化推迟一个微任务，让被离开的 preset 先在自己的监听器里释放绑定；创建、选择与主会话恢复共用同一个进行中的初始化，不会重复注册。快速连续切换时只有最后选中的 Bot 完成绑定。初始化完成前（毫秒级）发出的请求仍会被拒绝。
- **拒绝文案：** 仍无法登记的 Bot 会话（插件重载后的旧代际、初始化失败）改为中英双语的可操作提示（`tools.bot_context.notAttached`）。rc.5 中从 `llm/stream` 抛出的错误在 `turn/end` 里都记为 `UNKNOWN`，只保留文案，所以不另设错误码。
- **验证：** `tests/bot-context.spec.ts` 以公开 scope 与 `agent-preset/selected` 事件覆盖空白会话切入、重复事件、Bot 之间切换、切回 standard、快速连续切换和与主会话恢复并发；去掉修复后前两项失败。`tests/deepening/admission-startup-failure.spec.ts` 覆盖拒绝文案与普通 preset 放行。真实宿主中的原生选择器切换需在桌面版验证。

### 原生「模式」里的「群聊」（2026-12-08，#92）

- **现象：** 群聊根会话的 preset `dsh-bot-group-root` 经 `agentPresets.register` 注册，原生「模式」选择器把它和其他 preset 一起列为「群聊」（无描述时显示「暂无描述」）。rc.2 `PresetDefinition` 没有隐藏字段（见上节），插件无法把它移出列表。
- **原问题：** `group-root-guard` 只看 `agent.session.header.agentPreset`。普通会话以 `standard` 创建后在原生选择器里切到「群聊」，`agentPresets.select` 原地重组、header 不变，于是该会话绕过了无模型守卫，在只含守卫插件的 preset 上照常请求模型，没有任何群聊可运行。
- **修复：** `agent/request`（`prepend: true`）在 header 判断之外，再用公开的 `agentPresets.composedPreset(agent.ctx)` 读取 Agent 实际所用 preset；是群聊根而 header 不是时，抛出中英双语提示（`ui.groups.rootModeUnavailable`）：说明「群聊」只用于 Bots 页创建的群聊，请新建会话并选其他模式，或到 Bots 页创建群聊。真正的群聊根仍走原有的 `OperationError('unavailable')`。`select` 只在首轮前可用，切回其他模式后守卫插件随 preset 卸载，会话不受影响。
- **描述：** 注册时补 `description`（`ui.groups.presetDescription`），与名称用同一语言判定（内置团队名含汉字或进程 locale 为 zh 时用中文）。
- **客户端输入框：** 桌面实测发现，插件的 `conversation.composer` 槽只要会话模式（公开 session list 的 `projectionValues.agentPreset`）是群聊根就接管输入框；普通会话因而只看到「暂时无法确认群的发送方式」，模式切换也被隐藏，消息到不了 Host。现在只有 `group-root-` 开头的会话 id（`GROUP_ROOT_SESSION_PREFIX`，自 2026-10-24 引入群聊起所有群聊根都用此前缀，Host 的 `hasGroupParent` 早已依赖它）才能凭模式接管；已在群目录里的会话照旧接管。
- **验证：** `tests/group-root-guard.spec.ts` 用公开 scope 绑定模拟原生重组：普通会话在群聊 preset 下请求被拒并带双语文案，切回 standard 后放行；真正的群聊根仍是 `unavailable`；描述语言判定。`tests/client/group-routing.spec.tsx` 覆盖普通会话 id 不被接管。去掉各自修复后对应测试失败。桌面版 review17 实测见[安装记录](verification/review-2026-12-02-desktop-install.md)。

### 每个 Bot 只有一个对话入口（2026-12-09，#92）

- **现象：** 原生「模式」列表列出全部 Bot（rc.2 无法隐藏，见上），任何会话都能切成某个 Bot，于是同一个 Bot 有多个对话。只有主对话是这个 Bot 的身份：队友消息（`bot_message`）、定时任务和 Bots 页动态都挂在主对话上。桌面实测：在非主对话「Greeting」里让总管 Bot 交给杂活哥，`bot_message` 的 `send`、`result`、`list` 都返回 `DSH-Bot: conflict`，模型随后改用一次性 `bot_delegate` 并请求审批。
- **Host：** `src/host/main-entry.ts` 只对顶层会话（非子会话、非群聊成员、非 Supergroup 协作）注册。`agent/pre-step`（`prepend: true`）看本步输入是否含 `source.kind === 'user'`；不是主对话就在同一步的 `agent/request` 抛出中英双语提示（`ui.chat.notMainRefusal`），不发模型请求。`agent/request` 载荷没有消息，所以在 pre-step 判定、在 request 拒绝；这条路径在「群聊」模式已实测会显示提示且不记录这条输入。主对话判定先读同步的 `mainSessions.boundSessionId`；尚无绑定时调用既有 `mainSessions.find`，它按更新时间领用最近的合格会话（通常就是当前会话）并改名；领用失败或无合格会话时放行，不把人锁在外面。队友消息（`dsh-bot-message`）、主动巡检（`dsh-bot-proactive-ci`）等有自己的来源，不受影响。
- **客户端：** `bot-main-guard.tsx` 在同一 `conversation.composer` 槽再注册一项：会话当前模式（公开 session list 的 `projectionValues.agentPreset`）等于某个 Bot 的 `presetId`，且该 Bot 已有主对话（`boundMainSessionId ?? mainSessionId`）而不是当前会话时，若会话仍是空白（公开 session list 行的 `blank`，即还没有消息，常见于新会话在原生「模式」里选了 Bot），直接打开该 Bot 的主对话（复用 `startExact`，每个会话只自动打开一次）；有历史的会话保留可读，输入框换成「这不是 {name} 的主对话」卡片和「打开 {name} 的对话」按钮（失败时打开 Bot 页）。选择只在 Conversation 渲染时执行，启动时 Bot 目录常在首次渲染之后才到（桌面 review18 实测：当时打开的多余对话仍是原生输入框），所以 Bot→主对话映射变化时（`catalog.watch`，被动通知，不发起读取、不占轮询租约）替换这项注册，让已打开的对话重新选择。原生审批仍优先；新会话草稿页（尚无 sessionId）不受影响，DSH 在输入第一个字时才建会话，此后才跳转，已输入的字留在那个空白会话的草稿里（`ComposerChainProps` 不提供草稿，无法带走）。被留下的空白会话不会困住之后的新会话：原生复用空白会话时会替换其记录的模式（`SessionCreateRequest.agentPreset` 文档；桌面 review19 实测：再点「新会话」回到「标准模式」并停留，草稿保留）。
- **保留：** #91 的补做初始化仍需要（无主对话时当前会话会成为主对话）。已有的多余对话不删除、不移动，只是不能再发消息。
- **验证：** `tests/main-entry.spec.ts`（主对话放行、非主对话拒绝并带双语文案、队友/巡检来源放行、无主对话时领用当前会话、无法确立主对话时放行）、`tests/bot-context.spec.ts`（顶层 Bot 会话拒绝、主对话与群聊成员放行；去掉注册后失败）、`tests/client/bot-main-guard.spec.ts` 与 `issue-60-ui-a11y-i18n.spec.tsx`（卡片选择规则、文案与按钮）。

### 「完全权限」下回答队友的提问（2026-12-09，#92）

- **现象：** 桌面版里，深度调研 Bot 向总管 Bot 发了固定的进度询问（`bot_message` `action=query`、`topic=progress`）。总管的主对话设为「完全权限」（会话记录 `approval/policy: never`，`sandboxMode: danger-full-access`，12-03 由桌面窗口切换）。总管回复时，插件请求分享确认（`dsh_bot_export_message`），DSH 在 1 毫秒内记为 `approval/decided: rejected`，工具报 `Data export not approved`。总管随后改用其他通道仍失败；深度调研只能看到问题「待回复」，直到过期。来源：桌面版会话记录（只读，只读取事件类型和工具名）。
- **后续：** 同日用户改为「完全权限」由 Bot 自己决定，本节的说明只在「`never` 但不是完全权限」时使用，键名也已改名，见下文「「完全权限」由 Bot 自己决定」。
- **为什么要确认：** 0.7.2 起，回答队友的固定询问（`queryTopic`）一律要用户确认：答案来自回答方和用户的私聊，发给另一个 Bot 前要看准确正文。普通提问、普通回复不需要确认，所以上文「`bot_message` 每次发送都要审批」只对需要确认的这几种成立。这条规则不变，用户已确认保留（2026-12-09）。
- **改动：** `ManagedOutlets.confirmationNeeded()` 从 `request()` 拆出，只判断是否需要确认，不提出确认。`src/host/common/confirmations.ts` 用公开 `ApprovalService.overrideOf(session) ?? config.policy` 读会话实际策略。`bot_message` 在 `never` 下遇到需要确认的分享时，不再提出注定被拒的确认：
  - 回复：不发回答方写的正文，改由插件发一条固定说明给提问方（中英双语，`tools.bot_message.fullAccessNotice`），只含原因和改法。它和固定询问一样用独立来源 `peer-status-<id>`，读者只有这两个 Bot，没有私有来源版本，所以不需要确认。这条说明占用该询问唯一的回复位，回答方再试会得到 `conflict`。回答方的工具结果是 `fullAccessReply`，说明已告知对方、不要重试或换通道。
  - 主动发送（如 `sharePrivate`）：直接拒绝，返回 `fullAccessSend`，不留下消息记录。
  - 插件不批准任何请求，也不改审批策略。切回「工作区内修改」（`ask`）后，同样的分享照常在回答方的对话里请求确认。
- **验证：** `tests/messaging-service.spec.ts` 新增 1 项：`never` 下回复固定询问不调用 `approval.request`，提问方收到说明且不含原答案，再次回复冲突；`never` 下 `sharePrivate` 发送被拒且不留记录；切回 `ask` 后同一发送请求确认。去掉策略判断后，该测试以 `Data export not approved` 失败。

### #92 复核修复（2026-12-09）

按 PR #92 的行内复核修复，每项都有回归测试；去掉修复后，两个 `prepare` 竞态测试失败（已实测）。

- **同批的用户插话与后台消息：** 公开 `agent/pre-step` 合同允许返回 `{ kind: 'enter', messages }` 替换本步消息。非主对话里，若本步只有用户输入，仍在 `agent/request` 拒绝（显示双语提示、不发模型请求）；若同时领取了队友消息、定时或巡检消息，只从本步去掉用户输入，其余消息照常进入。被去掉的输入不提交，DSH 也不记录（`commits neither`）；对话里的指路卡说明原因。`tests/main-entry.spec.ts`。
- **主对话的判定细分为四种：** `boundSessionId` 等于当前会话为主对话；否则调用 `mainSessions.find()`：找到当前会话即领用，找到别的会话为「其他对话」；没找到时，有保存的绑定即「主对话打不开」，没有绑定即「没有可领用的会话」（例如会话早于 Bot 创建）。后者先用 `openConversationExact` 建好主对话，再拒绝这条输入，避免首条消息留在旧窗口。主对话打不开时，Host 和客户端都改为指向恢复入口（刷新，或在 Bot 详情里开启新的主对话），不再引导打开它；Host 文案 `ui.chat.mainUnavailableRefusal`，卡片文案 `ui.chat.mainUnavailable`。`find()` 本身出错时仍放行。
- **委派子会话：** 客户端会话行的 `parentId` 或 `origin: 'subagent'` 表示子会话（公开 `SessionSummary` 字段），保留原生输入框，委派运行中仍可补充要求。Host 本就只对顶层会话注册。
- **空白会话复用：** 自动打开按「会话 + Bot」去重，会话不再匹配（切回其他模式）时清除记录；同一空白 id 再选 B、再选 A 都会跳转。跳转失败时退出「正在打开」，显示按钮以便重试。
- **`prepare` 的两个竞态：** 每次离开 Bot 模式，该 Agent 的进入计数加一。模型列表返回后、写入模型前，以及每个等待之后，都核对仍是同一次进入；离开时丢弃进行中的共享初始化，再次进入会重新初始化。旧清理只释放自己的连接器（连接器按每次 attach 释放）。
- **反馈草稿的错误码：** 由格式判断改为白名单 `src/shared/public-error-codes.ts`：DSH 公开的模型错误码（`@deepseek-ai/dsh-llm` 常量与提供方使用的类别、`UNKNOWN`、`gateway/definition-unavailable`）、本项目的 `DshBotError` 与 `OperationError` 码，插件抛出的 `automation/*` 与杂活哥模型码，以及群聊界面已解释的结构化码（`APPROVAL_REJECTED`、`ACCOUNT_SIGNED_OUT` 等）。其他值一律记为「未知」，有效 HTTP 状态保留；界面本地仍显示原码。`DshBotErrorCode` 类型改由同一列表推导。
- **群聊根的判定：** Host 与客户端一致：真正的群聊根是 header 为群聊预设，且 id 以 `group-root-` 开头或是已知群的根（`Groups.isRoot`，覆盖引入前缀前创建的群）。普通 id 的会话即使创建时就用了群聊预设，也走 `agent/request` 的双语用途提示，不再在 `pre-step` 被当成群聊根拒绝；真正的群聊根仍不请求模型。

### 「完全权限」由 Bot 自己决定（2026-12-09，#92）

- **用户决定：** 「完全权限」就是开放，由 Bot 自己决定与队友的协作；在这个模式下还要确认，用起来反直觉。这取代上文「保留确认」的决定。
- **怎么认定「完全权限」：** 桌面版的「完全权限」预设是审批 `never` 加沙箱 `danger-full-access`，用户选它时要勾选原生风险确认。`src/host/common/confirmations.ts` 的 `fullAccess(agent)` 同时核对两者：审批用公开 `ApprovalService.overrideOf(session) ?? config.policy`，沙箱用公开 `ctx.sandboxPolicy.resolve({ session }).mode`（`@deepseek-ai/dsh-sandbox-policy`，已在 peer 依赖中）。只有 `never` 而沙箱不是完全访问（例如只读加 `never`）不算，仍按原生语义失败关闭。
- **放开的确认（只限 Bot 之间）：**
  - 数据分享：目标是 Bot 时，`ManagedOutlets.request()` 直接签发一次性授权，不再调用 `approval.request`。授权仍绑定准确正文和目标，照常做出口检查并记录。覆盖回答队友的固定询问、`sharePrivate` 发送和委派的任务正文。
  - `bot_message`：插话（`priority=interrupt`），以及总管未经点名派活给杂活哥，不再要求确认。
  - `bot_delegate`（未开启群聊协作时的旧委派路线）：不再提出审批，执行时仍核对目标 Bot 的身份和预设。
  - 原生决定本身是 `deny`、`cancel` 或 `ask` 时照原生处理，插件不改。
- **保持不变：**
  - 发往外部目标（连接器、外部通知）的分享仍要确认，在「完全权限」下仍会被自动拒绝。
  - 队友消息唤起的那一轮仍只能用通信和私有记忆查询工具。这是防止一个 Bot 的文字驱动另一个 Bot 执行命令的边界，不是确认。
  - 记忆确认（`bot_memory_confirm`）是用户为事实作证，不由 Bot 代替。管理 Bot、主动跟进等其他审批也不变。
  - 「工作区内修改」（`ask`）下照旧逐次确认。
- **只有 `never` 时：** 上文的固定说明和拒绝文案只在「`never` 但不是完全权限」时使用。键名改为 `tools.bot_message.approvalOffNotice`、`approvalOffReply`、`approvalOffSend` 和 `tools.bot_delegate.approvalOff`，文案改为提示切到「完全权限」或「工作区内修改」。
- **告诉模型（桌面实测后补充）：** 只放开插件的确认还不够。DSH 在 `never` 下给模型的固定说明是「需要审批的操作会被自动拒绝」，总管又在对话里见过几次旧版的拒绝，于是收到队友提问后不再尝试回复，只在自己的对话里作答（桌面 15:42）。现在每次请求的 `dsh-bot:teammates` 上下文在「完全权限」下多一段说明（`tools.bot_message.fullAccessGuidance`）：回答队友、发消息、插话和委派都直接送达，那条通用说明和此前的拒绝不适用，队友提问用 `action=reply` 回答。文本由 `src/host/messaging/guidance.ts` 的 `teammatesGuidance()` 生成。
- **验证：** `tests/messaging-service.spec.ts` 新增 1 项：完全权限下私密回答和 `sharePrivate` 发送直接送达，不调用 `approval.request`；外部目标仍请求确认并被拒；切回 `ask` 后同一发送请求确认。新文件 `tests/full-access-collaboration.spec.ts` 4 项：完全权限下委派直接开始；`never` 加工作区沙箱仍说明、不委派；完全访问沙箱加 `ask` 仍确认；插话在完全权限下不确认，在 `ask` 下确认。让 `fullAccess` 恒为 false 后，三项完全权限测试失败（已实测）。另有 1 项：只有「完全权限」时 `teammatesGuidance()` 才带这段说明。

### 派活时用户的回答没送到、第二次交换被期限中止（2026-12-09，#92）

- **桌面实测（19:02–19:05）：** 用户让总管请深度调研写 loop transformer 报告。深度调研先回了拆题和问题，总管用原生问题卡片问用户，用户选了四项，总管再把确认口径发给深度调研。三处出错：
  - 发出去的不是总管写的口径。不在协作子任务里的发送方，消息由一个「起草」子会话按用户原话重写（主对话的私有草稿不作为正文，原设计不变）。起草只拿到用户那句「写个 loop transformer 的报告」和上一轮问答，看不到卡片里的回答，于是写成「用户没回答六项，建议按默认开工、读者为研究者」。
  - 同一条用户消息下的所有交换共用一个协作任务（`peer:` 开头），期限从第一次发送算起 5 分钟（`supergroup.timeoutMs`）。中途问用户用掉了大部分时间，第二次交换在深度调研作答时被中止，总管收到 `Error: deadline`。
  - 之后总管重发两次，分别得到 `conflict`（引用了已取消的那次交换）和 `approval-denied`（协作任务已取消）。两者都和审批无关，但总管据此判断「确认被自动拒了」，建议用户把审批改回「会询问」。
  - 总管还把重写后的回执副本当成「另一条通道里有人改了口径」：副本只写着「队友交换记录」，没说是代它发出的版本。
- **原生问题卡片的记录格式：** 来源是桌面会话记录（只读）。DSH 原生工具名是 `ask_user_question`（插件已列在 `data-flow/native-tools.ts`），会话里记作：
  - 公开会话事件 `tool/call`：`name` 为该工具名，`arguments` 为 `{"questions":[{"id","header","question","options":[{"label","description"}]}]}`；
  - 对应的 `tool/result`：`message.content[0].text` 为 `{"answers":[{"id","selected":[选项文字],"custom"?:自填文字}]}`。没有得到回答时是 `isError: true` 的错误结果（桌面记录里有 2 次）。
  - 锁定 rc.2 的已安装包里只有客户端把这个工具名归到「questions」显示，宿主实现不在其中。参考源码目录本机已不存在，所以格式以桌面记录为准，尚未对照源码。
- **改动：**
  - 起草带上回答：`src/host/common/human-answers.ts` 的 `humanAnswers()` 读取用户最新消息之后、同一会话里该工具的成功结果，配上问题文字，得到 `{question, answer}` 列表。错误、压缩后无法解析或非该工具的结果都跳过，总量受 `messageMaxBytes` 限制，超出时保留最近的回答。有回答时起草输入为 `{"request": 原话, "userAnswers": [...]}`，追问时在原有的 `followUp`、上一轮问答之外加 `userAnswers`。起草指令（中英 `tools.bot_supergroup.messageDraftInstructions`）补充：如实转达这些回答，已回答的项不另提默认值，不说用户没回答。用户读过问题并亲自作答，所以按本轮的用户输入对待，和用户原话同等；主对话的其余内容仍不进入起草。
  - 期限按交换顺延：`authorizeCollaboration()` 为同一条用户消息新增一次交换时，若协作任务仍在运行或已正常结束，期限改为「现在 + `timeoutMs`」，并重新设定计时器（`armDeadline()`）。总次数仍受 `maxRequests`（默认 24）限制。已取消（用户停止、超时、模式变更、重启）的任务不重开。
  - 准确的错误：新增操作码 `dsh-bot/exchange-closed`，用于 `peer:` 任务已取消、已失效或过期，以及追问引用的交换已结束、失败或找不到。`bot_message` 把它和超时（中止原因 `deadline`）转成中英文说明：`tools.bot_message.exchangeClosed`、`tools.bot_message.exchangeTimedOut`，HarnessError 码分别为 `automation/exchange-closed`、`automation/exchange-timeout`。说明里写明这不是审批拒绝、改审批没用、不要重试，并请用户发新消息继续。非 `peer:` 的群协作任务仍报 `approval-denied`，不变。
  - 回执写清：插件起草的请求在发送方主对话里的副本，改用 `scopedSentNote`：Host 按用户原话起草并原样送达，你写的正文没有原样发出，答复会作为工具结果返回，不要重发。收件方的副本和答复副本仍用原来的「Record only」说明。卡片仍从最后一行读取正文，显示不变。
- **验证：**
  - `tests/supergroup-service.spec.ts` 新增 3 项：
    - 起草输入带上本轮卡片回答，不带更早的回答、错误结果和其他工具的结果，也不带主对话草稿；没有回答时仍是原话；
    - 4 分钟后的第二次交换得到从自己开始的完整期限，越过第一次的期限仍在运行；已正常结束且过期的任务还能开始新交换；交换超出自己的期限后被取消，此后再发报 `exchange-closed`；
    - 追问引用已结束的交换报 `exchange-closed`。
  - `tests/scoped-message-projection.spec.ts` 新增 1 项：起草请求的发送方副本用新说明，收件方仍是记录说明，卡片正文不变。
  - `tests/full-access-collaboration.spec.ts` 新增 1 项：交换结束和超时都返回说明文字，不含 `approval-denied`。
  - 把 `supergroup/service.ts` 退回改动前，上面 3 项服务层测试都失败（已实测）。
  - 桌面实测（review24）：用户的四项卡片回答写进了实际发出的消息，发送副本用新说明，交换一次完成。期限顺延和新错误说明没有在桌面触发。见 `docs/verification/review-2026-12-02-desktop-install.md`。

### 队友轮里的选项卡，以及让队友「写成文件」（2026-12-09，#92）

- **选项卡（桌面 19:26）：** 总管用普通异步方式问深度调研（消息不以「让／问／请 + Bot 名」开头时走这条路）。深度调研的回复唤起总管的队友轮；总管想用原生选项卡问用户，被队友轮的工具边界拒绝，只能列清单请用户回文字。
  - 改动：`MessagingSafety.protect()` 在队友轮放行原生 `ask_user_question`（插件仍在隔离协作执行里禁用它）。选项卡只是向用户提问，由用户读题作答，不替队友执行任何操作；其他工具照旧只放行通信和私有记忆查询。拒绝文案相应写为「communication, question card and private memory lookup tools」。
  - 答完之后：原有的防循环规则不允许被某个 Bot 唤起的一轮再给同一路径上的 Bot 发新消息，所以用户答完也转不回去。现在，若这一轮在队友消息之后有用户答过的选项卡结果，`send` 按用户推动的新一轮交换处理：从本 Bot 开始新线程（`hop` 1，路径 `[本 Bot, 收件人]`，无 `parentMessageId`），`origin.userMessageId` 用那条答复结果的原生消息 id（`latestAnswerId()`，`src/host/common/human-answers.ts`）。没有作答（错误结果）时规则不变，Bot 之间无人参与的来回仍被拦下。
  - 模型说明：`tools.bot_message.peerGuidance` 补一句：被队友唤起且需要用户决定时，用原生选项卡问；用户答完后可以用 `action=send` 把回答发给这位队友。
- **写成 md 文件（桌面 19:38）：** 用户说「让他把上述内容写到 md 文件里，把 md 文件发我就行」。深度调研回复说做不到：没有文件工具，也不知道「上述内容」是什么。总管最后自己把大纲写成文件交付。两个原因：
  - 起草只拿到「把上述内容写到 md 文件里」。承接上一轮的判断只认句首的「刚才／这个／上一条…」，句中的「上述」不算。现在同一位队友有上一轮问答时，任务里出现「上述、上面、前面、刚刚、刚才、上一轮、这份、那份、the above、previous、earlier」也带上上一轮问答（`previousQuestion`、`previousAnswer`）。这是推断出的引用：上一轮答复不可用时不带，也不阻止发送；显式 `inReplyToContext` 的规则不变。上一轮问答本来就在这两个 Bot 之间交换过，不扩大可见范围。起草指令补充：任务指向之前的内容时，把它完整写进消息。
  - 隔离协作执行只开放 `bot_message` 和 `bot_delegate`（「P0 文字协作」，附件和文件另列为 P1，见 `tasks/supergroup/AUTHORIZATION.md`）。这个边界不变。收件方指令说明：本次只返回文本，被要求写文件时把完整内容和建议文件名作为答复交回，由发件方保存并交付。起草指令说明：用户要文件时请收件 Bot 交回完整内容。发件方的 `peerGuidance` 说明：队友无法替你创建文件，拿到完整内容后用原生 `write` 保存、`present` 交付，并注明内容出自该队友。
- **消息长度：** 一份 3000 字的中文 Markdown 约 10 KB，超过原默认上限 8192 字节，会在投递时失败，而且报的是 `approval-denied`。现在：
  - `messageMaxBytes` 默认值改为允许的最大值 32768；
  - 超长单独报 `dsh-bot/message-too-large`（隔离协作的投递和普通发送都是），不再混在 `approval-denied` / `invalid` 里；
  - `bot_message` 把它转成中英说明 `tools.bot_message.tooLarge`（工具错误码 `automation/message-too-large`）：这不是审批拒绝，请队友缩短或分段，上限在插件设置 `messageMaxBytes`。
- **验证：**
  - `tests/messaging-safety.spec.ts` 新增 1 项：队友轮能用选项卡，其他工具仍被拦，拒绝文案提到选项卡。
  - `tests/messaging-service.spec.ts` 新增 1 项：被 alpha 唤起的 beta 不能主动再发给 alpha；选项卡未作答仍不行；作答后可发，且是 beta 开始的新线程。把 `safety.ts`、`reply-routing.ts` 退回改动前，这 2 项都失败（已实测）。
  - `tests/supergroup-service.spec.ts` 新增 1 项：「把上述内容写到 md 文件里」带上上一轮问答；上一轮不可用时只用原话，不报错。
  - `tests/scoped-collaboration.spec.ts`：收件方和起草指令带有文件说明。
  - `tests/scoped-message-projection.spec.ts`：超长报 `message-too-large`。
  - `tests/full-access-collaboration.spec.ts`：超长返回说明，不含 `approval-denied`。
  - 桌面 review25（22:22–22:35，记录见 `docs/verification/review-2026-12-02-desktop-install.md`）：
    - 选项卡：用 19:26 的句式「先问深度调研 bot：……」复现。总管异步发送；深度调研的回复唤起队友轮，选项卡正常弹出（3 问）。答完后，总管用 `action=send` 把回答发回深度调研，没有报错。存下的消息是新线程：`hop` 1，`depth` 1，路径 `[chief, deep-researcher]`，无 `parentMessageId`，`origin.userMessageId` 等于那条答复结果的消息 id。深度调研随后在下一个队友轮交回大纲。
    - 写成文件，分两种情况：
      - 上一轮已拿到完整回答：总管不再问队友，直接用 `write` 按原文保存并 `present` 交付，注明内容出自深度调研。
      - 要求改写上一轮内容（「让他把上述内容扩写到 300 字左右，再写到 md 文件里发我」）：起草输入带有 `followUp`、`previousQuestion`、`previousAnswer`。发出的消息完整引用了上一轮的正文和来源链接，而总管自己的调用文本里没有这些链接。深度调研交回完整稿，总管保存、交付并注明出处。
    - 超长消息说明：没有在桌面触发。

### #92 第二轮复核修复（2026-12-09 晚）

按 PR #92 第二轮行内复核修复，每项都有回归测试。

- **卡片回答只随所属任务发出（P1）：** 同一条消息里，用户可能既让总管派活给队友，又交代一件只给总管的私事，并都用选项卡确认。此前起草会收进这一轮全部卡片回答。现在 `bot_message send` 新增可选参数 `answerIds`：Bot 列出与这项任务有关的问题 id（即它在 `ask_user_question` 里写的 `questions[].id`），起草只带这些回答；没列出的留在本对话，不传 `answerIds` 时不带任何回答。`peerGuidance` 补一句说明。测试：`tests/supergroup-service.spec.ts`，覆盖正常的需求澄清和同一轮的私事。
- **非主对话里只带原生上下文的输入：** 切换原生审批策略后提问，DSH 会把 `user-approval` 上下文和用户输入一起交给 `agent/pre-step`。此前这算作「同批还有其他消息」，删掉用户输入后只凭审批通知调用模型。现在剩余消息全是原生上下文（`NATIVE_AMBIENT_SOURCE_KINDS`）时，照旧整步拒绝并显示双语提示；有真正的队友、定时或巡检消息时，只去掉用户输入。
- **读取主对话出错：** 主对话已绑定到别的会话时，`mainSessions.find()` 出错不再放行当前会话，改为提示稍后重试（`ui.chat.mainRetryRefusal`）。只有确实没有绑定时才放行。
- **主对话创建失败：** 会话不能成为主对话、而 `openConversationExact` 又失败时，提示重试或恢复（同一文案），不再引导「打开主对话」。
- **未送达的回复重试：** 关闭审批、但不是「完全权限」时，回复只发出固定说明并返回 `automation/approval-off`。记录里现在存 `withheld: true`；用同一调用重试时返回相同的错误，不再报告 `queued`。
- **跳转失败后重挂：** 「空白会话自动打开主对话」的去重记录同时保存失败状态。目录变化导致卡片重挂时，显示「不是主对话」和按钮，不会停在「正在打开」。测试：`tests/client/bot-main-guard-jump.spec.tsx`，去掉修复后失败（已实测）。
- **「完全权限」下给杂活哥的多分句派活：** 转发范围仍要核对。审批关闭时，这种确认只会被拒，所以改为直接报 `dsh-bot/dispatch-scope`，再转成工具错误 `automation/dispatch-scope`，说明需要用引号写明正文（例如 `让杂活哥：「检查构建，随后按模块汇总」`），不再显示成审批拒绝。审批开启时仍弹出确认，用户拒绝仍为 `approval-denied`。「完全权限」的总管在有杂活哥时会多收到一句提示（`tools.bot_message.fullAccessDispatchGuidance`）。测试：`tests/supergroup-service.spec.ts`、`tests/full-access-collaboration.spec.ts`。

### #92 第三轮复核修复（2026-12-09 晚）

- **跨卡重名的问题 id：** 两张卡都用了同一个问题 id（例如团队评审和私人提醒都叫 `time`）时，单凭 id 分不清指哪张卡，`answerIds` 列出它也不附带任何一方的回答；id 唯一时照常附带。实现按卡片的调用 id 区分（`src/host/common/human-answers.ts`）。测试：`tests/supergroup-service.spec.ts`。
- **普通发送不接受 `answerIds`：** `answerIds` 只作用于宿主根据用户原话起草的任务。没有走起草的发送（例如被队友唤起后回派）原样发送 `content`，带 `answerIds` 时现在直接拒绝，报 `automation/answers-not-sent`（中英说明 `tools.bot_message.answersNotSent`：把回答写进 `content`，去掉 `answerIds` 重发），不再返回 `queued`。`peerGuidance` 相应说明。测试：`tests/full-access-collaboration.spec.ts`。
- **读取出错后重读绑定：** `find()` 可能先写入首次主绑定、再因保存标题失败抛错。出错后现在重新读取该 Bot 代际的绑定：绑定到当前会话即放行，绑定到别的会话即提示重试，确实没有绑定才放行。测试：`tests/main-entry.spec.ts`。
- **派活提示与 Supergroup 无关：** 多分句转发范围的核对在 Supergroup 开关两种状态下都生效，「完全权限」总管的提示不再只在关闭时出现。
- **跳转记录的归属：** 自动跳转的失败回调只更新自己发起时写入的记录对象。同一空白会话里，上一次跳转迟到的失败不会把仍在进行的下一次跳转显示为失败。测试：`tests/client/bot-main-guard-jump.spec.tsx`。

上面两项新测试（跨卡重名、迟到的失败）在上一提交的实现上失败（已实测）。

### #92 第四轮复核修复（2026-12-10）

- **关闭的卡也计入重名：** 问题 id 是否在多张卡间重名，现在按这一轮所有 `ask_user_question` 调用里出现过的题目判断，不论用户是否作答。一张已答、一张关闭且都用了 `time` 时，`answerIds: ['time']` 不附带已答那张的回答。测试：`tests/supergroup-service.spec.ts`。
- **共享工作里的选中回答：** 同一条用户消息已有运行中的 Supergroup 工作时，未点名的 `bot_message send` 复用那份工作（`hasSharedWork`），起草用的是工作本身的任务。此前 `answerIds` 在这里被忽略，交换照常完成。现在共享工作的起草输入 `userTask` 改为 `{"request": 工作任务, "userAnswers": [...]}`，回答按与点名派活相同的范围、重名和大小规则核对（新 hook `sharedAnswers`）；没有 `answerIds` 时不变。隔离执行中的成员没有自己的卡片回答，带 `answerIds` 时报 `dsh-bot/answers-not-sent`（工具错误 `automation/answers-not-sent`）。测试：`tests/supergroup-service.spec.ts`（真实的 Supergroup + ScopedCollaboration 夹具）、`tests/scoped-collaboration.spec.ts`。

上面两项的新测试在 `88a294d` 上失败（已实测）。

### Bot 资料工作台的配置来源

Host 的 `dshBot.capabilities/request` 增加 `workspace` 只读动作，以 Bot ID 和创建时间定位。它从 `agentDefaultModel.currentSelection()` 读取宿主默认模型，从现有主聊绑定及已加载的 `sessions.get()` 读取会话。会话优先展示 `sessionProjections.stateOf(session, 'modelSelection').pending`；缺省时以 `session.requestHeader()?.config` 标出上次实际使用的模型。离线且未加载的会话显示未知。该动作复用根指令元数据检测，只返回共享根、文件存在状态和 Bot 个人目录的预期位置。查看资料不会创建目录、唤醒 Agent 或读取记忆正文。

### Bot 文件页（一期修订）

Bot 自有文件通过现有 `dshBot.capabilities/request` 的 `files` 动作访问。Client 使用锁定版本的公开右栏 slot、`FileTypeIcon` 和插件现有的主题、导航、变化订阅。原生 `uiWorkspace.listDirectory` 按 Host 路径列目录，无法表达 Bot 代际、角色写回或受管记忆的版本校验。插件据此提供仅接受五个根文件及规定主题路径的编辑器。桌面宽窗将编辑器停靠在主聊旁，小窗就地切换，底层会话保持挂载。

Host 从 Remote 的 `ctx.invocation.peer.principal` 校验 owner，在注册表队列内核验 Bot 代际。角色修改复用原注册表更新，显式纳入索引的事实通过已有 `MemoryManagement` 及原生上下文提供器读写。磁盘索引保存主题路径和受管 ID，事实正文依当前读取权限解析。验证见[一期 Bot 文件页](verification/bot-files-workspace.md)。

同一 Remote 的 `fileLocations` 动作供删除确认读取本代已存在的私人工作目录和文件资料目录。Host 在注册表队列内检查 Bot 身份、创建时间和磁盘归属标记。未创建的目录返回空值。查询路径不会创建目录或读取笔记。文件页旧根笔记的一次性迁移在文件服务内完成，受管事实继续使用 `dsh_bot_memory` 的授权、修订和遗忘接口。

**AGENTS.md 自定义工作指令。** 文件页用 `section: 'workInstructions'` 和当前文件摘要、Bot 版本提交纯文本，自动生成的配置说明单独展示。Host 将已提交的规则保存在 Bot 注册记录，再同步到该代的资料目录。旧 Bot 的可选字段缺省为空。保存后的主聊使用原有原生 persona slot，在下一次组装时通过公开的 `systemPrompt.variable` 插入文字，普通和 complete 角色都支持。其中的 `{{ticket_id}}` 等模板示例按原文传递。仅在当前 Agent 与持久主聊绑定、Bot ID 和创建代际吻合时读取。规则清空后下一轮停止注入，已发出的模型请求保留当时的内容。

### 2a 单次外部派工的接收方与回执

在隔离 Web Profile 分别安装了与宿主匹配的官方 Claude Code、Codex 扩展。两个版本都通过公开的 `registerProvider`、`getProvider` 登记和取回对象。rc.2 还能通过 `list()` 枚举注册名，rc.5 对已知名称逐项查询。两个版本均实测了卸载原注册后以同名新对象注册。包已经安装仍然可以发生对象替换。公开的注册事件只携带 provider，对象合同提供名称、能力、是否继承父上下文等字段。两个官方包的公共入口均导出插件配置与 apply，未提供可将当前注册对象绑定到包、版本和配置代际的回执。当前生产连接目录将这两种注册标为「已登记 · 来源待核实」。

`sessionController.resolveAgent(sessionId)` 在两个隔离宿主均可取得准确父 Agent，获取本身为零模型调用。对受管派工使用现有双布局的 `startActivation`，传准确父级、独立正文、目录与 `delivery: 'caller'`。按原生 stopReason 收尾，子任务输出仅存于插件回执。两个宿主实测，测试 provider 产生的标记可在主聊任务栏展开，下一次正常主聊的模拟模型请求不含该标记。完整边界见[单次派工验收](verification/external-dispatch-slice1.md)。

### 2a 官方执行器的注册绑定

rc.2 与 rc.5 的公开 `pluginPackages.resolution` 都提供活动 Profile、已声明包以及安装范围的子代理版本。连接器只从该 Profile 的安装目录解析匹配版本的官方包公开入口，核对发布包完整性记录与入口摘要，再使用 `ctx.isolate('subagents')` 挂载。官方插件每次应用都在自己的 Cordis 生命周期中交出实际 provider 对象；卸载时撤回该代，重新挂载取得新代。普通全局同名登记仍只提供发现信息。

受管启动继续使用原生 `startActivation` 与 `delivery: 'caller'`。每项已批准操作有独立的临时转发注册。原生按名查找时仅携带操作号，在两版均能保留 Node 异步调用上下文。转发入口重核准确父 Agent、Bot 配置、加载代际、目录归属、完整正文、有效期与取消，然后直接调用所持对象。注册退出或未经转发的回执均会被拒绝。隔离验收与产品限制见[2a 执行器绑定验收](verification/external-dispatch-provider-binding.md)。

### 2a 在主聊按次确认 Codex 文件权限

在 0.2.1-rc.2 和 0.2.2-rc.5 中，官方 Codex 子代理的 `never` 只指定审批策略。插件在已核实的扩展子作用域隔离公开的 `subprocess` 服务，将官方包的启动请求转交原宿主；仅对本次获准进程追加 Codex 原生沙箱参数。默认使用 `read-only`，勾选允许修改后使用 `workspace-write`，清除额外写入根并关闭任务命令的网络访问。任务、权限、目录及原消息标识一起进入一次性授权快照。旧回执缺少权限字段时沿用原记录。

Bot 主会话使用公开的 `llm/stream` 和 `conversation.chat.node` 处理用户显式发给 Codex 的单段文字。主聊显示本地确认说明，客户端在对应消息下挂载派工卡；真正执行沿用所有者 Remote。回执归属原消息，另一个主聊轮次的模型输入继续排除外部结果。实测见[执行器绑定与改码验收](verification/external-dispatch-provider-binding.md)。

### Codex 持续主聊（2b）

`conversation.composer` 的 chain selector 可按 sessionId 接管指定窗口的输入区，原生 pendingInteraction 优先。宿主通过公开的 `ctx.subprocess.spawn` 和 DSH 官方 Codex 扩展依赖的 `@deepseek-ai/dsh-sdk-protocol` 包入口运行 Codex app-server。先核对账号、实际 sandbox、项目指令和 MCP 清单，再使用同一 thread 的 turn/start、turn/interrupt 与 turn/completed。官方 2a 的 SubagentProvider 继续用于单项任务。[持续主聊验收](verification/codex-main-chat.md)

### 个人 Bot 主聊的原生时间线（2026-12-11）

DSH 的公开 `commands.register` 与 `commands.execute(agent, line, [], signal)` 可在指定 Agent 的 Session 中生成 log-only 的 `command/run`、`command/done`。注册设置 `recordInput: false`；日志中只有宿主命令 ID 及将完成事件关联回同一命令的标记。Bot 输入、角色和执行器输出只留在已有受保护的存储域。Host 在同一进程验证此次调度的 Agent、操作号、信号及 handler 返回的宿主命令 ID，随后通过公开的 `ctx.sessions.flush` 持久化。手动输入同名命令不能执行或复用已确认操作。[Host 注册与投影](../packages/dsh-bot/src/host/external-dispatch/timeline.ts)

在 0.2.1-rc.2 和 0.2.2-rc.5，仅替换 `conversation.chat.commandview` 时，只有命令的空白会话仍会显示欢迎页。因此 Client 按本插件的准确命令名及完成标记，使用 `uiConversation.events.register` claim 当前 chat target，成对建立独立 kind 的 `conversation.chat.node`。节点按原生事件序号定位，仅以服务端返回的 command ID、当前 Bot 代、主聊和获授权回执取正文。真实隔离宿主均验证 DSH、Codex、DSH 三轮同一个滚动区域、单次受理和浏览器刷新保持顺序；空白会话的专属节点可在无模型 surface 的条件下离开欢迎页。[Client 时间线](../packages/dsh-bot/src/client/main-chat-timeline.tsx) · [真实混合时间线 UI 检查](../scripts/external-main-chat-timeline-ui.mjs)

升级前 2b 回执缺少原生锚点，原主聊的「此前的 Codex 对话」为仅所有者可读的旧记录入口。两版隔离宿主均验证跨代、跨主聊、单次派工和未完成锚定的新格式记录不会出现在旧视图中，打开与刷新没有外部执行。对合成旧记录执行真实的记忆遗忘后，存储域已清除 `sentText` 和 `output`，已打开的对话框随受保护读模型刷新而移除正文。[历史兼容与遗忘验证](../scripts/external-main-chat-history-ui.mjs)

## 2026-12-13　M0 / M1 工作概览与执行回执

- 本插件沿用 owner 的 `dshBot.capabilities.request`，增加严格校验的 `dispatchSummary`。只读投影按 Bot 代、执行器授权、主聊绑定和记忆 epoch 限定范围。按 ID 精查必须附 Bot 代。窗口默认 30 条，摘要版本变化时放弃旧游标。它不调用原始 `list`、不刷新连接、不回传模型输入、输出、目录或执行凭据。群队列的 `exportPendingCount` 缺失表示无法核实，返回 0 才表示确认没有待处理项。
- DSH 客户端全局页复用 `useSessionStatus`，右栏读 `uiSession.sessionStatus`。只将已归属的 `pendingInteraction` 投影成一个待答会话。公开状态不保证具体问题数量，用户在原生控件决策。隔离测试通过真实 `approval.request` 与 `userQuestions.ask` 构造原生待答，产品汇总不主动调用它们。
- 右栏复用同代 Bot 原有的主动工作首屏，跟进、工单、原生交互和外部回执可独立降级。原派工表单首次打开时才挂载。跳转先重读授权摘要，按 Bot 代、会话、回执 ID 和原控件的 ref 匹配。冷历史复用已有 `id:` 可见窗口。没有已挂载的消息时只能回会话核对来源和时间。
- 两版宿主在原生群成员子会话仍归 subagent 路由所有时，普通 `sessionController.resolveAgent` 会返回 `session/agent-busy`。保持提交前拒绝。仅对已验证的非原生群输入投影排除历史接管，保留原读回执和副本清理。不可仅按名称前缀跳过历史，也不可用再发一条消息唤醒 worker。实测范围见[本批验收](verification/bot-work-review-m01.md)。

### Bot 工作区内的原生子任务

同一 Bot 新建的工作区子任务复用父会话和子会话原生工具定义的交集。文件、搜索、命令和作业的参数、路径解析、错误及沙箱判定交给 DSH。子任务保留原生的 `never` 审批策略。宿主可以在只读模式展示写入工具，具体写入由宿主拒绝。Bot 禁用项、跨主体通信和私有记忆准入仍然独立校验。

桌面 0.2.2-rc.5 的 `workingDirectory.set` 和 `sandboxPolicy.registerWritableRoot(session, path)` 分别设置工作目录与单会话可写授权。实测父会话切换目录并授权后，原生 `spawn` 只继承目录和沙箱模式。插件仅在同一 Bot、同代主会话、同一目录变更事件、当前有效的用户授权和工作区写入模式下，为同目录子会话调用同一公开注册方法。子任务结束、会话释放、主会话切换目录或撤销授权时注销。不会复制宿主汇总的其他路径或临时审批。后台命令通知按子会话自身的作业和投递记录核验。


在桌面宿主 0.2.2-rc.5 上，原生 `subagent` 先创建一个独立的本地 `spawn`，工具调用立即返回子任务名称。子任务初始输入的公开来源是 `user`。插件在当前父工具调用的异步作用域内绑定新 Agent，并对照父 Bot 代际、原生描述符、实际工作目录、沙箱和首次输入。已归档的子任务无法凭历史调用重新获得工具权限。

桌面宿主 0.2.2-rc.5 在原会话再次使用历史子任务名时，会在 `tool/result.data.error` 记录 `SubagentError` 和 `DUPLICATE_AGENT_NAME`，不创建新子任务。回放时核对原调用、错误来源、精确错误内容、同一父会话的早期具名 `subagent/catalog` 和原子任务登记。通过核对后允许父会话继续处理该失败，失败调用没有启动回执，也不获得原子任务的权限。

DSH 将子任务结果作为 `subagent-settled` 送到父收件箱，随后发出 `subagent/end`。当父会话空闲时，首条通知可能在结束回调之前就已被父会话取走。插件按父会话本次启动之后的 `agent/inbox/spliced` 核对投递，比较子任务、激活编号、结束状态和实际关闭消息。持久凭据只记录身份、调用和消息摘要。冷启动后可用同一凭据验证原通知。

隔离桌面使用本地测试模型和随机文件标记，在同一父会话并发开启三个子任务。每个子任务在切换后的工作目录读取一个文件，三个标记均进入父模型的后续请求。另一 Bot 已停止使用的私有记忆未进入这些请求。回归覆盖旧会话、重启、同批调用部分拒绝以及目录外文件。

记忆清理通过 `agents.get(id)` 读取活动会话，通过 `sessionQuery.readSurface(id)` 检查未加载会话的首条系统消息。桌面宿主对原生子任务的 `sessionController.resolveAgent(id)` 返回 `session/agent-busy`。执行强清理时，插件只为有创建凭据的工作区子任务调用 `agents.resume`，在 `setup` 中核对会话、创建时间和父子关系，用返回的 handle 做原生维护、持久化重读和请求验证，完成后调用 `dispose()`。隔离桌面实测，三个已归档子任务未涉及目标时，两个主会话和三个子会话全部通过强清理。一个子任务的系统头含目标时，只有该子会话被标记为阻断。两种情景均未启动新子任务或调用模型。

桌面 0.2.2-rc.5 会在 `system-prompt/assemble` 返回后填入工具列表。普通 Bot 主会话通过 `ToolRuntime.setExecutor` 的 `describe` 提供当前可用工具，通过宿主公开包 `@deepseek-ai/dsh-tool-executor-native` 的 `NativeToolExecutor` 继承原生执行与调度，只在原生 `describe` 结果中按权限筛选工具和参数，保留宿主描述及元数据。没有 `setExecutor` 的 0.2.1 继续使用原生组装钩子。借助 Cordis `Fiber.getEffects()` 和 `@deepseek-ai/dsh-scope` 的公开作用域判断保留自定义执行器。宿主在工具发生变化时可用 `system/message` 更新原系统提示，准入核对实际步骤、更新范围及原始事件引用，仅接纳对单个原生系统提示节点的替换。

桌面宿主的后台 shell 通知使用 `tool-jobs` 和 `form: notice`，消息来源没有 jobId。与工作区目录变更一样，插件检查原生投递事件。它在同一父会话内关联 assistant 工具调用、`job/registered`、后台或超时转后台的工具返回、`job/settled` 和紧随其后的首次入队。再次领取同一通知时核对原消息 ID 和全部内容。宿主仍保有完整的输出时，使用公开的非消费读取 `jobs.readAt(jobId, 0, sessionId)` 核对内联正文。重启后以内存之外的原生会话归档为准。历史 rc.9 会话曾在 pre-step 对这个输入写入空读者并把它退回队列；遇到这种归档，工作区准入另外检查拒绝记录、历次输入、工具返回和现有记忆依赖。持久化的 no-egress 限制继续用于对外发送。

### Bot 主会话里未执行的后台唤醒

原生 Chat 将 `turn/end` 的 `blocked` 映射成普通完成用时，最低显示一秒。插件通过公开的 `conversation.chat.turnTail` 取得所展示会话每轮的结束原因，通过同一会话的 `useChat` 对照前一轮，并借用 `sessions.binding(id).eventSource` 的已加载窗口检查唤醒来源。前一轮也受阻、当前轮有完整起止且零步骤、紧邻开始事件的原生入队只含后台任务或子任务通知时，原生用时行不再重复显示。人工重试、窗口缺证和有步骤的受阻轮保留「本轮执行受阻」。主会话按 Bot 目录匹配。在子任务详情中，DSH 的 `SessionProvider` 将同一个插槽绑定到子会话。插件核对 `useSession` 的原生子任务地址、子 ID、父 ID 与 Bot 主会话绑定，读取该子会话自己的轮次。普通父子会话保留宿主界面。原生按钮保留键盘折叠与展开。

桌面同版 rc.5 的隔离 Web 宿主已用模拟记录回放。中文亮暗主题下，三个零步骤后台唤醒不再产生可见完成行，独立人工重试保留。原生按钮的无障碍名称、Enter 与空格切换、普通会话原有文案、正常完成、停止和错误均已核对。

### Bot 主会话的工作目录写权限

日常桌面宿主 0.2.2-rc.5 的公开服务支持 `sandboxPolicy.registerWritableRoot(session, directory)`，返回仅撤销该次授权的 disposer。前述锁定开发版本 0.2.1-rc.2 没有此方法，插件按能力检测，在旧宿主上保留目录导航。授权只扩展指定 Session 的 workspace-write 操作；原始工作区、宿主预设的额外目录和平台临时区继续依原生策略处理。已启动进程沿用创建时的权限，Windows 的额外目录仅适用于文件工具。

插件通过 owner Remote 记录 Bot 主会话的显式目录选择。切换后撤销插件授予的上一目录；重新打开时核对 Bot 代际、会话创建时间、路径和最近一次原生目录变更的序号，再恢复授权。普通 cd 与旧版留下的 cwd 不产生授权；用户可以在选择器中重新选用当前目录。

Bot 主会话的目录权限显示取自宿主公开接口 `sandboxPolicy.resolve({ session })` 的 `mode`、`workspaceRoot` 和支持时的 `additionalWritableRoots`。原生换目录记录不证明用户已授权写入；外部目录未获授权时，所有者可从输入栏授权当前目录。额外目录在 Windows 上的命令沙箱限制仍按宿主执行。

### 私有记忆停用后的主会话历史

原生会话以 `assistant/message`、`tool/call` 和带 `sourceEventSeqs` 的 `tool/result` 关联已执行的调用。当前调用权限由工具目录和执行守卫决定。检查旧历史时，Host 可核验只读 Bot 列表、空群召回、原生网页结果，以及带收发回执的已完成委派。协作消息还须匹配保存的消息摘要、会话和事件位置，并核验产出它的子会话的读取记录、数据标签和清理范围。旧历史通过核验后，当前输入仍须独立通过消息来源检查。

### 恢复会话时的 PTC 环境提醒

DSH 0.3.0-rc.1 在恢复会话或工具运行环境重置时，可能在 `agent/pre-step` 的 `next()` 返回后追加一条 `user/message`。其 `source.kind` 为 `ptc-mode`，正文提示 `run_code` 或 `cua_run_code` 的变量已经清空。插件先记录的本轮输入可能还没有这条提醒。0.2.2-rc.3 的重置提醒使用另一段固定文本。

同一来源也可以承载工具结果和图片。插件按完整来源和单文本块精确识别已核对的提醒，保留原生消息供模型读取。记忆校验、历史回放、转问、委派及群协作统一使用这项判断。仅有提醒不能沿用上一轮的委派授权，额外内容、未知模板和实际工具调用仍按原有规则检查。

### 群转问的历史回执和冷启动

群成员向访客转问时，成员回群的结果可能同时引用原问题的群副本和访客的私有记忆。记忆的来源会话只说明出处。只有在两段 worker 的投递记录、已消费的授权、原群受众、版本引用和副本都核对一致后，才允许将已结束的回群结果作为独立的历史投递处理。该检查只返回布尔值，不会授予新的读写或分享权限。

旧版私聊曾把原生目录或后台任务通知标成未知来源。仅在转问访客自己的工作时，按绑定、创建时间、预设、归档状态、清理范围及读取预算检查同一份主会话。没有活跃 Agent 时使用公开的 sessionPersistence 只读接口和原生 Session 快照。按原始事件、收件箱和工具回执逐一核实，关闭读取句柄后再次确认绑定和版本。没有证据时省略活动信息，不启动 Agent 或消费队列。只向被问的 Bot 提供完成时间与活动类别，向其他 Bot 或群分享仍须符合各自的授权范围。

### 主会话引擎、群任务与时间线报告（2026-12-14）

- 主会话候选来自绑定 Agent 的 `session.snapshotEvents()` 和 `session.surface.nodes`，只取有可见问答且正常结束的完整轮次。原生时间线锚点和外部回执用于还原相同 Bot、相同代和相同会话的 Codex 轮次。上下文预览有期限，确认时重新核对来源、账号、目录及访问范围。预览只保存在内存中，长期记忆依旧走原有授权和版本校验。
- 主会话的 Codex 进程收到 `terminate()` 后，等待原生 `waitForExit(signal)` 返回成功。超时或失去观测时保留待确认状态。群任务复用独立执行器的激活与停止流程，运行目录通过群根会话的 `workingDirectory.get(session)` 查询，群记录中的初始目录可能已经过时。
- 在 DSH 0.3.0-rc.1 上，时间线由宿主生成和持久化。插件旁路观察 `purpose: timeline-report` 的公开 LLM 流与 `plugin:timeline/report`、`plugin:timeline/failure` 事件。缺失 finish 或非 stop 结束与正常结束后格式校验失败应区分。宿主超时可能以普通 Error 传给 AbortSignal。观察器原样传递流和错误，不写入原生报告，不切模型。宿主在会话活跃且再次满足条件时约一分钟后可重试，具体调度由宿主决定。

### 普通群的 Bot 执行引擎（2026-12-14）

普通群沿用 DSH 群根会话、成员解析、工作目录和沙箱策略。群模型或成员模型覆盖使用 DSH。未覆盖且已选择 Codex 的成员使用已核验的官方 Codex provider 与 subprocess 服务。Host 的 GroupView.engines 给出成员、目录、可写状态及本次授权范围标识，GroupSend.engines 随原发送操作号提交。只有所有者明确同意的群文本能进入此路径。单次委托只发任务正文，采用只读模式。工作目录切换、成员或权限变化后须重新授权。

群内 Codex 的输入经过 groupChild 与 external-dispatch 两次准入，输出经过 groupResult 回到原群消息流。群投影 ID 不指向原生子会话，禁止用它恢复原生 worker。群线程由群代、成员和 Bot 代分隔，切换引擎时关闭空闲线程，执行中的线程在收尾后释放。空闲上限由 externalDispatch.groupIdleMs 指定（默认 300000 毫秒）。重启后不恢复旧 Codex 进程。宿主仍使用原有公开接口，不新增 DSH 内部 import。

### 主会话引擎与委派权限分离（2026-12-14）

2026-12-21 核对锁定版和 Desktop 0.3.0-rc.4。空白会话隐藏顶部工具区，`conversation.session.header.utilities` 在首轮前不会挂载。主聊引擎判定改用公开的会话级 `conversation.input.dock`。宿主以 `overlay: true` 渲染 `conversation.composer`，即使插件暂时接管输入，原生输入区仍保持挂载。确认该 Bot 没有外部引擎偏好，且草稿为空或已明确归属 DSH 后，插件交还原生输入框。无需为小镇成员自动发送欢迎消息。外部引擎草稿仍需明确确认才能转交。

主会话输入区仅依据主会话 ID 匹配当前 Bot。每个 Bot 默认展示 DSH 和 Codex，引擎连接能力取决于宿主开关和已核验的官方扩展。尚未登录的错误由原有 Codex 连接核对流程返回。不会自动安装扩展、授权目录、传送历史或修改 Bot 的 allowedExecutors。

Host 按操作区分权限。带 chatId 的 Codex 主聊仍核对当前 Bot、主会话、已确认连接、目录、访问级别和上下文授权。无 chatId 的单次任务继续要求 allowedExecutors，收回委派权限时隐藏对应派工内容。引用会单独验证来源回执，不能通过主聊读取已失去权限的派工。普通群跟随已选引擎，群模型和成员模型覆盖优先。DSH 成员临时委派仍需单独授权，群写权限仍按原群范围核对。

## 2026-12-14 · DSH 0.3.0-rc.2 的 Codex 连接与记忆写回

- 继续使用公开的 pluginPackages、subagents 与 subprocess。按宿主安装项匹配桌面 profile 中的同版官方扩展。rc.1 和 rc.2 的 Codex 包完整性值各自独立，入口 SHA-256 相同，均使用 @openai/codex 0.153.4。开发依赖锁定不变。此项核验仅覆盖 Codex。
- 升级时运行 `node scripts/inspect-codex-release.mjs 0.3.0-rc.1 0.3.0-rc.2`。脚本从 npm 官方源获取指定包，校验归档并读取入口摘要和 CLI 版本，不执行包代码或改动许可表。人工审查后才可增加 official.ts 中的固定值，运行隔离绑定和资料测试。入口相同仍不自动信任未知发行版。
- 未通过的连接仅返回校验阶段及已取得的版本号。没有检查的版本显示横线。重新检测只重试缺失的绑定。身份变更时旧确认不能用于新实例。
- Codex 主会话「建议记住」校验当前 Bot 代次、会话、交付状态、来源有效性、权限和遗忘代次，排队提交时复核，按私有可读视图回查后报告成功。保留模型来源，重复确认不覆盖旧来源。旧会话读者交集为空时拒绝复制，允许用户在空白表单独立新建私人笔记，不修改历史标签。群复制、已撤销或待清理资料不可通过此入口另存。没有批量迁移旧记录。

## 2026-12-14 · Bot 对话直连 Codex 与官方派工的分工

- 只在 macOS arm64、宿主安装项 `@deepseek-ai/dsh-subagent@0.3.0-rc.2` 上开放本机来源。优先读取 Host 配置 `externalDispatch.codexRuntime`，可设 `source` 为 `auto`、`local`、`bundled`。配置 `path` 时只接受绝对路径，禁止与 bundled 同用。普通消息、Remote 和群配置均不能指定程序路径。未启用 `externalDispatch.enabled` 时不开放外发。
- 官方包注册只负责单次派工。延续 `pluginPackages.resolution` 的安装版本、锁文件及入口核验。扩展附带的 CLI 可独立通过静态检查取得。对话路径通过公开 `subprocess.resolveExecutable` 发现本机程序。在 Finder 缺少常规 shell 路径时支持唯一的 nvm 安装。macOS 原生目标检查归属、可执行位、写权限、文件身份和 SHA-256。两个已审核发行包为 0.172.0 和 0.153.4。直接启动原生目标，不执行 npm 包装脚本。其他平台及旧宿主维持原附带版连接路径。
- 构建通过 `@deepseek-ai/dsh-sdk-protocol@0.2.1-rc.2` 的公开导出打包 JSON-RPC 行传输及许可证。校验运行时外部导入仅含 Node 内置模块，避免从官方扩展依赖树借用协议实现。实际执行沿用 Host 的 spawn、terminate 和 waitForExit。握手阶段出现账号通知时复核，连接建成后账号变化让旧线程失效。MCP 清单不完整或含工具错误时拒绝外发。
- owner 的 dispatch Remote 在 inspectChat/openChat 增加可选来源。旧客户端未声明来源时只走旧附带版，旧偏好不自动改成本机程序。运行时身份包含版本和不可逆程序身份摘要。新增 owner 方法 `dshBot.groups/inspectEngine`，按已存在的群成员范围握手，核对账号和模型并等待探测进程退出。发送沿用 engines.scope 回传核对凭证，投递前再次比对范围和实际账号。明文账号仅返回核对窗口，不写群消息或授权记录。临时委派及单轮写入完成后立即回收。
- 隔离验证脚本与边界见[解耦验收记录](acceptance/codex-runtime-decoupling-2026-12-14.md)。未验证的 CLI 版本不会自动进入信任列表。

### M10.1～M10.3 执行引擎用量统计（2026-12-15）

- 单聊复用公开的 `sessions.binding(sessionId)` 和现有 `readStatistics`。仅在打开用量面板时订阅当前会话的 `sessionStats`、`tokenUsage`、`modelSelection`、`contextPressure` 投影，关闭时退订。原生输入栏继续使用 DSH 自带的统计。群聊沿用原生子会话的引用、去重和回收机制。
- 外部引擎从已授权执行的协议响应取得数据。Codex 使用同一线程累计计数的差值。Claude Code 取当轮结果的 `usage`，忽略跨轮的 `modelUsage`。ACP 读 `session/prompt` 结果中的 `usage`，将 `usage_update.used/size` 仅作当前上下文快照。经过本机文本转发的连接只读已授权响应的 `usage`，避免和 CLI 回报重复。合计、缓存与推理数据有冲突或缺失时保留未知状态。上述字段可选，不承诺所有 CLI、模型或版本均有用量。
- 本次只扩展现有回执的数值字段，不建立聊天副本。单聊在现有 Bot 代次、会话、权限及遗忘过滤后、分页前聚合。按执行器或 ACP 连接 ID 分组，分列主聊和委派，保留最近五次不含正文的执行摘要。当前段只统计存活的同一 chatId。群聊按实际执行的成员汇总，不读取成员单聊。历史字段 `codexUsage` 也承载其他群聊执行器，按 `delivery.codex.engine` 识别，旧记录缺省为 Codex。
- 仅允许当前 Codex 连接在空闲时由用户主动查询账号额度。切换后失效，客户端和 Host 分别校验。用量页面不触发引擎扫描、登录、模型请求或后台额度轮询，无费用或剩余额度推算。统计口径为已报告数据，未报告的轮次不补零。
- 新版本可读原有记录。旧版本的严格 schema 可能不认识扩展字段，回退前需保留更新后数据，并使用对应的更新前快照恢复，避免直接降级读取新记录。

### 执行引擎配置开关

- 复用已有 owner 专用的 capabilities Remote、Loader 和 ConfigEditor。Host 用 `loader.locate(ctx.fiber)`、`loader.resolve` 和 `configEditor.entries()` 确认插件项与当前实例。只接受目标和预期的两个布尔值，`configEditor.edit` 回调中复核原始设置、Fiber UID 和在途工作，只合并 `externalDispatch.enabled`。配置服务可能为不同读取返回不同的代理对象，校验以插件项和 Fiber 为准。
- 仅此开关变化时通过 `loader/volatile-update` 热更新。原有工具注册重新评估 Bot 委派权限。关闭时回收外部线程、清空待授权预览和临时连接，保留持久化选择。写入后核对 Host 的实际值。配置不可编辑、原值冲突和未确认生效分别提示。未直接写 YAML，未引入新的 DSH 依赖。
- 通过 `pluginPackages.resolution` 中安装范围的子代理组件版本判断本机兼容性。macOS arm64 支持 0.3.0-rc.2 和 0.3.0-rc.3。显示版本来自实际校验名单。页面打开和重新检测不启动模型。显式核对使用既有本机适配器，Codex 登录检查仅运行已核验程序的 `login status`，限制网络、写入、输出和等待时间，页面仅接收状态枚举。
- 可用 `DSH_HOME="$PWD/.dsh-dev" node scripts/engine-settings-browser.mjs .dsh-dev/engine-settings/dsh-botgroup-0.8.0.tgz` 验证隔离安装与两次冷启动。可选 `--existing` 核对已有设置，`--check-codex` 需要已安装支持的 Codex CLI 且隔离用户未登录，`--unsupported` 用于旧宿主。脚本通过 scripts/dsh 启动隔离 Web 宿主。

### 第一阶段桌面复验（2026-12-19）

- macOS arm64 本机直连支持范围增加 DSH 0.3.0-rc.4。隔离桌面使用通过文件摘要校验的 Codex 0.172.0 完成订阅账号只读对话。本机直连不依赖旧版官方子代理插件成功加载。
- 新建 Bot 与群分别绑定专属目录。会话的工作目录与 `sandboxPolicy.resolve({ session }).workspaceRoot` 需要分别核对。同群成员共用群目录，历史会话保留绑定。删除托管目录前先调用 `workspaceRegistry.resolveByPath` 取得注册身份，目录删除后用 `get` 或 `list` 复核路径和活跃会话，再决定是否注销。目录删除后无法依赖 realpath 反查。
- 在对应 Agent 上下文中监听 `llm/stream`，按 sessionId 过滤并规范化错误结束块。在前置 `agent/request-error` 中仅截断额度、认证错误的自动重试，短暂限流交给宿主处理。卸载时注销两个监听。隔离桌面用可控响应验证 429 的两类处理及主动重试。
- 原生委派传递目标模型前核验 `subagents.getProvider('spawn')` 的 `capabilities.agentOptions`。异步核对路由前预留回执，启动前复核接收方版本。隔离桌面使用两个测试模型，对照子会话请求、记录头和界面选择。未实测 Claude 在线服务。

### 删除 Bot 时同时移除原生主会话（2026-12-20）

- Desktop 0.3.0-rc.4 实测发现首次成功的 Bot 目录快照可能早于恢复，单次列表刷新仍可显示已移出的记录。现在 Host 的 catalogInfo 在队列外等待主会话及群组恢复结束。已确认移出并写入完成凭据的主会话通过公开的 `api-session/removed` 通知原生列表。此事件以会话 ID 为作用域，原生控制器会将移除合并到正在进行的列表请求。未移出、尚在占用、归属不明和仅归档的会话不发通知。未触发 `session/disposed`，未让插件销毁宿主持有的会话。

- 日常 Desktop 0.3.0-rc.4 实测，宿主持有的主会话在退出后释放。下次启动时两条移除凭据已完成，原生日志和临时归档标记已消失，但首次加载的侧栏和搜索仍可能展示旧标题。Client 在 Bot 目录和原生列表都成功加载后，对非空列表调用一次公开 `ISessions.refresh()`。联动删除 Bot 或返回群删除列表时也请求刷新。只重新读取元数据，不打开会话、抢占写锁或主动释放其他组件的句柄。列表刷新失败不会把已提交的删除重新执行。

- 桌面删除弹窗默认勾选主会话。记忆与私有文件仍为独立选项。旧客户端未传 `deleteSession` 时保留会话，`bot_manage` 不接受此选项。只有 owner 传入当前 Bot 的创建和更新时间才可请求联动删除。没有绑定的 Bot 不按名字、工作区或相似 ID 寻找替代会话。
- 使用既有主会话队列串行化绑定变更，再进入注册表队列。按 Bot ID、创建时间、唯一主会话绑定、原生头和当前 preset 校验身份，排除子会话、派生副本、活跃任务及待处理消息。会话已载入时先用 `sessions.flush` 确认写入。冷会话标题投影与 Bot 名一致时，刷新列表不发起会唤醒 Agent 的 `sessionController.rename`。
- 随 DSH Desktop 0.3.0-rc.4 提供的 `dsh-session-persistence` 文档将清理交给单独维护步骤，公开接口没有删除方法。当前仅支持 macOS、Linux 的本地 JSONL v4 目录，需要 `sessionPersistence.stat` 返回可核实的 JSONL 路径、revision 与长度。仅靠锁定的 rc.2 类型声明无法证明运行时具备这些条件。路径、文件归属或格式异常时阻止本次删除，用户可选择保留会话。
- `dsh_bot_session_removal` 按原生 ID 记录准备、已提交与已移出三种状态。`workspaceRegistry.archiveSession` 负责原生忙碌检查和暂时从侧栏撤下，提交前失败会尝试恢复原置顶和归档状态。删除后还要核验同一代 Bot 已退役、绑定没变且原始文件指纹一致。在 `sessionPersistence.open(id, 'write')` 排他写锁下，仅移动对应日志和锁文件所在目录到 `$DSH_HOME/dsh-bot-session-recovery/<指纹>/<会话 ID>/`。随后按需调用工作区的 `detachSession` 和注册表的 `unarchiveSession` 清除该 ID 的临时标志。恢复目录含会话内容，权限为 0700，不会由插件自动清空。
- 仍有原生持有者时，等待 `session/disposed` 或下次 Host 启动复核。发现会话已被重新使用、文件被替换、锁冲突等情况时保留数据，无法确认移出时不将它从记忆遗忘检查中排除。保留子会话和历史绑定，遗忘检查只跳过有完成凭据、原生清单和内存均确认缺失的主会话。工作区、会话、Bot 与记忆分属不同存储，任务中断不保证跨库原子回滚。
- 在 macOS 的随附 0.3.0-rc.4 CLI 中，隔离目录、系统沙箱、合成适配器和默认日程配置下，三个独立进程分别验证了已打开主会话、未加载主会话和重启后的结果。未加载会话即时消失，已打开会话在重启后消失。最终 stat、持久层列表、SessionQuery、SessionController、置顶、归档和工作区均无两个目标，同名对照 Bot 及其原始事件保持。拒绝非 owner 和两种过时版本。该结果限定于本机的 JSONL 后端，不外推到 Windows、其他持久层或其他宿主版本。
- 在同版本 macOS 日常 Desktop 上另做了实际操作。通过详情菜单复制一个同名 Bot，仅打开其空白主会话，未提交消息。依次核对唯一 ID、创建时间和独立目录后，使用默认勾选的主会话选项删除副本。界面即时移除副本，写锁仍由宿主持有时凭据为 `committed`。正常重启后凭据为 `removed`，原生日志目录与归档标记均不再包含该会话，恢复副本可核实。原同名 Bot、原绑定和两个日常群仍在。群聊自身的删除策略仍遵循群聊弹窗，不属于 Bot 的联动删除。

### 群聊删除同步移除原生群主会话（2026-12-20）

- 普通群的 owner 删除请求按群 ID、创建时间、版本、根会话绑定、头部、预设和原始创建事件或历史轮次交叉核验。另查其他群、既有删除回执与 Bot 主会话绑定，拒绝误删共享、派生或身份不明的会话。单独的「归档群聊」操作保留原用途。
- 删除不调用 `archiveSession`。使用与 WorkspaceRegistry 相同的公开 `workspace/session-activity` waterfall 检查忙碌状态，并检查 Agent 状态及两级收件箱。持有群根时在 `agent.runMaintenance` 中刷盘，比较日志指纹，结束维护后复核序号和句柄，再释放自有句柄。不得主动关闭借用的原生会话。
- `dsh_bot_groups.deletions` 的 `native` 字段区分待移出、已移出、原先已缺失。旧回执没有该字段，升级不追删历史会话。按上节相同的本机 JSONL v4 路径与独占锁规则移至受限恢复目录，核实源已消失后清除工作区关联、置顶和已有的归档标记。只处理根会话，保留成员的私聊、私有记忆和工作子会话。
- 宿主仍持有会话时保留未完成回执，在 `session/disposed` 或下次启动重新核对。若发现身份、路径或文件变化，停止移出并保留待复核状态。宿主和群数据分开持久化，不能依靠任意一侧列表的消失判定完成。

- 2026-12-30 补充运行验证。安装同一份 0.10.0 包后，DSH 0.4.0-rc.1 的 `sessionPersistence.stat` 能返回可核验的 JSONL 位置。普通群删除后，原始文件与恢复副本的字节数及摘要相同。0.2.1-rc.2 的 `location` 为 `undefined`。在运行中及冷启动后，owner 调用 `deleteGroup` 均得到 `recovery-needed`。原群和同名群、置顶、成员主聊、消息及私有记忆保留。旧宿主的拒绝检查与正常删除分别执行，后者不能在该组合上通过。[两版对照](acceptance/bot-computer-feishu-2026-12-28/evidence/group-regression.json)

## 2026-12-20 · 记忆来源、确认与配额复核

- 原有 S01–S03 在只支持私有记忆的历史路径上运行。保留该路径的实际反例，增加 v2 的读、写、重开、时间边界和上下文检查。所有者明确创建的同一主体、事实键与限定条件下的共享更正，按生效时间替代本 Bot 的旧值。普通保存不会取得共享授权。
- 私有 `fact` 来自模型且信任仍为候选时，投影为待确认。保留私有正文、历史和来源，置顶不会使它进入当前事实。引用与正文日期都不能获得用户确认或有效时间。记忆面板复用 owner Remote 的 `confirm`，新增仅当前 Bot 的目标预览，提交绑定 Bot、记忆版本和目录版本。普通私有笔记和偏好的使用规则保持原样。
- 原生审批路径在打开的 Agent 回合内使用 `approval.request`，审批前核实来源和读取范围，答复后核实绑定，校验本次批准对象、调用、正文、策略和遗忘代际。配额重放必须对应同一代 Bot 原先已扣费的共享操作，普通操作编号不能用来提交新的共享条目。S05 和 S07 使用真实审批服务的模拟答复和合成记账候选，未启用自动共享。

### 2026-12-26 · 普通群负责人、监督与审批

- 在已绑定的 DSH 群成员上复用现有 `tools.restrict`、`system-prompt/assemble`、`tools.guard` 和 `tools/execute`。明确要求负责人点名派单时，协调任务的执行范围限制为原工具表中的 `group_message` 和可用的 `bot_task_status`，保留原始消息及工具回执。实际调用仍走原生 ToolRuntime、群成员权限和数据流审批。完整计划获接收后本步不再提供派单工具，下一次负责人复核重新计算可用范围。仅使用模型层的 `llm/stream` 投影时，桌面实测仍能调用目录搜索工具。
- 原生审批沿用 `session.snapshotEvents()` 的 `user/message` 标识和 `approval/asked`、`approval/decided` 的同一请求标识。只在当前输入至回合边界内配对，`allowed-once` 以外的决定视为未获批。审批流程没有结束时不推断拒绝。回复发布仍是独立授权，不能使拒绝的工具操作变成成功。
- 执行列表沿用客户端 `sessionStatusStore` 的 `pendingInteraction`，按成员子会话关联原生交互。入口打开 DSH 执行详情，决定仍交给原生组件处理。无状态服务时保留原有执行详情路径。
- 监督验收从当前成员的已接收输入开始，按工具调用 ID 对照 `assistant/message` 与 `tool/result`。日常桌面实测中，失败的 bash 结果带有末尾的 `[exit code: 1]`。只在依赖步骤最后一次对应调用同时提供明确的首行失败标记和非零退出码时补充失败状态。该文本格式可能随宿主变动，不能视为所有引擎的统一 API。原始命令输出不因此自动转发。
- 普通统筹分派的成员在当前输入内明确被要求运行常用命令时，按 `tool-call.id` 和 `tool/result` 的 `toolCallId` 核对原生 bash 回执。未检测到对应运行程序的有效回执时，用阻塞说明替换无依据的数字。只核对常见的直接调用、绝对路径和简单的 `cd … &&` 写法，不解析任意 shell 语法，不等于对任意命令参数和业务结论的证明。外部引擎不应用此规则。
- 普通负责人被明确点名要求分派时，使用本次投递的成员快照提供简短地址。地址仅在本地负责人当前工具调用中按表精确还原，接收人去重、成员变更、停用和授权检查仍使用群成员 ID，收件人栏也接受用户原文中出现的本轮唯一完整名称，重名、失效编号、保留地址以及前缀匹配都不能替代成员校验。公开 API 和持久化身份不变。
- 持续监督验收在桌面版 0.3.0-rc.5 实测到原生 bash 会把 `workdir` 与 `command` 分开提供。会话记录中，先列出目标子目录，再在该目录运行测试文件。核对复测命令和直接脚本的摘要时必须包含目录。只识别简单相对目录，不把目录参数拼接后交给 shell 运行。
- 持续监督的自主开发计划为独立验收步骤调用公开的 `setSandboxMode(agent.session, 'read-only')`，在原生子会话写入 `sandbox/mode`。保持根会话和审批策略不变。每次分发前核对 `sandboxPolicy.resolve({ session }).mode`，执行 bash 还要求原生 `shell.sandboxMode` 表明执行器支持沙箱。服务缺失、请求额外沙箱权限或后台执行时不放行。运行回执仍取自原生事件，插件不执行报告内的命令。

### 持续监督下独立编写用例

沿用公开的 `workingDirectory.get(session)`、`sandboxPolicy.resolve`、`tools.restrict`、`tools.guard`、`tools/pre-execute`、`tools/execute` 和 `setSandboxMode`。开发完成后，若用户明确允许创建配套文件且目标满足限制，首测子会话只可用原生 `read` 读取指定入口，用原生 `write` 新增对应的测试文件。只沿用现有的工作区写权限，禁止提权。空项目首次验收通过临时 tools.restrict 只展示原生 write。核对写入摘要并切换只读后才撤销这层限制，原有权限和命令检查始终生效。写入期间禁用 shell，写入结束后将这个子会话收紧为只读，并复核文件内容。已有项目验收和复测从启动时就只读。

从本次子会话的 `assistant/message`、`tool/result` 配对核验写入者和命令结果。复测前后必须仍是同一份已失败的文件。Node 的 TAP 或 spec 报告可能把加载空文件记作通过一个测试文件，需同时检查具名用例、总数和退出结果。原生工具结果用于核验，群内仍只转交已授权发布的成员报告。

本机 0.3.0-rc.5 的原生 bash 也可能在命令前加上当前群目录的 `cd … &&`。对受限的 `node --test` 使用同一套字面比对做执行前检查和回执归一化。只接受当前目录、同一个已绑定文件和前台调用。支持工作目录参数和安全的冗余目录前缀，不解释任意 Shell 表达式，也不重放群成员报告中的命令。

## 2026-12-28 至 29 日 · Bot 的电脑与飞书

此阶段开发包锁定 DSH `0.2.1-rc.2`、Cordis `4.0.5` 和 Schemastery `3.18.5`。当时的桌面安装另用 `0.4.0-rc.1`。这两个版本沿用主分支的兼容范围。其后新增的桌面版本和逐项运行结果见[验收记录](acceptance/bot-computer-feishu-2026-12-28/README.md)。

### 主聊切换执行引擎时沿用 Bot 配置

- 继续从公开服务 `workingDirectory.get(agent.session)` 读取当前主会话目录。主会话尚未加载且没有自定义工作目录时，Host 使用本插件的 `existingBotDirectories` 核对已有私有目录。切换面板不创建工作区、代理或目录。已选的项目优先，侧栏的 Bots 分组不参与路径解析。
- [主聊服务](../packages/dsh-bot/src/host/external-dispatch/service.ts)沿用已注册的 Remote、Bot 串行队列和 DSH 存储域。[按 Bot 保存的表单选项](../packages/dsh-bot/src/host/external-dispatch/engine-defaults.ts)另存于同一域的 `external_engine_defaults`，按 Bot ID 和创建时间隔离。只有 `external_main_chats` 决定当前绑定，切回 DSH 后不会因为有表单记录而将新消息交给外部引擎。
- `dispatchPage.engineDefaults` 仅用于启用外部执行的当前主聊，按引擎和 ACP 连接区分选择。Codex 客户端只能请求 `useSavedModel`。Host 核对来源、运行程序、模型限制，重新检查账号、项目、上下文和权限。账号变化由 `inspection.accountChanged` 提示。表单不携带密钥、原始账号、写权限或上次共享的材料。
- 旧包没有表单记录时，仅匹配同一 Bot、主会话和当前记忆版本中已完成且具有时间线回执的对话。读取回执不改写历史。旧程序或模型已失效时由用户重新选择或核对，详见[交互与升级验收](acceptance/bot-computer-feishu-2026-12-28/engine-switch.md)。

### Bots 下直接显示原生会话

- [注册与目录核对](../packages/dsh-bot/src/host/registry.ts)使用 `workspaceRegistry.resolveByPath` 和 `create`。默认主会话仍以 `$DSH_HOME/dsh-bot/bots/<botId>/home` 为初始目录。宿主 `0.2.1-rc.2` 的工作区只允许相同 cwd 的会话加入，沿用独立工作区。用户指定的 `defaultCwd` 继续按项目目录解析。
- `0.4.0-rc.1` 有公开的 `workspaceRegistry.environments.get / mainDirectory`、`defaultEnvironmentId` 和 `resolveBySession`。工作区 `attachSession` 允许会话初始目录与所属工作区主目录不同。先用 `detachSession` 释放原归属。两个动作分别持久化，因此[分组服务](../packages/dsh-bot/src/host/registry/bot-workspace.ts)用独立 Storage Domain `dsh_bot_workspace_placement` 记录正在移动的一条会话。只对核验为空的原登记调用 `workspaceRegistry.delete`，该接口保留目录和会话日志。通过能力检查兼容旧宿主，不导入私有实现。
- `@deepseek-ai/dsh-session-environment` 在首轮执行时记录所属工作区环境，可能把其他环境目录加入写权限。[私有环境适配](../packages/dsh-bot/src/host/registry/private-environment.ts)检查最后一条公开事件 `environment/change`。只在原工作区仍拥有会话且没有记录时追加原本有效的私有环境 ID。热会话用 `Session.append` 和 `sessions.flush`，冷会话先 `sessionPersistence.open(id, 'read')`，需要写时以 `'write'` 独占重新读取和核验，再通过 `SessionSeq`、句柄 `append / flush / close` 持久化。记录不会变成对话内容。环境注销后，原始目录保留，没有新增可写目录。
- `0.4.0-rc.1` 上首次打开完成归组后，若原生 `detachSession` 使当前主会话暂时没有归属，按私有目录查找时已没有原工作区。插件只在这次 Host 运行中保留已完成移动的原环境和目标 ID。再次打开时，逐项核对原主会话、私有目录、最后一条环境记录、空闲状态、未归档及目标唯一性，最多补回一次原归属。不会重建工作区、改写环境或在启动时推断失联会话。见[三位默认队友的实测](../packages/dsh-bot/tests/default-team-profile.mjs)。
- 日常客户端已核验 14 个原主会话和 1 条普通空白会话。隔离宿主实跑旧包升级、重启、新建共 9 轮，`workingDirectory.get(session)` 命中各自的家目录，`sandboxPolicy.resolve({session}).additionalWritableRoots` 为空。客户端的普通和树形视图均可直接打开原会话。[验收明细](acceptance/bot-computer-feishu-2026-12-28/tools-and-workspaces.md)

从旧版飞书只读窗口升级时，`workspaceRegistry.archiveSession` 会保留原工作区的会话登记。通道写完主会话标记并归档旧窗口后，再对原绑定尝试归组。只允许带有专用预设、原私有环境和完整标记的旧归档。逐个核对每个标记的键在同一主会话中都有成功的 `command/done`，并排除额外人类输入和工具调用。缺少证明则保留工作区。归组不向归档追加事件，也不解除归档。普通空会话可包含 DSH 的 `session/end-seed` 结束标记，仍排除种子会话和有内容的普通会话。

### 工具准备阶段

- 工具进度由插件现有 `dshBot.computer/request` 的结果返回。管理进程把可选的 `toolProgress` 放在旧版严格校验的 `view` 旁，Host 校验任务标识和准备状态后传给客户端。旧任务记录和镜像不需要迁移。

### 主会话读取电脑状态并交办

| DSH 公开接口 | 本轮核对 |
| --- | --- |
| `agent.ctx.systemPrompt.context`、`system-prompt/assemble` | [主会话上下文](../packages/dsh-bot/src/host/bot-computer/awareness.ts)只绑定当前主 Agent。异步组装期读取状态，同步提供器在准备与准入时复核 Bot 代际、绑定和状态是否有效。状态超时只说明未核实。`botComputer.presenceTimeoutMs` 默认 800 毫秒。不会在询问时启动电脑。 |
| `agent/inbox/claimed`、`ctx.tools.register`、`tools.guard`、`defineTool` | [电脑工具](../packages/dsh-bot/src/host/bot-computer/chat.ts)在原生工具枚举前同步绑定状态，组装时根据在线情况筛选。未绑定时不向模型增加工具。只接受 `{}`，正文来自[当前人类消息](../packages/dsh-bot/src/host/external-dispatch/tool.ts)。不授予模型管理电脑、读取其他任务或改写输入的能力。卸载时注销并中止等待。 |
| `agent.session.snapshotEvents()`、`message.source`、`message.id`、原生 `tool/call` 和 `tool/result` | 老通道创建主会话时曾写入仅设标题的空轮。保留原有流向限制，只在精确匹配空轮、已有成功标记、无其他来源或授权，且当前原生输入有 RPC 标识和相同消息摘要时，允许这条输入交给自己的电脑。重复调用复用同一任务。拒绝引用、他人指令、后台任务与嵌套工具。 |
| 模型实际可见的工具 | [原生请求回归](../packages/dsh-bot/tests/memory-loop.spec.ts)检查首轮模型 HTTP 请求和注册表。[升级验证](../packages/dsh-bot/tests/computer-upgrade.mjs)使用原生工具运行时、模拟人类消息、可控模型和真实 Docker。签名桌面与真实模型的记录单列在[实机验收](acceptance/bot-computer-feishu-2026-12-28/computer.md)。 |

在桌面 `0.4.0-rc.1` 实测，原生工具清单在异步 `system-prompt/assemble` 之前生成。只筛选该事件的返回值会使已暂停的电脑在模型请求中仍显示为可调用。[电脑服务](../packages/dsh-bot/src/host/bot-computer/service.ts)启动时只读核验已绑定且有模型的电脑，按实例和配置版本记录最近一次确认在线的结果。控制、配置与状态读取更新这一记录。主会话在 `agent/inbox/claimed` 时据此同步工具注册。迟到的旧版本回复不能覆盖新状态。清单只用于展示，执行仍需本轮在线核验、所有者授权和原始输入校验。若电脑在枚举后异常退出，清单可能滞后一轮，执行不能仅凭旧记录获准。详见[状态回归](../packages/dsh-bot/tests/computer-chat-availability.spec.ts)。

电脑状态和交办继续复用原服务。新服务支持精简状态，兼容仍在运行的旧服务时仅在 Host 侧裁剪。只有获准的通道能看到与当前规则匹配的状态。主会话直接执行不会转发到 IM。电脑任务通过后仅返回状态、输出、文件名和大小，疑似含凭据的结果会省略。没有新增面向模型的管理 Remote。

### 通道、电脑服务和客户端入口

通过 `@deepseek-ai/dsh-llm` 包根导出的 `StreamChunk` 和 `BlockAssembler`，[受限响应校验](../packages/dsh-bot/src/host/common/scoped-output.ts)只放行完整的纯文本响应。原生 Agent 有时将流抛出的异常转成错误终态，调用方另外保存不含原文的错误类别。签名桌面用模拟适配器验证过 `finish.reason.kind = max-tokens`，该轮不执行脚本，即使已收到合法 JSON。下一次完整生成仍受原任务步数、租期和配额限制。

| 公开接口 | 落点和实测约束 |
| --- | --- |
| `@deepseek-ai/dsh-typert-protocol` 的 `createTypertRemoteInfo`、`TypertRemoteService`、`@Remote` 和 `ctx.typert.register` | [独立描述符](../packages/dsh-bot/src/shared/channel-contract.ts)定义 `dshBot.computer/request` 和 `dshBot.channels` 下的 `request`、`sync`、`transcript`。[Host](../packages/dsh-bot/src/host/optional.ts)检查 `ctx.invocation.peer.principal.kind`，只让 owner 进入。两种请求均实测 guest 被拒。Client 按命名空间取 Remote，切 Bot 时按 ID 与创建时间隔离状态。 |
| `@deepseek-ai/dsh-storage-domain` 的 `defineDomain`、`domainTable`、`ctx.storageDomain.open` 和 `Domain.close` | 电脑绑定和消息通道分别使用 `dsh_bot_computers`、`dsh_bot_feishu`。后者保留旧域名称，按平台、绑定代次、应用身份、权限和会话范围区分来源。另用 `defaults` 保存 Bot 默认目标，`timeline` 关联主会话。卸载时先关闭接收方、清理定时器和执行中的本地请求，再关存储。已受理的独立电脑任务由其服务管理。 |
| `ctx.agents.create`、`agent.followup`、`agent.whenIdle`、`agent.session.snapshotEvents`、`handle.dispose` | [电脑服务](../packages/dsh-bot/computer/service.ts)通过包根入口组合 `dsh-llm`、`dsh-session`、`dsh-session-projection`、`dsh-system-prompt`、`dsh-tools`、`dsh-agent`、`dsh-agent-loop` 和 Cordis。`LlmAdapter.stream` 可能同时收到一条系统消息和一条用户消息。桌面模型转接只取单条任务，忽略默认系统消息，拒绝额外历史。容器内的 DSH 依赖随构建打包，不使用 testkit。 |
| `agent/request`、`llm/stream`、`tools.restrict`、`tools.guard`、`BlockAssembler` | [受限生成](../packages/dsh-bot/src/host/common/scoped-generation.ts)的桌面 Agent 只保留状态标记。提交模型时替换为已核准的材料，不挂项目工具、私人会话和系统提示。检查实际提供方、模型及结束原因，拒收工具调用。隔离测试解压关闭后的会话档案，检查输入和回答没有进入原生持久会话。此项不覆盖模型提供方自己的日志。 |
| `ctx.get('dshIm')` 返回的可选第三方服务 | [契约检查](../packages/dsh-bot/src/host/im/contract.ts)要求 `contractVersion` 和 `inboundVersion` 为 1。由 `listBots`、`describeBot` 查找支持 `exclusive-text-consumer` 和 `reply-text-checked` 的应用。实测 `@xmanrui/dsh-im@5.16.1` 的 `consumeInbound` 异步返回释放函数。用 `AbortSignal` 关闭旧代次。没有安装时返回缺失状态，不主动安装或请求账号。 |
| `replyChecked` 与项目现有的 `ManagedOutlets.admit/dispatch` | [回信路径](../packages/dsh-bot/src/host/im/replies.ts)把一次发送权绑定至原路和本次文本。实测插件先读取原消息，再回复。在测试应用只有接收和发送权限时，原消息读取返回 `99991672`。补齐 `im:message:readonly` 后，私聊回复成功。发送后丢失回执只记待核实，不自动重发。 |

桌面登录凭据仍由 DSH 与 IM 插件管理。独立模型路径支持无密钥的本机回环或 HTTPS 兼容服务。宿主只给本次桌面任务建立带校验和时限的本地 Unix socket，任务容器没有该套接字。Docker 资源由[独立管理进程](../packages/dsh-bot/computer/manager.ts)持有，安装器、校验器和执行器使用同一镜像上的不同用户和挂载。这里没有新增 DSH 工作地点或执行引擎。

### 多条消息通道共用 Bot 主会话

- [适配器注册](../packages/dsh-bot/src/host/im/platforms.ts)由 Host 提供受信任的平台描述、支持范围、文本上限、接收和回信服务。当前[飞书适配器](../packages/dsh-bot/src/host/im/feishu.ts)对接可选服务 `ctx.get('dshIm')`。同一平台的多个账号各自持有独占入站句柄。适配器未注册时不能仅凭客户端提交的平台名调用服务。
- [主会话同步](../packages/dsh-bot/src/host/im/transcript.ts)复用现有 `mainSessions.open` 与 `boundSessionId`。通过 `ctx.agents.get` 或 `ctx.sessionController.resolveAgent` 取得对应 Agent，按 `sessionProjections.stateOf`、会话头、Bot 创建时间和当前绑定复核。首次增加记录时可从 `sessionController.list` 读取原生目录摘要并通知 `api-session/added`。后续使用 `api-session/activity` 和插件的 `recordActivity` 更新最近对话。
- [主会话标记](../packages/dsh-bot/src/host/im/main-turn.ts)通过 `ctx.inject(['commands'], …)` 和 `scope.commands.register` 注册，由 `ctx.get('commands')?.execute` 调用。两版 Host 在同一调用中传入同一个 signal，内部临时授权还校验 Agent 和消息键。原生 `command/run` 和 `command/done` 只留下命令和不透明标记，`recordInput: false`。先查询 `agent.session.snapshotEvents()` 去重，写后等待 `ctx.sessions.flush`。这条操作不追加平台正文、不请求模型。
- [主会话在侧栏的可见性](../packages/dsh-bot/src/host/main-presence.ts)使用 `agent.whenIdle()`、`agent.status`、`agent.inbox` 与 `agent.session.snapshotEvents()` 核验空闲且从未开始原生轮次的主会话。实测只有标题和 `command/done` 的会话仍可能被宿主归为「新会话」。用 `agent.followup` 发起一次内部标记，限该 Agent 的临时 `agent/pre-step` 在模型前消费，`agent/request` 阻止该轮出站。对同时到达的本地输入只移除精确命中的内部标记。用 `agent.ctx.effect` 注册，等待空闲后在 `finally` 释放。已有原生轮次时跳过初始化。
- [原生聊天节点](../packages/dsh-bot/src/client/channel-transcript.tsx)通过 `uiConversation.events.register` 和 `conversation.chat.node` 映射主会话标记及旧版 `MessageSourceMap` 标记。主人使用 `dshBot.channels/transcript` 按主会话和键读取，每批最多 24 条。[接话输入](../packages/dsh-bot/src/client/channel-composer.tsx)使用 `conversation.input.dock` 和 `conversation.composer`。在原生输入框上方的既有 dock 或通道输入框顶部，二者之一挂载[发送目标菜单](../packages/dsh-bot/src/client/channel-destination.tsx)，不再单独注册页头发送入口。使用公开 `@deepseek-ai/dsh-client-ui-primitives` 的 `Menu`、`Button`、单人和多人图标，通过 `selectedId`、分组标签与 `footer` 复用宿主的勾选、键盘操作和弹层定位。有明确目标且无宿主待处理交互时使用同步输入框。切换到本地模式保留原生输入。注册和事件监听随 `ctx.effect` 或 React 卸载释放。
- [桌面发送](../packages/dsh-bot/src/host/im/sync.ts)通过 `dshBot.channels/sync` 只接受当前主会话、服务端生成的目标令牌、请求号和纯文本。服务端查找真实的原始入站，按当前授权重新核验，调用同一 `replyChecked`。应用消息和桌面转发的回声均不能作为下次发送的锚点。
- [历史预设](../packages/dsh-bot/src/host/im/transcript-guard.ts)只服务旧版索引。首轮写入主会话完成后，通过 `sessionPersistence.stat`、原生会话事件和旧预设核实没有额外用户操作，再调用 `workspaceRegistry.archiveSession`。旧版升级和再次打开同一份样本均未产生额外推理或消息。受控测试和真实应用的结果分别见[验收记录](acceptance/bot-computer-feishu-2026-12-28/README.md)。

### 2026-12-30 · 群聊成员的通道标记与新建主会话

- [只读通道摘要](../packages/dsh-bot/src/host/optional.ts)在既有 `dshBot.channels` 命名空间增加 `roster()`。Host 只允许 owner 调用。[汇总逻辑](../packages/dsh-bot/src/host/im/channels.ts)按当前 Bot 的 ID、创建时间和已注册平台匹配有效绑定。每行仅返回 `bot`、`platform`、本地化 `name` 与 `count`。不请求 IM 连接状态。多个绑定仍对应一个群成员。
- [群聊状态](../packages/dsh-bot/src/client/groups-state.ts)从 `ctx.get('remote.dshBot.channels')` 按需读取，多个可见标记共享同一份结果，最后一个订阅取消时清空。读取失败或旧宿主没有该方法时不显示标记。群消息、成员记录、点名文本和执行目标均沿用原有接口。访客代答、转发内容和已移出的成员不显示当前绑定。
- [新建主会话](../packages/dsh-bot/src/host/main-session.ts)通过已有的 Agent 与公开会话投影检查预设。签名桌面在首次归组期间可能将空白页恢复为普通预设。归组后重新核对绑定，只允许对同一代、空闲、无历史、无待处理输入的默认空白页恢复 Bot 预设。由这次精确创建的主会话在侧栏初始化一次，不要求 Bot 有引导流程。通道打开沿用原有通道初始化。已有历史、身份不符或正在执行的会话不参与恢复。
- [消息投影](../packages/dsh-bot/src/host/im/transcript.ts)只在标记写入成功后记住已核验的 Agent 对象。下一条先匹配同一 Bot、当前绑定和仍存活的同一 Agent。对象被替换后再通过原主会话入口解析。瞬时写入失败时按原键串行重读并重试一次，持续失败沿用周期重试。已写入的 `command/done` 按精确键去重。显示重试不重新派发模型任务，也不重发平台消息。
- [签名桌面与两版 Web 的运行验证](acceptance/bot-computer-feishu-2026-12-28/group-journey.md)使用隔离 profile。真实 SDK 连接回环飞书服务，模型为脚本回包。通过原生界面、Storage Domain 和落盘的会话事件三方对照身份、实际消息及接收范围。

### 2026-12-30 · 引擎动态、冷启动和群聊历史

- [外部引擎主聊](../packages/dsh-bot/src/host/external-dispatch/service.ts)的原生事件仅记录命令，已有的模型消息监听器看不到这次发言。Host 在接单后重新核对 Bot 代次、主会话和原 Agent，通过既有的 `recordActivity` 更新最近活动。会话仍一致才通知 `api-session/activity`。重复的 operation ID 不重复提交，动态登记失败也不会再提交推理。活动摘要只包含[引擎标记](../packages/dsh-bot/src/shared/main-chat-command.ts)，由[客户端](../packages/dsh-bot/src/client/activity-view.ts)显示本地化名称。没有复制输入、模型回复、目录或账号。
- [群聊预设](../packages/dsh-bot/src/host/groups/roots.ts)在存储恢复前通过 `agentPresets.register` 注册，沿用群根守卫及 `ctx.effect` 生命周期。等存储就绪后读取团队名称。解决冷启动时桌面只请求一次预设列表，标题先显示内部 ID 的问题。
- [群成员加入提示](../packages/dsh-bot/src/client/components/GroupTimeline.tsx)复用 `joinedAt` 和群消息时间。普通群存在更早消息时才解释可见范围。[执行详情](../packages/dsh-bot/src/client/components/GroupTurnExecution.tsx)用当前投递的 `contextTruncated` 提示可见范围或长度限制。这个字段不能区分具体原因。界面不会因此读取被省略的消息。
- [群聊授权](../packages/dsh-bot/src/client/components/GroupEngineConsent.tsx)显示正在核对的成员和进度。各引擎仍在群目录内逐个核对，只读、写入、项目说明各自授权。取消全部可选成员后停止显示等待提示。这里没有增加远程权限或持久化授权。
- [普通消息下的协作状态](../packages/dsh-bot/src/client/supergroup.tsx)复用[群目录的启动检查](../packages/dsh-bot/src/client/groups-state.ts)。同一批消息共同等待 `dshBot.automation/status` 离开 `starting`，最长等待一次默认轮询间隔。最后一个订阅读者离开就取消等待。[Host](../packages/dsh-bot/src/host/index.ts)在所有服务就绪时通过已有 `dshBot/watch` 通知已订阅的界面重读。若真实读取仍失败，用户可以在原提示处刷新，保留草稿。会话 ID、输入 ID 和群代次仍须匹配。

### 2026-12-31 · 日常桌面重载与暂停输入

- 真实桌面 `0.4.0-rc.2` 在同一进程内安装插件后，原生客户端仍可保留旧 Agent。调用 `sessionController.resolveAgent` 时，已有实例可能直接返回。已登记主会话 ID 只能证明归属，不能恢复上一代插件的存储读写和引擎权限。
- [主会话](../packages/dsh-bot/src/host/main-session.ts)只在插件启动时用已有的 `ctx.agents.get` 记录已加载实例的弱引用。目录读取会核对同一实例、代次、主会话和预设。仅旧实例确实缺少本代运行绑定时才在 [Bot 状态](../packages/dsh-bot/src/shared/remote-contract.ts) 返回 `detached`。[输入区](../packages/dsh-bot/src/client/bot-main-guard.tsx)通过已有的 `conversation.composer` 槽显示恢复指引，原生待审批交互仍优先。冷会话、正确绑定的实例和后续新加载的实例不受这项检查影响。
- [旧会话守卫](../packages/dsh-bot/src/host/memory/admission.ts)在关闭后拒绝继续使用失效上下文，保留本进程已领取的输入，且不访问已关闭的记忆域。原生 `agent/inbox/spliced` 实测记录到正常退出时移除一条暂停输入。因此不能承诺跨退出保留队列。请先复制待发文本，重启后核对原会话。插件不额外持久化私聊原文或自动重发。
- [实机验收](acceptance/bot-computer-feishu-2026-12-28/desktop-rc2.md)单列原生退出和插件侧验证。未依赖 DSH 内部模块、私有进程状态或在运行中的 Agent 上重挂预设。

### 2026-12-31 · 引擎问答引用和 IM 机器人配置

- **公开输入接口。** 对照 `@deepseek-ai/dsh-client-ui-conversation` 的 `0.4.0-rc.1` 和 `0.4.0-rc.2` 发布包，`SessionInput.insertQuote(text, summary?)` 返回是否接受本次编辑。通过 `sessions.binding(sessionId).ctx` 和 `conversation.input.for(scope)` 取得当前会话的输入接口。`@deepseek-ai/dsh-client-ui-primitives` 的 `QuoteSummary` 支持行内标签、预览标题和正文。宿主处理悬停预览、整体移除、撤销、草稿保留和最终 Markdown 引用。预览正文使用 `body` 保留问答分行，标题与正文组成实际交给宿主的文本。插件只保存草稿归属，不另存引用原文。
- **兼容和边界。** 开发依赖 `0.2.1-rc.2` 未声明该方法。[引用桥接](../packages/dsh-bot/src/client/main-chat-handoff.ts)按能力判断。旧宿主只在无引用对象、无附件、无待确认操作及目标匹配时调用 `setDraft`。新版拒绝插入时不覆盖草稿。选中问答仍由 Host 在 `closeChat` 时复核来源，Client 只接受同一 Bot、会话、执行段与版本的相同原文。成功后只在当前会话显示本地输入框，外部通道的收件人和未发送文字各自保留。
- **可选的 IM 客户端。** [dsh-im 5.16.1 公开接入约定](https://github.com/xmanrui/dsh-im/blob/v5.16.1/docs/client-integration.md)定义 `ctx.get('dshImClient')`。仅当服务版本为 1 且用户点击配置时调用 `render({ preferredSectionId: 'feishu' })`，由 DSH 自带的 Modal 承载。其他平台需在客户端登记相应栏目。未提供兼容服务时保留设置路径。未调用 `setSettingsVisible`，未接管设置入口、登录或密钥。公开 Host `dshIm` 仍独立负责收发。
- **发现和绑定。** 选中新增通道页才发起 `discover`，查看已绑定通道和普通状态轮询不会查询候选列表。以同一平台下的账号 ID 和指纹去重。[dsh-im 的机器人标识](https://github.com/xmanrui/dsh-im/blob/v5.16.1/PROACTIVE_DELIVERY.md) `botId` 是不透明的调用标识，界面把它和手动接入所需的平台 App ID 分开标注。可选的 `hasBoundAccounts` 只表示有已绑定的应用被过滤，其他 Bot 的名称、账号和权限不会随标记传给界面。返回配置页后重新发现，清除上次确认。绑定继续校验指纹、接收能力、在线状态、组织内使用声明和版本。
- **运行验证。** [开发版界面验收](acceptance/bot-computer-feishu-2026-12-28/channel-onboarding.md)使用 `0.4.0-rc.2` 的隔离 Web Host 与正式 IM 插件。界面测试中的飞书租户、凭据、模型和 Codex 子进程均为本地测试替身。另用本机 Codex CLI 单独核验登录拒绝和两轮线程复用，响应来自本机模拟端点。本轮没有修改日常桌面或真实应用。旧版简化路径由组件测试覆盖。
