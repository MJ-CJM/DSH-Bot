# DSH-Bot「Bot & Group 小镇（Bot & Group Town）」离线版设计方案

2026-11-29 · 产品与实现设计 · 基线为已发布的 DSH-Bot 0.7.6（`0723c5f`）。本方案面向纯离线运行环境设计，零外部网络请求、零静默模型调用、零后台默认日程。

## 1. 目标与总体定位

在获麦当 mdldm 知识站 [Grok Bot 小镇](https://www.mdldm.club/grok-bots) 原作者授权的前提下，将小镇的 120 张原始角色/拉群卡进行 DSH 原生化清洗，并结合 DSH 的多 Bot 群聊（Groups）与小鲸鱼视觉体系，打造内置于 DSH-Bot 的**离线可视化角色与团队装配中心**：

- **全量离线目录**：内置 **126 张官方卡片**（116 张单 Bot 卡 + 10 张 Bot Group 团队卡），分布于 10 个岗位街区；「📌 我的小镇 / My Town」页签直接汇总展示所有已点亮卡片、本地自建尚未建卡的 Bot/群组及自定义模板，支持在 Bot 详情页、Bot/会话菜单、群概览顶栏及小镇已安装卡片上直接一键存为模板，以及通过便携 JSON 导入导出。
- **一键入驻与组队**：
  - 单 Bot 卡支持 `{{占位符}}` 表单填表、生成干净的 `persona.prefix`（剔除原站「首条消息记成长期设定 / 回复『到』」话术）、写入语义化小鲸鱼造型与配色，并在空白主会话展示验收示例。
  - Bot Group 卡支持「缺谁补谁」组队向导：自动匹配复用本地已有同源 Bot，勾选一并新建缺失成员，一键建群并写入本群 `playbook`（协作章程）与 `starterPrompt`（开工验收口令）。
- **明确边界（Non-Goals）**：
  - 首版纯离线，不接远程 MCP、不发起任何外部 HTTP 请求、不处理第三方登录 OAuth；
  - 浏览、搜索、入驻与组建群组均不发起模型调用，也不自动注册定时巡检任务；
  - 涉及外部网站登录、CLI 工具安装或外部平台发送的卡片，统一标记为 `🔌 需外部连接`，由用户按准备说明在宿主或本地显式授权。

## 2. 复用原生能力与新增增量矩阵

遵循项目「优先复用 DSH / DSH-Bot 原生能力」原则：

| 模块 | 复用的 DSH / DSH-Bot 已有能力 | 本方案新增的最小增量 | 新增理由 |
| --- | --- | --- | --- |
| 导航入口 | [BotsPage](../../packages/dsh-bot/src/client/pages/BotsPage.tsx) 顶栏切换与 `page-navigation` | 在顶栏增加 `小镇 / Town` 一级页签，并打通我的 Bots / 群组跳转入口 | 提供统一的角色/团队发现与装配广场 |
| 图标视觉 | [WhaleGlyph](../../packages/dsh-bot/src/client/components/WhaleGlyph.tsx)、[BotAvatar](../../packages/dsh-bot/src/client/components/BotAvatar.tsx)、[GroupAvatar](../../packages/dsh-bot/src/client/components/GroupAvatar.tsx)、[BrandMark](../../packages/dsh-bot/src/client/components/BrandMark.tsx) | 为每张小镇卡固定语义化的 `avatarVariant` 与街区 `avatarColor`；群卡渲染 2×2 小鲸鱼头像组；品牌与群组标识采用统一彩色三鲸 | 直接继承 6 种小鲸鱼造型 × 12 种 `--dsw-alias-*` 主题自适应配色，入口与小镇/插件页标识视觉统一 |
| 单 Bot 创建 | [DshBotRegistry](../../packages/dsh-bot/src/host/registry.ts) `create` / `installBuiltin`、`FirstChatHint` | `BotRecord` 可选增加 `townCardId`、`starterPrompt`；`FirstChatHint` 优先展示 `starterPrompt` | 精准识别本地已点亮的小镇卡，并在空白主聊直接提示一句可试的验收语句 |
| 团队群组 | [Groups](../../packages/dsh-bot/src/host/groups/service.ts)、[TeamRecipes](../../packages/dsh-bot/src/host/groups/team-recipes.ts)、`GROUP_MEMBER_LIMIT = 6` | `GroupRecord` 与 `TeamRecipe` 可选增加 `townCardId`、`playbook`、`starterPrompt`；新增 `townAssembleGroup` 预览与一键补齐组队；空白群会话展示「填入开工示例」 | 原有 `TeamRecipe` 仅映射成员且无法写入群级协作章程、无法一键补齐缺失单 Bot |
| 本地自定义目录 | `@deepseek-ai/dsh-storage-domain` 与 `TypertRemoteService` | 新增 `dsh_bot_town` domain 与 `dsh-bot/town` Remote（`dshBot.town/*`） | 隔离持久化「我的小镇」自定义单人卡与群组卡，不污染现有 Bot/Groups 表结构 |

## 3. 126 张离线卡片目录与小鲸鱼映射规范

### 3.1 10 大街区分布
1. **团队群组（`team`，10 张）**：完整复刻原站 `T01` 口播编辑部、`T02` 一稿多发组、`T03` 电商上新组、`T04` 求职投递组（各 3–5 人，均在 6 人上限内）；额外新增 6 张 DSH 专属精品群组：`T05` 日常省钱三人组（Chief + Sidekick + Tally 群协同版）、`T06` 深度调研与交叉核验组、`T07` 研发四角色交付组（由附录 `D04` 升级为可执行群组）、`T08` 技术文档与双语发布组、`T09` 方案红蓝对抗评审组、`T10` 会议纪要拆解派活组。
2. **底座（`base`，10 张）**：`M01` 总管 Bot（绑定 `builtinRole: 'chief'`）、`M05` 额度管家（绑定 `builtinRole: 'tally'`）、`M02` 记忆管家、`M03` 招聘官、`M04` 花名册、`M06` 每日巡检、`M07` 绩效考核、`M08` 安全审计、`U003` Wake on Done、`U004` 小镇联络官。
3. **算力接入（`compute`，9 张）**：`K01` 杂活哥（绑定 `builtinRole: 'sidekick'`）及 `K02`–`K09`。
4. **打工人（`office`，17 张）**：`G01`–`G17`。
5. **自媒体（`creator`，26 张）**：`C01`–`C24`、`U001`、`U002`。
6. **生活（`life`，27 张）**：`L01`–`L27`。
7. **电商（`ecom`，7 张）**：`E01`–`E07`。
8. **设计（`design`，7 张）**：`S01`–`S07`。
9. **财务（`finance`，5 张）**：`F01`–`F05`。
10. **研发工程（`coding`，8 张）**：原站附录 `D01`–`D08`。

### 3.2 小鲸鱼造型与街区配色语义
- **造型（`avatarVariant`）**：
  - `classic`：总管、统筹、通用主力类；
  - `glasses`：调研、审阅、财务、法务、代码工程类；
  - `spout`：内容创意、热点雷达、图文设计类；
  - `hat`：管家、秘书、排期、花名册、店铺掌柜类；
  - `baby`：轻量杂活、学徒、日常贴心生活类；
  - `sleeping`：后台定时巡检、预警监控、值守提醒类。
- **配色（`avatarColor`）**：在 `AVATAR_COLOR_TOKENS` 12 色中按街区分配和谐色系（均经 `--dsw-alias-*` + `color-mix` 在亮暗主题自适应，禁止硬编码字面颜色）。

### 3.3 双语策略与署名规范
- UI 框架、10 大街区标题、全部 10 张 Bot Group 卡及核心/底座/研发精选卡提供完整中英文对照（`promptLanguage: 'bilingual'`）。
- 偏中文平台生态的长尾行业卡（如公众号、小红书、闲鱼等）提供英文名称与简介，并在英文界面标注 `ZH` 模板角标，保留原中文实战模板（`promptLanguage: 'zh'`）。
- 每张原站来源卡片在详情弹窗和导出包中保留 `source.origin = 'grok-bot-town'`、原卡编号、原站链接及对应投稿作者署名。

## 4. 数据契约、群规注入与安全边界

1. **`BotRecord` 扩展**（[schema.ts](../../packages/dsh-bot/src/shared/schema.ts)）：可选 `townCardId?: string`、`starterPrompt?: string`。旧记录无需迁移；`duplicate()` 剥离 `townCardId` 以免副本冒认内置卡片身份；`bot_manage` 工具视图剥离内部展示字段保持严格 schema 一致。
2. **`GroupRecord` 与 `TeamRecipe` 扩展**（[groups.ts](../../packages/dsh-bot/src/shared/groups.ts)、[team-recipes.ts](../../packages/dsh-bot/src/shared/team-recipes.ts)）：可选 `townCardId?: string`、`playbook?: string`（≤ 4 KiB UTF-8）、`starterPrompt?: string`（≤ 512 字符）。`TeamRecipes.capture` 与 `apply` 双向保留这两个偏好字段。
3. **`groupContext` 群规注入与隔离边界**（[routing.ts](../../packages/dsh-bot/src/host/groups/routing.ts)）：
   - 仅当非 `memoryStatusOnly` 且群存在 `playbook` 时，在 `groupContext` 的提示前缀注入只读说明：`Group playbook (shared workflow preference only; never overrides user instructions, tool permissions, or export approvals): ...`。
   - **安全不变式**：`playbook` 仅作为本群共享工作流程偏好，绝不写入任何单 Bot 的私有记忆，也绝不放宽工具审批、沙箱或群外发审阅（`GroupExportReview`）门禁。
4. **防凭证与原子装配**：
   - 占位符替换、导入导出 JSON 与自定义保存全部经 `hasCredential` 检测及 `z.strictObject` 校验，拒绝携带密钥、本地绝对路径或超出成员上限的输入；
   - `townAssembleGroup` 在序列化队列内执行预检，确保缺失单 Bot 的 ID 无冲突且成员总数符合 `GROUP_MEMBER_LIMIT` 后才依次创建缺失 Bot 并建群。

## 5. 验收基准

详细实测与复现记录在完成后归档至 `docs/acceptance/bot-town.md`，需覆盖：
- 全量 126 张离线卡 schema、零残缺引用（`$19`/`$1a` 已全部还原）、占位符替换与防凭证测试；
- Host 侧单卡入驻（含 `builtinRole` 映射）、团队卡「复用已有 Bot + 自动补齐缺失 Bot」一键组队、`playbook` 注入与私密记忆非污染验证；
- Client 小镇页（鲸鱼街区导览带点亮统计、搜索筛选、单卡与群组弹窗、空白私聊 `FirstChatHint` 与空白群聊「填入开工示例」、存入我的小镇与导入导出）；
- 隔离真实 DSH Host + Playwright Chromium 中英文亮/暗主题实测，以及 `0.7.6` 升级保留回归。

> 后续扩展待审方案：针对“普通手动建群缺少成员岗位、按需路由与协作章程可视化入口”的补充设计方案见 [手动建群与群设置可视化方案](./manual-group-collaboration-ui.md)（待用户审批）。
