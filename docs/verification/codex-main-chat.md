# 二期 2b · Codex 持续主聊

在已允许 Codex 的 Bot 主聊顶部选择「Codex 主聊」，选择项目并开启线程。输入区显示登录账号、模型、工作目录和 Codex 报告的指令来源。每轮可单独附带角色、工作指令，或从本主聊已完成的派工卡选择原文。用户在预览中看到实际发送的全部正文，然后点击「发送给 Codex」。切回 DSH 或重启后保留本地回执，再进入时显式开新线程。其他产品的持续主聊分别验收。

## 接入与边界

DSH 官方子代理每次使用一个临时线程并在任务结束时退出。2b 直接使用经 2a 核实的官方包所依赖的 Codex 0.153.4，复用 DSH 的 subprocess、SDK JSON-RPC transport、owner Remote、主聊身份与数据出口复核。同一绑定复用一个 app-server 临时线程。每轮拥有独立操作号、回执和对端 turn ID。Bot 配置或代际变化、账号变化、退出或流程中断使旧确认失效。结果状态未知时不重派。关闭客户端后保留本地历史，不提供恢复临时线程的操作。

外部编辑器通过公开的 conversation.composer 取代所选窗口的当前主聊输入框，原生审批仍使用 DSH 的交互入口。普通后台消息继续由宿主处理。外部回复以文本呈现，显示回执不调用主聊模型或 Bot 工具。确认出口重新验证选定的原文、所属主聊、记忆代际和来源回执。遗忘清理同时移除回执中的发送正文与结果。

本次开放 Codex 只读主聊。app-server 必须确认 readOnly 和无工具网络访问。原生账号连接的 MCP 服务在该线程禁用，并通过实际工具清单检查；工具提升权限时明确拒绝。停止发送给当前 threadId/turnId，并等待对端返回 interrupted。项目内适用的 Codex 指令、账号原有的基础指令和 Codex 自身可以读取的本地文件仍属产品的实际执行环境。账号使用原生 ChatGPT 登录。

## 复现

隔离验收驱动为 `DSH_HOME="$PWD/.dsh-dev" DISPATCH_CODEX_MODEL=gpt-6-astra node scripts/external-dispatch-binding.mjs <DSH版本> chat`。可通过 `DSH_BOT_DSH_BIN` 选择宿主，以 `DSH_BINDING_PROFILE_TEMPLATE` 指向已装对应版本官方执行器和本地开发插件的隔离 Profile。测试中 A 使用真实 Codex，B 使用计数的 Claude 测试执行器，不调用 Claude 账号。模拟协议测试为 `packages/dsh-bot/tests/codex-thread.spec.ts`。

## 2026-12-11 本地验收

| 检查 | 结果 | 实际观察 |
| --- | --- | --- |
| rc.2 与 rc.5 隔离宿主 | PASS | 同线程复述动态标记，重复确认只产生一个 turn。混合后台输入零外发。B 的独立任务完成后 A 的计数维持两轮，选段确认后才增加一轮，实发文本与预览逐字相同。取消得到 interrupted，换线程后旧预览被拒绝。 |
| 模拟协议 | PASS | 拒绝当前轮的命令、写文件与权限提升请求，迟到及跨轮请求被拒绝。连接关闭不重发。账号或 MCP 清单变化时阻止提交。 |
| 隔离客户端 | PASS | 从主聊切换输入框、预览、发送、读取结果。刷新后仍显示正在使用的主聊，返回 DSH 后恢复原生输入框。 |
| 日常 Desktop 0.2.2-rc.5 | PASS | 54 个原生会话均空闲后进行冷备份。安装包 SHA-256 为 `9f8cca8f18e7f687e8e6cdc3962a23fe9aa9e507759beb338ae523daa68e1cbb`，安装后的 1,047 个文件全部一致。 |
| 研究员连续主聊与停止 | PASS | 使用 Computer Use 输入两条问题，第二条不含随机字符串，实际答复仍为 `DSH-77e080ce`。第三轮从正在停止切换为已停止。三条回执属于同一研究员主会话、同一个 Codex 线程及三个不同 turn。 |
| 桌面重启 | PASS | 客户端自动回到 Codex 主聊界面，三条旧回执完整且没有增加原生用户消息或模型步骤。点击开启新对话后取得不同的线程 ID，历史保留，尚未向新线程发送正文。 |

运行 `scripts/pnpm check` 通过，286 个测试文件、2,609 项通过，另有 3 项预期失败。Lint 退出码为 0，报告 427 条警告与 183 条提示。另执行了 `scripts/pnpm check:docs`、`git diff --check`、打包审计及安装文件逐项核对。桌面证据在仓库的 `.dsh-dev/desktop-main-chat-NH17HMEF/`，包括安装核对、桌面回执、原生会话审计、连续对话截图与重启后的截图。冷备份包含个人资料。

### 本次改动

- Host：`external-dispatch/codex-thread.ts`、`external-dispatch/{service,providers,official}.ts`、`registry-config.ts`、`memory/{domain-v2,projection}.ts`。
- Client 与契约：`client/codex-main-chat.tsx`、`client/index.tsx`、`client/components/ExternalDispatch.tsx`、`client/styles/bot-panel.module.css`、`shared/external-dispatch.ts` 和中英文 locale。
- 验证与文档：`tests/codex-thread.spec.ts`、`tests/codex-main-chat-profile.mjs`、`tests/external-dispatch-binding-profile.mjs`、`tests/bundle.spec.ts`、`scripts/external-dispatch-binding.mjs`、`docs/dsh-api-notes.md` 和本报告。
