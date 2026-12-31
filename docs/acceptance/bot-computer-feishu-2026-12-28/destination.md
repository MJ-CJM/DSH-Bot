# 主会话的「发送到」

[验收首页](README.md) · [操作指南](guide.md) · [逐项记录和截图摘要](evidence/destination.json) · [改动文件](changes.md)

**这个菜单决定接下来从 DSH 发的消息要不要同步，发给谁。** 同一个 Bot 仍只有一个主会话。切换本身不发送内容，不转发历史，也不会改掉已保存的默认私聊。

在飞书私聊收到一份测试清单后，你可以在 DSH 点那条消息的「在这里接话」，继续追问。如果要讨论只留在 DSH 的内部备注，先点「发送到」选「仅 DSH」。对方仍可以从飞书发来新消息。

| 想做的事 | 在输入框上方怎么选 | 谁能看到 |
| --- | --- | --- |
| 单独和 Bot 商量 | 仅 DSH | 不向外部聊天转发，继续用 DSH 原生输入框。 |
| 在私聊里接着聊 | 指定应用下的私聊 | 只有该私聊收到 Bot 标注「来自 DSH」的新文本和获准回传的内容。 |
| 给群里发一条消息 | 群聊，或原来的群话题 | 群内成员可见。按钮写明「发到群聊」或「发到群话题」。离开主会话再回来，需要重新选择。 |

## 怎么看懂新菜单

- **勾选标明当前去向。** 「默认同步」只标记设置里保存的私聊。截图中选中了「仅 DSH」，这时新消息不会同步到带有默认标记的私聊。不同去向的草稿各自保留。
- **每个应用只列一个标题。** 标题采用平台名和应用备注或应用名。多应用保留与设置和消息来源一致的通道短码。还没收到过合规入站消息的应用不会生成发送选项。
- **普通群聊不再附加内部编号。** 旧菜单最后的六位字符用于区分目标。它们与群号无关。当前接口只提供配对人的可选名称和会话类型，因此群里的人名以「回复某人」显示。仅在同一应用的同类目标无法按名称区分时显示带 `#` 的区分码。若不确定具体是哪一个群，从那条群消息点「在这里接话」最稳妥。
- **「管理消息通道」直达当前 Bot 的设置。** 从外部聊天打开时定位对应应用。选择「仅 DSH」后进入管理页，沿用该 Bot 设置页的默认选择。在「主会话默认发送到」修改长期偏好。没有通道目标的普通 Bot 不额外显示此菜单。

| 测试画面 | 可核对的细节 |
| --- | --- |
| [中文桌面版，亮色](evidence/destination-light.png) · [中文 Web，暗色](evidence/destination-local.png) | 输入框对齐、当前勾选、默认标记、应用分组与管理入口 |
| [群聊发送前](evidence/destination-group.png) | 可见范围和「发到群聊」按钮 |
| [两个应用](evidence/destination-accounts.png) | 相同发言人可通过应用标题、备注及通道短码区分 |
| [中文窄窗口](evidence/destination-narrow.png) · [英文窄窗口](evidence/destination-english-480.png) | 480 × 640 下的菜单和分行提示 |
| [仅 DSH 下发送和收信](evidence/destination-inbound.png) | 同一主会话先出现本地备忘和 Bot 回复，再出现外部私聊，发送位置保持「仅 DSH」 |

## 发送菜单阶段的隔离复测

以下截图、运行次数和构建统计仅对应菜单阶段的中间包。包含电脑状态与对话交办的后续版本见[主会话与验收记录](computer.md)。

本轮在独立工作树 `codex/bot-body-feishu` 中完成。复用 DSH 公开的输入框上方插槽、原生按钮和菜单。没有新增网络请求类型、权限或存储字段。路由、授权、模型调用和 Bot 的电脑沿用原服务。

菜单阶段验收包为 `dsh-botgroup@0.9.1`，5,582,104 字节。SHA-256 为 `3151910a81cc050b68023a3307997c129cf57b80466bcc1d3538edb72be6ecd0`。

**此阶段使用独立配置。** 当时的日常客户端使用 `1c200156302457ed`。该阶段没有改动日常安装。

测试均在独立的 `.dsh-dev` 下运行。使用本机已安装的 DSH 桌面程序、真实 IM 插件与 SDK，飞书和模型由回环服务提供合成数据。每次均在一个主会话中完成收发、私聊与话题间的草稿隔离、撤权和解绑测试。本轮没有向真实飞书发信，真实应用的前次结果见[主会话与多通道验收](README.md#主会话与多通道验收)。

| 场景 | 结果 | 证据 |
| --- | --- | --- |
| 安装包对照 | PASS | 对比日常客户端的插件目录，只有 `lib/client.js`、`lib/client.js.map`、`locale/zh.json`、`locale/en.json` 的内容变化。两个插件安装目录各有 1,507 个文件。对照完整依赖目录的 12,706 个条目，另有 4 个 pnpm 元数据文件不同。 |
| 本机签名桌面端 | PASS | DSH 0.4.0-rc.1，中文亮色 1280，25 项通过。 |
| 本机 Web | PASS | DSH 0.4.0-rc.1，中文暗色 27 项、英文亮色 26 项。两种语言均检查 480 像素宽的菜单。 |
| 锁定版 Web | PASS | DSH 0.2.1-rc.2，27 项通过。 |
| 多应用与默认值 | PASS | 同名应用共用相同发言人、聊天标识和消息标识。仅有一条合规入站时只显示该应用的目标，保留其通道短码。两个应用都可用时，从非默认应用打开设置，选中的正是该应用，默认标记仍留在原应用。 |
| 界面和插件生命周期 | PASS | 5 个文件 34 项通过，含 6 个发送位置用例。新增用例先复现单个可选应用缺少身份，再验证修复。 |
| 打包与安装 | PASS | 使用 `scripts/pnpm pack`，运行 `node scripts/verify-package.mjs`，核对 487 个 Host 模块。经冻结锁文件离线安装，逐文件验证后才运行全部安装包测试。 |
| 「仅 DSH」实际输入 | PASS | 本机签名桌面版 21 项，本机 Web 和锁定版 Web 各 22 项。切到私聊时草稿为空，切回 DSH 可发送原来的备忘。原生主会话只有一次人工输入和一次模型回复。模拟平台没有收到备忘及回复。随后收到了外部私聊，处理成功且仍选中「仅 DSH」。 |
| 安装包运行小计 | PASS | 7 次独立运行共 170 项检查通过，包含不同环境重复执行的用例。7 张截图均已核验摘要。 |
| 全库检查 | PASS | `scripts/pnpm check` 完成构建、测试、类型和 lint 检查。404 个测试文件中 4,705 项通过，1 项条件跳过。再次核对 1,445 个文件，42 条提示、0 条警告，lint 预算通过。 |
| 外部 Antigravity 引擎 | FAIL | 本机可选集成测试未启用，按原条件跳过 1 项。菜单验证使用本地模拟模型。 |
| 菜单阶段在日常客户端和真实飞书中的验收 | FAIL | 当时未执行。日常桌面后续实测单独记录，未用此中间包向真实飞书发信。 |

第一次构建发现警示色名称未在锁定版主题清单中，已经换成支持的主题变量。移动入口后，原来的 5 个插件生命周期用例仍计算旧页头入口，按实际注册位置更新了释放数量断言。初次全库运行同时进行了其他安装和 UI 测试，`managed-outlets.spec.ts` 和 `evaluation-consolidation.spec.ts` 各有 1 项超过既有的 5 秒限制。单独复跑这两个文件，87 项全部通过。未延长超时或跳过失败用例。最终全库复跑时这两项均在原时限内通过。补充原生发信验收时，发现 DSH 将运行环境说明也记录为 `user/message`。现排除来源为 `runtime-context` 的说明，核对实际输入的条数、完整正文和模型调用次数，并独立检查模拟平台的发送记录。

**隔离目录清理通过。** 确认本轮进程退出、目录没有占用、没有跨挂载点后，将独立工作树的 `.dsh-dev/` 从 5,636,008 KiB 清至 0 KiB。日常配置的 `package.json` 和 `pnpm-lock.yaml` 指向相同的两个外部包，均已原位保留。清理前后 Bot 包 `1c200156302457ed` 与 IM 包 `36696e7cce19e9c3` 的 SHA-256 一致。当时保留 `3151910a81cc050b` 供后续比较，移除此阶段未引用的临时包，未动主工作树的其他任务数据。完整路径和摘要见上方逐项记录。

## 复现

先按[打包和模拟平台准备步骤](reproduce.md)准备 IM 依赖、当前构建的安装目录和锁定版 CLI。在独立工作树根目录按顺序执行。下面的 `NEW_PACKAGE` 为隔离安装的插件目录。各次运行的首行会给出本轮报告目录。

```sh
export DSH_HOME="$PWD/.dsh-dev"
scripts/pnpm check
scripts/pnpm check:lint-budget
scripts/pnpm check:docs
scripts/pnpm check:format
git diff --check

export DSH_BOT_FIXTURE_PACKAGE="$NEW_PACKAGE"
node packages/dsh-bot/tests/feishu-runtime.mjs --desktop --multi
node packages/dsh-bot/tests/feishu-runtime.mjs --multi
node packages/dsh-bot/tests/feishu-runtime.mjs --multi --english
DSH_BOT_DSH_BIN="$DSH_HOME/rc2/node_modules/@deepseek-ai/dsh/lib/bin.js" \
  node packages/dsh-bot/tests/feishu-runtime.mjs --multi
node packages/dsh-bot/tests/feishu-runtime.mjs --local-turn
node packages/dsh-bot/tests/feishu-runtime.mjs --desktop --local-turn
DSH_BOT_DSH_BIN="$DSH_HOME/rc2/node_modules/@deepseek-ai/dsh/lib/bin.js" \
  node packages/dsh-bot/tests/feishu-runtime.mjs --local-turn
```

## 本次菜单改动

| 用途 | 变更文件 |
| --- | --- |
| 输入、菜单与草稿 | [channel-composer.tsx](../../../packages/dsh-bot/src/client/channel-composer.tsx) · [channel-destination.tsx](../../../packages/dsh-bot/src/client/channel-destination.tsx) · [channel-draft.ts](../../../packages/dsh-bot/src/client/channel-draft.ts) · [channel-composer.module.css](../../../packages/dsh-bot/src/client/styles/channel-composer.module.css) |
| 直达当前 Bot 和应用 | [index.tsx](../../../packages/dsh-bot/src/client/index.tsx) · [detail-state.ts](../../../packages/dsh-bot/src/client/detail-state.ts) · [BotsTab.tsx](../../../packages/dsh-bot/src/client/pages/BotsTab.tsx) · [ChannelsPanel.tsx](../../../packages/dsh-bot/src/client/components/ChannelsPanel.tsx) |
| 界面文案 | [中文](../../../packages/dsh-bot/locale/zh.json) · [英文](../../../packages/dsh-bot/locale/en.json) |
| 回归与实际操作 | [channel-destination.spec.tsx](../../../packages/dsh-bot/tests/client/channel-destination.spec.tsx) · [platform-primitives.tsx](../../../packages/dsh-bot/tests/client/platform-primitives.tsx) · [bundle.spec.ts](../../../packages/dsh-bot/tests/bundle.spec.ts) · [feishu-runtime.mjs](../../../packages/dsh-bot/tests/feishu-runtime.mjs) · [feishu-local-profile.mjs](../../../packages/dsh-bot/tests/feishu-local-profile.mjs) |
| 设计、用法与证据 | [API 记录](../../dsh-api-notes.md) · [接入设计](../../design/bot-body-and-feishu/implementation/feishu-runtime.md) · [验收首页](README.md) · [操作指南](guide.md) · [复现手册](reproduce.md) · [清单](changes.md) · 本文、[记录](evidence/destination.json)及上方 7 张截图 |
