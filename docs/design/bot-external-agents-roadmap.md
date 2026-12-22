# Bot 配置与资料工作台、编码 Agent 统一接入方案

2026-12-10 · 第二期复审稿。DSH-Bot 0.7.8（`82f1e6f`），Orca 1.4.214（`a3129cf`）。开发基线为 DSH `0.2.1-rc.2`，桌面兼容目标为 `0.2.2-rc.5`。本文调整[上一版工作台设计](orca-bot-workspace-proposal.md)的交付顺序。

**第一期先做每个 Bot 的配置与资料工作台。第二期接入外部编码 Agent，分两段：2a 把当前一项任务交给它（单次派工），有原生支撑，先交付；2b 让它持续回答 Bot 主聊，接入点尚未确定，先做 spike，结论评审通过后再排期。** 2a 不等待 2b。目标形态是：一个 Bot 用 DSH 主聊、偶尔派给 Codex（2a）；2b 通过后，也可以让 Claude Code 长期主聊，单次派给 OpenCode 或 DevEco Code。原第三期的群派工、并行工作树和回群交付暂缓。

## 评审要点

### 本轮决定

1. **第一期**交付资料工作台，范围见 §4，不依赖任何外部 Agent。
2. **2a 交付兼容目录与单次派工。** 目录覆盖 Orca 固定版本的 47 个启动 ID，另列 DevEco Code。首批验证 Claude Code、Codex、OpenCode、DevEco Code。每个目标宿主一旦有一款首批 ACP 产品通过 §6 的完整派工验收，即启动 Qwen Code、Kimi Code、CodeBuddy、Copilot CLI 的逐款验证。各产品按验收结果开放。
3. **2b 与 2a 共用执行器设置，先验证持续主聊。** 可与 2a 并行做可行性实验。§7 的发布条件包含同线程多轮、零重复发送和「主聊 A → 派给 B → 返回 A」。冷恢复单独验收。
4. **外发授权绑定到一次操作。** 手动派工在所有者界面确认，模型派工走当前轮次的原生审批。外部主聊只接受明确显示接收方的发送操作；普通会话消息、自动化投递和内部通知没有外发权限。结果默认回任务卡。
5. **实际执行者可核对。** 设置、授权和结果回执共用同一连接身份。Bot 的原生 shell 仍采用宿主工具策略，相关范围见 §6。

### 非目标

- 上一版提案的 P0「目录与主页」、P1「群发送解释」，以及右栏「主页」「连接与能力」「会话」页签。
- 群派工、并行工作树、回群交付。
- 本轮目录基于固定 Orca 版本。跟随新版自动同步和新增非 ACP 专用后端留待后续评估。
- 把社区 `dsh-acp-adapter` 作为运行时依赖。它只作为 2b spike 的参考样本。

### 提请复审的产品决策

| 决策 | 本稿建议 | 验收依据 |
|---|---|---|
| 两版宿主如何发布 | rc.2 和 rc.5 均为目标，各版本分别开放已验证的派工、主聊和恢复能力。 | 同一个产品可以在一版已开放、另一版显示待验或原因；旧 Bot 默认 DSH。 |
| 在群里和私聊里由谁回答 | 主聊设置只影响该 Bot 的个人主聊。群内发言和接受其他 Bot 委派沿用该 Bot 的 DSH preset，界面按任务标明实际执行者。 | 将主聊改为 Claude Code 后，群聊和收到的委派仍显示 DSH，群消息或回传不会自动发给 Claude。 |
| 现有小镇卡如何迁移 | 2a 上线时更新 K03、K04 新建模板及 wake-on-done 的相关派工说明，优先指向受管入口。已有实例显示可选迁移提示，由用户决定是否更新自己的角色说明。 | 新建示例可完成受管派工；升级后已有角色文字、自选项目、允许的执行器和账号授权仍由用户控制。 |

## 1. 今天每个 Bot 已经有什么

| Orca 文件页的项目（截图见上一版设计） | Orca 的实现 | DSH-Bot 当前实现和用户入口 |
|---|---|---|
| `bot.json` | Orca 根据应用记录生成部分身份、外观、人员及技能字段。完整运行器、启动参数与权限仍在应用记录中。 | 每个 Bot 有独立注册记录和对应 preset。可配名称、角色、DSH 模型、工具限制、技能、记忆、连接等。详情/编辑器读写这份记录。现有创建 schema 无外部运行器字段。 |
| `SOUL.md` | 初次生成，供用户维护。角色内容进入 Bot 上下文。 | 角色说明存在 `persona`，已有编辑、草稿、冲突和保存生效逻辑。主聊右栏和详情可从 `SOUL.md` 打开同一份角色说明。 |
| `MEMORY.md`、`memory/` | 前者是简短索引，启动最多读前 200 行；详细内容由 Bot 按需读取。 | 每个 Bot 有受管记忆，能区分私有、共享、来源与遗忘。文件页通过「管理记忆」进入受管面板。向外部 Agent 派工时，默认只带本次明确提交的任务文字。 |
| `AGENTS.md`、`CLAUDE.md` | 由 Orca 生成，`CLAUDE.md` 指向 `AGENTS.md`。 | 一期文件页提供本代 Bot 的 `AGENTS.md`，自动区展示配置，自定义工作指令由所有者编辑并对该 Bot 的原生主聊生效。`CLAUDE.md` 指向这份文件。主聊 cwd 的共享项目指令另有作用域。 |

一期文件页的目录、编辑方式和生效范围以[文件页修订设计](bot-files-workspace.md)为准。小镇的 **K03「Claude Code Bot」和 K04「Codex Bot」** 也已存在。两张卡从 `minimal` 模板创建普通 DSH Bot，角色文案让 Bot 用 bash 全局安装 CLI，再直接运行 `claude` / `codex`。创建卡片本身只写配置，不会注册外部运行器；名字、欢迎语和执行建议都不能用作连接成功的依据。这条 shell 路径与 2a 受管派工的关系见 §6。[Orca 文件生成](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-home.ts#L155) · [Bot 字段](../../packages/dsh-bot/src/shared/schema.ts) · [小镇卡](../../packages/dsh-bot/src/shared/town-catalog.ts) · [创建路径](../../packages/dsh-bot/src/host/town/service.ts) · [个人 home](../../packages/dsh-bot/src/host/home.ts) · [根指令](../../packages/dsh-bot/src/host/memory/root-instructions.ts)

## 2. Orca 让 Bot 调用编码 Agent 的两条路径

| 用户做什么 | Orca 的调用链 | 对我们的启发 |
|---|---|---|
| 建一个以 Codex 或 Claude Code 聊天的 Bot | 建 Bot 时选机器和 Agent，记录保存 `agent`、`launch` 和权限覆盖。开主聊或后台会话时，按 Bot home、执行引擎和受支持参数启动。Claude 用 Agent SDK 的 `query` 接本机 Claude Code、工具审批及用户交互；Codex 启动 `codex app-server`，创建或恢复 thread，再启动或中断 turn。 | 这是给**整个 Bot 主聊天**选引擎，归 2b。持续对话要求能绑定身份、恢复会话、处理交互审批及取消；只修改模型名无法交付这个体验。 |
| 让已有 Bot 把一项工作交给编码 worker | Bot 向独立 worker 派发任务说明、项目和工作区，已有合适 worker 可继续使用。新工程任务通常建子工作树、沿用该 Bot 引擎；派工也支持显式指定另一引擎，另行检查权限。结果关联到原事项，启动失败和未确认分别记账。 | 这条派工链归 2a，先交付。一次点名只影响这张任务卡，不会更换以后回答主聊的引擎。 |

两条链路分别见 [Orca 使用说明](https://orca.dev/docs/bots)、[Bot 启动会话](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-chat-session.ts#L235)、[Claude 适配器](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/claude/claude-stream-json-connection.ts#L119)、[Codex 启动](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/codex/structured/launch/codex-structured-launch-resolution.ts#L231)和[worker 的派工参数](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/cli/specs/orchestration-worker-specs.ts#L6)。

## 3. DSH 原生能力足以承接哪一段

| 核查项 | 两个目标版本中 Claude Code、Codex 专用子代理的结论 | 产品上的含义 |
|---|---|---|
| 官方扩展 | 均有可选的 `@deepseek-ai/dsh-subagent-claude-code` 与 `@deepseek-ai/dsh-subagent-codex`。启用对应 Profile 层会注册 `claude-code` / `codex` provider，并向各 preset 提供宿主全局工具 `subagent_claude_code` / `subagent_codex`。仅启用时不启动产品进程。 | 宿主插件页负责安装/启用，Bot 设置只管该 Bot 可以派给谁。两处分别给出状态。2a 直接复用这两个官方执行后端。 |
| 实际运行与认证 | Codex 通过官方 bundle 的固定版本本机载荷启动 app-server。Claude 通过官方 Agent SDK 及相应平台产物执行。两者沿用各自支持的认证及运行设置。 | 电脑上能找到 CLI，也不能证明 DSH 选中的运行程序或账号就绪。Bot 设置不收集凭据；以实际调用区分「宿主已启用」「尚未试运行」「本次成功/失败」。 |
| 执行与结果 | 一份独立文本任务，一次新的执行，有原生取消能力。能取到最终文本或失败信息。两者均不提供持续会话、逐步工具日志、实时 diff 或按次覆写 DSH 的 Bot preset/模型。 | 首版卡片展示执行者、目录、受理、终态和结果。模型/权限按宿主 provider 实例配置；得不到实际模型、用量或费用时标记「未报告」。后续补充要求发起新任务。 |
| 权限与目录 | Claude 默认 `dontAsk`，Codex 默认 `never`，均为各自的非交互策略。DSH 子代理请求支持指定 `cwd`，省略时继承父会话目录。 | 派工前展示**本次目录、送出文字和已知运行策略**。外部程序可以使用自身已有权限；选目录或写「只读分析」本身都构不成文件隔离。若任务要求强制只读，只有实测能保证的配置才提供该选项。默认策略下能否完成实际任务，列入 2a 前置检查。 |
| 父级与寿命 | `startActivation` 要求父 Agent 在线；父级缺失或被替换时以 `UNAUTHORIZED` 拒绝。外部子级只执行一次，不接受后续输入，也没有冷恢复；已发布的执行经 `dispose()` 取消。 | 从界面派工时，主会话 Agent 可能处于休眠；长任务遇到父 Agent 被回收或宿主重启会中断。这些情况列入 2a 前置检查实测。 |
| 工具可见性 | 官方插件的工具是宿主全局工具，会出现在所有 preset 里，包括 Bot preset。Bot 数据出口检查对未登记的工具一律返回 `unknown tool destination`。 | 模型能看到工具，但每次调用都失败。2a 把原始工具从 Bot preset 隐藏，只在开放模型自主派工时暴露受管工具。 |
| Shell 路径 | Bot 的原生 `bash` 在默认策略下可用；出口检查对它只把读者收窄为本 Bot，不拦截外发。 | Bot 仍能绕过受管派工，直接运行 CLI。受管包装不能宣称隔离 shell 外发。 |
| 当前项目接线 | 现有 `bot_delegate` 固定取 `spawn`，要求目标 Bot preset、深度限制和可继续的子代理；两个产品 provider 均不具备这组合。 | 保留 Bot 对 Bot 的委派；给外部产品做薄包装，复用原生执行服务及现有出站审批。普通 DSH preset 仍由用户的宿主配置管理。 |

依据为官方 [rc.2 Claude](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.1-rc.2/packages/subagent/subagent-claude-code/README.md)、[rc.2 Codex](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.1-rc.2/packages/subagent/subagent-codex/README.md)、[rc.5 Claude](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/subagent/subagent-claude-code/README.md)、[rc.5 Codex](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/subagent/subagent-codex/README.md)、[子代理交付合同](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.1-rc.2/packages/subagent/subagent/README.md)，以及当前的[Bot 委派工具](../../packages/dsh-bot/src/host/delegate/tool.ts)、[工具出口检查](../../packages/dsh-bot/src/host/data-flow/tool-guard.ts)和[原生工具策略](../../packages/dsh-bot/src/host/data-flow/native-policy.ts)。AGENTS.md 指定的 DSH 参考 checkout 不在本机；rc.2 的父级、寿命与外部子级结论另对照了仓库已安装的 `@deepseek-ai/dsh-subagent` 包 README。本仓依赖解析与所查的 rc.5 隔离样本均未发现已配置的这两个产品扩展。用户日常 Profile 的启用和登录状态本轮未读取。

## 4. 第一期：交付每个 Bot 的配置与资料工作台

**范围。** 对应上一版提案 P1「配置与资料」中的 Bot 资料部分：在 Bot 详情和主聊右栏通过「文件」打开本代 Bot 的资料，概览和完整设置提供配置摘要。上一版的 P0「目录与主页」、P1「群发送解释」，以及右栏「主页」「连接与能力」「会话」页签不在本轮；现有右栏页签与路由保持不变。

从 Bot 详情和主聊右栏都能打开同一个 Bot 的资料。用户可以立即完成「查看当前角色 → 编辑并保存 → 回到原聊天」，无需安装任何外部 Agent。全部页面按 Bot ID 与创建代际加载；从群成员头像进入个人详情时仍重验当前用户的读取权限。

| 入口 | 第一期显示与操作 | 验收 |
|---|---|---|
| 角色与配置摘要 | 名称、头像、角色、DSH 默认模型和可核实的会话当前选择。复用角色编辑器，可分别看见草稿、保存冲突和成功回执。Orca 示例里的 `SOUL.md` 对应角色，`bot.json` 对应配置摘要。 | 修改 A 后重新打开仍是保存值；双窗口冲突不覆写 B 的配置。旧 Bot 和无外部插件的宿主都可使用。 |
| 记忆与技能 | 个人记忆进入现有受管面板，显示来源和可见范围；技能文件标明自有或外部来源，自有文件走现有编辑与版本检查。 | 私有、共享、撤权、遗忘分别验；打开工作台不会先读取所有记忆正文。 |
| 工作指令与任务资料 | 文件页的 `AGENTS.md` 可编辑自定义段。项目根指令标出工作区与存在状态。任务材料按对象和读者打开。 | 对同一主聊核对保存后的下一次模型请求，清空后再次核对。其他 Bot 及共享工作区保持各自作用域。 |
| 执行配置的位置 | 设置摘要先标出当前由 DSH 主聊，以及来源已知的实际配置。第二期在相同位置增加「可委派执行器」（2a）和「主聊执行器」（2b），复用同一个 Bot 身份和权限入口。 | 第一期无需运行器数据迁移、外部账号或新子进程，已保存的角色即能在原生 Bot 主聊验证生效。 |

资料页复用[现有右栏及角色编辑器](../../packages/dsh-bot/src/client/components/BotRightPanel.tsx)、[记忆面板](../../packages/dsh-bot/src/client/memory-state.ts)和[任务材料](../../packages/dsh-bot/src/client/work-materials.tsx)。公开 slot 不可用时在现有 Bot 详情展示同一内容。亮暗主题、中英、窄屏和键盘返回纳入一期验收。

## 5. 第二期总览：一套执行器配置，2a、2b 分别交付

### 同一个设置页，两种操作

| 操作 | 所属 | 在哪里选择 | 发送与继续 |
|---|---|---|---|
| **把这项任务交给…** | 2a | 从本 Bot 允许且当前宿主已验证可派工的执行器中选择，可设默认项。 | 所有者在界面确认接收方、目录和正文。模型提出的派工只在其开放轮次申请本次批准。每次生成独立任务号，结果回原聊天的卡片。 |
| **主聊执行器** | 2b | 旧 Bot 默认 DSH；可选外部产品须在当前宿主通过 §7 验收。 | 外部输入框标明接收方。用户点发送后，当前正文进入已绑定的外部线程。取消针对本轮，重启能否继续按独立的恢复证据展示。 |

举例：用户为「PR 评审 Bot」开启 Codex 派工，主聊仍由 DSH 回答（2a）。2b 通过后，用户可以为「鸿蒙评审 Bot」选 Claude Code 主聊，再开启 DevEco Code 的单次派工：连续询问评审意见时属于同一 Claude 线程；选择「交给 DevEco Code」检查 ArkTS 工程后，结果卡保留在该 Bot 的主聊。用户选择继续讨论这份结果时，只把用户确认的内容转入 Claude 线程，不自动抄送整个会话。

### 设置里如何区分产品、连接和可用能力

| 层次 | 谁维护、存什么 | 用户看到什么 |
|---|---|---|
| 兼容目录 | 插件随版本提供稳定产品 ID、显示名、Orca 启动名与别名、可评估的协议和验证批次。附录 A 是本期目录的验收清单。 | 「全部执行器」能查候选、仅人工使用、已停运和可选运行模式。OpenCode 的两个启动名合为一个产品。 |
| 宿主连接 | 派工优先读 DSH 的官方子代理和 ACP provider。主聊另绑定通过 §7 的会话适配器。每个连接记录用途、宿主和产品版本、注册名或适配器标识、可核实的配置代际及验证结果。命令、账号和密钥沿用宿主管理。 | 「本机已配置」显示注册名与验证状态；同一产品可有不同连接。只有已核实的连接才使用相应产品名称作为外发接收方。 |
| Bot 设置和执行记录 | Bot 按 ID 与创建代际保存主聊连接及允许派工的连接、默认项。任务保存操作号、来源主会话、实际连接、授权快照和回执；主聊另存项目、配置代际及外部线程 ID。 | 当前回复来自哪个引擎、单次任务交给哪个引擎、结束后回哪里，都能单独追溯。其他 Bot 的设置独立。 |

**发现与验证。** rc.2 通过 `ctx.subagents.list()` 读取已注册名称，再用 `getProvider(name)` 查当前对象。rc.5 用 `getProvider(name)` 逐个查内置候选或所有者配置的注册名，注册增删事件触发刷新。打开设置仅读目录和现有验证记录。主动验证才运行受信的连接探测；登记、握手、任务成功、取消、多轮、重启恢复分别记录。[rc.2 子代理接口](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.1-rc.2/packages/subagent/subagent/src/index.ts) · [rc.5 子代理接口](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/subagent/subagent/src/index.ts)

**接收方身份。** 通用 ACP 允许 `providerName` 与启动命令独立配置。名为 `deveco` 的注册项可能实际连接另一个程序。Host 要把验证记录绑定到本机实际使用的连接，核对受信的扩展或启动配置、具体版本和可获得的协议身份。独立下载的程序握手只作为产品参考。只能查到注册名时显示「已登记 · 产品待核实」，保持派工和主聊入口关闭。确认后到真正发出前再次核对；同名重注册、配置或产品版本变更使旧验证、待发批准和排队授权失效。宿主重启后若无法重新核实同一配置，要求重新验证。测试用同名注册替换目标，断言新旧进程均未收到旧任务。[通用 ACP 配置](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.1-rc.2/packages/subagent/subagent-acp/README.md)

**分批发布。** 每个宿主分别维护「可派工」「可主聊」「可恢复」三项能力。单次任务须通过完成、拒绝、取消与回执验收才能进入「交给…」。主聊须通过 §7 的可信发送、多轮、停止与身份核验才能进入主聊选择器。恢复原线程需要独立的重启测试。某项能力失效时停用对应入口，历史卡片和旧线程仍可按原归属查看。

### 指令交付与执行目录

一期保存的 `workInstructions` 是本代 Bot 的工作指令来源。DSH 原生主聊从已提交记录组装下一轮提示。二期对每个“产品版本 × 宿主连接 × 用途”登记实际交付方式、发送目标、工作目录、文件保留期限与验证结果。Orca 的 47 个启动 ID 用于附录 A 的兼容清单，其中用于 Bot 原生主聊的清单有 25 项。两张清单覆盖的使用场景不同。Orca 的这 25 种 Bot 初始化均有同样的五个文件和 `memory/`，运行时才出现执行器需要的规则文件。[Orca 主聊清单](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-record-schemas.ts#L27) · [Bot 目录初始化](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-home.ts#L215)

| 执行器 | Orca 固定版本的交付方式 | DSH 二期验证点 |
|---|---|---|
| Claude Code、Codex | Claude 通过 SDK 的 `systemPrompt.append`，Codex 通过线程字段 `developerInstructions` 传递。 | 2a 复用官方一次性子代理公开的任务正文接口，附入规则须出现在授权预览中。2b 验证已选持续会话适配器支持的系统指令入口和更新时机。文件页可显示“已传入会话”与实际接收方。[Claude](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/claude/structured/launch/claude-bot-session-options.ts#L42) · [Codex](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/codex/structured/threads/codex-structured-thread-open.ts#L125) |
| OpenCode | 1.x 用环境配置引用指令文件，2.x 可使用宿主临时配置目录中的 `AGENTS.md`。 | 按实际版本和连接核验环境设置、作用域和释放时机。若官方子代理仅接受正文，沿用 2a 的正文交付。[OpenCode 指令适配](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/acp/launch/acp-instructions.ts#L138) |
| Gemini、Qwen Code、Kimi、Cursor 等 | Gemini、Qwen 和 Kimi 分别读取当前工作目录内的 `GEMINI.md`、`QWEN.md`、`.kimi-code/AGENTS.md`。Cursor 在打开会话时临时放置规则。 | 仅为需要磁盘文件且已验证的连接启用相应布局。文件页在该次派工或绑定详情展示实际路径、来源和保留期限。[工作目录指令](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/acp/launch/acp-instructions.ts#L189) · [Cursor 临时规则](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/cursor/cursor-opening-rule.ts#L86) |
| DevEco Code | 本次 Orca 版本没有同名专用适配。附录 B 已验证产品的 ACP 握手。 | 在隔离工程分别验证 2a 任务正文、2b 持续指令交付、实际读取目录及更新/清理时机，再决定文件名和显示项。 |

**2a 的目录按任务管理。** 默认只交付本次批准的任务正文。所有者若希望沿用工作指令，在既有外发预览中勾选并核对确切文字，审批绑定 Bot 代际、指令版本、连接、授权目录和本次内容。发出前若这些值变化，重新预览。执行器要求文件时，优先使用该次运行独享的临时目录或配置目录。必须在项目 cwd 放文件的产品须能证明该任务独占此规则文件的作用域，或提供已验证的隔离目录；否则保持正文派工或标记该项能力待验。任务正常结束、取消及中断恢复均归还该次占用。外部进程可访问的范围由其宿主权限决定。

**2b 的目录按主聊绑定管理。** 记录本 Bot 代际、产品与连接版本、外部线程、授权的工作目录和最后一次确认的指令版本。更改规则、清空、换执行器或恢复线程时核实产品何时重读。支持热更新的连接在下一次明确发送前展示并应用新版本；仅在建线程时读取的连接提示重新绑定。旧会话收到的内容仍依该执行器的历史策略保留。技能、记忆和其他 Bot 的文件只通过各自获准的数据出口提供。

**已有文件和收尾。** 落盘前记录本次创建的路径、归属和内容摘要。默认保留项目已有的同名文件。确需与已有 Markdown 共存时，只有经过对应产品验证并经所有者确认，才在专用标记内更新，保留用户原文。并发运行分别使用独立范围。清理只处理本次拥有且仍匹配摘要的文件或片段，遇到用户在运行期间的改动，提示核对并保留原件。重新启动后据此完成残留清理。

**验收。** 每个已开放组合记录脱敏回执。2a 分别验证“仅正文”、显式附入工作指令、撤权及同目录两任务，核对执行器实际收到的内容；2b 核对同一线程两轮、更改及清空规则后的下一次请求和重启恢复时采用的版本。对落盘方式增加已有文件、并发编辑、取消、崩溃恢复、换 Bot 和换执行器检查。原文件及其他 Bot 内容必须逐字保留，收尾后核对可归属的新增文件。未完成的组合在目录标为待验证。

## 6. 第二期 2a：单次派工

### 用隔离 Profile 验证派工入口

| 检查 | 为什么要先查 |
|---|---|
| 扩展安装与发现 | 在 rc.2、rc.5 各自的隔离 Profile 安装匹配版本的官方扩展，按 §5 验证注册、移除、产品身份和同名替换。用户日常 Profile 的安装状态由设置页按需显示。缺少某一扩展只影响该执行器。 |
| 宿主批准与厂商权限 | 宿主批准的是一次外发。Claude 的默认 `dontAsk`、Codex 的默认 `never` 和通用 ACP 的内部拒绝策略分别实测。在样例工程分开记录“读代码并返回两个测试用例”和“写入测试文件”，后者验证文件确实写入。 |
| 可用于派工的父 Agent | 先验证在无开放轮次时能否通过公开接口零模型调用取得或加载**准确绑定的主会话 Agent**。宿主做不到时，保留任务草稿，提示用户打开该 Bot 主聊，待 Host 核实父级可用后再提交。父级被替换、回收或宿主重启分别验收。 |

### 调用与回执

用户在空闲的「PR 评审 Bot」里选 Codex、选项目，输入「检查重试逻辑，输出两个测试用例」。点击「确认派工」后，原聊天用一张卡显示排队、运行和最终答复。用户可以打开全文、要求 DSH 解读选中的片段，或把选中的片段作为一项新任务交给 Claude Code 复核。

| 谁发起 | 如何确认及执行 | 必测场景 |
|---|---|---|
| 用户在 Bot 界面点击「交给…」 | 通过仅所有者可用的 Remote 生成待审记录。Host 生成预览，包含 Bot 与主会话、执行器身份和配置版本、实际项目目录和精确正文。用户确认预览摘要后，按 `holdForReview → review → approveReview` 消费一次授权，启动前复核同一快照。复用现有受管出口的数据检查，所有者端点仅接受待审记录 ID 和摘要。 | 空闲主聊、有父 Agent 且无开放轮次时，手动确认可派工；取消、过期、换目录、撤权、同名替换或重复提交旧摘要时，外部新增调用数为零。验证宿主 `ask`、`never` 下均需用户亲自确认，并验证模型工具无法调用该端点。 |
| DSH 模型在当前轮提出派工 | 受管工具在真实开放轮次调用 `flow.request`，沿用原生外发审批；仅 `allowed-once` 允许按该快照派工。用户拒绝、轮次结束、审批不可用或策略为 `never` 时，工具返回未派工及原因。用户随后主动发起手动派工须重新预览。 | `ask` 同意一次执行一次；拒绝、取消、无开放轮次以及桌面「完全权限」的 `never` 均为零次。模型路径不能代用户确认或自动切换到手动路径。 |

两条入口共用一次性授权、任务记录和执行服务。待审快照由 Host 从当前 Bot 配置和已核实的连接生成，提交后的比较覆盖接收方、目录和完整正文。模型轮次的拒绝不能转成待自动消费的界面授权。现有所有者复核端点专用于群交付；2a 在派工自身的所有者端点复用底层授权、一次消费和出站校验，并纳入 Host 卸载清理。[出口确认与单次消费](../../packages/dsh-bot/src/host/data-flow/outlets.ts) · [群交付的复核实现](../../packages/dsh-bot/src/host/groups/export-review.ts) · [原生审批契约](../dsh-api-notes.md)

实现时扩展插件现有的受管出口枚举，为「外部派工」和「外部主聊发送」分别登记用途，两者沿用现有的 `external` 接收方。授权绑定用途、操作号和连接快照，Host 在消费前核对。测试覆盖将一笔派工的授权用于同一产品的主聊发送，两种用途之间的误用产生零次调用。既有群交付与连接器记录照原类型读取。[现有出口结构](../../packages/dsh-bot/src/shared/managed-flow.ts)

| 2a 子项 | 具体实现及边界 | 验收 |
|---|---|---|
| **验证后端** | 在隔离 Profile 中选对应版本的 Claude/Codex 官方扩展，再分别登记 OpenCode、DevEco Code 的 ACP 执行器。核对注册/移除、运行目录、拒绝、终态、停止，并区分真实产品进程与仿真。 | 目标宿主 × 四个首批产品逐项记录。某一组合失败时只影响对应入口；打开设置产生零模型请求、零产品子进程。 |
| **配置与授权** | Bot 记录保存允许委派的执行器 ID 和默认项。Host 在确认和出队启动前均复核 Bot 代际、主会话、实际目录、provider 绑定、任务正文及数据授权版本。已有聊天与私有记忆默认留在 Bot 内。 | 两个同名 Bot、删除重建、双窗口改配置和等待期间换目录均不误派。有强制文件访问范围要求时，执行器须具备该配置的实测记录。 |
| **工具可见性** | 在 Bot preset 组装时过滤官方插件与 ACP 的原始派工工具，保留用户已有的 `tools.deny`。开放模型派工时只暴露受管工具。[Bot 字段](../../packages/dsh-bot/src/shared/schema.ts) | 检查已有 Bot、新 Bot 及插件后启用的情况。模型工具、嵌套工具和普通 Remote 都无法代替所有者端点确认。 |
| **执行与停止** | 在准确绑定的主会话上调用公开的 `ctx.subagents.startActivation`，传已选 provider、明确的 cwd、独立文本、父 Agent 与取消信号，使用 `delivery: 'caller'`。父 Agent 必须在线，主会话休眠时的处理以前置检查结论为准。复用 rc.2/rc.5 参数兼容层。仅在 DSH-Bot 中开放受管入口，原始全局工具、嵌套调用或群成员不能绕过授权。 | 每个拟开放的执行器分别验证成功、失败诊断、取消、重复调用、同名 provider 被替换、停用与卸载。用户在 DSH 确认的是这次委派；厂商程序内部遇到权限限制时，按它的非交互策略处理，失败如实回传。 |
| **并发、停止与恢复** | 同一实际工程目录内的写入型派工串行，跨 Bot 和目录别名共用队列。排队取消直接结束该项。运行中取消只处置该任务的 activation，等待终态与资源释放再放行下一项；停止失败或失联标为「结果未知」，保留目录占用直到核实旧执行已结束。 | 任务 A 停止期间，B 继续排队。取消、自然完成同时到达时只记录一次真实终态。只有经验证的只读配置可与其他只读任务并行。 |
| **回执** | 先持久化操作号、Bot 代际、主会话及授权摘要，再启动；收到 child ID 后绑定。执行结果按操作号写入，卡片依同一号更新。重启时已保存的回执可再展示；受理或停止无法核实的显示「结果未知」。 | 同一操作重试只派一次。分别模拟启动后未记 child ID、回执丢失、结果已入库但未展示、父 Agent 回收。重复打开卡片可见同一条记录，未知任务不会被自动重派。 |
| **结果回流** | 默认在原聊天按来源显示可展开的纯文本卡片，卡片只供用户读取。勾选片段并点击「解读」后，由 Host 约束的独立无工具轮次接收限长正文，输出也作为卡片展示。若宿主无法保证这条路径，保留只读卡片。原文和摘要不会自动进入后续有工具的模型上下文。用户可另起操作派工或授权写文件。 | 用模拟执行器返回包含写记忆、发消息、调用 shell 指令的文本。结果落卡、展开及解读均产生零次工具调用，后续正常轮次也不自动重放。长输出可读全文。读取卡片、解读、交给另一产品分别验收。 |

卡片保留外部来源及读者限制。现有 `unknownLabel` 管理数据流向，隔离解读轮次则由 Host 独立限制工具执行。验收需断言记忆、消息、shell 的实际调用数，且重新打开原聊天后原文仍仅存在于获准读取的卡片中。[标签定义](../../packages/dsh-bot/src/host/data-flow/labels.ts) · [工具守卫](../../packages/dsh-bot/src/host/data-flow/tool-guard.ts)

### 派工权限与结果核验

官方插件启用后，工具在宿主级出现，而 Bot 要按身份和资料授权。现有受管出口已经会在用户批准后重新核对接收方；2a 沿用其步骤，为外部执行器记录接收方、目录、文本及授权版本。受管派工因此提供三样东西：派工前对接收方、目录、确切文本的授权确认；可追溯的回执；Bot 身份与代际绑定。

Bot 的原生 shell 在默认策略下可用，能直接运行 CLI。设置页要区分受管派工的授权范围与已有 shell 权限。用户可通过 `tools.deny` 限制对应 shell，或选择 `restricted` 关闭原生工具。2a 上线时将 K03/K04 新建模板和派工提示改为受管入口；既有用户编辑的角色说明保留原文，用户可在 Bot 设置中自行启用。

公共接口能查询 provider 对象与能力，不能证明账号、用量或某个产品内部模型可用。切换过程中要复核对象或宿主可核实的配置版本；如果核实不了执行策略，就不能声称它会遵守特定读写限制。插件只负责已授权的来源会话。各产品的账号与执行权限留在各自官方运行链路。[现有外部出口](../../packages/dsh-bot/src/host/data-flow/connector-boundary.ts) · [受众结构](../../packages/dsh-bot/src/shared/data-flow.ts) · [原生工具策略](../../packages/dsh-bot/src/host/data-flow/native-policy.ts) · [两版参数兼容](../../packages/dsh-bot/src/host/common/subagent-activation.ts) · [子代理交付合同](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.1-rc.2/packages/subagent/subagent/README.md)

**验收口径。** 先在临时仓库跑可重复的本机测试。对子程序写文件、查看原始工程、工作区根指令等能力分别核对；用户提交的任务文本和产品在授权目录内自行取得的上下文要分别列明。外部返回的文字标为该产品的结果；若宣称交付某个文件，还要验证文件归属和存在性。真实账号试用由获准的验收环境分别完成；模拟测试通过可以交付候选，不能作为“该账号已连通”的依据。

### 2a 交付名单

| 执行器 | 派工路线 | 备注 |
|---|---|---|
| **Claude Code** | 复用 DSH 官方 Claude Code 子代理，保留 DSH 外发审批与结果回执。 | 先确认默认 `dontAsk` 下能完成样例任务。 |
| **Codex** | 复用 DSH 官方 Codex 子代理。 | 把一次性任务 ID 与以后可能的主聊 thread ID 分开保存。 |
| **OpenCode** | 通用 ACP，官方命令 `opencode acp`。Orca 也已登记 OpenCode 的 ACP 入口。 | 设置只出现一个产品；Orca 的 `opencode`、`opencode2` 两个可执行名按实际安装探测。[产品协议](https://opencode.ai/docs/cli/acp/) · [Orca 注册](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/acp/launch/acp-launch-registry.ts#L119) |
| **DevEco Code** | 通用 ACP，华为独立编码 Agent 的命令为 `deveco acp`，已核对发布程序的协议握手。DevEco CLI（`devecocli`）另提供构建、模拟器等工具。 | 握手实测版本为 0.3.1-stable，下列源码链接指向 v0.2.6 标签，开工前按实测版本重新核对源码。在授权的样例工程先测 ArkTS 文本任务；构建和设备操作另取回执。[华为产品文档](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-deveco-code-install/) · [ACP 启动源码](https://raw.gitcode.com/openharmony-sig/deveco-code/raw/v0.2.6/packages/opencode/src/cli/cmd/acp.ts) · [会话操作](https://raw.gitcode.com/openharmony-sig/deveco-code/raw/v0.2.6/packages/opencode/src/acp/agent.ts) |

**通用派工怎样接。** 两版 DSH 都发布了 `@deepseek-ai/dsh-subagent-acp`。在宿主的插件配置里给 OpenCode 和 DevEco Code 分别登记一个 provider，分别配置唯一名称、受信可执行文件及 `acp` 参数；Bot 只勾选它能用的登记项。该包需要显式配置，并不会自动发现这几款产品。DSH 为一次派工创建独立进程/会话，提供已授权目录与任务，内部权限请求默认拒绝，终态与最终文本回原 Bot。模型受限、请求被拒和部分输出分别显示；只有真实完成才记成功。[DSH rc.2 通用 ACP](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.1-rc.2/packages/subagent/subagent-acp/README.md) · [DSH rc.5 通用 ACP](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/subagent/subagent-acp/README.md)

### 2a 交付顺序

1. 先用一个官方执行器验收「从空闲主聊手动确认 → 独立任务 → 回原聊只读卡片」，并用模拟执行器验证轮内审批、无工具解读、取消与重启。
2. 首批覆盖 **Claude Code、Codex、OpenCode、DevEco Code**。每个产品按宿主版本、已验证的连接、权限策略分别记录成功、拒绝、停止、同目录排队与回执。达到要求的组合可先发布。
3. 至少一款首批 ACP 执行器在某个宿主通过本节完整派工验收后，就在该宿主启动扩展批 **Qwen Code、Kimi Code、腾讯 CodeBuddy、GitHub Copilot CLI** 的逐款验证。rc.2、rc.5 各自触发，无需等待另一宿主、其余首批产品或 2b。每款使用自己的连接、样例和验收记录。握手只作为连接证据。
4. 回归覆盖旧 Bot 默认 DSH、点名不可用、同名替换、双窗口、撤权、停止、重启与未知结果。完整覆盖清单见附录 A。2a 发布与 2b 持续主聊的可行性结论分别验收。

## 7. 第二期 2b：持续主聊（先做 spike）

2b 可以与 2a 并行做可行性验证。用户应能在同一个 Bot 主聊看到当前执行器，在标有「发送给 Claude Code」等明确目标的输入区连续对话。每次发送由所有者确认本次正文，产生一次外部调用。旧 Bot 默认使用 DSH。只有某个宿主和产品组合通过下文的身份、发送、停止与数据边界验收，才开放该组合。

### Spike 要回答的三件事

1. **主聊路由。** 用公开 slot 和服务在已绑定的 Bot 主聊承接一条发送，保留主会话 ID、Bot 代际、preset 和可读历史。外部答复能回到同一界面，每条输入只有一个执行者。无法保证独占发送或确认主会话身份时关闭该组合，保留 DSH 主聊和可用的 2a 派工。
2. **所有者发送与数据边界。** 在 Host 复用 2a 的所有者审阅流程，为主聊单独生成待确认的发送。界面展示 Host 返回的目标和正文，所有者提交时带回操作号与摘要；Host 重核权限和绑定，再消费一次。这个动作授权本次外发，普通投递、模型工具及非所有者调用均不能消费它。按下表在 rc.2 与 rc.5 分别验证。
3. **持续会话与工具。** 现场验证外部线程、轮次、权限回调和取消的实际接口。外部工具如需批准，绑定该产品、线程、轮次、具体操作和参数，通过官方交互通道答复。取消、拒绝、改配置或迟到的批准均需在对端核实。无法承接的必需审批应拒绝或停止。原生 `ApprovalService.request` 仅在开放的 DSH 轮次内适用。[DSH 审批记录](../dsh-api-notes.md)

**候选路线。** Codex 可评估 app-server 的 thread/start、thread/resume 和每轮提交/中断；Claude Code 可评估 Agent SDK 的会话 ID、resume 和权限回调。OpenCode、DevEco Code 优先评估支持 ACP 的主会话客户端及设备上已安装的版本。DSH 的通用 ACP **子代理**每次都会新建进程和会话，适合派工，不能作为第二轮或冷恢复机制。[Codex app-server](https://developers.openai.com/codex/app-server/) · [Claude Agent SDK 会话](https://platform.claude.com/docs/en/agent-sdk/sessions) · [DSH 子代理合同](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.1-rc.2/packages/subagent/subagent-acp/README.md)

社区 `dsh-acp-adapter` 的 `0.2.1-rc.2.4` 和 `0.2.2-rc.5.7` 分别声明对应 DSH 版本，后者列有 OpenCode。它是第三方宿主插件，按 DSH rc 小版本发布，会直接接触会话，因此只作为 spike 的参考样本和对照，不作为运行时依赖。spike 在保留 DSH-Bot 自定义 preset 的隔离主会话里试接，检查输入路由、角色、用户授权、取消与重启；若现成集成无法保持 Bot 身份，记录失败的接口。最终若需要自研适配，按项目核心原则在本节写明原生能力为何不足。[rc.2 社区适配器清单](https://github.com/zaimokuza-yoshiteru/dsh-acp-adapter/blob/v0.2.1-rc.2.4/package.json) · [rc.5 社区适配器清单](https://github.com/zaimokuza-yoshiteru/dsh-acp-adapter/blob/v0.2.2-rc.5.7/package.json) · [主聊集成说明](https://github.com/zaimokuza-yoshiteru/dsh-acp-adapter/blob/v0.2.2-rc.5.7/docs/native-reuse.en.md)

**发送与恢复。** 首次绑定展示产品、项目、对端会话可见的资料和已知工具权限。Host 建立本地对话绑定，到对端取得线程 ID 后记录二者对应关系。每轮发送前持久化操作号，核对 Bot 代际、主会话、此绑定、当前执行器及配置版本、目录和正文。所有者只能确认同一快照。双击、双窗口和网络重试同一操作共用回执；不确定对端是否受理时保留「结果未知」，不重发也不切给 DSH 补答。停止只针对该轮，对端确认后才显示「已停止」。冷恢复另验，能在原账号连接回到原线程才提供「继续原会话」；其余保留历史、允许显式开新聊。用户切换引擎或账号连接时另开线程，旧批准随绑定变化失效。

### 换引擎后 Bot 还剩什么

主会话里的 `source.kind=user` 也用于程序化输入。现有自动化通过 `sessionController.prompt` 把运行快照投递到同一个 Bot 主聊。Host 只接受来自受信所有者控制面的专用确认，要求其消费本次预览；普通 prompt、请求号和正文中的 owner 声明不能产生确认。外部输入框应在发送前清楚显示目标和待发文本，以一次明确点击完成正常发送。切换目标、正文变化或另附资料时刷新预览。实验要验证原生自动化、模型及非所有者无法获得或消费该入口的确认权限。若目标宿主无法区分所需权限，关闭该版本的外部主聊。[现有自动化投递](../../packages/dsh-bot/src/host/automation/delivery.ts) · [来源校验](../../packages/dsh-bot/src/host/memory/trusted-ingress.ts) · [工具出口检查](../../packages/dsh-bot/src/host/data-flow/tool-guard.ts)

| 入站来源或能力 | 今天（DSH 引擎） | 外部引擎主聊时的默认处理 |
|---|---|---|
| 所有者点击「发送给指定执行器」 | 原生输入由 DSH 处理 | 每次只提交已展示并确认的正文及获准选取的资料。普通 `user` 消息和自动化快照留在 DSH。 |
| 队友消息（`dsh-bot-message`、`dsh-bot-message-sent`、`dsh-bot-message-wake`） | 进入上下文，模型可回复 | 不转入外部线程。在主聊显示为卡片，用户可逐条确认转入。 |
| 群消息与回传（`dsh-bot-group`、`dsh-bot-supergroup-result`） | 进入上下文 | 同上，不自动转入。 |
| 委派结果（`dsh-bot-delegate`）与 2a 回执 | 原生委派按现有路径返回 | 2a 结果进入原 Bot 的任务卡。用户选取并确认具体文本后，才能将它用作下一轮外部输入。 |
| 日程与主动跟进（`schedule`） | 唤醒 DSH 模型执行 | 不发给外部引擎。由 spike 决定是暂停，还是仍由 DSH 模型在独立会话里执行。 |
| 引导（`dsh-bot-onboarding`） | 新 Bot 引导流程 | 只在 DSH 引擎下运行。 |
| Bot 工具（记忆、`bot_message`、`bot_delegate`、群工具） | DSH 模型调用，受出口检查 | 默认不提供给外部引擎。若要提供，需经公开接口桥接，并写明出口检查看不到外部引擎自身的工具（它自己的 shell、网络访问）。 |
| 其他 Bot 委派给本 Bot、本 Bot 在群里发言 | 该 Bot 的 DSH preset | 本期设计沿用 DSH 路由，在设置和回执标明实际执行器。外部主聊的选择只作用于该 Bot 主聊。 |

### 数据边界

- 角色说明和自定义工作指令在首次绑定时分别预览确切文本，由所有者选择提交项。所选内容、产品、账号连接或目录变更后，下一次提交前重新确认。外部引擎能从已授权目录自行读取哪些项目文件，由该产品的工具和权限决定，绑定页说明实际验证的范围。
- 私有记忆、队友消息、群回传及自动化内容默认留在 DSH；本期不给外部引擎注册 Bot 的记忆和消息工具。手动选取的文本仍要经过来源可见性、撤权、当前读者和外部出口检查。禁转内容即使在卡片上可见也不能转送。接收方已经取得的历史不能由本地遗忘撤回。切引擎交接只接受用户预览并确认的摘要。[受管出口](../../packages/dsh-bot/src/host/data-flow/outlets.ts) · [主会话身份校验](../../packages/dsh-bot/src/host/main-session.ts)
- 外部回复与 2a 结果只按来源显示。将回复显示在 DSH 不触发 DSH 写记忆、发消息、派工或 shell。需要自动摘要时沿用 §6 的无副作用工具要求。把一段结果提交给外部执行器是新的所有者操作，其工具权限另按该执行器的已验证配置和本轮审批处理。

### 2b 交付顺序

| 验收场景 | 可观察的通过条件 |
|---|---|
| 发送与混合输入 | 在同一主聊同时投递一条自动化 `prompt`、一条队友消息、一条日程通知，再由用户点击发送。模拟对端只收到一次且正文精确等于所选文本。仅有后台输入或只回放会话时，对端收到零条。 |
| 越权、撤权与重试 | 模型工具、非所有者调用、其他 Bot、过期代际、审批后改正文或换目标均产生零次外发。双击同一发送只产生一个外部轮次。模拟断线与重启，核对未确认受理的请求不会重派。 |
| 跨执行器 | A 在同一线程回答两轮；用户授权 B 完成一次独立任务。B 的结果回原任务卡，此时 A 收到零条新增消息。用户选定其中一段发给 A，原 A 线程继续，只收到这段与这次确认的提问。 |
| 副作用、审批与停止 | 在结果中放入要求写记忆和发消息的测试文本，卡片展示期间核对两个工具的调用数均为零。用会请求权限的模拟对端验证拒绝后操作数为零，取消 A 的当前轮不会取消 B。只有确认恢复同一线程并看到原轮次时才标记「可恢复」。 |

先用隔离宿主和模拟执行器验证来源、身份、幂等和计数，再在获准环境按实际产品版本验证两轮主聊、停止、审批与可选的冷恢复。在验收表中分别记录公开接入点、模拟结果和真实产品结果；后台零外发、单次发送或主会话身份任一项失败，该组合继续使用 DSH 主聊。这组验证不阻塞 2a，群派工与工作树继续暂缓。

## 附录 A：第二期交付的执行器兼容目录

2a 交付本附录的固定映射。在 Bot 设置的「全部执行器」中，用户能查到 Orca `a3129cf` 的 **47 个启动 ID** 对应哪个产品、别名或模式，也能查到按鸿蒙需求单列的 **DevEco Code**。首批四款为 Claude Code、Codex、OpenCode、DevEco Code。使用中的 Bot 默认只显示该宿主已配置、且通过当前用途验收的选项。

目录分别记录三件事。第一，条目属于产品、别名、运行模式、仅人工使用还是已停运。第二，本机连接是否已配置，目标程序和版本是否可核实。第三，在这个宿主及连接版本上，**单次派工、持续主聊、冷恢复**各自为「待验证」「已通过」或「未通过」，附验证依据。打开目录只读元数据。缺少连接或验证失败时展示具体原因。一次握手可以确认协议入口，派工、主聊和恢复的可选状态分别由 §6、§7 的验收决定。

### 2a 扩展批的四款产品

在一个目标宿主上，只要 OpenCode 或 DevEco Code 已通过该宿主的 §6 完整派工验收（包括用户确认与拒绝、停止、结果回原聊天），即开始在同一宿主验证下表四款。每款单独记录结果，通过一款就开放一款。其余宿主按相同条件独立启动。2b 的主聊验证另行进行。

| 候选 | 官方入口 | 纳入理由及需要单独验证的差异 |
|---|---|---|
| **Qwen Code** | `qwen --acp` | 有公开协议入口，适合验证「新增一款只需登记配置」的路径。以目标版本核对工作目录、权限拒绝和任务回执。[Qwen 文档](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/settings/) |
| **Kimi Code** | `kimi acp` | Orca 为新版 CLI 记录了早期握手时序问题。锁版本验证冷启动和首条输入；现有 DSH 社区主聊适配器的 rc.5 对应版本移除了 Kimi 配置，单次派工与长期主聊要分别取证。[Kimi 文档](https://www.kimi.com/code/docs/kimi-code-cli/reference/kimi-acp) · [Orca 兼容记录](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/kimi/kimi-acp-launch-spec.ts#L26) · [适配器说明](https://github.com/zaimokuza-yoshiteru/dsh-acp-adapter/blob/v0.2.2-rc.5.7/docs/agent-compatibility.en.md) |
| **腾讯 CodeBuddy Code** | `codebuddy --acp` | Orca 记录的版本需要新建会话才能查询模型，且无法删除这次查询产生的会话。设置页保留「模型尚未知」，在用户实际开启的会话里读取。[腾讯文档](https://www.codebuddy.ai/docs/zh/cli/acp) · [Orca 模型探测策略](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/codebuddy/codebuddy-acp-launch-spec.ts#L54) |
| **GitHub Copilot CLI** | `copilot --acp --stdio` | GitHub 标为公开预览。记录通过验收的 CLI 版本，升级后复测授权、停止与会话恢复。[GitHub 文档](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server) |

再往后可按团队实际使用顺序，从 Orca 的 **Cursor、Cline、Auggie、Factory Droid、Qoder CN** 里选。它们已有具体启动配置。例如 Auggie 用 `auggie --acp`，Droid 用 `droid exec --output-format acp`，Qoder 国内版用 `qoderclicn --acp`。Cursor 的终端恢复与 ACP 聊天可能使用不同的历史记录，需验证应用重启后是否真的回到原线程。同一注册表还覆盖 **Grok、Oh My Pi、Antigravity、Hermes、Kiro、Goose、Kilo、MiMo Code、Gemini CLI、Devin**，先保留为有来源的候选。华为云 CodeArts 还可评估官方 `codearts run --format json` 的单次派工，入口与 DevEco Code 分开。[Augment 文档](https://docs.augmentcode.com/cli/acp/agent) · [Cursor 会话边界](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/cursor/cursor-acp-launch-spec.ts#L11) · [Orca 启动注册表](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/acp/launch/acp-launch-registry.ts#L179) · [CodeArts 命令](https://support.huaweicloud.com/usermanual-cli/codeartsagent_cli_0034.html)

### Orca 启动目录的映射

固定版本 Orca 的通用终端启动目录有 **47 个 ID**；其中 Bot 的结构化聊天目录有 **25 个 ID**。逐项比对注册表，**22 个使用 ACP，另外三个分别是 Claude Code（Agent SDK）、Codex（app-server）、Pi（RPC）**。OpenCode 的两个可执行名占两个 ID，DSH 本身也是其中一项。DevEco Code 是本方案按鸿蒙需求另加的产品。Aider、Amp、TRAE 等出现在广义终端目录，进入 Bot 目录还要验证能否接收结构化任务、交付结果和停止。以上为 Orca 的源码覆盖范围，DSH-Bot 的开放状态按自己的验收结果记录。[Orca 通用目录](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/agent-launch/catalog/tui-agent-selection.ts) · [Bot 名单](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-record-schemas.ts#L27) · [ACP 名单](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/acp/launch/acp-launch-registry.ts#L179) · [Orca 支持说明](https://orca.dev/docs/agents/supported) · [Orca 终端启动配置](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/agent-launch/catalog/tui-agent-config.ts)

下表前六行覆盖 Orca 已登记的 25 个 Bot ID，余下各行覆盖终端目录比 Bot 目录多出的 22 个 ID。2a 验收时，逐项核对第一列与固定提交的 ID 集合完全一致，每项均能按原 ID 搜到，在产品选择器中正确合并别名与模式。升级参考版本时，由维护者评审新增、移除和改名项。

| Orca 启动 ID | 可能的接入路线 | 关键区别与依据 |
|---|---|---|
| `claude`、`codex` | 单次派工复用 DSH 官方子代理（2a）。主聊分别评估 Claude Agent SDK、Codex app-server（2b）。 | 分开验收派工结果、持续主聊、人工审批、取消和重启恢复。 |
| `opencode`、`opencode2` | 首批，一个 OpenCode 产品。设置接受两个程序名，按已配置连接及实测版本绑定 ACP。 | 两个 ID 均可搜到，选择器只出现一个产品。两者共用账户及历史，已有线程保留原连接记录。[Orca 别名定义](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/acp/launch/acp-launch-registry.ts#L133) |
| `qwen-code`、`kimi`、`codebuddy`、`copilot` | 2a 扩展批，按上表条件安排验证。 | 四款分别验证版本、权限、结果和停止。续聊、恢复另取 §7 的证据。 |
| `antigravity`、`aug`、`cline`、`cursor`、`devin`、`droid`、`gemini`、`goose`、`grok`、`hermes`、`kilo`、`kiro`、`mimo-code`、`omp`、`qoder-cn` | 通用 ACP 的后续候选。 | Orca 已为每款注册启动实现。适配时单独验证目录、登录和权限交互，尤其是 Cursor 的历史归属、Qoder 国内版的程序名。[Orca ACP 实现清单](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/acp/launch/acp-launch-registry.ts#L179) |
| `pi` | 已登记，专用 RPC 接入待评估。 | 有实际使用需求时先查可复用的桥接方案，再评估适配成本。[Pi RPC](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md) |
| `dsh` | 映射到本项目现有的 DSH 原生执行器。 | 旧 Bot 继续使用现有主聊，无需为它再启动一层 DSH。 |
| `minimax-code`、`reasonix`、`trae` | 有上游 ACP 入口：`mcode acp`、`reasonix acp`、`traecli acp serve`。 | TRAE 绑定 Orca 所指产品及地区发行版。[MiniMax Code](https://github.com/MiniMax-AI/minimax-code) · [Reasonix](https://github.com/esengine/DeepSeek-Reasonix/blob/studio/docs/ACP.md) · [TRAE](https://docs.trae.cn/cli_agent-client-protocol) |
| `qoder`、`prime-agent`、`jcode` | 有上游 ACP 入口。 | Qoder 国际版文档用 `qoder --acp`，与国内版分别验。Prime 有 ACP 模式端到端测试，jcode 对应 Orca 指定的 1jehuang 实现。[Qoder](https://docs.qoder.com/cli/acp) · [Prime Agent](https://github.com/PrimeIntellect-ai/prime-agent/blob/main/crates/pa-cli/tests/acp_mode_e2e.rs) · [jcode](https://github.com/1jehuang/jcode/blob/master/src/cli/acp.rs) |
| `mistral-vibe`、`autohand`、`muse` | Vibe（`vibe-acp`）和 Autohand 有 ACP；Muse 将该入口列在实验版本文档。 | 需记录版本和启用条件。[Mistral Vibe](https://docs.mistral.ai/vibe/code/cli) · [Autohand](https://docs.autohand.ai/integrations/acp-mode) · [Muse](https://meta-models.github.io/muse-code-sdk/next/guides/editors-acp/) |
| `openclaw` | 通过 ACP 桥连接用户已配置的 OpenClaw Gateway。 | 除客户端外还要确认网关身份、任务实际执行位置及会话归属。[OpenClaw ACP 桥](https://docs.openclaw.ai/cli/acp) |
| `aider`、`amp`、`ante` | 已登记，优先评估非交互命令的单次派工与停止。 | Aider 支持 `--message`，Amp 有 execute 模式和流式 JSON，Ante 有 headless prompt。[Aider](https://aider.chat/docs/scripting.html) · [Amp](https://ampcode.com/docs/cli/execute-mode) · [Ante](https://docs.antigma.ai/usage/headless/) |
| `command-code`、`continue`、`openclaude`、`zcode` | 已登记，评估单次命令返回结果的归属、错误与停止。 | Command Code 与 Continue 有官方 headless 文档，OpenClaude 有 `--print --output-format stream-json`，Orca 记录了 ZCode 的 `-p`。[Command Code](https://commandcode.ai/docs/headless) · [Continue](https://docs.continue.dev/cli/headless-mode) · [OpenClaude](https://github.com/Gitlawb/openclaude/blob/main/src/main.tsx) · [ZCode 启动依据](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/agent-launch/catalog/tui-agent-config.ts#L331) |
| `crush`、`rovo` | 已登记，单次命令和服务端接口分别待验。 | Crush 提供本地 HTTP API，可提交提示并订阅事件。Rovo Dev 提供 `acli rovodev serve` 和 `run --restore`，可指定已有会话。接入 DSH 后的多轮、停止与恢复仍须实测。[Crush Server API](https://crush.charm.land/server/api/) · [Rovo Dev CLI](https://support.atlassian.com/rovo/docs/rovo-dev-cli-commands/) |
| `codebuff` | 历史条目，标记「已停运」。 | 详情标明厂商指向 Freebuff，执行入口关闭。[厂商发布包](https://registry.npmjs.org/codebuff/1.0.689) |
| `freebuff` | 标记「仅人工使用」，显示官方交互指南。 | 派工与外部主聊入口关闭。[Freebuff 使用说明](https://freebuff.com/perspectives/blog/implementation-guide/how-to-try-ai-assisted-development-for-free-with-zero-setup) |
| `claude-agent-teams` | Claude Code 的一种运行模式，不单列执行器。 | Bot 选择器只列一个 Claude Code。多 Agent 团队执行随群协作需求另行评估。[Claude Agent Teams](https://code.claude.com/docs/en/agent-teams) |

## 附录 B：调研与验证记录

- **本轮扩充名单。** 直接解析 Orca 固定提交中的启动目录、Bot 名单和 ACP 注册表；交叉核对为 47 个通用启动 ID、25 个 Bot ID、22 个 ACP ID。另在 macOS 沙箱内校验 Qwen Code `0.29.8` 官方 npm 包 SHA-512，临时运行 `qwen --acp`，仅发 `initialize`。禁网、无账号时返回协议 1、匹配的产品版本并声明支持 `loadSession`，关闭标准输入后退出码为 0。这个结果证明程序能连接；真实任务、取消、多轮及冷恢复仍须逐项验证。[Qwen 官方仓库](https://github.com/QwenLM/qwen-code)
- **两款真实程序已通过 ACP 握手。** 在 macOS ARM64 上核对 npm SHA-512 后临时解包官方 OpenCode 2.5.0 与 DevEco Code 0.3.1-stable，分别启动 ACP 入口，在隔离用户目录、禁外网且允许本地回环的环境中仅发送 `initialize`。两者都返回协议版本 1 及匹配的产品身份。没有创建会话、提交任务、登录或调用模型；目录已清理。握手是独立客户端对产品的验证，DSH 到产品的完整执行、真实取消与跨重启续聊留待第二期。
- **DSH 通用 ACP 发行物已核查。** rc.2 和 rc.5 的 npm 包完整性均通过，均需显式登记 provider。官方契约确认每次子代理调用新建会话；不会替持续主聊保存可恢复的外部线程。
- 对照两份本地 checkout、两个 DSH 官方 tag，逐一检查 npm 上四个对应发布包的完整性摘要、包版本、Profile 注册行和运行模块。四组通过，未安装插件。
- 直接使用当前模板和创建 schema 做内存断言。两张卡各自的模板类型、连接器缺省、模型缺省、未知 `runner` 字段拒绝均符合上述结论，合计八项通过。
- 用 rc.2 真实 Cordis、DSH 子代理管理服务和测试 Agent 注入一个内存的一次性 provider。验证受理、返回文本、取消、清理、caller 不自动通知父收件箱；传预分配 child ID、独立 preset 或 DSH 模型覆盖均被拒绝。探针运行了真实管理层，没有调用 Claude Code、Codex 或模型账号。
- 当前提交的隔离副本运行 `scripts/pnpm check` 通过，282 个测试文件、2563 项通过、3 项预期失败；lint 报告 377 条 warning。工作区运行 `scripts/pnpm check:docs` 通过，并单独核对本方案的本地源码路径及 Orca 固定版本引用。
- **第二期复审依据（2026-12-10）。** DSH 项目规则指定的参考 checkout 在本机缺失。provider 发现接口按本仓安装的 rc.2 公共类型与两个官方 tag 核对，来源见 §5。现有公开调用、自动化入站、开放轮次审批及所有者复核的四组定向测试共 42 项通过。这些测试覆盖现有契约。外部执行器的手动派工、专用主聊发送和无工具解读仍需在实现时验证。
- 本轮交付调研与设计。工作台 UI 在第一期验收。编码 Agent 的派工在 2a 逐项验收；主聊、认证与恢复在 2b spike 结论通过后验收。
