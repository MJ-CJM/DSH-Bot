# 同一个 Bot，多种执行引擎

2026-12-14 · 已批准实施 · [隔离验收与限制](../acceptance/bot-multi-engine-2026-12-15.md) · [交互稿，模拟数据](bot-multi-engine-preview.html) · [已验收的 Codex 基线](../acceptance/codex-runtime-decoupling-2026-12-14.md) · [原候选目录](bot-external-agents-roadmap.md)

## 01 ｜ 建议批准的范围

**可以。研究员仍是研究员。** 在输入栏「执行引擎」里更换 DSH、Codex、Claude Code 或 OpenCode。一个 Bot 记住一个选择，普通群默认跟随。角色、工作指令、授权资料、回复位置、停止和交接沿用 DSH-Bot。不同引擎各自维护连接、模型、权限和会话。在 OpenCode 里选了 Claude 模型，详情依然显示 OpenCode 和实际服务商。

**建议先批准 M0 与 M1。** 在 macOS Apple Silicon、DSH 0.3.0-rc.2 隔离宿主上并行验证两个新入口，同时将现有 Codex 接到统一接口。以 Codex 的真实回归和两份可行性记录作为下一次审批依据。其后优先交付 OpenCode 2.x 的私聊，Claude Code 在认证和权限验证通过后独立交付。任一路先通过即可先开放。首批不做全平台、跨重启恢复外部线程、任意 CLI 命令、托管账号或全量自动安装。

| 审批决定 | 推荐默认值 | 对用户的影响 |
| --- | --- | --- |
| 谁负责持续对话 | DSH 走原生，外部引擎由本机受管会话执行 | 无需为使用主会话额外安装对应派工扩展。以前选了附带版 Codex 的用户保持原来源 |
| 谁负责单次委派 | 私聊「派个任务」优先使用 DSH 官方 Provider。普通群跟随 Bot，群里的显式临时委派沿用独立规则 | 关闭委派仍能使用执行引擎。派工扩展失效仅影响依赖它的入口 |
| 新 Agent 先开放什么 | 优先验证纯对话，再分别开放项目读取、群聊、写入及派工 | 读写限制或账号边界无法证明时，相关功能保持关闭，显示原因。已有 Codex 不降级 |
| 如何交接 | 同 Bot、同时间线。切换只核对，下一条用户消息才带入获准资料 | 账号、模型、服务商、引擎或项目变化都不继承旧授权，切回 DSH 可选择带回哪些进展 |

本提案更新[早期路线图](bot-external-agents-roadmap.md)中「先派工、后主聊」的顺序。主会话和单次委派已在 Codex 上拆开，新产品无须先通过单次委派才开始验证主会话。已有 Codex 规则以[直连设计](codex-runtime-decoupling.md)及验收记录为准。本文的 M0～M5 仅指这次多引擎扩展。

## 02 ｜ 从 Orca 借鉴什么

按本地 Orca 提交 `a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8` 读源码。以下是代码行为，未在 Orca 逐款实机验证。

| Orca 的做法 | DSH-Bot 的取舍 |
| --- | --- |
| [Bot 名单](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-record-schemas.ts#L23-L53)含 25 个聊天 ID。[运行时注册](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/runtime/agent-session/installation/structured-agent-runtime-registrations.ts#L275-L288)分 Claude、Codex、Pi RPC 和 [22 个 ACP 规格](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/acp/launch/acp-launch-registry.ts#L179-L202) | 借鉴产品目录和协议适配器分层。22 个里含 DSH 和 OpenCode 的两个启动名。DSH 保持原生，OpenCode 合并成一个产品。终端能启动的其他 CLI 暂不列为聊天能力 |
| [引擎选择](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-agent-choices.ts#L26-L85)优先自己使用的 Agent，显示聊天不可用原因。[注册表](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/native-chat/agent-session-wire/providers/structured-agent-registry.ts#L28-L62)核对声明的能力是否有实现 | 所有 Bot 显示入口。常用菜单放当前项、DSH 和可选产品。已选但失效的产品保留在原处。更多产品进入「管理引擎」，区分未安装、检测失败、尚未验证和策略限制 |
| [Bot 统一启动](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-chat-session.ts#L235-L304)和[固定资料目录](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-home.ts#L157-L209)分离 Bot 身份和具体 Agent。[记忆更新](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-turn-memory-update.ts#L20-L91)处理运行中的变化 | 继续由 DSH 管理 SOUL、可编辑的 AGENTS、技能和记忆。适配器只处理本次获准的内容。禁止把 Bot 私人目录复制进项目，禁止让其他 CLI 自行扫描整个记忆库 |
| [每群每成员建会话](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-group-membership.ts#L294-L315)，[按操作号核对投递](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-group-delivery.ts#L224-L275) | 保留 DSH 群内原始点名、成员覆盖和群授权。按需启动，群空闲回收。每个成员单独记账，部分完成时不能整群重发 |

## 03 ｜ 先盘点 DSH 可复用能力

锁定开发依赖不变。指定的 DSH 参考源码目录当前缺失，以下交叉核对了仓库代码、已安装公开包、隔离宿主的包说明和 DSH 0.3.0-rc.2 公开文档。目标宿主的兼容性通过隔离测试确认，不能据此扩大 peer 或 engines 范围。

| 已有能力 | 复用方式和需要改的地方 |
| --- | --- |
| [主会话服务](../../packages/dsh-bot/src/host/external-dispatch/service.ts)、[消息呈现](../../packages/dsh-bot/src/client/codex-main-chat.tsx)、[资料选择](../../packages/dsh-bot/src/host/external-dispatch/context.ts) | 保留 inspect、open、plan、send、stop、remember、close 对应的流程、发送幂等和回执。把直接调用 codexChat、邮箱加模型校验、Codex 文案等替换成按目标选择。DSH 原生模型继续走原有输入链 |
| [运行来源](../../packages/dsh-bot/src/host/external-dispatch/runtime.ts)、[本机核验](../../packages/dsh-bot/src/host/external-dispatch/local-program.ts)、[进程协议](../../packages/dsh-bot/src/host/external-dispatch/wire.ts) | 复用公开 subprocess 解析、启动与等待退出，复用来源固定、核验与撤销机制。Codex 保留现有 JSON-RPC。各种安装包的入口、签名和子进程需逐款识别，不把 Codex 的平台文件规则照套到脚本 |
| [群路由](../../packages/dsh-bot/src/host/groups/engines.ts)、[群执行](../../packages/dsh-bot/src/host/groups/turn-runner.ts)、[覆盖选择](../../packages/dsh-bot/src/shared/group-engine.ts) | 复用普通群的成员路由、串行队列、写锁、过期和停止。把 `codexThread`、`codexUsage`、`runCodex` 的新读写转为通用字段，保留旧回执读法 |
| [官方绑定](../../packages/dsh-bot/src/host/external-dispatch/official.ts)、[独立激活](../../packages/dsh-bot/src/host/external-dispatch/bound-activation.ts)、[派工工具](../../packages/dsh-bot/src/host/external-dispatch/tool.ts) | 当前完整性表在 0.3.0-rc.2 仅放行 Codex。Claude 条目只覆盖 0.2.1-rc.2 与 0.2.2-rc.5。原工具写死 Codex。新增派工单独验证包、配置、注册对象和最终执行函数，继续用 `startActivation` 和 caller 交付 |
| DSH 官方 [Claude Code](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/packages/subagent/subagent-claude-code/README.md) 与 [ACP 子代理](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/packages/subagent/subagent-acp/README.md) | 都适合自包含的单次任务。每次新会话，不能给同一个 Bot 持续追问。Claude 的默认权限会受原生配置影响，ACP 自动拒绝审批无法限制所有预授权操作。派工也要验证实际可读写边界 |
| DSH 的 [ACP 服务端](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/packages/acp/acp/README.md)允许外部驱动 DSH。其[子代理客户端依赖](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/packages/subagent/subagent-acp/package.json)包含 `@agentclientprotocol/sdk` | 持续对话需要 DSH 驱动外部 Agent。本轮优先验证公开的 ACP SDK，评估与宿主同版本 1.4.0。Claude 使用公开 Agent SDK。各自显式锁版本、验证打包，不引用官方插件私有实现、不手写终端文本解析器 |

**当前可行性。** 本机命令路径能发现 Claude Code，安装清单为 2.1.335，尚未验证运行或当前身份。历史 [401 记录](../verification/external-dispatch-provider-binding.md)只能说明当次认证失败。本次 shell 未找到 `opencode`，不能推断所有安装位置。仓库[已有记录](bot-external-agents-roadmap.md)显示 OpenCode 2.5.0、DevEco Code 0.3.1-stable、Qwen Code 0.29.8 曾完成独立离线 ACP 初始化，尚未证明 DSH 持续对话、真实权限或取消。此前已有的 Codex 实机结果只作回归基准。

## 04 ｜ 用户看到的变化

1. **私聊。** 点击研究员输入栏「执行引擎」，用纵向列表代替随数量增长的分段按钮。每行一个产品，第二行显示连接和可用范围。选 OpenCode 后展开「本机版本 · 服务商 / 模型 · 身份 · 权限 · 将带入的资料」。切换仅生效于下一次发言。输入框、Bot 名、头像和滚动位置保持不变。回复只在名字旁轻标引擎，模型、项目、用量、资料来源收在详情内。
2. **跨引擎。** 从 Codex 换到 Claude Code 时，展示已选择的问答、工作指令和记忆数量，默认关闭向新目标共享长期记忆。取消切换保留草稿和原连接。确认后旧连接退出，首条消息才加载已获准资料。若旧进程退出未确认，显示「正在关闭原引擎」，禁止双发。没有可用连接时提供「重新核对」「切回 DSH」。
3. **群聊。** 输入「@研究员 @总管 Bot 帮我核对分页方案」。输入框旁显示每个被点名成员将用的引擎。研究员可用 OpenCode，总管可用 Claude Code，其他成员仍可用 DSH 或 Codex。群模型或成员覆盖继续按现有规则走 DSH，展示覆盖原因。首次使用按群核对资料和权限。某人不可用时在发送前点明成员和原因，保留草稿，允许用户移除该成员再发。没有独立群任务区。
4. **派工。** DSH 私聊「让 OpenCode 查一下这个项目」可走原消息预览卡，核对官方 Provider、权限和目标后运行一次。若研究员本身已选 OpenCode，普通提问只走该连接一次。外部引擎当前不自动嵌套委派其他 Agent。群内「仅这次用」只对明确点名单个 DSH 成员、被允许委派且具备一次性只读能力时开放，独立短线程，不继承历史，不改默认引擎。
5. **故障。** 「已安装，缺少可用凭据」「本版本不能限制项目访问」「服务商变更，请重新核对」「仅单次派工缺少扩展」分别给出对应操作。额度缺失仅显示「暂无数据」，不填零、不推算订阅剩余。要求改代码而当前仅支持对话时，发送前清楚提示，不能生成一条看似已改动的成功回执。

## 05 ｜ 统一实现边界

### 一条原时间线，分清三种用途

| 用途 | 路由 | 可见上下文 | 生命周期 |
| --- | --- | --- | --- |
| Bot 执行引擎，含普通群跟随 | DSH 原生，或按已核对的产品走本机适配器 | 私聊按批准的版本和范围。群聊仅当前群可见消息及群允许的角色、分工 | 私聊按 Bot 代与主会话，群按群代与成员各一条。切换引擎全部失效 |
| DSH 私聊单次派工 | 明确请求 → 预览与确认 → 官方 Provider | 本次正文、目录及明确选中的资料 | 每次独立激活，结果回原消息卡片。无持续引擎权限 |
| 群内对 DSH 成员显式临时委派 | 群授权与委派许可 → 已验证的直连适配器 | 仅本次任务，不带历史或私有记忆 | 一次性、只读、结束回收。新引擎默认关闭此能力 |

Host 先判断消息来源和作用域，再解析执行意图。状态查询、取消、引用、模型生成内容和历史转发均不能触发新任务。同一操作只允许一个路由认领，不能由原生模型、工具和客户端各跑一次。外部执行总开关、Bot 工具禁用和当前用户权限始终生效，`allowedExecutors` 只管委派。新 Agent 不因旧 Bot 已允许 Codex 而获得委派许可。

### 统一通用逻辑，保留产品差异

```text
Bot 原输入框 / 群成员点名 / 原消息派工卡
                    ↓
Host 判定用途、身份、作用域、配置代际和本次授权
    ├─ 原生会话 ── DSH 自有模型与工具
    ├─ 持续会话 / 群临时线程 ── 资料计划 → 会话管理 → Codex / Claude / ACP
    └─ 单次派工 ── 原有绑定与激活 → 官方 Codex / Claude / ACP Provider
                    ↓
原时间线或原卡片 · 结果与停止 · 来源明细 · 用户确认的记忆写回
```

| 建议模块 | 职责和约束 |
| --- | --- |
| Host 产品目录和版本规则 | 产品 ID、显示名、可执行别名、协议、支持平台和版本、来源校验、权限策略、可用用途。显式注册，拒绝重复 ID 和缺少实现的能力。目录不接受用户消息中的启动命令 |
| 运行来源 | 把本机产品 ID、可执行文件、外部模型服务商、官方派工包和 Provider 注册名拆成独立字段。例如 OpenCode → 本机 opencode2 → 某服务商 / 模型，与派工的 dsh-subagent-acp → opencode-local 独立绑定 |
| 会话管理 | 将 [service.ts](../../packages/dsh-bot/src/host/external-dispatch/service.ts) 的公共部分提取到 Host 会话服务。统一检查、确认、逐轮计划、发送、停止、切换、回收、用量和结果落账。群和私聊共用行为，各自持有会话 |
| 协议适配器 | Codex 保留 [CodexThread](../../packages/dsh-bot/src/host/external-dispatch/codex-thread.ts)。Claude 和 ACP 新增薄适配。适配器接收受限的运行配置与已批准资料，不能自行查询 Bot 数据库、改偏好、写回记忆或决定委派 |
| 客户端 | 将 [引擎选择](../../packages/dsh-bot/src/client/components/MainChatEngine.tsx)、[回执](../../packages/dsh-bot/src/client/components/ChatReceipt.tsx)、[群界面](../../packages/dsh-bot/src/client/components/GroupsPanel.tsx)和文件页改为读取产品描述和能力。复用公开 slot、语言包和亮暗主题。客户端只传目录中的 ID 和确认凭证 |

建议适配器约定如下，方法名称是设计草案，沿用可用的现有 Remote 操作。

| 调用 | 必须保证 |
| --- | --- |
| `discover` | 仅查元数据，合并并发扫描。打开聊天列表不拉进程、不探测账号、不创建空会话、不联网 |
| `inspect` | 用户主动核对后才握手。先在空目录验证来源与权限，返回当前目标、模型、能力、持久化行为和单次核对凭证。若必须创建会话，事先提示，退出后清理并披露无法删除的记录 |
| `open / validate` | 用同一来源和策略打开新会话，发送资料前复核。CLI、版本、注册对象、服务商、模型、身份、端点、权限或目录身份变化，作废旧授权 |
| `send` | 只收 Host 计划的结构化输入和唯一操作号。输出文本增量、工具摘要、待审批、用量、终态。对重放和重复事件去重。无可核对的终态不能标为成功 |
| `interrupt / close / waitForExit` | 区分停止本轮和释放整条线程。验证退出和子进程清理。缺失停止回执时关闭整条连接，显示已中断或结果待核对，下一次从新线程开始 |

**能力按用途计算。** 可用范围取「适配器实际实现 ∩ 该宿主与版本的验收记录 ∩ 本次握手 ∩ Bot 与当前会话许可」。独立记录持续对话、Bot 指令、停止、群成员、临时委派、项目读取、文件写入、运行命令、私有资料、用量、额度、恢复。运行中的会话只能收窄权限，扩大范围须重新确认。已获得版本支持但握手缺项时，不能沿用以前更大的范围。新增配置统一进入 Config 和 Schemastery，保留 `externalDispatch.enabled`、`codexRuntime`、`codexModel`，新增按产品的来源、预期模型、超时和启用项。新连接默认关闭，可信本机配置才可指定绝对路径，不支持任意参数和环境变量编辑。

### 绑定、保存和回滚

- **身份。** 用 Bot ID 与创建时间、私聊 ID 或群代与成员 ID、产品与运行来源指纹、运行代际、服务商与模型、可验证身份、真实工作目录与设备/inode、权限与资料版本共同绑定。可验证身份可以是公开账号 ID 或受信的凭据引用及可检测的变更代际。模型名、邮箱展示名、安装路径、配置目录和登录成功字样单独都不够。没有可复核身份时仅保留检测和隔离试验，不把用户消息或 Bot 资料发往未知目标。
- **数据结构。** [现有契约](../../packages/dsh-bot/src/shared/external-dispatch.ts)只有 local / bundled 来源，主会话偏好没有产品 ID，部分请求与回执使用严格 schema。Host 继续生成 UUID，外部 sessionId 作为不透明值留在运行时，不强转 UUID。新协议以版本化操作单独协商。引擎偏好、授权目标和结果来源按版本补充，旧记录原样可读，历史产品以当时记录为准。新增用途或未知产品不可推断成 Codex。
- **迁移。** 先读 V2 偏好，再读无 V2 的旧偏好。明确的旧外部主会话仅映射 Codex，缺少来源时待核对，原生 Bot 保持 DSH。用按 Bot 代和偏好 ID 关联的扩展记录或新表保存新产品，切换同步撤销旧活动偏好，显式记录「已切回 DSH」避免旧值复活。多表变更需事务或可恢复的操作记录。旧客户端不展示伪造的 Codex 结果，遇到新引擎时由 Host 拒绝旧发送并提示升级。
- **回滚。** 先冻结对外发送，核对进行中任务、停止线程。回退前要求用户明确换回旧版支持的引擎，清理过期偏好，导出新增回执的可读副本。演练旧版加载和新版重读，再恢复旧插件与配置。不能保证旧版识别新增数据时禁止直接降级。保留新消息、记忆和回执，禁止用整库快照覆盖。
- **进程。** 使用 Host 的 `ctx.effect` 管理进程、监听、定时器、临时目录和取消控制器。每条隔离会话使用独立受管进程，首版不开共享守护服务。停止先取消当前轮，等待终态，超时再按宿主受管范围关闭。切换、退群、删除、撤权、过期、热重载和卸载触发对应失效。停止后迟到的结果不能写入下一轮。关停未确认时保留恢复提示与写锁，禁止同目录继续写。重启只恢复偏好与历史，不恢复活线程、写权限或自动补发。
- **幂等。** 私聊用会话、操作号与正文摘要，群聊再加成员投递号。先记发送意图，发送前复核所选来源。重复确认复用原结果，同号不同正文拒绝。断线后若无法证明未送达，显示「结果待核对」，禁止自动重派。群入队前统一预检，已经部分送达时逐人显示结果，只允许用户对明确未送达的成员重试。

## 06 ｜ 各产品如何接入

### Claude Code

参考 Orca 的 [SDK 消息队列和受管进程](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/claude/claude-stream-json-connection.ts#L102-L135)、[Bot 指令](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/claude/structured/launch/claude-bot-session-options.ts#L16-L49)与[关闭处理](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/claude/claude-stream-json-connection.ts#L278-L309)。

1. 试验 [Claude Agent SDK TypeScript](https://code.claude.com/docs/en/agent-sdk/typescript) 的 `query` 流式输入，指定已核验的本机 CLI，验证 SDK 的子进程回调能否直接接 DSH subprocess。仅维持一条在途消息，逐轮读取消息流和最终结果。验证 `accountInfo()` 可用字段与实际模型，不能假设每种认证都有邮箱。用 `interrupt()` 停本轮并等待终态，再验证可追问。关闭时结束输入、释放 SDK，核对整个受管进程范围。
2. 用 Claude Code preset 的追加指令通道提供角色与工作指令。关闭会话落盘作为首选，显式设置 `settingSources`、`tools`、`strictMcpConfig`，核对实际工具清单。验证用户与项目配置、CLAUDE.md、插件、自动记忆、连接器与 hooks 是否仍可能介入。按[官方权限机制](https://code.claude.com/docs/en/agent-sdk/permissions)，工具批准回调并不覆盖所有已获授权的行为。不能只依赖 `dontAsk`、`allowedTools` 或模型承诺。
3. **认证先行。** [Anthropic 的使用说明](https://code.claude.com/docs/en/legal-and-compliance)区分用户自行使用未修改的 Claude Code 与开发者用 [Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)集成产品。SDK 路线优先用户配置的 API 或受支持云服务身份。不给 DSH-Bot 增加 Claude.ai 登录，不读取、复制或代转订阅令牌，不承诺现有订阅可供 SDK 使用。若只有个人订阅，保持该路线待核对。需要单独评估原版 CLI 直用的产品条件和协议质量，不能把终端输出抓取当成备用实现。

### OpenCode 及其他 ACP 产品

1. 按 [OpenCode ACP 文档](https://opencode.ai/docs/cli/acp/)使用受管的 `opencode acp`，通过标准输入输出传递结构化消息。无需用户另启 HTTP 服务。依据 [ACP 会话建立](https://agentclientprotocol.com/protocol/v1/session-setup)与[回合协议](https://agentclientprotocol.com/protocol/v1/prompt-turn)协商初始化、新会话、选择模型、提示、更新、权限和取消。关闭能力按版本协商，结束输入后核对包括内部服务在内的进程退出。外部产品仍可能保存会话，退出与删除必须分别说明。
2. 首版优先 2.x。Orca [启动规格](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/acp/launch/acp-launch-registry.ts#L92-L140)把 `opencode` 与 `opencode2` 归为同一产品不同入口。1.x 与 2.x 的模型枚举和[指令加载](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/acp/launch/acp-instructions.ts#L138-L167)分开。验证 2.x 独立临时配置目录与最小 AGENTS.md，1.x 的内联配置后测。临时配置仅写非敏感、已授权的身份指令，禁写用户或项目已有文件，不链接整个用户配置。无法证明指令生效或不会额外加载私有配置时不放行。
3. 固定服务商、模型、Agent 模式和端点。换成同名模型的另一供应商也要重新核对。只接受已验收的目标身份，收到配置更新立即复核。ACP 握手、模型列表和会话 ID 都不能单独证明账号。若服务商不能给出可信凭据绑定，本轮停在隔离验证。
4. [OpenCode 项目设置与权限](https://opencode.ai/docs/permissions/)可能允许内置工具直接执行。先使用独立空目录，不提供 ACP 文件和终端能力，拒绝未批准的请求，同时验证 Agent 自己的文件、Shell、插件、指令、MCP 和网络边界。某些版本会把会话留存在本机，需验证隔离数据目录与清理后才开放私有资料。

### 后续产品

| 顺序 | 候选 | 进入条件 |
| --- | --- | --- |
| 首个复用验证 | DevEco Code、Qwen Code | 已有独立握手记录。逐款验证指令、身份、权限、取消和回收。DevEco Code 是额外需求，单独建档，与 CodeArts 区分 |
| 下一批 | Kimi Code、CodeBuddy、Copilot CLI、Gemini CLI | 复用 ACP 客户端，按产品登记参数和版本差异。验证启动时序、查模型副作用、审批和终态，优先有用户实际环境的产品 |
| 按需 | Cursor、Cline、Auggie、Droid、Qoder CN 等 Orca ACP 候选 | 只有通过相应测试的用途对用户开放。终端历史与 ACP 历史分别验证 |
| 另行评估 | Pi RPC、只有交互终端的产品 | Pi 需要单独适配器。缺少稳定结构化结果或取消机制的产品不进入执行引擎列表 |

完整产品与命令映射沿用[原目录附录](bot-external-agents-roadmap.md)，本轮不扩充为 25 个可用按钮。

## 07 ｜ 资料、权限和结果

**资料只有一个来源。** 复用[统一上下文](bot-unified-context.md)与现有记忆服务。适配器只转换格式，不自行扩大取材范围。

| 内容 | 处理规则 |
| --- | --- |
| 角色与工作方式 | 从当前 Bot 代的 SOUL 角色和 AGENTS 自定义段生成固定指令。CLAUDE.md 仍是兼容入口，避免重复注入。修改或撤销后重新核对，必要时新开干净线程再发送，不沿用旧角色 |
| 近期问答、技能、记忆 | 仅获准的完整问答和已选版本。技能只提供可分享说明，不能授予执行权。历史和记忆以参考资料身份传递，不能升级为系统指令。长期事实留在 dsh_bot_memory，MEMORY.md、notes、archive 和私人目录不整体挂载 |
| 记忆写回与遗忘 | 用户在原回复点「记住」，经过来源、权限、当前代际、重复写入和受限历史检查。独立笔记仍由空白表单新建。仅本轮授权到期、版本变更或遗忘后失效相关线程、待发计划和派生引用。不得声称能删除已发给外部服务的副本 |
| 群隔离 | 仅暴露本群可见且允许外发的消息与群角色，禁止带私聊、其他群、私人笔记或默认私有指令。一个 Bot 在私聊和两个群至少三条隔离连接。它们也不能共享会泄漏历史的 Agent 配置或自动记忆目录 |
| 结果与统计 | 原回复展示最终正文和状态。折叠详情提供引擎、来源、服务商、模型、项目、权限、资料计数和可验证的改动。区分 Agent 自述与独立验证。仅在语义一致时复用[用量结构](../../packages/dsh-bot/src/shared/engine-usage.ts)，缺项不补零。令牌、上下文、实际费用和账户限额各自显示，跨产品不合并额度 |

**权限分层。** 权限上限由 Host 计算并在执行端强制落实。优先复用已验证的原生沙箱或工具控制。若外部程序无法限制工具，先尝试只提供经批准的文本或只读快照，再评估受控文件工具桥接。未证明边界前不能切换到真实项目目录。关闭所有可用工具仍需排除启动钩子、自动记忆和隐式读取。

| 能力 | 可以做什么 | 必须验证的反例 |
| --- | --- | --- |
| 仅对话 | 空目录、无项目工具，允许访问明确批准的模型服务 | 不能读取项目哨兵、加载未批准插件、跑命令、跨 Bot 回忆或擅自用其他模型 |
| 文件快照 / 项目只读 | 前者只发用户选定的内容，后者才可在授权根内实时读。UI 分开标识 | 核对目录身份，拒绝越界路径、符号链接、外部目录、私密文件、修改、命令和未授权网络 |
| 修改文件 | 仅批准目录与范围，展示差异。普通群仅明确点名一名成员且当轮核对。原有写锁覆盖所有引擎 | 无权更改目录外内容，不能仅凭当前工作目录或审批弹窗宣称已隔离。停止不自动撤销已落盘改动 |
| 运行测试 | 与文件写入分开确认。限制命令、参数、目录、网络、环境和执行时间。用户看到确切测试范围 | 测试脚本本身也会运行代码，不能只校验命令名。无法限制时仅交付文件差异，测试标为未执行 |

## 08 ｜ 分期与放行依据

| 阶段 | 交付 | 验收与退出条件 |
| --- | --- | --- |
| **M0 · 可行性** | 在隔离 profile 对照现有 Codex，分别验证 Claude SDK、OpenCode 2.x ACP。先用模拟协议和本地非计费探针，再按授权使用真实身份 | 每个产品交一页记录，列宿主、版本、认证、指令、模型、工具、留存、取消、回收和禁止项。无凭据或权限不明时停止对应能力，记录阻塞，不代填 PASS |
| **M1 · 公共会话层** | 仅改造 Codex 使用统一接口，保留旧版读法，加入新旧客户端协商、按用途的能力判断、收据和回滚测试 | 无官方插件仍可私聊、双群、停止和实改。有插件仍可单次派工。切回 DSH、授权记忆、同名替换、热重载、重复确认、冷启动与回滚全过。新产品保持关闭 |
| **M2A · OpenCode 私聊** | 受管 ACP 客户端、2.x 规格、服务商和模型确认、Bot 指令与资料、原时间线续问、停止、切回 | 两轮随机值、角色和自定义指令、取消后继续、换服务商失效、内部子进程退出。身份或默认工具无法隔离时保留为试验 |
| **M2B · Claude Code 私聊** | 与 M2A 可并行。SDK 流式输入、身份与权限、指令、更换会话和回收 | 同一组私聊验收，额外验证认证过期、意外授权、项目设置、连接器、队列取消。无有效 SDK 认证不发布，其他产品照常推进 |
| **M3 · 群聊与资料** | 通过 M2 的产品分别进入普通群。混合引擎、覆盖、群授权、资料撤销、用量和受限记忆回写 | 同一 Bot 私聊与两群互相看不到随机值。群授权缺失整条不入队。成员失败不重派他人。换引擎、退群、空闲、重启均无旧授权 |
| **M4 · 项目权限** | 按产品逐项开放选定文件、项目只读、写入和测试，先单聊再单成员群写入 | 临时分页项目修复前 1 项失败。只改 pagination.py，测试和回执文件哈希不变。独立复跑 4 通过、0 失败，原 Bot 回复可见。越界、并发写、撤权和停止后续写均被阻止 |
| **M5 · 委派和扩展** | 先核对 DSH 0.3.0-rc.2 的 Claude、ACP 官方 Provider。群内临时委派独立验收。挑 DevEco Code 或 Qwen Code 验证 ACP 复用 | 包与运行对象可绑定，预览、拒绝、停止和回传均正确。禁用委派不影响已通过的主会话。两种产品共用 ACP 包也不能互相误派。首个扩展产品无需改动时间线和群路由 |

**依赖与并行。** M0 的协议试验可以与 M1 的无行为变更工作并行。每款产品在 M0 和 M1 通过后进入自己的 M2。M3 与私聊 M4 可分开推进，群写依赖二者通过。M5 官方委派绑定可在 M1 后独立验证，缺少扩展不阻塞主会话。版本升级只需重验受影响的组合。跨重启恢复、Pi RPC 和其他平台另排期。

### 统一回归脚本

1. **一次发送。** 记录 Host 操作号、传输请求次数、回执数。双击、重放、确认前替换程序、调用中热重载、超时断线分别执行。允许成功一次或明确拒绝，禁止自动再发。
2. **资料可证。** 使用随机角色标记、工作指令、已选历史、未选历史和两个记忆值。首轮不在问题里泄露答案，下一轮追问。撤销其中一条，重建后只允许返回保留项。检查实际发送清单，不能只凭模型回答判定。
3. **混合群。** 一个群同时点名不同引擎，另一群只点同一研究员。检查每人每轮的进程、投递、可见上下文和回收记录。切换成员或群模型覆盖、撤销委派、移除成员后旧确认失效。
4. **回收与资源。** 冷启动、打开菜单、反复切换 20 次、长答停止、退出、热重载。无主动选择时模型请求和新增进程为零，结束后受管进程、监听、定时器与临时配置回到基线。记录空闲 CPU、内存、退出耗时与 Computer Use 响应时间，对照原 Codex 基线定位异常。
5. **交付。** 每次先隔离 profile，再经授权备份和更新日常插件。用 Computer Use 复测亮暗、窄窗、真实连续追问、停止、回切、双群、已开放的代码修改和回传。保留脱敏证据、真实失败与回滚步骤。模拟协议结果与真实产品结果分表记录。

## 09 ｜ 审批后的第一个交付点

建议此次只批准 **M0 + M1**。届时先看三份证据，分别是 Codex 在新接口下的无回归结果、OpenCode 的服务商身份与配置隔离验证、Claude 的认证和工具边界验证。每份列明能开放哪些用途、哪些还需阻塞。未通过的产品不进入日常菜单。任何实际模型调用、插件安装及日常客户端更新均不属于本次设计交付。
