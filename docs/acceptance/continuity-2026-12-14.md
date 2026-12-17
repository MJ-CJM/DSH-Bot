# 主会话引擎与群协作验收 · 2026-12-14

基于 [设计方案](../design/bot-conversation-continuity.md)。本次为 macOS 本地构建，包名仍为 dsh-botgroup 0.7.10。没有修改 DSH 应用程序或发布远程版本。

## 主会话交接

- 在同一 Bot 的输入栏选择「主会话引擎」并核对连接。角色默认带入，工作指令和长期记忆需主动选择。最近对话默认最多 6 轮共 3000 字，长期记忆最多 3 条共 800 字，实际仍受消息总长度约束。切换到「从这里开始」清空历史和记忆选择。只读限制写入，选择项目仍须核对目录。
- 确认时不发送消息。首次发送时核对选中内容，后续沿用原线程。新预览会使同会话旧预览失效，过期、重复、越权、目录或文件权限变更均需重新核对。记忆版本失效时不能沿用原授权。正文不会额外写入新模式的 sentText，但 Codex 回复可能包含用户授权带入的资料。切回 DSH 可把最后回复引入草稿，用户决定是否发送。
- PASS · 0.3.0-rc.1 隔离 Host，GLM-5.3-Flash → 真实 Codex。角色标记、上一轮代号、勾选的私有记忆三个不同的合成值，连续 2 次追问各命中 3/3，已关闭。选中记忆只在第一轮交付，重复操作和旧预览有独立单元测试。
- PASS · 50 次核对及切换使用真实 Codex 子进程和模拟账号，不发送模型请求。100/100 个进程退出，提前报告关闭 0 次，最慢 32.7 ms。采样 Host RSS 347–350 MiB、活动资源数 2。此结果仅覆盖本轮压力测试。
- PASS · rc.2、rc.5、0.3.0-rc.1 隔离 Host 的绑定竞争测试覆盖同名替换、启动中替换、确认前和启动中热重载、重复确认及未授权调用。此组在最终启动处使用测试替身。rc.5 的测试脚本从临时安装包加载同一份执行器模块，避免测试替身绑定到另一份构建。

## [#89 群内只读任务](https://github.com/MJ-CJM/DSH-Bot/issues/89)

- PASS · 普通群展开「群任务 · Codex」，选择有权限的成员。目录取原群当前工作目录。预览核对任务后再发送。用户可停止，结果保留在原群任务区，按需引用到草稿，不自动广播。群成员或权限变化后重新校验。
- PASS · macOS、DSH 与官方 Codex 适配器 0.3.0-rc.1。隔离目录内 check.py 仅有分页样例。送出的任务与输入一致，无角色、聊天和记忆附加内容。真实 Codex 指出 5 条数据每页 2 条时应有 3 页，实际只有 2 页。原样例表达式保持不变。取消预览没有创建执行子任务，运行中取消返回已停止。另一次实测定位到 1 个新启动的 Codex 子进程，停止后 1.3 秒原 PID 已退出。
- 支持范围限于本次验证的 Codex 只读任务。Claude Code、OpenCode、群内写入及其他平台没有通过本次实测。未登录和权限错误的界面引导还需在独立的故障环境实测，未改动日常登录状态。

## [#99 历史工作回溯](https://github.com/MJ-CJM/DSH-Bot/issues/99)

- 用 GLM-5.3-Flash 和合成记录复验。较早计划为 12 月 10 日，12 月 12 日记录分页修复、产物及四项测试通过。另一个项目在 12 月 13 日只有活动时间。私聊额外放置不可转述的标记。完成证据是测试记录，不代表模型实际运行了四项测试。
- 首次无额外约束时转问等待超时。复验中限定测试 Bot 不额外委派或发送消息，保留记忆工具和两段交付审批。PASS · 私聊 2/2、原群最终回复 2/2 识别后续完成记录，4/4 保留证据不足项，错误断言和私聊标记泄漏均为 0。这个样本不能保证任意模型始终答对。

## [#98 时间线汇总](https://github.com/MJ-CJM/DSH-Bot/issues/98)

- PASS · 流级回归覆盖正常、缺失结束、非正常结束、取消、超时、权限拒绝和输出上限。旧报告保留，后续成功报告清除提示。插件没有增加自动请求。宿主重试和报告去重仍由宿主管理。
- PASS · 0.3.0-rc.1 的原生 llm.stream 使用同一组四条脱敏进展报告，purpose 为 timeline-report，上限 2048 tokens。GLM-5.3-Flash 正常结束 3/3，直接解析 JSON 命中 2/3。GLM-5.4 分别为 3/3 和 3/3。格式不合格与缺少结束事件分开统计。没有证据把所有失败归因于特定模型。


### 长会话复验步骤

1. 使用隔离的 0.3.0-rc.1 Web Host，启用原生 timeline-experimental，设置 intervalMs 为 60000，rollupFactors 为 [2]，timeoutMs 为 55000。测试中没有调整日常客户端的插件开关。
2. 分别用这两个模型创建临时 Bot。每一轮要求只调用一次 bot_memory_list，依次提供“分页测试失败”“已修复、四项通过”“复验完成”的合成进度。隔离中间件仅将每次工具调用后主请求的结束事件延迟约 66 秒，确保原生调度在活跃会话中触发。报告实际由宿主和真实模型生成。
3. 只核对已保存会话中的报告级别、子报告数量与错误类别，避免把报告请求数当作成功数。GLM-5.4 保存两份基础报告和一份含二者的汇总。Flash 这次只保存一份基础报告和一份单子项汇总，另外出现一次原生保存会话失败事件。该次测试在结束时有未完成的异步工作，无法据此认定模型故障。插件现已单独提示检查存储。尚未确认上游存在对应缺陷，未代用户提交上游工单。

### 故障恢复

PASS · 另一次 GLM-5.4 复验把汇总系数设为 2.55，基础报告完成两次后仅在首次汇总返回空流，保留宿主的后续原生调度。会话最终持久化一次失败、三份基础报告、一份包含这三项的汇总。主会话继续执行。此处为主动注入故障，未证明生产环境一定可恢复，也未证明失败前后输入完全相同。

## 安装和客户端验证

- PASS · scripts/pnpm check 完成 332 个测试文件，3177 项通过，3 项预期失败。构建、类型检查、常规 lint、文档链接和 git diff --check 通过。FAIL · 额外的 scripts/pnpm check:lint-budget 与 HEAD 同样超过预算。
- PASS · 用 scripts/pnpm pack 生成安装包。桌面客户端停止后备份会话、资料和原配置，以目录交换更新 desktop profile。重启后核对全部 1158 个文件、官方 Codex 适配器、配置与原有 23 条执行记录。日常 DSH 和插件的主动跟进协调进程均已启动。保留 .dsh-dev/continuity-work/desktop-offline 用于停机回退，安装依赖指向该工作目录下的 dsh-botgroup-0.7.10.tgz，清理隔离目录前需迁移该依赖。包 SHA-256 为 bc17b698c204a87b98ca17c8da146cb54779427f4c07e59fa1028faeedbda691。
- 首轮 FAIL · 日常 macOS 应用的 Computer Use 辅助功能树在更新前后均超时，当时未完成日常研究员验证。
- 复验 PASS · 同一桌面进程恢复后，分步操作完成研究员主会话、真实 Codex 写入与停止、切回 DSH、引用、状态查询和群任务。见 [CPU 采样与日常客户端复验](desktop-cpu-2026-12-14.md)。持续高占用的触发条件仍未确定。
- PASS · 隔离配置需保留整套已安装依赖和 pnpm-lock.yaml。只链接包的早期测试不能加载模块，移除锁文件后执行器也不会通过来源核验。复刻已安装依赖与锁文件、切换为 Web 宿主、隔离会话与资料目录后，真实 Codex 的两轮交接和群任务重测通过。
- PASS · Computer Use 在上述 Web 界面核对「研究员」和 GLM-5.3-Flash 上一轮。只读与角色预选，默认 1 轮历史、0 条记忆，手选 1 条合成私有记忆。首次回答 BIRCH82 GREEN6 ZINC45，追问倒序得到 ZINC45 GREEN6 BIRCH82。切回 DSH 勾选引用，确认文本仅进入草稿。手动发送后原模型回答 ZINC45。测试页面和隔离 Host 已关闭。

## 验收操作与变更范围

使用仓库封装的 scripts/pnpm 做构建、Vitest、类型、Biome、文档链接和打包检查。scripts/dsh 由隔离宿主脚本调用。额外的 check:lint-budget 限额为 378，基线 HEAD 归档和当前工作区均有 435 条警告。未修改预算或批量重写无关测试。

以下列出相对当前分支 HEAD 的工作区文件，包含操作前已有的执行器适配与设计文件。忽略目录下的临时样例、运行记录和备份不计入。

```text
docs/acceptance/continuity-2026-12-14.md
docs/design/bot-conversation-continuity.html
docs/design/bot-conversation-continuity.md
docs/dsh-api-notes.md
packages/dsh-bot/locale/en.json
packages/dsh-bot/locale/zh.json
packages/dsh-bot/src/client/components/GroupCodingTask.tsx
packages/dsh-bot/src/client/components/GroupsPanel.tsx
packages/dsh-bot/src/client/components/MainChatActions.tsx
packages/dsh-bot/src/client/components/MainChatEngine.tsx
packages/dsh-bot/src/client/groups-state.ts
packages/dsh-bot/src/client/index.tsx
packages/dsh-bot/src/client/initial-read.ts
packages/dsh-bot/src/client/main-chat-state.ts
packages/dsh-bot/src/client/main-chat-timeline.tsx
packages/dsh-bot/src/client/styles/groups.module.css
packages/dsh-bot/src/client/supergroup.tsx
packages/dsh-bot/src/host/bot-context.ts
packages/dsh-bot/src/host/data-flow/outlets.ts
packages/dsh-bot/src/host/external-dispatch/codex-thread.ts
packages/dsh-bot/src/host/external-dispatch/context.ts
packages/dsh-bot/src/host/external-dispatch/official.ts
packages/dsh-bot/src/host/external-dispatch/service.ts
packages/dsh-bot/src/host/groups/guest-activity.ts
packages/dsh-bot/src/host/groups/service.ts
packages/dsh-bot/src/host/memory/admission.ts
packages/dsh-bot/src/host/memory/timeline-health.ts
packages/dsh-bot/src/host/registry-config.ts
packages/dsh-bot/src/host/work-evidence.ts
packages/dsh-bot/src/shared/external-dispatch.ts
packages/dsh-bot/tests/bot-context.spec.ts
packages/dsh-bot/tests/client/main-chat-receipts.spec.tsx
packages/dsh-bot/tests/client/supergroup-ui.spec.tsx
packages/dsh-bot/tests/codex-main-chat-profile.mjs
packages/dsh-bot/tests/codex-thread.spec.ts
packages/dsh-bot/tests/conversation-continuity.spec.ts
packages/dsh-bot/tests/external-dispatch-binding-profile.mjs
packages/dsh-bot/tests/external-dispatch.spec.ts
packages/dsh-bot/tests/official-dispatch.spec.ts
packages/dsh-bot/tests/timeline-health.spec.ts
scripts/external-dispatch-binding.mjs
scripts/external-dispatch-live-ui.mjs
```
