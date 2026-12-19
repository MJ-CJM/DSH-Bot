# 二期 2a 首批单次派工验收

日常产品的真实派工验收 **FAIL，阻塞**。在 DSH 0.2.1-rc.2 和 0.2.2-rc.5 中，官方扩展均可安装、注册，但公开查询无法证明当前接收任务的对象确实归该扩展和配置版本所有。按所有者决定，日常客户端继续使用已审批的一期，等真实执行器可用再部署。

## 实现与范围

- Bot 设置显示 Claude Code、Codex 的宿主登记状态，允许列表按 Bot 代际和修订号保存。旧 Bot 缺省为空，复制 Bot 时重新授权。插件开关 `externalDispatch.enabled` 默认关闭。
- 从准确主聊右栏「任务」填写工作目录、独立任务正文，可明确勾选附带工作指令。预览显示执行器、实际目录、完整待发文字和外部权限说明。Host 把这些值绑到一次性的所有者复核记录上，再次核实后才调用原生执行器。
- 回执归原主聊所有者。同一实际目录同时只受理一项派工。运行中取消绑定准确 activation；宿主丢失执行状态时显示「结果未知」并继续占用目录。结果正文只在卡片中阅读，不调用主聊 prompt。
- 范围对应[本批任务单](../../tasks/E2a-S1-external-dispatch.md)。模型自主派工、ACP 产品和持续主聊分别留在后续批次。

## 验收结果

| 验收项 | 结果 | 证据 |
| --- | --- | --- |
| 两版官方扩展的安装、发现、注销与同名替换 | PASS | 两个隔离 Profile 各安装与宿主匹配的两个官方扩展，分别读到注册对象、卸载后读空、同名新对象与旧对象不等。未启动产品进程。见[官方扩展探针](../../packages/dsh-bot/tests/external-dispatch-provider-profile.mjs)。 |
| 核实生产接收方的包、版本和配置代际 | FAIL | 原生查询及 provider-added 事件没有这些来源字段。仅凭安装、同名注册或能力列表不能确认接收方。生产代码保持关闭。 |
| 预览变动、拒绝、过期、幂等、并发、停止和恢复 | PASS（专项单测） | 14 项测试涵盖主会话、代际、工作指令、目录 inode、来源对象或版本变化、撤销允许、取消草稿、同目录重复启动、结果回写及未知状态不重派。同一个 provider 对象注销后再次注册也会使旧预览失效。已遗忘代际的回执正文经原生记忆维护清理。其中重启用持久化的已受理记录模拟服务重建。 |
| 所有者权限 | PASS（专项单测） | 非所有者、缺少调用者的入口在访问服务前被拒绝。模型管理工具的输入 schema 排除执行器允许列表。 |
| Bot 原始执行工具隐藏，保留用户 deny | PASS（两版宿主） | 隔离 Host 使用两项同名测试工具，一项在创建 Bot 前注册，另一项在第一轮之后注册。最终模拟模型可见工具列表均排除了它们，Bot 保存的 deny 仍为空。rc.5 的后注册工具曾在实测中出现，最终改为监听公开的 tools/change，按 Agent 更新原生 restrict 掩码并复测。 |
| 两版真实 Host 和 Web Client 单次派工、回传 | PASS（模拟执行器） | 英文亮色与中文暗色分别操作 Bot 设置、准确主聊、取消预览、重新预览、确认并展开全文。中文用例收窄视口，键盘聚焦预览与确认按钮后通过 Enter 提交。取消的草稿、摘要不符、过期确认均零调用，重复确认没有增加调用。确认后的任务一次调用。任务正文、cwd 与预览一致。 |
| 卡片隔离 | PASS（模拟模型） | 打开设置、派工与查看卡片未新增模型请求。随后主动发起一轮模拟主聊，其模型消息中无外部回执标记。 |
| Computer Use | PASS（隔离 DSH Web） | 在本机独立浏览窗口选择测试 Bot 的「任务」，录入任务，核对预览后确认，看见 Accepted、Completed，展开全文读到 EXTERNAL_RECEIPT_29275。最终构建还通过第二个独立窗口重新打开第一窗口的待审记录并确认，仍只产生一次调用。 |
| 两版宿主分别运行全部异常用例、全部键盘/卡片视觉状态 | FAIL（覆盖不全） | 两版已覆盖取消预览、错误摘要、过期确认和重复确认；运行中取消与重建服务后的未知状态由专项单测覆盖。未将每个异常在全部界面组合重复。 |
| 日常桌面应用内派给真实产品并收回结果 | FAIL | 接收方来源无法核实。本批未发送账号任务。 |

隔离执行器的验证函数仅安装在测试 Host 进程，按内存对象严格匹配。生产包没有通过 Remote、环境变量、注册名或 Bot 设置将连接标为已核实的入口。

构建包已在仓库内打包并审计。共核对 1,032 个包内文件与工作区产物，生产发现模块保留「来源待核实」策略，两种测试夹具均未入包。包的 SHA-256 为 `a09de51e0a53db4923182c4f5688a3c7cf4bd8924a1e23e015ed0d8d20386387`。未部署到日常 Profile。

最终全量检查 `scripts/pnpm check` 退出码为 0。285 个测试文件全部通过，2,604 项通过，另有 3 项预期失败。静态检查报告 421 条警告和 168 条提示。

## 复现与文件

- 主检查使用 `DSH_HOME="$PWD/.dsh-dev" scripts/pnpm check` 和 `scripts/pnpm check:docs`。专项测试为 [external-dispatch.spec.ts](../../packages/dsh-bot/tests/external-dispatch.spec.ts)。
- 隔离浏览器验收使用 `DSH_HOME="$PWD/.dsh-dev" node scripts/external-dispatch-browser.mjs`。另一版通过 `DSH_BOT_DSH_BIN` 指定隔离 CLI、`DISPATCH_TEST_LANG=zh` 切换语言和主题。每次在仓库 `.dsh-dev/dispatch-2a/browser-*` 留下预览、结果截图及计数回执。本机窗口人工确认可加 `--computer-use`。
- Host 实现在 [派工服务](../../packages/dsh-bot/src/host/external-dispatch/service.ts) 和 [执行器发现](../../packages/dsh-bot/src/host/external-dispatch/providers.ts)。前端在 [任务与设置组件](../../packages/dsh-bot/src/client/components/ExternalDispatch.tsx)，接口与回执结构在 [共享契约](../../packages/dsh-bot/src/shared/external-dispatch.ts)。
- 其他变更包括 Bot schema 与 registry、bot-manage 和 bot-context、registry-config、受管出口与记忆存储域表、capabilities Remote/Host/Client、Bot 详情和右栏接线、双语 locale，以及测试夹具与驱动脚本。

### 本批改动文件清单

以下路径相对于仓库。已有一期修改的文件只列本批触及的部分。

| 范围 | 文件 |
| --- | --- |
| 共享契约 | `packages/dsh-bot/src/shared/{external-dispatch,capabilities-contract,managed-flow,schema}.ts` |
| Host | `packages/dsh-bot/src/host/external-dispatch/{providers,service}.ts`、`host/capabilities/{remote,service}.ts`、`host/{bot-context,registry,registry-config}.ts`、`host/tools/bot-manage.ts`、`host/memory/{domain-v2,projection}.ts`（后四组从 `packages/dsh-bot/src/` 起算） |
| Client | `packages/dsh-bot/src/client/components/{ExternalDispatch,BotMaterialsWorkspace,BotRightPanel}.tsx`、`client/pages/BotsTab.tsx`、`client/index.tsx`、`client/model-catalog-state.ts`、`client/styles/bot-panel.module.css`（后四项从 `packages/dsh-bot/src/` 起算） |
| 文案 | `packages/dsh-bot/locale/{zh,en}.json` |
| 验证 | `packages/dsh-bot/tests/external-dispatch.spec.ts`、`packages/dsh-bot/tests/external-dispatch-profile.mjs`、`packages/dsh-bot/tests/external-dispatch-provider-profile.mjs`、`scripts/external-dispatch-browser.mjs` |
| 文档 | `docs/dsh-api-notes.md`、本文 |
