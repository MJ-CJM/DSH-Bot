# 手动建群与群设置：岗位分工、按需路由与协作章程可视化方案

> 状态：**已实施（`r6`，沿用方案默认选项）** —— 手动建群的发言模式、成员本群岗位（64 字上限）、群协作章程、开场示例及群详情/设置编辑清空能力已落地并通过全量单测、隔离真实 DSH Host 与双语浏览器端到端验证。

- 记录日期：2026-11-30（`r6` 实施完成）
- 关联基线：`feat/bot-town`（基于 `main` `0723c5f`，DSH-Bot v0.7.6）
- 关联方案：[Bot & Group 小镇离线版设计方案](./bot-town.md)

---

## 1. 问题现象与根因盘点

在通过「Bot & Group 小镇」一键创建 `T06 深度调研与交叉核验组` 后，用户在群聊发送普通问题（未显式 `@`）时，群聊自动按 `selectOnDemand` 命中首棒成员 **`总管 Bot（调研统筹）`**，并由总管通过 `group_message` 将专项检索任务派发给 **`深度调研 Bot`** 协同作答。而用户此前在普通群聊自己手动建群时从未感知到这套分工与协作能力。

经逐层核对源码，原因并非“小镇独享私有能力”，而是 **Host 底层早已具备按需路由与点名接力，但手动建群 / 管群的前端界面缺少设置入口**：

| 维度 | 底座已有能力 | 手动建群 / 管群 UI 的实际缺口 |
| --- | --- | --- |
| 按需路由开关 | `selectOnDemand`（[routing.ts](../../packages/dsh-bot/src/host/groups/routing.ts#L4-L35)）：在 `mode === 'natural'` 且 `onDemand === true` 时，零模型调用地按用户问题关键词与成员 `botId + 岗位(role) + description` 匹配打分，挑最高分（并列取靠前顺位）成员先答 | [GroupEditor](../../packages/dsh-bot/src/client/components/GroupsPanel.tsx#L419-L437) 将 `mode` 和 `onDemand` 折叠在 `<details>`「高级」里，默认不展开看不到；历史未设置 `onDemand` 的老群默认为关闭（全员回答） |
| 成员本群岗位词 | `groupCreateSchema`、`groupEditSchema`、`groupRecordSchema`（[groups.ts](../../packages/dsh-bot/src/shared/groups.ts#L47-L71)）均支持 `memberRoles`（每人至多 64 字符的本群岗位描述） | `GroupEditor`（新建群）只能勾选 Bot 和调上下顺位，没有 `memberRoles` 输入框；[RosterManagement](../../packages/dsh-bot/src/client/components/RosterManagement.tsx#L160-L248)（管理成员弹窗）仅支持增删与调序，且 `groupMemberEditSchema` 未携带 `memberRoles`；此前唯一的隐藏入口是去 [TeamRecipes](../../packages/dsh-bot/src/client/components/TeamRecipes.tsx#L104-L113) 展开「高级」手改 JSON |
| 群协作章程与开场示例 | `groupRecordSchema` 支持 `playbook`（`GROUP_PLAYBOOK_MAX_BYTES = 4096`）和 `starterPrompt`（`GROUP_STARTER_MAX_CHARS = 512`），由 `groupContext`（[routing.ts](../../packages/dsh-bot/src/host/groups/routing.ts#L70-L76)）在每次群轮次作为只读协作偏好注入成员上下文 | 手动建群表单 `GroupEditor` 与群管理页 [GroupOverview](../../packages/dsh-bot/src/client/components/GroupOverview.tsx#L277-L300) 的 `settings` 页签完全没有展示或编辑 `playbook` / `starterPrompt` 的入口 |
| 清空与更新语义 | [GroupMembers](../../packages/dsh-bot/src/host/groups/members.ts#L167-L257) 的 `edit` / `saveEdit` 支持在 `groupEditSchema` 中更新 `playbook` 与 `starterPrompt` | `groupPlaybookField` / `groupStarterField` 当前要求 `.min(1)`，且 `saveEdit` 对 `undefined` 保留原值（`...record`），导致用户日后无法通过编辑表单把已设章程或示例“清空还原” |

---

## 2. 设计原则（复用优先 & 渐进披露）

1. **100% 复用既有宿主机制**：继续使用现有 `groups` 存储表、`selectOnDemand` 零 Token 本地路由、`groupContext` 只读注入与 `group_message` 群内接力（[concurrent.ts](../../packages/dsh-bot/src/host/groups/concurrent.ts#L24-L74)），**不新建数据表，不新增额外决策模型调用**。
2. **渐进披露，保持简单建群零负担**：
   - 默认仍然只需填群名（可留空自动生成）+ 勾选 ≥ 2 位成员 + 勾选历史同意即可直接创建，新群默认即开启 `natural + onDemand`。
   - 成员本群职责（`memberRoles`）、群协作章程（`playbook`）、开场示例（`starterPrompt`）均作为**可选增强项**，不填也能正常建群；填写后立即生效于 `selectOnDemand` 路由与群内协同。
3. **样式与双语契约**：严格沿用 `--dsw-alias-*` 主题 token 与原生 Primitives，不引入硬编码颜色；`locale/zh.json` 与 `locale/en.json` 同步补全同一组键。
4. **安全与不可变边界**：`playbook` 与 `memberRoles` 仍仅作协作偏好参考，**不写入单 Bot 私有记忆，不放宽工具权限与外发审核（`GroupExportReview`）**；在 Supergroup 自动协作群上保持既有受管只读限制，不开放手动覆盖成员/岗位。

---

## 3. 完整改动方案（4 个模块，审批后分步实施）

### 模块 A：手动新建群表单可视化（`GroupEditor`）
目标文件：[GroupsPanel.tsx](../../packages/dsh-bot/src/client/components/GroupsPanel.tsx#L265-L507)

1. **路由模式摘要可见化**：
   - 在表单主体（无需展开深层折叠）以简洁说明 + 下拉/开关展示当前发言规则，默认选中 `自然分工（natural）` + `按问题自动选择相关发言者（onDemand: true）`；切换到 `按顺序轮流（round-robin）` 或 `仅 @ 点名（mention）` 时隐藏或禁用 `onDemand` 复选框并给出明确说明。
2. **已选成员列表中直接填写「本群岗位（可选）」**：
   - 在已选成员排序列表 `<ol>` 的每一行旁边增加紧凑输入框（上限 64 字符，匹配 [groups.ts](../../packages/dsh-bot/src/shared/groups.ts#L47) `groupRoleSchema`）：
     - 标签/占位示例：`本群岗位 / 分工关键词（可选，如：调研统筹、反例核验）` / `Group role (optional, e.g. Lead, Fact-checker)`；
     - 下方保留排位提示（中英文清晰告知：`不点名直接发问时，将按问题与岗位/简介的关键词自动选最高分成员先答；同分时优先唤醒排在前面的成员`），并可与现有「上移 / 下移 / 移除」按钮配合调整首棒优先级。
   - 表单提交时：过滤空白值，组装 `memberRoles: [{ bot, role }]` 随 `create` 请求一并提交给 Host；未填任何岗位时不传该字段，保持向后兼容。
3. **协作设置折叠区（可选填写 `playbook` & `starterPrompt`）**：
   - 在表单内提供可选折叠/扩展区块「团队章程与开场示例（可选）」：
     - **群协作章程（`playbook`）**：多行文本框，提示上限 4096 UTF-8 字节（`GROUP_PLAYBOOK_MAX_BYTES`），附一行温和占位说明（如“先拆题 → 再查出处 → 最后核查；直接群内答复”）；
     - **开场提问示例（`starterPrompt`）**：单行输入框，上限 512 字符（`GROUP_STARTER_MAX_CHARS`），空群首次打开时可一键填入草稿框。
   - **前端实时长度校验**：超出 4096 字节或 512 字符时就地提示并禁用保存按钮，不等待 RPC 报错。

### 模块 B：成员岗位展示与「管理成员」弹窗编辑（`GroupOverview` + `RosterManagement`）
目标文件：[GroupOverview.tsx](../../packages/dsh-bot/src/client/components/GroupOverview.tsx#L86-L119)、[RosterManagement.tsx](../../packages/dsh-bot/src/client/components/RosterManagement.tsx#L160-L248)

1. **在两个成员列表位置展示本群岗位**：
   - **群主管理页「成员」tab（`GroupMembersView`）**与**右侧详情栏「成员」tab（`GroupMembersList`）**：当 `view.group.memberRoles` 存在该成员岗位时，在成员名称行（或描述首行）渲染紧凑的「本群岗位」标签徽标（如 `岗位：调研统筹` / `Role: Research Lead`），使成员在本群与个人资料解耦的分工一目了然。
   - 空/普通无岗位老群不渲染多余占位，界面零膨胀。
2. **「管理成员」弹窗支持同时编辑每位成员岗位（`RosterManagement`）**：
   - 当前目标名单行旁除了「上移 / 下移 / 移除」，增加本群岗位输入框（`maxLength={64}`）。
   - 「有变化（`dirty`）」与「保存（`save`）」判定纳入 `memberRoles` 对比：
     - 若**仅修改成员顺序或本群岗位、未新增成员**，无需勾选「确认新成员可见群历史」，直接可点击保存；
     - 若**新增了成员**，仍强制要求勾选历史共享确认并展示 `MemberChangeReview`，安全边界丝毫不减；
     - 全程继续复用现有 `useRosterSave` 幂等 `operationId` 与断网收据回查（`getMemberEditResult`）状态机。

### 模块 C：群「设置」页支持在线查看与修改协作规则（`GroupOverview` `settings`）
目标文件：[GroupOverview.tsx](../../packages/dsh-bot/src/client/components/GroupOverview.tsx#L277-L300)

1. **完整可编辑表单（普通非归档群，非 Supergroup）**：
   - 替换原先仅零散放置 1 个 `onDemand` 复选框的区域，提供统一的「分工与协作设置」区块（支持右侧详情抽屉与群管理页两个挂载位置，保留各自紧凑排版）：
     - **发言方式（`mode`）**：`natural` / `mention` / `round-robin` 下拉切换；
     - **按需路由（`onDemand`）**：`mode === 'natural'` 时可勾选/取消；
     - **群协作章程（`playbook`）**：多行文本框，支持查看小镇带入的预设章程或自行编写，支持清空后保存删除；
     - **开场提问示例（`starterPrompt`）**：单行输入框，支持修改或清空保存；
     - 右侧详情抽屉与完整设置页均接入现有 `useSettingsNavigation`（未保存草稿离开确认保护 `SettingsDrafts`），与 `expectedRevision` / `expectedMembershipRevision` CAS 并发控制配合，防冲突覆盖。
2. **保留原有危险操作与导出审查设置位置**：`GroupExportSettings`（外发审查）、「保存团队配方 / 归档 / 删除群」保持原位置不变。

### 模块 D：Shared Schema、Host 更新语义与配方/小镇兼容
目标文件：[groups.ts](../../packages/dsh-bot/src/shared/groups.ts#L201-L238)、[members.ts](../../packages/dsh-bot/src/host/groups/members.ts#L167-L257)、[team-recipes.ts](../../packages/dsh-bot/src/host/groups/team-recipes.ts#L16-L36)、[town/service.ts](../../packages/dsh-bot/src/host/town/service.ts)

1. **`groupMemberEditSchema` 增加可选 `memberRoles`**：
   - 在 `groupMemberEditSchema` 加入 `memberRoles: groupRoleSchema.optional()`；
   - Host `GroupMembers.editMembers` 将 `memberRoles` 传入 `saveEdit`，复用既有重复 Bot 校验（成员列表未包含的 Bot 或重复条目均抛 `dsh-bot/invalid`）与 `requestDigest` 幂等校验。
2. **`groupEditSchema` 与 `saveEdit` 支持显式清空 `playbook` / `starterPrompt`**：
   - 将 `groupEditSchema` 中的 `playbook` 与 `starterPrompt` 放宽为 `.nullable().optional()`（允许传入 `null` 表示清除），`groupRecordSchema` 自身保持持久化字段为干净的 `string | undefined`（绝不写入 `null` 或空串）；
   - 在 `saveEdit` 中：
     - 解构移除旧 `playbook` / `starterPrompt` 还是分三种情况处理？精确语义为：
       - 请求字段为 `undefined`：**保留**原群的 `g.playbook` / `g.starterPrompt`（保障老版调用方如仅改 `mode` 或 `members` 不会误清章程）；
       - 请求字段为 `null`：**清除**该字段；
       - 请求字段为非空合法字符串：**更新**为新值。
   - **细节收益**：顺手修复当前 `GroupOverview.tsx` 第 289 行切换 `onDemand` 调 `edit` 时虽保留旧值但无法在表单清除的限制，同时确保切换 `onDemand` 单独保存不会误删已有 `playbook` / `starterPrompt` / `memberRoles`。
3. **团队配方 &「我的小镇」双向继承**：
   - [TeamRecipes.capture](../../packages/dsh-bot/src/host/groups/team-recipes.ts#L16-L36) 与 `TownService.captureGroup` 已支持提取 `memberRoles`、`playbook`、`starterPrompt`（待实施时补充单测确认用户在手动建群设置的职责与章程能完整存入「我的小镇」或导出配方 JSON）。

---

## 4. 待用户拍板的 3 个小问题（审批确认点）

1. **新建群表单字段放置方式**：是否同意把「成员本群岗位」直接放在已选成员顺序行内（每行一个紧凑单行输入框），而把「群协作章程（`playbook`）」与「开场示例（`starterPrompt`）」放在可展开的「协作与高级设置」面板中，从而保持简单建群页面清爽？
2. **「成员本群岗位」字数上限**：当前 Host schema（[groups.ts](../../packages/dsh-bot/src/shared/groups.ts#L47)）已锁定上限 `64` 字符，足够写清短岗位与触发词（如 `调研统筹 · 先拆子问题再派工`）；是否沿用 64 字符上限，还是放宽到 120 字符？
3. **在群「设置」页编辑 `mode` / `playbook` 的保存方式**：采用显式「保存设置（Save）」按钮（带未保存离开确认保护），避免多行章程输入过程频繁触发 CAS 版本递增导致并发冲突，是否符合你的预期？

---

## 5. 审批通过后的实施与验收清单

- **单测补齐**：
  - `packages/dsh-bot/tests/groups/`：覆盖 `create` / `edit` / `editMembers` 携带 `memberRoles`、`playbook`（新增、保留、显式 `null` 清空）、`starterPrompt` 与 `selectOnDemand` 命中手动填写岗位词的测试；
  - `packages/dsh-bot/tests/client/`：覆盖 `GroupEditor` 新建带岗位+章程群、`GroupMembersList` / `GroupMembersView` 岗位标签展示、`RosterManagement` 仅改岗位免勾历史确认、`GroupOverview` 设置页编辑与清空章程。
- **真实 Host & Playwright Chromium E2E**：
  - 全链路验收「手动建群填岗位+章程 → 不 `@` 直接发问命中指定首棒 → 管理成员改岗位 → 设置页改/清章程 → 存入我的小镇」在亮/暗主题与中/英文下通过；
- **全仓门禁**：`pnpm check`、`pnpm check:format`、`pnpm check:docs`、`verify-package.mjs` 全通过后生成桌面离线包交付。
