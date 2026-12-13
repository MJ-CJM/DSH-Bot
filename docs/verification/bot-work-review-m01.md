# Bot 工作概览和执行回执验收

2026-12-13 · [首批范围](../design/bot-work-review-first-delivery.md) · [宿主接口](../dsh-api-notes.md)

本次交付 M0 接口实测和 M1 只读汇总、执行详情、回原处。未改动默认主聊引擎，未新增事项库、自动批准、补丁采集或独立测试执行器。Codex 的普通成功回复留在主聊。停止、失败和待核对结果保留真实状态。仅有回传文字时不会声称已复测。

## 合入 main（f4e439e）后复验

下文保留 0.7.8 时的验收记录。功能分支本次合入 0.7.10，在仓库隔离目录复验，未更新日常桌面客户端。

- **PASS**　`scripts/bot-work-review-native.mjs` 在 DSH 0.2.1-rc.2 和 0.3.0-rc.1 上各通过 9 个检查点。新版的会话状态服务单独读取，避免激活失败。
- **PASS**　`scripts/bot-work-review-ui.mjs` 在 0.2.1-rc.2 英文群组样例及中文 `--no-group` 样例中使用模拟执行器。两次派工、三轮主聊、一次中断，重复启动为 0。切回 DSH 后只查本地回执。双窗口撤权、32 条历史分页、窄窗和草稿保留通过。
- **FAIL**　带群成员的样例仍不能确认强遗忘。与合并前不同，原生只读历史现在允许先提交停用，后续清理返回 `strong=false`、`phase=blocked`，原因为 `unavailable` 和 `history`。两窗口均隐藏相关回执，汇总显示数据不全，不显示零条。无群成员的样例为 `strong=true`、`phase=verified`。
- 本轮未运行 0.2.2-rc.5 或真实外部账号。0.3.0-rc.1 的原生审批验证不覆盖外部执行器，现有官方包校验仍限 0.2.1-rc.2 和 0.2.2-rc.5。

## 验收方式

**Bots → 全部待处理** 看个人待办与群回传。每个群只计一个入口，行内标示实际条数。点开不会消费审批。来源不全时去掉总数，仍能看其他可用来源。

**研究员 → 概览 → 查看全部任务** 按状态和来源筛选。选择一行查看详情，Esc 返回列表。没有具体消息锚点时用原会话与记录时间核对。手动派工回原表单。角色、职责、记忆、文件和消息仍在原处。

**研究员 → 原回复 → 执行详情** 看来源、状态和时间。只有文本回传时查看证据限制。主聊中不复制整段回复。使用原派工卡确认、原问题作答、原群控件审批。

## 两版隔离结果

rc.2 为 0.2.1-rc.2，rc.5 为 0.2.2-rc.5。两版都运行真实 DSH Host、Web Client、原生会话和插件。下游模型与 CLI 为本地合成执行器，未验证外部服务可用性。下表按各项注明的层次判定，组件或内存测试共用同一份源码，不算两套桌面性能数据。

| 项目 | rc.2 | rc.5 | 证据与边界 |
| --- | --- | --- | --- |
| A01 计数 | PASS | PASS | 个人 2、群 1 行含 2 条、共 3 个入口。集成用待确认派工及未知主聊，原生提问组合另由组件与原生测试覆盖。只看不消项。 |
| A02 来源独立 | PASS | PASS | 关闭跟进后派工异常和主聊未知仍在。原生审批、提问另跑。组件测试注入服务中断，未展示失真的总数。 |
| A03 身份与去重 | PASS | PASS | 同会话先后两次原生审批，拒绝后换成新提问，计数保持 1，提交后归零。工单换代、同标题、跨页重复和关联子任务由 work-summary 断言。 |
| A04 回原处 | PASS | PASS | 原消息派工、手工派工、已停止主聊分别断言焦点落在原控件。缺消息锚点只提示按原会话及时间核对。 |
| A05 确认安全 | PASS | PASS | 有效预览经多次刷新后仍可确认，重复、过期、同名替换和撤权无误派。 |
| A06 证据边界 | PASS | PASS | 文本、停止、失败、未知和人工解除分开。人工解除仍显示执行结果未知。 |
| A07 双窗口 | PASS | PASS | 撤销执行器后两个窗口一起清空，恢复后可见。无群样例真正完成遗忘后两侧消失。跨代与乱序另由组件和 Host 测试覆盖。 |
| A08 读取无副作用 | PASS | PASS | 首屏 30 项，展开至 32 项后无重复。冷启动、热重载、禁用页和卸载覆盖。读操作增加模型调用、重复派工和执行授权写入均为 0。 |
| A09 群队列 | PASS | PASS | 回到原审批，2 条仍待审。全局无私有内容或审批按钮。仅丢弃、成员版本不符、服务失联由群读模型和 UI 测试覆盖。 |
| A10 主聊 | PASS | PASS | 连续两轮和一次停止，切回 DSH 状态查询、本地选段到草稿、切换后保留。合成 IME Enter、229 不发送，普通新会话保留原生输入框。 |
| A11 界面 | PASS | PASS | 两版分别跑中暗、英亮，宽窄窗、5/6/7 项折叠、键盘、Esc 和筛选恢复。第 6 行因刷新移到第 7 行仍保留焦点的回归由组件测试断言。 |
| A12 容量与回退 | PASS | PASS | Host 内存样例见下。各版用同一合成检查点热重载、退至旧包、恢复新包，7 条回执、2 条审批 ID 保持，原两轮、停止、原卡片可见。 |

**额外用例 FAIL**　当资料清理包含已释放且仍由原生 subagent 路由管理的真实群成员时，两版普通会话接口均返回 `session/agent-busy`。因此这类环境不能完成强遗忘。**保护性拒绝 PASS**，两版均在提交前中止，未重写权限、记忆、回执或审批。逻辑群输入经身份验证后不再误作物理会话。只有不带此类 worker 的独立样例确认 `strong=true` 和 `phase=verified`。日常环境不做遗忘演练。

**容量**　50 个 Bot、1,000 条回执的内存表单测调用 1 次批量授权快照、遍历回执表 1 次、读取 50 个主聊指针。首屏 30 条、6,895 字节，一次记录为 1.18 ms。未测量同等规模的真实磁盘与端到端 UI 延迟。原工单和跟进仍按 Bot 读取，不能把这项指标当成全部请求成本。

## 复核命令与证据

使用仓库脚本和本地已有的两版测试运行时，rc.2 显式指定 CLI，rc.5 用默认 CLI。重启测试需传入刚完成的有群目录和隔离区中上次构建的解包目录。

```sh
export DSH_HOME="$PWD/.dsh-dev"
scripts/pnpm check
scripts/pnpm check:docs
git diff --check
# 在 rc.2 下执行下方各项前设置，rc.5 下 unset DSH_BOT_DSH_BIN
export DSH_BOT_DSH_BIN="$PWD/.dsh-dev/dispatch-2a/rc2-cli/node_modules/.bin/dsh"
scripts/dsh --version
node scripts/bot-work-review-ui.mjs --baseline
node scripts/bot-work-review-ui.mjs
node scripts/bot-work-review-ui.mjs --no-group
node scripts/bot-work-review-native.mjs
node scripts/external-main-chat-history-ui.mjs
node scripts/bot-work-review-restart.mjs "$CHECKPOINT" "$PREVIOUS_PACKAGE"
```

下表为本机 `.dsh-dev/` 内的可复查目录。均为隔离数据，截图和日志不随代码提交。

| 场景 | rc.2 | rc.5 |
| --- | --- | --- |
| M0 基线 | `work-review-rc2-TWAiSG` | `work-review-rc5-1pZfSY` |
| 主路径及群审核 | `work-review-rc2-Db3mKT` | `work-review-rc5-9i2LSR` |
| 换语言与主题、输入法和新会话 | `work-review-rc2-Ojn3mc` | `work-review-rc5-KznhAI` |
| 无群遗忘 | `work-review-rc2-gXt5q8` | `work-review-rc5-59qo5M` |
| 原生审批与提问 | `work-native-rc2-qzvYnt` | `work-native-rc5-VFSYFp` |
| 冷启、热重载、回退、恢复 | `work-restart-45aeyW` | `work-restart-5ehgaD` |

Host 授权、过期、性能和遗忘专项在 `m1-host.PJMjukTr/`。集成日志、候选包和部署核对记录在 `m01.88aCYvAS/`。

## 本批改动文件

- `packages/dsh-bot/src/` 下的 `client/components/BotRightPanel.tsx`、`client/components/ChatReceipt.tsx`、`client/components/ExternalDispatch.tsx`、`client/index.tsx`、`client/main-chat-state.ts`、`client/main-chat-timeline.tsx`、`client/model-catalog-state.ts`、`client/pages/BotsPage.tsx`、`client/pending-work.tsx`、`client/receipt-locator.ts`、`client/styles/main-chat-timeline.module.css`、`client/styles/work-review.module.css`、`client/work-items.ts`、`client/work-source.ts`、`host/capabilities/remote.ts`、`host/capabilities/service.ts`、`host/external-dispatch/service.ts`、`host/external-dispatch/summary.ts`、`host/groups/context-flow.ts`、`host/groups/export-pending.ts`、`host/groups/messages.ts`、`host/groups/service.ts`、`host/memory/forget-service.ts`、`host/registry.ts`、`shared/capabilities-contract.ts`、`shared/dispatch-summary.ts`
- `packages/dsh-bot/locale/` 下的 `en.json`、`zh.json`
- `packages/dsh-bot/tests/` 下的 `bot-work-review-codex.mjs`、`bot-work-review-native.mjs`、`bot-work-review-profile.mjs`、`bot-work-review-restart-profile.mjs`、`client/bot-panel.spec.tsx`、`client/pending-work.spec.tsx`、`client/receipt-navigation.spec.tsx`、`client/work-summary.spec.ts`、`deepening/forget-group-context.spec.ts`、`dispatch-summary.spec.ts`、`external-dispatch.spec.ts`、`group-export-pending.spec.ts`、`group-history-projection.spec.ts`
- `scripts/` 下的 `bot-work-review-native.mjs`、`bot-work-review-restart.mjs`、`bot-work-review-ui.mjs`
- `docs/` 下的 `design/bot-work-review-first-delivery.md`、`dsh-api-notes.md`、`verification/bot-work-review-m01.md`

## 日常 DSH 和部署核对

用户本次明确要求双版通过后更新日常客户端。日常环境为 macOS DeepSeek Harness 0.2.2-rc.5，插件名称及版本仍为 `dsh-botgroup@0.7.8`。本次本地包 SHA-256 为 `38f9321fda60b8084ba1d64ffd83ba5de947aecedff51ff7b5947d1636cbdb3f`。

1. **PASS**　`scripts/pnpm check` 最终 295 个测试文件，2,722 项通过、3 项预期失败，构建、类型与 lint 无错误。`scripts/pnpm check:docs` 与 `git diff --check` 通过。两个语言文件使用相同的键。
2. **FAIL**　独立的 `scripts/pnpm check:lint-budget` 限制为 378 条，实际 440 条，与上次日常包的检查日志相同。未上调阈值。
3. **PASS**　用 `scripts/pnpm --filter dsh-botgroup pack` 打包，解包后的 lib 和 locale 与复验构建一致。用日常 desktop 的安装清单副本运行 `scripts/pnpm --dir <副本> install --prefer-offline --lockfile-only --no-frozen-lockfile --ignore-scripts`。校验文件引用及完整性值，其他依赖解析不变。用 Computer Use 正常退出空闲客户端，备份原配置、会话和存储，再交换已核对的 desktop 目录。未改应用程序包、模型配置和系统安装。重启前后对照 1,065 个包内文件全部一致。
4. **PASS**　Computer Use 检查首页「全部待处理」、刷新和群聊列表。日常账号已有 3 个群聊，当时无待审核回传，显示 0 项。未人为制造审批。非空队列的定位与不代批由两版隔离样例验证。
5. **PASS**　研究员原主聊打开「概览」，显示 0 项待处理、8 条最近记录，展开首批 5 条。进入「任务」，筛选主聊 4 条、单次派工 4 条。选择 12 月 13 日 01:28:09 的停止条目，焦点落到已停止的原回复，时间一致，显示文件可能已有改动和未独立复测提示。返回后焦点及筛选保留。
6. **PASS**　12 月 11 日 00:04:50 的消息派工跳回原分页卡。卡内保留历史文字“4 passed, 0 failed”，同时注明未独立复测。12 月 10 日 22:21:05 的表单派工打开派工历史，Tab 到相应详情并展开，时间一致。未下发新任务或重跑测试。Computer Use 中途断线后已重连补验。最后切回概览的操作未收到工具回执，未将最终停留位置计入验收。
7. **PASS**　使用备份对照现有 55 个会话，原事件前缀一致，新增用户消息和模型步骤均为 0。20 条执行回执及外部主聊状态与部署前一致。记录在本地 `installed.json`、`gates.json`、`session-audit.json` 和 `final-check.log`。

**回退**　当前插件文件引用指向 `.dsh-dev/m01.88aCYvAS/dsh-botgroup-0.7.8.tgz`，请保留此目录。旧版 desktop 目录保存在该目录的 `next-desktop/`，另有部署前备份 `dsh-before/`。如需回退，正常退出客户端，在仓库根运行 `python3 .dsh-dev/m01.88aCYvAS/rollback.py`。脚本会核对环境未再变更后交换原插件配置，遇漂移则停止。不要把旧会话或存储覆盖到日常目录。回退恢复仅在两版隔离宿主实际演练，日常客户端保留新版本。
