# DSH-Bot 全量检查报告（2026-12-02）

本报告记录对当前项目全部代码与功能的一次整体检查：缺陷、易用性问题和工程风险。对应的优化方案与待审批决策见 [优化方案（待审批）](../design/optimization-proposal-2026-12-02.md)。

## 1. 范围、方法与证据等级

- **基线**：`codex/release-0.7.7` 的 `de87200`（插件 `0.7.7`）。报告写在分支 `docs/project-review-2026-12-02` 上，代码未改动。
- **范围**：Host（Bot 注册表、主会话、记忆与数据流、群聊、Bot 互发消息、Supergroup、主动跟进、连接器／通知／IM、小镇）、Client 全部页面，以及文档和验收记录。0.7.7 新增代码逐行阅读；更早且经过 #55–#67 多轮加固的模块以子系统抽查和风险模式扫描为主。
- **静态检查**：`scripts/pnpm install --frozen-lockfile` 和 `scripts/pnpm check` 全部通过。269 个测试文件中，2379 个测试通过、3 个预期失败、0 个失败；lint 0 错误、380 条警告。`check:docs`、`check:format`、`check:tooling` 通过（tooling 85 个通过、1 个因缺少官方 rc.3 包跳过）。
- **运行验证**：用 DSH 0.2.2-rc.5 CLI 在 `.dsh-dev/review/` 下启动隔离 Host，加载当前源码构建；模型换成离线回显替身，没有真实模型调用，也没有外部网络请求。在内置浏览器（中文、暗色、1360×860）里实际走了以下流程：Bots 列表、Bot 详情、新建 Bot、新建群聊、群内发消息、群管理四页签、高级设置（连接器／通知／IM）。
- **复现脚本**：小镇导出→导入的往返，以及群聊按需选人路由，各用一段直接调用构建产物 `lib/` 的 Node 脚本复现，结果写在对应条目里。
- **证据等级**：
  - **已复现**：实际运行得到了问题结果；
  - **代码确认**：读代码能确定行为，没有单独跑；
  - **待实测**：风险推断，需要测量后才能下结论。

## 2. 总体结论

Host 的生命周期管理、串行队列、身份核对（`botCreatedAt` 生日）、日志脱敏和错误码体系都很扎实。Client 普遍使用 epoch／alive 守卫来防竞态。测试覆盖面也大。没有发现会损坏数据或越权的高危问题。

问题主要集中在四处：

1. **0.7.7 小镇的数据质量和导入导出闭环**：模板参数转换有误，导出的文件导不回去。
2. **群聊默认路由的成本和直觉**："按需选人"匹配不到时退回全员回复，模型调用次数按成员数成倍增加。
3. **宿主侧文案不跟随界面语言**，再加上英文界面缺翻译。
4. **表单和设置里实现细节外露、步骤冗余**，最明显的是新建群聊的强制勾选和过长的表单。

## 3. 问题总表

严重度：**高** = 会产生错误结果或流程走不通；**中** = 明显影响体验或成本；**低** = 局部或边缘情况。

| ID | 严重度 | 模块 | 问题 | 证据 |
| --- | --- | --- | --- | --- |
| B1 | 高 | 小镇 | "我的小镇"导出的 JSON 原样导入必定失败 | 已复现 |
| B2 | 高 | 小镇 | 模板参数把"示例值"当成字段名和默认值；留空时 `{{…}}` 原样写进人设 | 已复现 |
| B3 | 中 | 群聊 | 按需选人对常见中文说法匹配不上，退回全员回复，模型调用 ×N | 已复现 |
| B4 | 中 | 小镇 | 删除自定义卡没有确认，也不处理失败 | 代码确认 |
| B5 | 中 | i18n | 内置角色职责正文、群预设名、小镇"存为模板"的文案语言不跟随界面 | 已复现 + 代码确认 |
| B6 | 低 | 小镇 | 自定义卡的写操作不走串行队列，导入不是原子操作 | 代码确认 |
| B7 | 低 | 小镇 | 人设改过后再改参数不会联动；错误提示一律是"操作未能完成" | 代码确认 |
| B8 | 低 | 小镇 | 一键组队每次点击都换新 operationId，响应丢失后重试只看到"冲突" | 代码确认 |
| B9 | 低 | 小镇 | 仅凭 Bot ID 相同就判定"已点亮"或自动复用，可能套到无关 Bot | 代码确认 |
| U1 | 中 | 群聊 | 新建群必须勾选"新成员可看到群内已有历史"，但新群并没有历史 | 已复现 |
| U2 | 中 | 群聊 | 新建群表单一次性展开全部高级项，术语多，主按钮叫"保存" | 已复现 |
| U3 | 低 | 群聊 | 群聊列表为空时同一句提示出现两次，"新建群聊"入口不显眼 | 已复现 |
| U4 | 低 | 群聊 | 多个成员回复时，每条回复都重复引用同一条用户问题 | 已复现 |
| U5 | 中 | 全局 | 面向用户的界面暴露实现细节：源码提交哈希、`persona.prefix`、原始枚举、绝对路径 | 已复现 |
| U6 | 低 | 设置 | 宿主不支持 IM 时，"IM 渠道"仍是一级标签页 | 已复现 |
| U7 | 中 | 小镇 i18n | 71/116 张单 Bot 卡只有中文人设；129 个参数全部没有英文标签 | 已复现 |
| E1 | 中 | 验收文档 | 0.7.7 的 Host／浏览器验收用的是 r12 候选包；文档里写死他人机器的绝对路径 | 代码确认 |
| E2 | 低 | 文档 | `architecture.md` 标题仍是 0.3.0，缺少 0.4 以后的架构总览 | 代码确认 |
| E3 | 低 | 工程 | lint 有 380 条警告，新代码还在增加非空断言 `!` | 已复现 |
| E4 | 低 | 性能 | 每次轮询都对每个 Bot 串行解析主会话，成本随 Bot 数量线性增长 | 待实测 |
| E5 | 低 | Supergroup | 几处状态回写失败被静默吞掉，没有日志 | 代码确认 |

## 4. 缺陷详情

### B1 小镇导出的 JSON 无法再导入（高，已复现）

- **现象**：在"我的小镇"点「导出 JSON」，导出的 ID 包含已点亮的内置卡（[TownPage.tsx](../../packages/dsh-bot/src/client/pages/TownPage.tsx) 第 183–186、242–247 行）。全新安装后默认三人组的 M01／K01／M05 就已经是点亮状态。在"全部"页签导出则会带上全部 126 张内置卡。
- **原因**：导入前对每张卡调用 `assertCustomIdAvailable`，遇到内置 ID 就抛 `conflict`，整包导入失败（[town/service.ts](../../packages/dsh-bot/src/host/town/service.ts) 第 129–133、552–560 行）。Client 只显示"操作未能完成"。
- **复现**：对 `['M01','K01','M05']` 调用 `exportBundle` 再 `importBundle`，结果是 `dsh-bot/conflict`。
- **旁证**：[README](../../README.md) 第 67 行要求用户手动编辑 JSON、删掉内置卡后再导入，等于把缺陷转嫁给了用户。另外，同 ID 的自定义卡导入时会被静默覆盖，没有任何预览。

### B2 小镇模板参数把示例当字段名和默认值（高，已复现）

- **数据**：内置卡共有 129 个参数。其中：
  - 124 个的 `key` 和 `label` 完全相同；
  - 44 个的标签本身就是示例，例如"比如 偏辣、少油""2 人""2027-05-01"；
  - 37 个把示例值设成了默认值；
  - 87 个没有默认值，分布在 47 张卡上；
  - 没有一个提供 `labelEn`。
- **后果一**：用户不改字段时，示例会被当成真实偏好写进长期人设。例如 L02 冰箱菜谱会默认写入"忌口／过敏：不吃香菜、海鲜过敏"，G09 会默认写入"20k"的薪资条件（[town-catalog.ts](../../packages/dsh-bot/src/shared/town-catalog.ts) 第 3379 行起）。
- **后果二**：没有默认值的参数留空时，`substituteTownParams` 保留占位符原文（[town.ts](../../packages/dsh-bot/src/shared/town.ts) 第 259 行起），人设里会出现 `{{2 人}}`。提交按钮也不拦截（[TownInstallModal.tsx](../../packages/dsh-bot/src/client/pages/TownInstallModal.tsx) 第 83–99 行）。仓库自带的截图 [zh-install-bot.png](../screenshots/bot-town/zh-install-bot.png) 里就能看到"几个人吃：{{2 人}}"。
- **后果三**：表单标签显示的是示例而不是字段含义，比如第一个输入框的标题是"2 人"，用户不知道要填什么。

### B3 群聊按需选人召回率低，退回全员回复（中，已复现）

- **机制**：普通自然群默认开启"本地按需选人"。它用成员的 Bot ID、本群岗位、名称和简介，与消息做中文二元组（相邻两字）重合匹配；匹配不到时回退原路由，自然群的原路由是全员回复（[routing.ts](../../packages/dsh-bot/src/host/groups/routing.ts) 第 18–34、52 行）。
- **复现**：三名成员分别是"写作教练"（无简介）、默认的总管和额度管家。

  | 消息 | 结果 | 模型调用 |
  | --- | --- | --- |
  | 帮我写一个周会开场白 | 未命中，全员回复 | 3 |
  | 帮我润色一下这段文案 | 未命中，全员回复 | 3 |
  | 查一下刚才的用量 | 未命中，全员回复（额度管家没被选中） | 3 |
  | 请写作教练润色这段话 | 命中写作教练 | 1 |
  | 这单用了多少 token | 命中额度管家 | 1 |

- **实测**：在浏览器里发"帮我写一个周会开场白"，两名成员都回复了。用户以为是"按需选一位"，实际是全员回答；群越大，成本和重复内容越多（上限 6 人）。

### B4 删除自定义卡没有确认，也不处理失败（中，代码确认）

[TownPage.tsx](../../packages/dsh-bot/src/client/pages/TownPage.tsx) 第 540、671 行写的是 `void town.removeCustom(id).then(...)`：

- 点一下就永久删除，没有确认；
- 没有 `catch`，失败时 Promise 拒绝无人处理，用户也看不到任何提示。

项目里其他删除操作（删 Bot、删群）都有确认对话框，这里不一致。

### B5 宿主侧文案语言不跟随界面（中）

- **默认三人组**：首装种子调用 `builtinTeam()` 时没有传语言，默认 `zh`（[lifecycle.ts](../../packages/dsh-bot/src/host/registry/lifecycle.ts) 第 213 行，[builtin-seed.ts](../../packages/dsh-bot/src/host/registry/builtin-seed.ts) 第 7 行）。列表和详情里的名称、简介会按界面语言显示（`builtinName`、`builtinDescription`），但 Bot 详情里的「当前职责」直接显示存储的中文人设，英文用户看到的是中文正文。（代码确认；初稿把影响写成名称和人设都是中文，实施时复查后已更正）
- **群预设名**：由 Host 进程的系统语言决定，与界面语言无关（[roots.ts](../../packages/dsh-bot/src/host/groups/roots.ts) 第 16–17 行）。隔离 Host 下，中文界面的群标题旁显示英文 "Group chat"。界面语言和系统语言不一致的用户都会遇到。（已复现）
- **小镇"存入我的小镇"**：默认开场示例只有中文；群卡默认简介是中文，还把原始枚举 `natural` 直接拼进文案；默认协作章程却是英文（[town/service.ts](../../packages/dsh-bot/src/host/town/service.ts) 第 430、493–501 行）。（代码确认）

### B6 自定义卡写操作不走串行队列（低，代码确认）

`installBot` 和 `assembleGroup` 走 `this.queue`，但 `captureBot`、`captureGroup`、`saveCustom*`、`removeCustom`、`importBundle` 都直接写 domain（[town/service.ts](../../packages/dsh-bot/src/host/town/service.ts) 第 419–560 行）：

- 它们与 `close()` 没有先后约束，卸载期间可能写入已关闭的存储；
- `importBundle` 逐张写入，中途失败会留下部分导入的结果。

### B7 入驻弹窗的联动和错误提示（低，代码确认）

- **联动**：用户一旦手动改过人设文本框（第 54、178 行），之后再改参数，人设预览不再更新，界面也没有提示。实际提交的是改过的人设，参数修改等于没生效。
- **错误提示**：ID 格式不对、包含疑似密钥、ID 冲突以外的失败，全部显示同一句"操作未能完成，请检查输入参数并确认不包含密钥内容"（第 98、208 行；[TownPage.tsx](../../packages/dsh-bot/src/client/pages/TownPage.tsx) 第 256、266、276、291 行）。导入失败时，用户无从判断是文件格式问题、和内置卡冲突，还是含有密钥。

### B8 一键组队的重试语义（低，代码确认）

[TownGroupModal.tsx](../../packages/dsh-bot/src/client/pages/TownGroupModal.tsx) 第 150 行每次提交都生成新的 operationId。如果第一次请求其实已经成功、只是响应丢了，再点一次会因为新建 Bot 的 ID 已存在而报"ID 已存在"。用户会误以为失败，实际群和 Bot 都已经建好。

### B9 点亮判定和自动复用过于宽松（低，代码确认）

- **点亮**：`matchInstalledBot` 只要用户的 Bot ID 等于卡片的 `suggestedBotId`，就把卡片显示为已点亮（[TownPage.tsx](../../packages/dsh-bot/src/client/pages/TownPage.tsx) 第 45–52 行）。
- **复用**：组队预览按 `preferredBotId` 自动复用同 ID 的 Bot（[town/service.ts](../../packages/dsh-bot/src/host/town/service.ts) 第 240–243 行）。

用户自建的、ID 恰好叫 `writer` 或 `researcher` 的 Bot，会被当作小镇角色计入点亮，或被直接拉进团队岗位。预览里可以改，但默认选择不对。

## 5. 易用性问题（运行中观察）

### U1 新建群也要确认历史可见（中）

新建群的输入 schema 要求 `historyConfirmed: z.literal(true)`（[groups.ts](../../packages/dsh-bot/src/shared/groups.ts) 第 208 行）。表单因此必须勾选"我确认新成员可看到群内已有历史"才能保存（[GroupsPanel.tsx](../../packages/dsh-bot/src/client/components/GroupsPanel.tsx) 第 401–403、602–611 行）。

新群没有任何历史，这个勾选纯属多余，用户也看不懂为什么需要。小镇一键组队会自动带上这个确认（[town/service.ts](../../packages/dsh-bot/src/host/town/service.ts) 第 394 行），两条建群路径的行为不一致。

### U2 新建群表单过长（中）

一张表单同时展开以下内容：

- 群名、成员（每位成员还有岗位输入框和上移／下移／移除按钮）；
- 工作区，以及"创建后不能更改"的说明；
- 三种路由模式；
- 按需选人开关，附带"无匹配或选择失败时使用原有路由，不调用决策模型"的实现说明；
- 协作章程；
- 群内直发权限；
- 历史可见确认。

主按钮是"保存"而不是"创建群聊"。普通用户只想"选几个 Bot 建个群"，却要读完整页说明。

### U3 群聊空状态（低）

列表为空时，"创建一个群聊，让多个 Bot 共同讨论。"在左侧目录和右侧主区各出现一次（[GroupDirectory.tsx](../../packages/dsh-bot/src/client/components/GroupDirectory.tsx) 第 164 行，[GroupsPanel.tsx](../../packages/dsh-bot/src/client/components/GroupsPanel.tsx) 第 242 行）。"+ 新建群聊"只是一个弱样式的文字按钮。

### U4 群回复重复引用同一个问题（低）

用户的问题就在上方紧挨着，每位成员的回复卡片里还要再引用一次"你：帮我写一个周会开场白"。两人回复就重复两次，六人就是六次，占用了大量纵向空间。

### U5 实现细节外露（中）

- **高级设置 → IM 渠道**：直接展示"要求的 dsh-im 源码提交: <哈希>"和"fake 合同测试不代表平台收件或无回退处理已通过"（[CollaborationPanel.tsx](../../packages/dsh-bot/src/client/components/CollaborationPanel.tsx) 第 254 行，`im.pin`、`im.gateHint`）。
- **小镇入驻弹窗**：
  - 标签写着"长期人设预览（persona.prefix，可按需微调）"；
  - "Bot ID"作为第一个必填字段；
  - 来源显示原始枚举"来源：grok-bot-town"，而不是"麦当 · Grok Bot 小镇"。
- **群详情头部**：显示工作区的绝对路径（[GroupOverview.tsx](../../packages/dsh-bot/src/client/components/GroupOverview.tsx) 第 300 行）。默认共享工作区应该显示"Bot 共享工作区"。
- **群表单**：有"临时禁用的成员仍占名额"之类面向实现的说明。

### U6 不可用功能占用一级入口（低）

宿主没有安装 dsh-im 时，IM 渠道仍是高级设置里的一个标签页，点进去只有"不能使用"和技术详情。

### U7 小镇英文体验（中）

- 116 张单 Bot 卡中有 71 张只有中文人设（`promptLanguage: 'zh'`），英文界面只加了一个 ZH 角标；
- 129 个参数没有一个提供 `labelEn`，英文界面的填表标签全是中文。

## 6. 工程与文档

- **E1 验收记录**：
  - [bot-town 验收](../acceptance/bot-town.md) 第 44、74 行的 Host 和浏览器 E2E，用的是 r12 候选包（文件名还叫 `dsh-botgroup-0.7.6.tgz`）。最终 0.7.7 包（SHA `399b06…`）只跑了 0.7.4→0.7.7 升级回归和包校验。文档声明两者只差 README 和版本号，但最终包没有复跑浏览器验收。
  - 第 60 行写死了 `/Users/chenjiamin/...`，换一台机器无法照抄执行。
- **E2 架构文档**：[architecture.md](../architecture.md) 第 1 行标题仍是"0.3.0"。群聊、数据流审批、Supergroup、主动跟进、小镇的设计分散在 `docs/design/` 和各期验收文档里，没有一份当前版本的总览。
- **E3 lint**：0 错误、380 条警告，主要是非空断言 `!` 和 CSS 选择器优先级。0.7.7 新代码仍在增加 `!`，例如 [RosterManagement.tsx](../../packages/dsh-bot/src/client/components/RosterManagement.tsx) 第 165、167 行。
- **E4 轮询成本（待实测）**：
  - Client 每 5–30 秒轮询一次 `status()` 和 `listActivity()`。
  - Host 处理每次轮询时，都会对每个 Bot 走两次注册表队列，并串行解析一次主会话（`sessionPersistence.stat`、身份核对）。见 [registry.ts](../../packages/dsh-bot/src/host/registry.ts) 第 174–198、296–318 行，[main-session.ts](../../packages/dsh-bot/src/host/main-session.ts) 第 270–334 行。
  - 小镇让"一次装十几个 Bot"变得很容易，这部分成本会随 Bot 数量线性增长。建议用 30／60 个 Bot 实测轮询耗时，再决定是否做批量接口或缓存。
- **E5 静默失败**：[collaboration.ts](../../packages/dsh-bot/src/host/supergroup/collaboration.ts) 第 248、264、266 行把协作状态回写失败 `.catch(() => {})` 吞掉了。一旦回写失败，记录可能一直停在中间状态，排障时没有任何日志线索。

## 7. 做得好的地方（建议保持）

- 所有注册和资源都纳入 `ctx.effect`；卸载时先拒绝新操作、排空队列，再关闭存储，顺序一致。
- 用 `botCreatedAt` 区分同 ID 重建的 Bot，防止旧会话、旧授权串到新 Bot。
- 日志统一使用 `redactedErrorMetadata` 脱敏；错误码按输入、身份、并发、服务故障分类。
- Client 的读请求普遍用 epoch／alive 守卫防止迟到响应覆盖新数据，并在 StrictMode 下有回归测试。
- 中英 locale 键集合完全一致（各 2274 个），Client 代码里没有硬编码的中文 UI 文案。

## 8. 本次没有覆盖的内容

- 真实付费模型下的回复质量、工具审批交互和真实 token 费用；
- 英文界面和亮色主题的实际走查（英文问题来自代码和数据统计）；
- 主动跟进、Supergroup 自动组队、记忆合并和遗忘的完整运行流程（只读了代码）；
- 多 Host 进程、强杀恢复、大数据量（数百个 Bot 或群）下的性能。

## 附：复现脚本要点

```js
// B1：内置卡往返
const bundle = await town.exportBundle({ ids: ['M01', 'K01', 'M05'] });
await town.importBundle(bundle); // → dsh-bot/conflict

// B3：按需选人（names/descriptions 与 turns.ts 的传参一致）
selectOnDemand({ mode: 'natural', onDemand: true, memberRoles: [] }, members, '帮我润色一下这段文案', [], undefined, false, 6, descriptions);
// → strategy: fallback, reason: no-match, plannedCalls: 3
```

## 9. 实施结果（2026-12-02）

本报告的问题已按[优化方案](../design/optimization-proposal-2026-12-02.md)第 6 节实施，B5 的群根 preset 名暂缓（原因见方案）。修复、测试与运行验证见[复查改进验收](../acceptance/review-2026-12-02.md)。
