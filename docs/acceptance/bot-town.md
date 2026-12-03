# DSH-Bot「Bot & Group 小镇（Bot & Group Town）」离线版验收报告

- 验证日期：2026-12-01（`0.7.7` 版本定版 + 中英双语 README/发布说明同步 + `r12` Bot/群聊列表点击进详情 / 行内「对话」按钮 / 群管理三入口四标签统一 / 原位编辑成员与分工 / Bot 详情「所在群聊与岗位」 + `r11` 右侧「材料与详情」滚动修复 + `r10` 多版本私密记忆谱系修复 + `r9` 输入框待确认队列排版与 `autoPreviewLatest` 稳定性修复 + `r8` 群内直发默认互信与一键始终允许 + `r7` 左侧群目录「保存团队到我的小镇」 + `r6` 手动建群/管群协作章程可视化）
- 分支：`codex/release-0.7.7` / `feat/bot-town`（基于 `main` `0723c5f`，v0.7.7）
- 设计基线：[Bot & Group 小镇离线版设计方案](../design/bot-town.md) · [手动建群与群设置增补方案（已实施 `r6`）](../design/manual-group-collaboration-ui.md) · [Bot 与群聊列表点击及群详情信息架构优化方案（已实施 `r12`）](../design/bot-group-detail-ia.md) · [0.7.7 发布说明](../releases/v0.7.7.md)
- 候选包：`dist/dsh-botgroup-0.7.7.tgz`
- 候选包 SHA-256：`399b063a647f606e83054f8406d87d190ad1cf92f7ad5315338db0143ff673c5`（在 `r12` 实测基线 `6f94c659e4209d3860e67a91fce237189225e121d2250f4678fd02dfbac82fe8` 基础上仅同步更新双语 `README*.md` 与版本号 `0.7.6 -> 0.7.7`，业务代码与双语文案逻辑不变，并通过 `0.7.4 -> 0.7.7` 隔离升级回归与 `verify-package.mjs` 校验）
- 隔离环境：`DSH_HOME="$PWD/.dsh-dev"`，全程离线运行、禁用真实模型与遥测、非 `127.0.0.1` 请求拦截，零真实 API Key、零外部网络请求。

## 1. 静态检查与单元测试汇总

1. **目录与防凭证单测**（`packages/dsh-bot/tests/town-catalog.spec.ts`）：
   - 全量 **126 张离线卡**（116 张单 Bot 卡 + 10 张 Bot Group 团队卡）经 `townBotCardSchema` / `townGroupCardSchema` 严格校验通过。
   - 10 大街区分布精确匹配：`team: 10`、`base: 10`、`compute: 9`、`office: 17`、`creator: 26`、`life: 27`、`ecom: 7`、`design: 7`、`finance: 5`、`coding: 8`。
   - 零 `{{}}`/`$19`/`$1a` 残缺文本，零 `hasCredential` 命中，`verify` 起始示例均非 `/` 开头。
   - 核心内置映射对齐：`M01 -> assistant (chief)`、`K01 -> sidekick (sidekick)`、`M05 -> tally (tally)`。
2. **Host 服务与隔离边界单测**（`packages/dsh-bot/tests/town-service.spec.ts`）：
   - `installBot` 占位符替换、`builtinRole` 自动映射与副本去重、重复 ID 冲突拦截（`dsh-bot/conflict`）、凭证参数拦截（`dsh-bot/invalid`）均通过。
   - `previewGroup` 与 `assembleGroup` 自动复用同源已有 Bot 并新建缺失成员，群记录持久化 `townCardId`、`playbook` 与 `starterPrompt`，且成员私有记忆保持 0 写入。
   - `groupContext` 在普通群轮次注入 `Group playbook` 只读前缀，在 `memoryStatusOnly` 轮次不注入。
   - `captureBot`、`captureGroup`、`exportBundle`、`importBundle`、`removeCustom` 及内置编号防覆盖校验通过。
3. **打包与 Client 契约测试**（`packages/dsh-bot/tests/bundle.spec.ts`、`packages/dsh-bot/tests/client/town-ui.spec.tsx`）：
   - Host 生命周期注册/注销包含 `'dsh-bot/town'`，Client `$mount`/`unload` 包含 `dshBot.town/*` 全部 11 个 Remote 端点与 `'remote.town'`。
   - UI 通过 `--dsw-alias-*` 主题 token 校验，小镇页签、10 街区鲸鱼导览条、点亮计数、`TownInstallModal`、`TownGroupModal`、空白私聊 `FirstChatHint`、空白群组 `starterPrompt` 填入按钮及左侧群聊列表 `GroupDirectory` 更多菜单中的「保存团队到我的小镇」均通过。
4. **手动建群与群设置协作单测**（`packages/dsh-bot/tests/group-collaboration-ui-host.spec.ts`、`packages/dsh-bot/tests/client/group-collaboration-ui.spec.tsx`、`packages/dsh-bot/tests/client/group-export-queue.spec.tsx`、`packages/dsh-bot/tests/client/group-export-review.spec.tsx`、`packages/dsh-bot/tests/group-native-tools.spec.ts`）：
   - `editMembers` 支持仅更新或清空（`[]`）`memberRoles` 而无须重复勾选历史共享确认，非法/重复成员抛出 `dsh-bot/invalid`，且保活既有 `operationId` 幂等回执；`edit` 通过显式 `null` 清空 `playbook`/`starterPrompt`（持久化不留 `null`）并在传入 `undefined` 时保留原有值，重启可冷读恢复。
   - `nativePolicy` 仅在真实读写本地文件/命令行/作业输出时窄化成员读权限，调用 `skill` 保持群受众不变；`groups.create`（含小镇一键组队与手动建群表单）支持默认开启 `autoAllowExport` 预授权全员直发，`exportReview.review` 准确区分 `private-memory` 与 `local-tool` 原因。
   - `GroupEditor` 直接暴露发言模式、按需开关、成员岗位输入框及默认勾选的「允许群成员在群内直接发言」开关；`GroupExportQueue`（[GroupExportQueue.tsx](../../packages/dsh-bot/src/client/components/GroupExportQueue.tsx)）将屏幕阅读器播报节点移出 `.exportQueueHeader` 并通过显式依赖数组稳定 `autoPreviewLatest`，即使父组件频繁重渲染也能可靠自动展开最新待确认回复，折叠再展开单轮待办时直接展示正文预览；`GroupExportSettings` 支持一键「全部成员允许直接发言」。
5. **多版本记忆谱系与提升共享记忆回执单测**（`packages/dsh-bot/tests/deepening/egress.spec.ts`、`packages/dsh-bot/tests/integration-groups.spec.ts` 及关联 deepening 安全套件）：
   - `MemoryLineage.versions`、[`ManagedOutlets.draft`](../../packages/dsh-bot/src/host/data-flow/outlets.ts) 与 `EgressChecker.check` 支持沿 `ops` 历史版本与当前活跃头可达祖先链解析多版本修订历史（`sourceVersions`），同时保持遗忘/撤销/失效替换版本/整合来源/TOCTOU 校验不放松。
   - `createMemoryTools`（`bot_memory_save` 同轮去重更新）在当前会话已读过该记忆旧版本时，通过 `onSaved` 同步将新版本 ID 记入会话已读 `seen`，防止同轮随后外发群回复因缺少新版本受众谱系触发 `export-blocked` 误杀，同时保持未读取私密记忆的纯净会话不被额外污染。
   - [`ManagedOutlets.inherit`](../../packages/dsh-bot/src/host/data-flow/outlets.ts) 在合并后标签 `readers === 'shared'` 时从 `receipts` 过滤提升前私密祖先版本，避免提升共享记忆读取者在经过 `inherit` 后被旧私密祖先标签重新收窄受众（`shared -> [owner]`），并由 `ForgetPreviews` + `ForgetRunner` 级联遗忘测试核实 `epoch`/阻断与清理后 `changed or disappeared` 双重防线。
6. **Bot/群聊列表点击与群管理信息架构单测**（`packages/dsh-bot/tests/client/group-collaboration-ui.spec.tsx`、`bots-list-selection.spec.tsx`、`home-chat.spec.tsx`、`group-views.spec.tsx`、`group-management.spec.tsx`、`group-members-list.spec.tsx` 等全量 92 个客户端单测文件）：
   - 「我的 Bots」与「群聊」目录单击行进入详情页（`[data-directory-detail]` / `[data-group-directory-row]`），行右常驻「对话」按钮（`[data-directory-open]` / `[data-group-directory-chat]`）直达会话，更多菜单移除冗余「详情」项；「最近对话」与原生左侧工作区栏保持单击进会话不变。
   - `GroupOverview` 头部精简为仅保留主按钮「打开群聊页」，统一为 4 个页签（`成员与分工` / `协作规则` / `活动` / `设置`），`成员与分工` 内聚 `GroupExportSettings` 与原位 `InlineRosterManagement`（无弹窗、接入 `useSettingsDraft` 离开保护），`协作规则` 将路由模式、`onDemand`、协作章程与开场示例合并为单一草稿单次保存并附带路由说明，`设置` 分块展示群信息、团队与小镇、危险操作；右侧栏 `GroupDetails` 共享同一 4 页签并保留 `材料` 页签（共 5 页签，默认 `成员与分工`）。
   - `BotsTab` 概览新增 `[data-bot-groups]`「所在群聊与岗位」卡片，展示所属普通群与本群岗位并支持一键跳转对应群详情。

## 2. 隔离真实 DSH Host 与冷重启验证

执行命令：

```bash
DSH_HOME="$PWD/.dsh-dev" node scripts/bot-town-host.mjs \
  dist/dsh-botgroup-0.7.6.tgz \
  6f94c659e4209d3860e67a91fce237189225e121d2250f4678fd02dfbac82fe8
```

实测结果（证据目录 `.dsh-dev/proactive-bot/bot-town-host-WBiE3y`）：

- 经真实 `TypertGateway` 调用 `dshBot.town/customCatalog`、`installBot`（`G07 -> researcher-1`，注入参数 `关注领域=Local AI Security`）、`previewGroup(T04)`（准确复用 `researcher-1` 并补齐 `resume-coach`、`inbox-secretary`）、`assembleGroup(T04)`：所有 10 个群组模板统一创建为标准 `mode: 'natural'`、`onDemand: true` 普通群，且默认开启全员群内直发预授权（`exportApprovals.length === 3`）；全程 0 次外部网络请求，在发送真实群消息前 0 次模型请求。
- 注册本地确定性 `LlmAdapter` 并向 `researcher-1` 写入私密记忆标记 `PRIVATE_SECRET_MEMORY_MARKER` 后在组装群连续验证 `@` 点名及不带 `@` 直接回车发送两条消息：worker 实际接收提示包含 `Group playbook`，回复直接落群且 `exportPendingCount === 0`，且未泄露 `PRIVATE_SECRET_MEMORY_MARKER`。
- 通过 `dshBot.groups/create` 创建手动协作群 `Manual Collaboration Crew`，验证 `dshBot.groups/editMembers` 更新双人岗位与 `dshBot.groups/edit` 显式传 `null` 清空 `playbook`/`starterPrompt`；验证 `captureBot`、`captureGroup`、`exportBundle`、`removeCustom`、`importBundle`，以及 Profile 重启冷恢复：`verified-cold.json` 读取 `customBots=["custom-bot-researcher-1"]`、`customGroups=["custom-group-group-e06a0b4de111531fda8d7ebf61c94db37a65329549"]`、`manualGroupId` 保留 `memberRoles=2` 且清空后的 `playbook`/`starterPrompt` 为 `undefined`、`providerCalls=0`、`host.requests()=0`。

## 3. 版本升级回归验证（`0.7.4 -> 0.7.7`）

执行命令：

```bash
# 第一个参数：已发布的 0.7.4 安装包（从 GitHub Release v0.7.4 下载并核对校验和后放到本地）
DSH_HOME="$PWD/.dsh-dev" node scripts/bot-town-upgrade.mjs \
  <path-to>/dsh-botgroup-0.7.4.tgz \
  dist/dsh-botgroup-0.7.7.tgz
```

实测结果（证据目录 `.dsh-dev/proactive-bot/bot-town-upgrade-bqbc6e`）：

- 在 `0.7.4` 基线 Profile 中预设自定义 Bot（`legacy-helper`）与既有群聊（`Legacy Group`），随后通过 `scripts/dsh plugin --profile b4-browser add` 升级至候选 `0.7.7`。
- 升级后既有 3 个 Bot 与 `Legacy Group` 原样保留；调用 `dshBot.town/customCatalog` 正常返回空自定义目录；调用 `dshBot.town/previewGroup(T05)` 自动将第 1 槽位匹配并复用升级前保留的 `assistant`（`match: "preferred"`），缺失的 `sidekick` 与 `tally` 标为 `mode: "create"` 待一键补齐；`host.requests()=0`。

## 4. Playwright Chromium 真浏览器 E2E 与双语亮/暗主题验证

执行命令：

```bash
DSH_HOME="$PWD/.dsh-dev" node scripts/bot-town-browser.mjs dist/dsh-botgroup-0.7.6.tgz
```

实测结果（证据目录 `.dsh-dev/proactive-bot/bot-town-browser-TQ3wax`）：

- **中文亮色（`zh-CN`, `light`）**：进入小镇页后「我的小镇」直接汇总显示当前已入驻阵容（`我的小镇 (3)` 与 `已点亮 3 / 126` 对齐），切入即展示 3 张已点亮卡；验证左侧栏 `Bots`、小镇标题与 `团队群组` 街区及插件页 `DSH-Bot 个人智能体` 卡片均渲染彩色三鲸图标（[BrandMark](../../packages/dsh-bot/src/client/components/BrandMark.tsx) / [icon.svg](../../packages/dsh-bot/icon.svg)）；搜索并入驻 `L02`（冰箱菜谱 Bot），落地单聊空白页 `FirstChatHint` 展示 `starterPrompt`；通过 `T05` 一键建群确认弹窗默认勾选「允许群成员在群内直接发言」，建群后原生普通群无「开始一轮（全部）」按钮；随后打开手动「新建群聊（`GroupEditor`）」，确认路由模式、`onDemand` 与成员本群岗位直接在表单外层可见、默认勾选 `data-group-auto-allow-export`，填入岗位、协作章程与开场示例并创建「手工分工测试群」。返回「群聊」单击行直接进入群详情，核验头部精简与 4 页签（`成员与分工` / `协作规则` / `活动` / `设置`），在 `成员与分工` 点击「编辑成员与分工」原位展开 `[data-roster-inline]`（0 弹窗）将首成员岗位修改为「首席统筹」并保存，在 `协作规则` 核验路由说明并单次保存新章程，在 `设置` 核验三段式卡片（`群信息` / `团队与小镇` / `危险操作`）；再切换「我的 Bots」单击该 Bot 行进入详情，核验 `[data-bot-groups]` 展示「手工分工测试群 · 首席统筹」且点击可直达群详情。
- **英文暗色（`en-US`, `dark`）**：切换至英文暗色主题并重新加载同一 Profile，计数更新为 `5 / 126 Lit` 且 `My Town (6)` 展示全部 6 项（3 个内置 + `L02` + `T05` + 手工群「手工分工测试群」）；打开左侧「Groups」列表的 `···` 更多菜单，确认仅包含 `Pin` / `Save Team to My Town` / `Delete group`（移除冗余 `Profile`）并成功点击「Save Team to My Town」弹出 `Saved to My Town` 提示；直接单击群聊行进入详情，核验 4 个英文页签（`Members & roles` / `Collaboration rules` / `Activity` / `Settings`），`Members & roles` 默认展示 `Allowed directly` 与 `首席统筹` 岗位且原位编辑可打开/取消，`Collaboration rules` 成功编辑保存暗色主题下新的 `Collaboration playbook` 出现 `Collaboration settings saved.` 提示，`Settings` 分块清晰，Bot 详情 `Groups & roles` 同步展示「手工分工测试群 · 首席统筹」；`host.requests()=0`。
- **工作区群输入框待确认队列与行内「对话」入口（`zh-CN` 亮色 & `en-US` 暗色）**：在隔离 `bot-town-export-ui` Host 通过群聊列表行内「对话」按钮（`[data-group-directory-chat]`）直接进入包含 2 条 `revision = 2` 修订私密记忆待确认回复的群聊 `Queue Layout Check`，核验 `GroupExportQueue` 自动展开 2 条 `<pre>` 预览与主/次级/始终允许按钮组、折叠后 `.exportQueueHeader` 左右贴边对齐及重展开正文预览；`host.requests()=0`。
- **右侧「材料与详情」5 页签统一与滚动（`zh-CN` 亮色 & `en-US` 暗色，520px 视口）**：点击工作区右上 `[data-group-details-opener]` 打开右侧 `[data-group-details]`，核验单一状态点（无重复）、5 页签完整渲染（`成员与分工` / `协作规则` / `活动` / `材料` / `设置`，`[role="tablist"]` 高度 `>= 34px`）、默认 `成员与分工` 直接展示 `[data-group-export-settings]`，切换至 `协作规则` 后在 520px 高视口下核验 `scrollHeight > clientHeight` 且可向下滚动至 `[data-group-collaboration-save]` 按钮；已通过图像目视核验 `zh-CN` 亮色与 `en-US` 暗色全部关键截图（含 `*-group-detail-members.png`、`*-group-detail-rules.png`、`*-group-detail-settings.png`、`*-bot-detail-groups.png`、`*-group-details-top.png` 与 `*-group-details-scrolled.png`）。

## 5. 交付清单与验收条目

| 验收项 | 状态 | 依据 |
| --- | --- | --- |
| 126 张离线卡 schema、零残缺占位符与无密钥校验 | `PASS` | `town-catalog.spec.ts` |
| 单 Bot 填表入驻、语义小鲸鱼一致性与 `FirstChatHint` 示例 | `PASS` | `town-service.spec.ts`、`town-ui.spec.tsx`、`bot-town-browser.mjs` |
| Bot Group 缺谁补谁一键组队、`playbook` 注入与私密记忆隔离 | `PASS` | `town-service.spec.ts`、`bot-town-host.mjs`、`bot-town-browser.mjs` |
| 列表点击进详情 + 行内「对话」直达 + 群详情/管理/右侧栏四标签统一 + 原位成员分工编辑 + Bot 详情「所在群聊与岗位」 | `PASS` | 92 个客户端单测、`bot-town-browser.mjs` 亮/暗双语截图目视核验 |
| 手动建群/成员管理/右侧「材料与详情」协作规则与滚动：成员岗位、按需路由、协作章程单次保存与清空 | `PASS` | `group-collaboration-ui-host.spec.ts`、`group-collaboration-ui.spec.tsx`、`bot-town-host.mjs`、`bot-town-browser.mjs` |
| 群内直发默认互信、`skill` 免窄化、多版本/提升共享谱系校验、待确认队列排版优化/自动直展与一键始终允许 | `PASS` | `egress.spec.ts`、`integration-groups.spec.ts`、`group-native-tools.spec.ts`、`group-collaboration-ui-host.spec.ts`、`group-export-queue.spec.tsx`、`group-export-review.spec.tsx`、`bot-town-browser.mjs` |
| 我的小镇完整阵容汇总、快捷「存入我的小镇」、导出/导入便携包及内置 ID 防冲突 | `PASS` | `town-service.spec.ts`、`town-ui.spec.tsx`、`bot-town-host.mjs`、`bot-town-browser.mjs` |
| 全量 `check` / `check:format` / `check:docs` / `lint` | `PASS` | 仓内门禁脚本 |
| 隔离真实 DSH Host 冷重启与 `0.7.4 -> 0.7.7` 升级回归 | `PASS` | `bot-town-host.mjs`、`bot-town-upgrade.mjs` |
| Playwright Chromium `zh-CN` 亮色与 `en-US` 暗色视觉验收 | `PASS` | `bot-town-browser.mjs` 截图目视核验 |

## 6. 复验：用 0.7.7 最终源码重新打包（2026-12-02）

第 2、4 节的 Host 与浏览器验收使用的是 r12 候选包（文件名仍为 `dsh-botgroup-0.7.6.tgz`）。为补齐最终源码的同包证据，在 `de87200`（`codex/release-0.7.7`）未改动时执行 `scripts/pnpm pack:plugin`，得到 `dsh-botgroup-0.7.7.tgz`（SHA-256 `36992f666e20ff55de279dea2ccda3c3125c12ca4db21e1bcc24a6f8a2ca9ea4`；tar 打包不逐字节可复现，因此与上文 `399b06…` 不同，内容来自同一提交），`node scripts/verify-package.mjs` 通过。

| 验收项 | 状态 | 证据目录 |
| --- | --- | --- |
| `bot-town-host.mjs`：入驻、组队、playbook 注入、私密记忆隔离、存入我的小镇、冷重启 | `PASS` | `.dsh-dev/proactive-bot/bot-town-host-nUQRCU` |
| `bot-town-browser.mjs`：`zh-CN` 亮色与 `en-US` 暗色全流程（本机 Google Chrome 无头模式，`CHROMIUM_EXECUTABLE_PATH` 指定） | `PASS` | `.dsh-dev/proactive-bot/bot-town-browser-2PLix9` |

两次运行都离线完成，`host.requests()=0`。升级回归（第 3 节）需要已发布的 0.7.4 包，本次未复跑。
