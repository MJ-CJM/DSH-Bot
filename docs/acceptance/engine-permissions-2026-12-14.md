# 执行引擎与任务委派验收

主会话的「执行引擎」提供 DSH 和 Codex。Bot 没有委派权限时，菜单不展示新建委派任务。用户选中 Codex 后，仍需核对账号、工作目录、访问范围和带入内容。普通群默认继承该选择，群成员的单次委派权限独立检查。旧会话、群会话及原生子会话不会被误识别为 Bot 主会话。

## 隔离验证

- PASS　没有 allowedExecutors 的 Bot 可以连接 Codex、收到回复和关闭连接。临时委派被拒，白名单保持空。
- PASS　DSH 0.3.0-rc.1 隔离环境的两个 Bot 均未开启委派。Codex 成员返回群及角色标记，对私聊代号返回 UNKNOWN。DSH 成员接续群标记。缺少群授权与伪造授权均被拒绝。
- PASS　检查桌面安装包的 1154 个 lib 文件和两份 locale，哈希与隔离运行的版本一致。

## 本轮改动文件

以 packages/dsh-bot 为基准。

- 主会话入口和引用逻辑涉及 src/client/codex-main-chat.tsx、src/client/main-chat-draft.ts 和 src/client/components 下的 MainChatActions.tsx、MainChatEngine.tsx、BotMaterialsWorkspace.tsx、ChatReceipt.tsx、ExternalDispatch.tsx。
- Host 及协议涉及 src/shared/external-dispatch.ts、src/host/external-dispatch/service.ts、src/host/external-dispatch/status-query.ts 和 src/host/groups/engines.ts。
- 文案位于 locale/en.json、locale/zh.json。
- 回归测试位于 tests/external-dispatch.spec.ts、tests/group-engines.spec.ts、tests/codex-status-query.spec.ts、tests/dispatch-summary.spec.ts 和 tests/client/main-chat-composer-guard.spec.tsx。
- 相关说明见 [DSH API 核实记录](../dsh-api-notes.md) 和本页。

## 日常客户端与真实模型

2026-12-14 使用 Computer Use 验证日常 DSH 0.3.0-rc.1，桌面插件 dsh-botgroup 0.7.10 本地包 SHA-256 为 `8adbb28f8e5d2ad16632a028cbaed90d1cc8b7b109e0336d3216e236443d4b7a`。部署前完成备份。安装后核对 1164 个文件，原有 32 条执行记录未改变。

- PASS　更新前总管 Bot 和杂活哥的主会话均没有入口。更新后两者均可直接选 DSH 或 Codex，不展示新建委派任务。两位使用空目录、只读权限和「从这里开始」，分别正常回传总管 Bot CEDAR31 与杂活哥 BIRCH72。未选择历史对话或私人记忆。
- PASS　群「引擎独立验收 · 总管与杂活哥」共四轮五条投递。先后点名两位成员，二者分别使用独立的 Codex 线程。只切回总管后，在同一条消息中同时点名两位成员。总管使用 DSH，杂活哥使用 Codex，二者均准确回复 LIME52。杂活哥切回后继续由 DSH 正确回答。
- PASS　7 个 Bot 的委派白名单在验收前后完全相同。两位主会话均已恢复 DSH，桌面 Codex 进程从 4 降到 2，再降到 0。
- PASS　`scripts/pnpm check` 最终复跑通过，333 个文件中 3191 项通过，3 项预期失败。lint 有警告。另运行 `scripts/pnpm check:docs` 与 `git diff --check`。
- 范围　桌面实测总管 Bot 和杂活哥。未逐一操作其余 Bot 或移除本机 Codex 来模拟缺失、未登录。外部 Codex 用量仍可能在群统计中标注不可用。
