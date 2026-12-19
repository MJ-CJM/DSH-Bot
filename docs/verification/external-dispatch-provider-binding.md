# 2a 执行器绑定审批记录

本批申请审批 **Codex 的所有者手动单任务派工**。Claude Code 的绑定通过隔离竞态检查，真实账号执行因 OAuth 过期返回失败。按所有者决定，本次将 Claude Code 记为阻塞。日常 DSH 保留一期。

## 运行结果

| 验收项 | 0.2.1-rc.2 | 0.2.2-rc.5 |
| --- | --- | --- |
| 与全局同名注册共存；预览后替换；进入原生启动后、转发前替换 | PASS | PASS |
| 确认前重启连接器、进入转发时重启连接器 | PASS | PASS |
| 同一预览并发确认两次，获准对象执行一次；无授权上下文调用相同请求被拒 | PASS | PASS |
| Codex 真实执行，并在原 Bot 卡片展开文件中的随机值 | PASS | PASS |
| 后一轮 DSH 主聊未包含外部回执 | PASS，模拟主聊模型检查 | PASS，模拟主聊模型检查 |
| Claude Code 真实账号执行成功 | FAIL，OAuth 过期 | FAIL，OAuth 过期 |

竞态检查在两个真实 DSH Host 对接实际官方扩展，测试仅在最后的产品启动方法记录调用并返回固定回执。正常确认调用一次，失效授权不调用产品，全局同名替代者累计收到零次启动。真实验收另启两个隔离 Profile，保留真实官方 SDK、CLI、原生子进程和账号服务。测试仅给 DSH 主聊配模拟模型。每个临时工程有独立随机值，任务文本只要求读取 `receipt.txt`，从卡片展开的正文核对该值。测试使用只读任务，没有验收代码写入能力。

## 实现和配置

- 身份绑定在 [official.ts](../../packages/dsh-bot/src/host/external-dispatch/official.ts) 与 [providers.ts](../../packages/dsh-bot/src/host/external-dispatch/providers.ts)。使用 Profile 的官方安装记录，核对版本、锁文件包完整性、实际入口和入口哈希。Claude Code 使用 `dontAsk`，Codex 使用 `never`。模型与产品登录来源可在确认前核对；连接器的代际随挂载变化。
- [bound-activation.ts](../../packages/dsh-bot/src/host/external-dispatch/bound-activation.ts) 与 [service.ts](../../packages/dsh-bot/src/host/external-dispatch/service.ts) 为每次受理注册一次转发入口，待原生启动退出再释放。按名称路由的那一段看到操作号及临时目录。获准执行器收到用户核对的实际 cwd、正文和原生取消信号。
- [registry-config.ts](../../packages/dsh-bot/src/host/registry-config.ts) 新增可选 `externalDispatch.codexModel` 与 `claudeCodeModel`。缺省沿用产品模型。本机 Codex 用户配置的模型被 ChatGPT 账号拒绝，隔离验收用 `model/list` 返回的默认 `gpt-6-astra`。只修改验收 Profile。Claude 原生诊断明确给出 HTTP 401 和 OAuth 已过期；该产品需要重新认证才能验证成功回传。
- 界面与双语文案涉及 [ExternalDispatch.tsx](../../packages/dsh-bot/src/client/components/ExternalDispatch.tsx)、[共享契约](../../packages/dsh-bot/src/shared/external-dispatch.ts)、[中文](../../packages/dsh-bot/locale/zh.json)及[英文](../../packages/dsh-bot/locale/en.json)。测试与运行器涉及 [专项单测](../../packages/dsh-bot/tests/external-dispatch.spec.ts)、[Host 夹具](../../packages/dsh-bot/tests/external-dispatch-binding-profile.mjs)、[隔离宿主脚本](../../scripts/external-dispatch-binding.mjs)、[界面脚本](../../scripts/external-dispatch-live-ui.mjs)及[Web 测试启动器](../../scripts/deepening/b4-web-host.mjs)。公开接口记录见 [DSH API 笔记](../dsh-api-notes.md)。
- 安装官方包时选与宿主相同的版本。当前支持上述两个确切版本，缺包或来源未核实时保持禁用。套餐、登录、沙箱和模型可用性分别属于外部产品。单次授权只涉及预览内容，主聊、Bot 记忆和其他会话不自动附带。

## 复验命令

本次 `DSH_HOME="$PWD/.dsh-dev" scripts/pnpm check` 退出码为 0。285 个测试文件通过，2604 个用例通过，另有 3 个预期失败。静态检查报告 424 个 warning 和 175 个 info。

从仓库根目录设置 `DSH_HOME="$PWD/.dsh-dev"`。rc.2 另设 `DSH_BOT_DSH_BIN` 指向隔离的 rc.2 CLI。rc.5 通过相同的 `scripts/dsh` 包装器运行。

1. 使用 `node scripts/external-dispatch-binding.mjs <宿主版本> races`。输出的 `receipt.json` 列出通过的交错；两种执行器分别核验。
2. 使用 `DISPATCH_CODEX_MODEL=gpt-6-astra node scripts/external-dispatch-binding.mjs <宿主版本> live`。隔离目录保存该次回执。真实模式沿用产品原生账号，Host、存储、会话和工程均使用独立目录。
3. 在该 Profile 的所有者界面预览、确认任务并展开结果。界面驱动 `node scripts/external-dispatch-live-ui.mjs <隔离目录> --codex-only --computer-use` 会等待在可见窗口确认；亦可对其生成的当前视口截图选择实际确认按钮坐标。rc.2 另有浏览器端到端回归。关闭验收宿主后日常应用继续使用原插件。

## 本地审批证据

最终构建用可见浏览器打开两个独立 DSH 客户端，核对预览中的目标、模型和项目目录后按屏幕上的确认按钮提交，展开并核对真实 Codex 回执。两次运行均只有一条完成记录，完成后关闭隔离宿主。仓库内 `.dsh-dev/dispatch-2a/` 下可查以下目录。

| 宿主 | 竞态检查目录 | Codex 界面和回传目录 |
| --- | --- | --- |
| rc.2 | `accept-races-0.2.1-rc.2-uBSXnH` | `accept-live-0.2.1-rc.2-IDpi23` |
| rc.5 | `accept-races-0.2.2-rc.5-WyGyjz` | `accept-live-0.2.2-rc.5-myte0d` |

每个真实执行目录包含 `codex-screen.png`、`codex-result.png`、`project/receipt.txt` 及 `receipt.json`。两份回执均为 `matched=["codex"]`、`nextTurnContainsResult=false`。Claude 的失败回执取自此前独立测试；所有者将其列为阻塞后，最终构建只重验 Codex。

## 主聊派工和真实代码写入

在已允许 Codex 的 Bot 主聊发送「让 Codex 修复分页计算并运行测试」。明确以「请让 Codex」「交给 Codex」「委托 Codex」或「Ask Codex to」开头且只有一个文本块的输入也支持。草稿附在原消息下，默认只读。用户可编辑正文、选择已存在的工程并勾选「允许修改所选工程」，核对预览后确认。任务页保留相同的权限选择。每个新任务重新选择权限。卡片的「已回传」表示执行器已返回答复，测试结果以回执正文为准。

| 真实验收 | rc.2 | rc.5 |
| --- | --- | --- |
| 从原生主聊发送指令，原消息下出现草稿，确认前未派工 | PASS | PASS |
| 只读模式实际请求创建文件，文件未创建 | PASS | PASS |
| 同一工程开启写入，Codex 修改分页源码，原测试逐字节一致 | PASS | PASS |
| 独立运行 Python 的四项测试，修改前 3 过 1 败，修改后全部通过 | PASS | PASS |
| 原消息卡返回 4 过 0 败和任务文本未包含的工程随机值；随后普通主聊请求未带结果 | PASS | PASS |
| 同名替换、热重载与重复确认竞态回归 | PASS | PASS |

复验使用 `scripts/external-dispatch-binding.mjs <版本> live` 启动独立宿主，随后执行 `node scripts/external-dispatch-edit-ui.mjs <本次验收目录> <含分页源码和测试的样例目录>`。在全新临时目录内运行，只使用 Codex 原生账号；DSH 普通对话使用测试模型。本机两份证据位于 `.dsh-dev/dispatch-2a/accept-live-0.2.1-rc.2-p10TuB/` 和 `.dsh-dev/dispatch-2a/accept-live-0.2.2-rc.5-EkjId6/`，均包含 `read-card.png`、`write-card.png`、修复后的源码、前后测试日志和 `receipt.json`。测试驱动调试时另保留了一次未确认的草稿。

本批改动包括共享的派工数据与会话识别、Host 的 Bot 上下文与执行器绑定、Client 的聊天卡片及任务页、双语文案、绑定和生命周期测试及真实界面验收脚本。Claude Code 的账号验证仍阻塞。

本次涉及的文件（相对仓库根）：

- 共享契约与指令识别：`packages/dsh-bot/src/shared/external-dispatch.ts`、`packages/dsh-bot/src/shared/codex-chat-task.ts`。
- Host：`packages/dsh-bot/src/host/bot-context.ts`，以及 `packages/dsh-bot/src/host/external-dispatch/` 下的 `chat.ts`、`service.ts`、`official.ts`、`bound-activation.ts`。
- 客户端：`packages/dsh-bot/src/client/index.tsx`、`packages/dsh-bot/src/client/dispatch-chat.tsx`、`packages/dsh-bot/src/client/components/ExternalDispatch.tsx`，以及 `packages/dsh-bot/locale/` 下的 `zh.json`、`en.json`。
- 测试与证据：`packages/dsh-bot/tests/bundle.spec.ts`、`packages/dsh-bot/tests/external-dispatch.spec.ts`、`scripts/external-dispatch-live-ui.mjs`、`scripts/external-dispatch-edit-ui.mjs`、`docs/dsh-api-notes.md` 和本文。

全量 `DSH_HOME="$PWD/.dsh-dev" scripts/pnpm check` 退出码 0。285 个测试文件通过，2606 项通过，另有 3 项预期失败。lint 报告 427 个 warning、176 个 info。文档链接检查通过 1598 条，`git diff --check` 通过。已核验的 0.7.8 本地包 SHA-256 为 `c51ae5c39dacb68330a913acb57eafdfd5e683f237146b8ad4c83476e0dc0279`，包含 1044 个文件。

### 日常桌面验收（2026-12-11）

使用桌面自带的 `scripts/dsh plugin --profile desktop add` 安装上面已核验的 0.7.8 包。安装前确认 54 个会话空闲并校验冷备份，安装后逐一核对 1044 个插件文件。使用 Computer Use 从「研究员」原生主聊发送分页任务，在原消息下的派工卡选择临时工程、勾选写入并确认。

- **PASS · 部署与启动。** 日常客户端重新启动并呈现主聊派工卡。
- **PASS · 代码落盘。** Codex 把 `pagination.py` 的向下取整改为向上取整，原测试文件的 SHA-256 一致。
- **PASS · 四项测试。** 独立执行 `/usr/bin/python3 -B -m unittest -v`，修改前 3 过 1 败，修改后 4 过 0 败。
- **PASS · 原消息回传。** 日常界面显示「Codex · 已回传」，正文含相同测试计数及工程随机值。持久回执的消息 ID 与该次用户消息一致。

本地证据目录为 `.dsh-dev/desktop-codex-chat-2bNkL1Hd/`，包含安装回执、预览与结果截图、修改差异和两次测试日志。Claude Code 与 2b 延后。
