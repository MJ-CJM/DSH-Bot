# Bot 统一主聊验收

2026-12-11，在同一个 Bot 主聊里使用 DSH 和 Codex。[批准的设计](../design/bot-main-chat-engines.md)

## 两版宿主的前置验收

| 检查 | DSH 0.2.1-rc.2 | DSH 0.2.2-rc.5 |
| --- | --- | --- |
| DSH 回复、Codex 问答、下一次 DSH 回复按序进入同一滚动区域，刷新后位置和数量正确 | PASS | PASS |
| 空主聊直接向 Codex 发送首条，研究员时间线展示新节点 | PASS | PASS |
| 同一操作并发提交与收到回执后重试 | 1 个真实 Codex turn，1 条账本记录，0 次 DSH 模型调用 | 同左 |
| 错误 Bot、主聊或变更正文的重复操作；后台输入与重放 | 拒绝误派，原线程仍可用；后台外发 0 次 | 同左 |
| 切回 DSH 后原生模型输入及命令日志 | 均不含外部正文 | 同左 |
| 首次连接核对账号、模型、项目和 Bot 版本；变更目录或升级权限 | 旧核对失效；新绑定使用新线程 | 同左 |
| 冷重启、旧记录与权限 | 主聊 ID 和历史保留，写权限失效，未重放 | 同左 |
| 真实 Codex 的目录写入边界 | 只读写入及项目外写入被拒；授权项目仅改 pagination.py，测试从 3 过 1 败到 4 过 0 败 | 同左 |

时间线通过原生 `commands.register` 写入一条仅带引用的事件。可见的用户原文和 Bot 回复通过当前 Bot 有权读取的账本渲染。项目写入使用真实 Codex app-server 的 workspace-write 模式。以上隔离检查分别验证 Host、真实 provider 与浏览器界面。双版浏览器同时进行的完整会话曾收到上游 HTTP 429，因此该次浏览器长流程未计通过。

复查使用 `scripts/external-main-chat-timeline-ui.mjs`、`scripts/external-main-chat-history-ui.mjs`、`scripts/external-main-chat-project-ui.mjs` 及 `packages/dsh-bot/tests/codex-main-chat-profile.mjs`。本次生成的本地回执均在 `.dsh-dev/`，不会随插件发布。

| 场景 | rc.2 本地回执目录 | rc.5 本地回执目录 |
| --- | --- | --- |
| 原生时间线与刷新 | dispatch-2a/accept-unified-0.2.1-rc.2-23tudF | dispatch-2a/accept-unified-0.2.2-rc.5-TeQSU8 |
| 幂等、后台事件与归属 | dispatch-2a/accept-unified-0.2.1-rc.2-0n7Kxo | dispatch-2a/accept-unified-0.2.2-rc.5-v4RgfP |
| 首条消息 | dispatch-2a/accept-unified-blank-0.2.1-rc.2-SoI7M8 | dispatch-2a/accept-unified-blank-0.2.2-rc.5-Mkc1wJ |
| 授权及替换 | dispatch-2a/accept-unified-settings-0.2.1-rc.2-okJxUD | dispatch-2a/accept-unified-settings-0.2.2-rc.5-niCFsi |
| 冷重启 | dispatch-2a/accept-unified-restart-0.2.1-rc.2-BXG7Zh | dispatch-2a/accept-unified-restart-0.2.2-rc.5-vnu5a1 |
| 只读拒写、受限写入与独立测试 | unified-write/actual-0.2.1-rc.2-QFrQS6 | unified-write/actual-0.2.2-rc.5-XEu3eD |

## 日常客户端

macOS 日常 DSH 0.2.2-rc.5，desktop profile。通过桌面界面进入既有「研究员」主聊，核对 Codex 账号、默认模型与临时项目路径，勾选「允许修改所选项目」后直接使用该主聊的输入框。

首次完整验收中，研究员在连续两轮给出了相同的随机代号，第二条问题没有携带代号。通过输入框停止第三轮，原位置显示「回复已停止」。第四轮以普通消息要求修复分页，研究员的回复显示实际 4 过 0 败、变更文件和从磁盘读取的随机回执。修复前独立复现 3 过 1 败，修复后独立运行同一命令通过全部四项。原测试与回执 SHA-256 一致，只有 `pagination.py` 改变。四条回执位于同一个研究员主聊和同一个 Codex 绑定，各有独立且唯一的执行 ID，没有生成单次派工。已有 54 个原生会话的历史前缀逐条一致，该组操作没有触发 DSH 原生模型步骤。

验收使用的命令为 `/usr/bin/python3 -B -m unittest -v`。第一次日常验收的完整截图、校验和、安装清单、逐轮及原生会话审计保存在 `.dsh-dev/unified-main-live-d76d96vv/release/`。插件安装前保留了一份经比对的本地 profile 备份。

## 显示与历史回归

rc.2、rc.5 都以已有主聊历史检查 390、680、1360px 三个窗口宽度与亮暗主题。已完成的回复、行内代码、加粗和列表均可阅读，无整页横向溢出；加载更早的消息并上下滚动后，原 Codex 回复仍只有一份。rc.5 窄窗恢复 Codex 偏好后只有一个输入框。这组检查复用已有回复，不产生推理请求，未测生成中的窄屏布局。固定构建的回执位于 `.dsh-dev/unified-visual/accept-9m7rJK/`、`.dsh-dev/unified-visual/accept-dnOqSe/` 和 `.dsh-dev/unified-visual/accept-XPmZ7h/`。

## 本次涉及的实现

| 范围 | 文件 |
| --- | --- |
| 原输入框、切换引擎、草稿防误投、额外操作 | `src/client/codex-main-chat.tsx`、`src/client/main-chat-draft.ts`、`src/client/main-chat-state.ts`、`src/client/components/MainChatEngine.tsx`、`src/client/components/MainChatActions.tsx`、`src/client/styles/main-chat.module.css` |
| 原时间线、原生回执与权限 | `src/client/main-chat-timeline.tsx`、`src/client/styles/main-chat-timeline.module.css`、`src/host/external-dispatch/{timeline,service,codex-thread}.ts`、`src/shared/{main-chat-command,external-dispatch}.ts`、`src/host/memory/projection.ts` |
| 入口与文案 | Client/Host 的 `index`、`BotRightPanel.tsx`、`BotMaterialsWorkspace.tsx`、`BotsTab.tsx`、`bot-panel.module.css`、两套 locale |
| 验证和公开接口说明 | 主聊草稿、派工、真实线程、bundle 注册测试及其宿主测试桩，时间线/历史/项目验收脚本，`docs/dsh-api-notes.md` |

上述 `src` 位于 `packages/dsh-bot`。日常包安装通过所用桌面版的 DSH CLI 执行 `scripts/dsh plugin --profile desktop add`，逐文件核对安装结果。

## 最终安装包复验

最终插件为 `dsh-botgroup@0.7.8`，SHA-256 为 `585b10a70da2ea7a2ddba0c198b8c7700b53fdebc75580f790703c963f8b1d09`。desktop profile 安装的 1053 个文件与打包清单逐一匹配。本次复验包含撤销 Codex 白名单后对旧草稿的归属检查。重启后，原研究员主聊仍展示前一轮分页回复，设置里的项目写入复选框已恢复为未勾选。

在最终安装包上，为一个新临时项目重新授权写入，通过 Computer Use 重新走完以下四轮。第三轮点击停止后，仍能在同一绑定中正常执行第四轮。

| 检查 | 结果 | 观察 |
| --- | --- | --- |
| 第一轮和不含答案的追问 | PASS | 研究员两轮都回复 `DSH-7MV29R`。 |
| 停止 | PASS | 原回复显示「回复已停止」，对应 Codex 轮次状态为 stopped。 |
| 临时项目真实改动 | PASS | 仅 `pagination.py` 的整除改为向上取整。测试文件和回执逐字节一致。原先失败的例子是 21 项、每页 10 项，应返回 3 页。 |
| 研究员直接回复与独立复跑 | PASS | 原回复报告 4 项通过、0 项失败和校验值 `DSH-08c46541319ea2e37e97`，与项目和独立复跑一致。 |
| 路由与历史 | PASS | 一条主聊、一个活跃 Codex 绑定、4 个唯一操作和 4 个真实轮次。单次派工为 0，新增原生模型步骤为 0。 |
| 项目检查 | PASS | `scripts/pnpm check` 成功。288 个测试文件，2627 项通过，3 项预期失败。Lint 无错误，报告 430 条警告。`scripts/pnpm check:docs` 和 `git diff --check` 通过。 |

最终证据目录为 `.dsh-dev/unified-codex-final-e2gf9w6y/release/`。包含 `installed.json`、`daily-acceptance.json`、`daily-tests.log`、`session-audit.json`、`followup.jpg`、`stopped.jpg`、`pagination.jpg` 和全量检查日志。临时项目在同级 `project/`。Claude Code 未纳入本轮。
