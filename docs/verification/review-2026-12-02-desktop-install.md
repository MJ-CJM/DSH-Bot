# 复查改进：本地桌面安装（2026-12-02）

按用户要求，把[复查改进验收](../acceptance/review-2026-12-02.md)里验证过的包安装到本机 DSH 桌面版的 `desktop` profile。没有升级宿主，没有发布新版本，也没有提交或推送。

## 安装结果

- **宿主**：DeepSeek Harness 0.2.2-rc.5（未改动）。
- **插件**：`dsh-botgroup@0.7.7`，即分支 `docs/project-review-2026-12-02` 未提交改动的本地构建。
- **安装包**（首次部署）：`.dsh-dev/review/dsh-botgroup-0.7.7-review.tgz`，SHA-256 `c02eb8399b8d9f631a4aacabdb659cd876bfb516d7e4a1f048396d54f6594be2`。之后已重新部署为 `review11.tgz`，见下文；profile 以 `file:` 形式引用当前包，这个文件不能删除或覆盖。
- **安装前状态**：profile 里没有 `dsh-botgroup` 依赖，即此前装过但已移除。`~/.dsh` 保留着 11 月 26 日的旧数据：2 个早期示例 Bot（`assistant`、`researcher`）和 1 条记忆。新插件沿用这些数据，不会再自动种默认三人组；重新部署后，可通过「我的 Bots」顶部的默认队友卡片一键补齐。

## 步骤与核对

| 步骤 | 结果 | 说明 |
| --- | --- | --- |
| 正常退出桌面版 | PASS | AppleScript `quit`，40 秒内全部进程退出，未强杀。 |
| 冷备份 | PASS | 完整 `~/.dsh` 打包为 `dsh-before.tar.gz`（6,206 个条目，权限 0600）；另存 profile 的 `package.json`、`pnpm-lock.yaml`、`cordis.patch.yml`，以及 22 个数据文件的哈希清单。 |
| 官方安装 | PASS | `DSH_HOME="$HOME/.dsh" scripts/dsh plugin --profile desktop add <安装包>`，退出码 0；129 个依赖解析，0 下载。 |
| 安装文件核对 | PASS | `scripts/p34-artifact.mjs` 的 `auditInstalled`：987 个文件与安装包逐一一致。 |
| 原有数据核对 | PASS | 安装前后数据文件哈希一致，只新增一份插件管理器安装日志；`cordis.patch.yml` 未改动。 |
| 正常重新打开 | PASS | `open -a "DeepSeek Harness"`。启动后插件的记忆内核写入所有权文件，并刷新 `dsh_bot_memory` 投影，说明 dsh-bot Host 已加载。 |
| 桌面界面与真实模型 | 未执行 | 留给用户在桌面版里验证；本次没有发送任何模型请求。 |

备份与证据目录：`.dsh-dev/desktop-install-1796175307/`（已被 git 忽略，含本地配置和历史，不作为公开附件）。

## 重新部署：默认队友卡片（2026-12-02）

用户复验后选择"一键补齐"默认队友，详见[验收第 4 节](../acceptance/review-2026-12-02.md#4-用户复验反馈默认队友2026-12-02)。

| 步骤 | 结果 | 说明 |
| --- | --- | --- |
| 正常退出与冷备份 | PASS | 完整 `~/.dsh` 打包为 `dsh-before.tar.gz`（8,104 个条目），另存 profile 文件与 26 个数据文件的哈希清单，目录 `.dsh-dev/desktop-install-1796176716/`。 |
| 移除旧包、安装新包 | PASS | `plugin --profile desktop remove dsh-botgroup` 后 `add .dsh-dev/review/dsh-botgroup-0.7.7-review3.tgz`（SHA-256 `6ff5beb3…e742`），都退出 0。profile 依赖现在指向 `review3.tgz`，此前的 `review.tgz` 已不再被引用。 |
| 安装文件与数据核对 | PASS | 987 个文件与新包逐一一致；数据文件不变，只新增两份安装日志；`cordis.patch.yml` 未改动。 |
| 正常重新打开 | PASS | 插件再次写入记忆所有权文件并刷新记忆投影，说明新包已加载。 |

打开「我的 Bots」后，顶部会出现"新版默认队友"卡片，点「添加缺少的队友（3 位）」即可补齐。原有的通用助手和研究员保留不变；由于 `assistant` 已被通用助手占用，总管的 ID 会是 `chief`。

## 重新部署：主动跟进说明（2026-12-02）

用户看不懂「主动跟进」卡片，改为白话说明后再次部署，详见[验收第 5 节](../acceptance/review-2026-12-02.md#5-用户复验反馈主动跟进说明2026-12-02)。

| 步骤 | 结果 | 说明 |
| --- | --- | --- |
| 正常退出与冷备份 | PASS | 完整 `~/.dsh` 打包为 `dsh-before.tar.gz`（8,122 个条目），另存 profile 文件与数据哈希清单，目录 `.dsh-dev/desktop-install-1796177890/`。 |
| 移除旧包、安装新包 | PASS | `add .dsh-dev/review/dsh-botgroup-0.7.7-review4.tgz`（SHA-256 `990f12f3…6d05`），都退出 0。profile 依赖现在指向 `review4.tgz`，此前的 `review.tgz`、`review3.tgz` 已不再被引用。 |
| 安装文件与数据核对 | PASS | 987 个文件与新包逐一一致；除安装日志外数据文件不变；`cordis.patch.yml` 未改动。 |
| 正常重新打开 | PASS | 插件再次写入记忆所有权文件，新包已加载。 |

## 重新部署：真实模型实测修复（2026-12-02）

[真实模型全量实测](../acceptance/live-test-2026-12-02.md)里发现的 15 个问题修复并复测后再次部署。

| 步骤 | 结果 | 说明 |
| --- | --- | --- |
| 正常退出与冷备份 | PASS | AppleScript `quit` 后 2 秒内全部退出；完整 `~/.dsh` 打包为 `dsh-before.tar.gz`（8,128 个条目），另存 profile 文件与 23 个数据文件的哈希清单，目录 `.dsh-dev/desktop-install-1796196718/`。 |
| 移除旧包、安装新包 | PASS | `add .dsh-dev/review/dsh-botgroup-0.7.7-review7.tgz`（SHA-256 `4cd9ccd6…a7a5`），都退出 0。profile 依赖现在指向 `review7.tgz`，此前的 `review4.tgz` 已不再被引用。 |
| 安装文件与数据核对 | PASS | 990 个文件与新包逐一一致；23 个数据文件哈希不变；`cordis.patch.yml` 未改动。 |
| 正常重新打开 | PASS | 插件写入记忆所有权文件并刷新记忆投影，新包已加载。 |
| 界面内：对总管说「请交给杂活哥：把“明天见”翻成英文」 | PASS（第三次） | 前两次没成功。新装后杂活哥没有执行模型，总管先弹出模型问答，推荐的 `deepseek/deepseek-chat` 本机没有，改填 `glm-myself / glm-5.3-flash` 并批准只改模型的卡片；接着那一轮 bot_message 三次 `approval-denied`，手动停止。之后发现总管会话的权限被切成「完全权限」（不是本次操作），bot_delegate 被自动拒绝，改回「工作区内修改」。第三次发同一句话：主聊显示「已发消息给 杂活哥 · 提问」「回复来自 杂活哥」，英文结果 “See you tomorrow.” 回到总管主聊，没有推理和工具调用块；「查看本次用量」合计 59,704 tokens。 |
| 界面内：问额度管家「刚才那单用了多少 token？」 | PASS | 用时 1 秒，没有「还没有执行记录」；数字与上一行一致（总管分析与汇总 54,302、派工起草 2,663、杂活哥执行 2,739，已取数 4/4，费用未报告），任务 ID 相同。 |
| 界面内：群里问「“谢谢大家”英文怎么说？」 | PASS | 本机原来没有群，新建测试群「桌面验证群」（通用助手、杂活哥）。通用助手回复干净；再问「“辛苦了”英文怎么说？」也一样。两次都没有进入「待确认群回复」。 |
| 界面内：群「材料」页 | PASS | 右侧「材料与详情」→「材料」：「共享输入」标题下两条输入各是一张卡片，「公开成果」有两条。新消息后要切换页签才刷新。 |
| 界面内：浅色 / 深色主题 | PASS | 设置 → 通用设置 → 外观。两种主题下群聊、材料页和总管主聊的文字、卡片边框都清晰；结束后改回原来的「跟随系统」。 |

窗口内操作由 Claude 的电脑操作完成，截图在 `.dsh-dev/desktop-ui-check-2026-12-02/`（不进 git）。操作留下的变化：杂活哥的执行模型设为 `glm-myself / glm-5.3-flash`；多了测试群「桌面验证群」；总管会话权限是「工作区内修改」；外观是「跟随系统」。发现的问题见[实测记录的桌面版一节](../acceptance/live-test-2026-12-02.md#桌面版)；它们已在 `review8.tgz` 修复并在隔离宿主上复测，部署见下一节。

## 重新部署：桌面版问题修复（2026-12-03）

按用户要求，把修复 D1–D6 的 `review8.tgz` 部署到桌面版，修复与复测见[实测记录](../acceptance/live-test-2026-12-02.md#桌面版问题修复与复测review8)。

| 步骤 | 结果 | 说明 |
| --- | --- | --- |
| 正常退出与冷备份 | PASS | AppleScript `quit` 后 2 秒内全部退出；完整 `~/.dsh` 打包为 `dsh-before.tar.gz`（8,254 个条目，权限 0600），另存 profile 文件与 94 个数据文件的清单，目录 `.dsh-dev/desktop-install-1796227348/`。清单里 `.credentials.yaml` 只记大小和修改时间，不读内容。 |
| 移除旧包、安装新包 | PASS | `remove dsh-botgroup` 退出 0。第一次 `add` 用了相对路径，pnpm 在 profile 目录下找不到文件，退出 254，没有装上任何东西；改用绝对路径 `add <仓库>/.dsh-dev/review/dsh-botgroup-0.7.7-review8.tgz`（SHA-256 `8e916e37…88fc7`）后退出 0。profile 依赖现在指向 `review8.tgz`，`review7.tgz` 已不再被引用。 |
| 安装文件与数据核对 | PASS | 993 个文件与新包逐一一致；94 个数据文件不变；profile 的 `package.json` 只有安装包路径变了；`cordis.patch.yml` 未改动。 |
| 正常重新打开 | PASS | 启动后 3 秒内插件写入记忆所有权文件并刷新记忆投影，新包已加载。 |
| 桌面界面与真实模型 | 用户复验 | 用户复验时发现 E1–E4，见[实测记录](../acceptance/live-test-2026-12-02.md#桌面版复验发现的问题2026-12-03review9)，修复后按下一节重新部署。 |

## 重新部署：桌面版复验修复（2026-12-03）

按用户要求，把修复 E1–E4 的 `review9.tgz` 部署到桌面版。

| 步骤 | 结果 | 说明 |
| --- | --- | --- |
| 正常退出与冷备份 | PASS | AppleScript `quit` 后 2 秒内全部退出；完整 `~/.dsh` 打包为 `dsh-before.tar.gz`（8,275 个条目，权限 0600），另存 profile 文件与 106 个数据文件的清单，目录 `.dsh-dev/desktop-install-1796230758/`。 |
| 移除旧包、安装新包 | PASS | `remove dsh-botgroup` 后 `add <仓库>/.dsh-dev/review/dsh-botgroup-0.7.7-review9.tgz`（绝对路径，SHA-256 `7962cce8…8227`），都退出 0。profile 依赖现在指向 `review9.tgz`，`review8.tgz` 已不再被引用。 |
| 安装文件与数据核对 | PASS | 996 个文件与新包逐一一致；106 个数据文件不变；profile 的 `package.json` 只有安装包路径变了；`cordis.patch.yml` 未改动。 |
| 正常重新打开 | PASS | 启动后 3 秒内插件写入记忆所有权文件并刷新记忆投影，新包已加载。杂活哥的聊天在加载时记下 `model/selection glm-myself / glm-5.3-flash`，即换成了为它选择的模型（E1 的修复）。 |
| 桌面界面与真实模型 | 用户复验 | 用户发现杂活哥在侧栏「未分组」里（E5），见[实测记录](../acceptance/live-test-2026-12-02.md#杂活哥显示在未分组2026-12-03review10)，修复后按下一节重新部署。 |

## 重新部署：杂活哥归入「Bots」（2026-12-03）

按用户要求，把修复 E5 的 `review10.tgz` 部署到桌面版。部署前确认四个 Bot 会话的最后一轮都已结束。

| 步骤 | 结果 | 说明 |
| --- | --- | --- |
| 正常退出与冷备份 | PASS | AppleScript `quit` 后应用和桌面宿主都已退出；完整 `~/.dsh` 打包为 `dsh-before.tar.gz`（8,295 个条目，权限 0600），另存 profile 文件与 119 个数据文件的清单，目录 `.dsh-dev/desktop-install-1796232168/`。 |
| 移除旧包、安装新包 | PASS | `remove dsh-botgroup` 后 `add <仓库>/.dsh-dev/review/dsh-botgroup-0.7.7-review10.tgz`（绝对路径，SHA-256 `011f3cf2…a1e2`），都退出 0。profile 依赖现在指向 `review10.tgz`，`review9.tgz` 已不再被引用。 |
| 安装文件与数据核对 | PASS | 996 个文件与新包逐一一致；119 个数据文件不变；profile 的 `package.json` 只有安装包路径变了；`cordis.patch.yml` 未改动。 |
| 正常重新打开 | PASS | 启动后 3 秒内插件写入记忆所有权文件，新包已加载。此时「Bots」名单仍是三个会话，杂活哥仍在「未分组」：修复在通过插件打开主聊天时生效。 |
| 杂活哥归入「Bots」 | PASS | 在 Bots 页点杂活哥的「对话」后，`workspace.json` 的「Bots」名单首位变为 `session-a142f4b9…`，侧栏显示「Bots」下的杂活哥、总管 Bot、桌面验证群、额度管家，「未分组」消失。截图 `.dsh-dev/desktop-ui-check-2026-12-02/e5-sidekick-in-bots.jpg`。聊天记录不变，没有新建会话。 |
| 真实模型 | 未执行 | 这次只验证归类；派活仍需用户在窗口里试。总管的聊天当前是「完全权限」，派活会被自动拒绝，需先切回「工作区内修改」。 |

## 重新部署：群设置「同时执行的成员数」（2026-12-03）

按用户要求，复核并验证通过后，把加入这项能力优化的 `review11.tgz` 部署到桌面版，见[实测记录](../acceptance/live-test-2026-12-02.md#能力优化每个群单独设置同时执行的成员数2026-12-03review11)。

| 步骤 | 结果 | 说明 |
| --- | --- | --- |
| 确认没有运行中的对话 | PASS | 近 6 小时内动过的 17 个会话，最后一轮都已结束。 |
| 正常退出与冷备份 | PASS | AppleScript `quit` 后 2 秒内应用和桌面宿主都退出；完整 `~/.dsh` 打包为 `dsh-before.tar.gz`（8,486 个条目，权限 0600），另存 profile 文件与 250 个数据文件的清单，目录 `.dsh-dev/desktop-install-1796235144/`。 |
| 移除旧包、安装新包 | PASS | `remove dsh-botgroup` 后 `add <仓库>/.dsh-dev/review/dsh-botgroup-0.7.7-review11.tgz`（绝对路径，SHA-256 `770926af…95e0`），都退出 0。profile 依赖现在指向 `review11.tgz`。 |
| 安装文件与数据核对 | PASS | 999 个文件与新包逐一一致；250 个数据文件不变；profile 的 `package.json` 只有安装包路径变了；`cordis.patch.yml` 未改动（其中没有 `groupConcurrentMembers`，全局默认仍为 4）。 |
| 正常重新打开 | PASS | 启动后 3 秒内插件写入记忆所有权文件，新包已加载。群聊输入框上方短暂出现「暂时无法确认群的发送方式」，插件加载完成后自行消失。 |
| 群设置里的新选项 | PASS | 「深度调研与交叉核验组」→「材料与详情 → 设置」里出现「同时执行」一节：「同时执行的成员数（默认 4）」、输入框、「保存」、「当前：使用默认（4）」和调高代价的说明。截图 `.dsh-dev/desktop-ui-check-2026-12-02/f1-group-settings-tab.jpg`、`f1-group-concurrency-setting.jpg`。只查看，没有修改值。 |
| 真实模型下的并行效果 | 未执行 | 留给用户：在群设置里改值后，在该群里发起任务查看。 |

## 重新部署：角色说明统一入口（2026-12-07）

按用户要求，把修复 #84（角色设置的命名与入口）的 `review13.tgz` 部署到桌面版。部署前 profile 依赖是发布版 `dsh-botgroup@0.7.8`，由桌面版插件页当天安装。

| 步骤 | 结果 | 说明 |
| --- | --- | --- |
| 正常退出 | PASS（第三次） | 前两次 AppleScript `quit` 后，应用在 13–21 秒内又被打开，安装前检查发现后中止，`~/.dsh` 未改动。经用户确认后第三次退出，2 秒内全部退出，备份和安装期间一直保持关闭。 |
| 冷备份 | PASS | 完整 `~/.dsh` 打包为 `dsh-before.tar.gz`（8,568 个条目，权限 0600），另存 profile 文件与 392 个数据文件的清单，目录 `.dsh-dev/desktop-install-1796630442/`。 |
| 移除旧包、安装新包 | PASS | `remove dsh-botgroup` 后 `add <仓库>/.dsh-dev/review/dsh-botgroup-0.7.8-review13.tgz`（绝对路径，SHA-256 `1d2ceb29…c3a2`），都退出 0。profile 依赖现在指向 `review13.tgz`。 |
| 安装文件与数据核对 | PASS | 999 个文件与新包逐一一致；数据清单里只有 profile 的 `package.json` 和 `pnpm-lock.yaml` 变了，其中 `package.json` 只改了 `dsh-botgroup` 的版本说明；`cordis.patch.yml` 未改动。 |
| 正常重新打开 | PASS | `open -a "DeepSeek Harness"` 后 2 秒内插件写入记忆所有权文件，新包已加载；`package.json` 和 `cordis.yml` 启动后未被改写。 |
| 侧栏「角色说明」 | PASS | 打开「总管 Bot」的侧栏：概览顶部是常显的「角色说明」，右侧有「编辑」；长文本折叠，下方是「查看完整角色说明」。点「编辑」后在原处出现标题同为「角色说明」的文本框和说明，内容未改时「保存角色说明」不可点；点「取消」回到原样，没有保存。「持续工作」一节显示“尚未设置持续工作，可在「任务与消息」中添加。”截图 `.dsh-dev/desktop-ui-check-2026-12-02/r13-role-panel.jpg`、`r13-role-edit.jpg`。 |
| 聊天修改未获批的提示 | 未执行 | 需要真实模型发起一次被拒绝的修改，留给用户；隔离宿主上的浏览器验证见 PR #85。 |

部署过程中发现：15:57（安装前、发布版 0.7.8 下）在「总管 Bot」里新开的会话「hello?」回复失败，错误为 `Legacy Bot generation requires safe reattachment`。这与本次改动无关，另行跟进。

## 重新部署：报错处反馈问题（2026-12-08，#88）

按用户要求，把实现 #88（报错处一键反馈问题）的 `review14.tgz` 部署到桌面版。该包基于最新 main（已含 #85、#87），分支 `feat/inline-issue-feedback` 未提交。

| 步骤 | 结果 | 说明 |
| --- | --- | --- |
| 确认没有运行中的对话 | PASS | 退出前 10 分钟内 `sessions`、`storages` 下没有文件改动。 |
| 正常退出与冷备份 | PASS | AppleScript `quit` 后 1 秒内应用和桌面宿主都退出，备份和安装期间保持关闭；完整 `~/.dsh` 打包为 `dsh-before.tar.gz`（8,574 个条目，权限 0600），另存 profile 文件与 419 个数据文件的清单，目录 `.dsh-dev/desktop-install-1796733808/`。清单里凭据文件只记大小和修改时间。 |
| 移除旧包、安装新包 | PASS | `remove dsh-botgroup` 后 `add <仓库>/.dsh-dev/review/dsh-botgroup-0.7.8-review14.tgz`（绝对路径，SHA-256 `236a5fb5…05a4`），都退出 0。profile 依赖现在指向 `review14.tgz`，`review13.tgz` 已不再被引用。 |
| 安装文件与数据核对 | PASS | 999 个文件与新包逐一一致；数据清单里只有 profile 的 `package.json`（只改了安装包路径）、`pnpm-lock.yaml` 和两份安装日志变了；`cordis.patch.yml` 未改动。 |
| 正常重新打开 | PASS | `open -a "DeepSeek Harness"` 后约 2 秒插件写入记忆所有权文件，新包已加载。 |
| 桌面界面：「反馈问题」入口与打开浏览器 | 未执行 | 待在 Bots 页点一次「反馈问题」，确认 `target="_blank"` 交给系统浏览器并打开预填草稿；亮色与暗色主题同时查看。 |

用户验收时在「深度调研 Bot」的新会话「hh」里遇到 `Legacy Bot generation requires safe reattachment`，即 #91：会话以 `standard` 创建后在原生「模式」里切到 Bot，插件没有补做 Bot 初始化。定位见 [API 笔记](../dsh-api-notes.md#原生模式切到-bot-后首条消息失败2026-12-0891)，修复后按下一节重新部署。

## 重新部署：原生「模式」切到 Bot（2026-12-08，#91）

按用户要求，把同时包含 #88 与 #91 修复的 `review15.tgz` 部署到桌面版。分支 `feat/inline-issue-feedback` 未提交。

| 步骤 | 结果 | 说明 |
| --- | --- | --- |
| 确认没有运行中的对话 | PASS | 退出前 5 分钟内 `sessions`、`storages` 下没有文件改动；近 6 小时动过的 8 个会话，最后一轮都已结束。 |
| 正常退出与冷备份 | PASS | AppleScript `quit` 后 1 秒内全部退出，备份和安装期间保持关闭；完整 `~/.dsh` 打包为 `dsh-before.tar.gz`（8,587 个条目，权限 0600），另存 profile 文件与 429 个数据文件的清单，目录 `.dsh-dev/desktop-install-1796737965/`。 |
| 移除旧包、安装新包 | PASS | `remove dsh-botgroup` 后 `add <仓库>/.dsh-dev/review/dsh-botgroup-0.7.8-review15.tgz`（绝对路径，SHA-256 `feb1859f…c516`），都退出 0。profile 依赖现在指向 `review15.tgz`，`review14.tgz` 已不再被引用。 |
| 安装文件与数据核对 | PASS | 999 个文件与新包逐一一致；数据清单里只有 profile 的 `package.json`（只改了安装包路径）、`pnpm-lock.yaml` 和两份安装日志变了；`cordis.patch.yml` 未改动。 |
| 正常重新打开 | PASS | 约 2 秒后插件写入记忆所有权文件，新包已加载。 |
| 桌面界面：新会话切到 Bot 后发消息 | PASS | 经用户同意由 Claude 的电脑操作完成：点「新会话」，工作区改为「默认工作区」，「标准模式」改为「通用助手」，发送 `hello`。约 7 秒后通用助手正常回复，没有「本轮运行失败」。会话日志核对：header 为 `standard`，随后 `agent-preset/selected → bot-assistant`，系统提示包含 DSH-Bot 的 Bot 段落，`turn/end` 为 completed。产生 1 次真实模型请求（glm-5.3-flash）。 |
| 桌面界面：「反馈问题」入口 | 部分 | Bots 页头部「高级设置」左侧显示「反馈问题」「复制反馈内容」，暗色主题下清晰。按电脑操作的链接安全规则，没有代点外部链接；为免覆盖用户剪贴板，也没有点「复制反馈内容」。这两项和亮色主题留给用户。 |

另见：12-08 用户在「深度调研 Bot」模式下新开的会话「hh」，在这次重启后被改名为「深度调研 Bot」，并成为该 Bot 的主对话（Bots 页显示它的最后一条消息）。原因是既有的主对话迁移逻辑：启动时，没有主对话绑定的 Bot 会采用最近一个使用该 Bot 模式的会话作主对话，并按 Bot 名称重命名（`main-session.ts` 的 `resolve` → `pin`）。与本次修复无关，记录备查。

## 重新部署：原生「模式」里的「群聊」（2026-12-09，#92）

按用户要求，把「群聊」模式的修复部署到桌面版并实测。两轮部署都按前文流程进行：确认没有未结束的轮次，AppleScript `quit` 后 1 秒内全部退出，冷备份，`remove` 后 `add` 绝对路径安装包，核对文件与数据，`open -a` 重开。

| 步骤 | 结果 | 说明 |
| --- | --- | --- |
| review16：部署 | PASS | 备份目录 `.dsh-dev/desktop-install-1796746374/`（8,613 个条目）。`dsh-botgroup-0.7.8-review16.tgz`（SHA-256 `1f7c8401…2a90`），999 个文件与包一致；数据清单只有 profile 的 `package.json`、`pnpm-lock.yaml` 和两份安装日志变了；约 2 秒后插件加载。 |
| review16：「模式」列表 | PASS | 「群聊」显示新描述，不再是「暂无描述」。 |
| review16：普通会话选「群聊」后发消息 | FAIL | 消息没有发出。插件的群聊输入框接管了这个会话，只显示「暂时无法确认群的发送方式。请刷新后重试」，模式切换也一起被隐藏，Host 的拒绝提示到不了用户。原因是客户端只要模式是「群聊」就接管输入框（`selectGroupComposer`）。修复：只有 `group-root-` 开头的会话 id 才能凭模式接管（真正的群聊根自引入群聊起都用这个前缀），普通会话保留原生输入框。 |
| review17：部署 | PASS | 备份目录 `.dsh-dev/desktop-install-1796746980/`（8,619 个条目）。`dsh-botgroup-0.7.8-review17.tgz`（SHA-256 `7b6824f0…f35c`），999 个文件一致；数据清单变化同上；`cordis.patch.yml` 未改动；约 2 秒后插件加载。profile 现在指向 `review17.tgz`。 |
| review17：普通会话选「群聊」后发消息 | PASS | 上一轮留下的测试会话（默认工作区，仍是「群聊」模式）恢复了原生输入框和模式切换。发送后显示「本轮运行失败」与中英双语提示：「群聊」模式只用于 Bots 页创建的群聊，请新建会话并选其他模式，或到 Bots 页创建群聊。会话日志：`agent-preset/selected → dsh-bot-group-root`，`turn/end` 为 error 且带同一文案，没有模型请求。 |
| review17：真正的群聊 | PASS | 打开「桌面验证群」，仍是群聊输入框和「管理群聊」页。 |

review16 的电脑操作在重启后拿不到页面的辅助功能信息，后台点击无效，因此经用户批准短暂使用了全屏控制来打开模式选择器和发送消息；review17 恢复了后台操作。测试会话「未命名」（默认工作区）留在本机，可以删除。

## 重新部署：每个 Bot 只有一个对话入口（2026-12-09，#92）

起因：在 review17 上，用户在「Greeting」里继续使用总管 Bot。这个会话是 12-08 用「总管 Bot」模式新开的普通会话，不是它的主对话。请总管 Bot 把活转交给杂活哥时，`bot_message` 连续 3 次返回 `DSH-Bot: conflict`（消息只能从主对话发出），模型随后改用 `bot_delegate` 完成。用户确认 Bot 应只有一个入口，于是改为：人只能在 Bot 的主对话里和它说话。部署流程同上一节。

| 步骤 | 结果 | 说明 |
| --- | --- | --- |
| review18：部署 | PASS | 备份目录 `.dsh-dev/desktop-install-1796750164/`（8,646 个条目）。`dsh-botgroup-0.7.8-review18.tgz`（SHA-256 `c4114e62…7c4d`），1,002 个文件与包一致；数据清单只有 profile 的 `package.json`、`pnpm-lock.yaml` 和两份安装日志变了；`cordis.patch.yml` 未改动；约 2 秒后插件加载。 |
| review18：非主对话「Greeting」 | 部分 | 从别的会话切回后，输入框换成提示卡片「这不是「总管 Bot」的主对话…」和「打开 总管 Bot 的对话」按钮。但重启后第一次打开时卡片没有出现，仍是原生输入框。原因是 Bot 列表在首屏渲染之后才到，而 composer 槽位的 `select` 只在会话页渲染时重新判断。修复：Bot 与主对话的对应关系变化时（被动的 `catalog.watch`，不额外请求列表），重新注册这个槽位。 |
| review18：主对话「总管 Bot」 | PASS | 保留原生输入框，没有被卡片替换。 |
| review19：部署 | PASS | 备份目录 `.dsh-dev/desktop-install-1796750751/`（8,655 个条目）。`dsh-botgroup-0.7.8-review19.tgz`（SHA-256 `85b2f0e1…5d85`），1,002 个文件一致；数据清单变化同上；`cordis.patch.yml` 未改动；约 2 秒后插件加载。profile 现在指向 `review19.tgz`。 |
| review19：重启后直接看到「Greeting」 | PASS | 重启后停在 Greeting，输入框位置即显示提示卡片，不需要切换会话。 |
| review19：卡片按钮 | PASS | 点「打开 总管 Bot 的对话」后进入总管 Bot 的主对话（侧栏选中「总管 Bot」），右侧打开 Bot 详情。 |
| review19：新会话切到「总管 Bot」模式 | PASS | 点「新会话」，「标准模式」改为「总管 Bot」，在输入框打一个字后自动跳到总管 Bot 的主对话，没有发出消息、没有模型请求。打的字不随之带过去（composer 槽位拿不到草稿）。 |
| review19：再开新会话 | PASS | 再点「新会话」：模式回到「标准模式」，停留在新会话，不再跳走；上次打的字作为该空白会话的草稿保留。 |
| review19：主对话 | PASS | 总管 Bot 主对话仍是原生输入框。 |

Host 侧的兜底（非主对话里人发来的消息在请求模型前结束本轮并提示去主对话）由 `tests/main-entry.spec.ts` 和 `bot-context.spec.ts` 覆盖，这次没有在桌面版上故意触发。review19 里后台输入进不了网页输入框，经用户批准短暂使用全屏控制打了那一个字，其余为后台操作。Bots 工作区的空白「新会话」草稿里留有一个「你」，可以清掉。

## 重新部署：「完全权限」下回答队友的提问（2026-12-09，#92）

起因：用户在深度调研 Bot 的主对话里问「你知道总管在干嘛吗？」。深度调研向总管发了固定的进度询问（09:39）。总管的主对话自 12-03 起是「完全权限」（`approval/policy: never`）。总管回复时，插件请求分享确认，DSH 在 1 毫秒内自动拒绝（`Data export not approved`）；总管又试了别的通道，深度调研只看到「还在排队」。用户选择保留确认，只把失败说清楚，见 `docs/dsh-api-notes.md`「「完全权限」下回答队友的提问」。部署流程同上。

| 步骤 | 结果 | 说明 |
| --- | --- | --- |
| review20：部署 | PASS | 备份目录 `.dsh-dev/desktop-install-1796781350/`（8,683 个条目）。`dsh-botgroup-0.7.8-review20.tgz`（SHA-256 `749080d5…f721`），1,005 个文件与包一致；数据清单只有 profile 的 `package.json`、`pnpm-lock.yaml` 和两份安装日志变了；`cordis.patch.yml` 未改动；约 2 秒后插件加载。profile 现在指向 `review20.tgz`。 |
| 再问一次（10:00） | 说明 | 深度调研只查了 09:39 那条询问的结果，仍是等待中，没有发新询问。那条询问是旧包下被拒的，会一直等到过期。 |
| 「再问它一次」（10:03） | PASS | 深度调研这次自己写了一条提问。它的对话读过私有记忆，所以在深度调研的对话里弹出分享确认，用户点了「允许一次」。 |
| 总管在「完全权限」下回复 | PASS | 总管的队友轮次只调用一次 `bot_message`，没有 `approval/asked`，没有改用别的通道。消息记录里这条回复的正文是插件的固定说明，不是总管写的回答，已投递。 |
| 深度调研收到说明 | PASS | 10:05:47 收到后立即向用户说明：总管的回答被权限卡住；总管的对话是「完全权限」，确认会被自动拒绝；把总管切回「工作区内修改」后再问一次，并在总管的对话里确认。 |

这次产生真实模型请求：深度调研 3 轮，总管 1 轮。切回「工作区内修改」后在总管对话里确认的路径没有在桌面版上做，因为要改用户自己的权限设置；单元测试覆盖。为发送这两条消息，经用户批准短暂使用全屏控制，其余为后台操作与只读的会话记录。

## 重新部署：#92 复核修复（2026-12-09）

按用户要求，把处理 PR #92 行内复核意见的 `25c111e` 部署到桌面版并实测。部署流程同上。

| 步骤 | 结果 | 说明 |
| --- | --- | --- |
| review21：部署 | PASS | 退出前没有未结束的轮次。备份目录 `.dsh-dev/desktop-install-1796783721/`（8,706 个条目）。`dsh-botgroup-0.7.8-review21.tgz`（SHA-256 `fa480207…e04b`），1,008 个文件与包一致；数据清单只有 profile 的 `package.json`、`pnpm-lock.yaml` 和两份安装日志变了；`cordis.patch.yml` 未改动；约 2 秒后插件加载。profile 现在指向 `review21.tgz`。 |
| 主对话 | PASS | 重启后停在深度调研 Bot 的主对话，保留原生输入框。 |
| 非主对话「hello?」 | PASS | 显示「这不是「总管 Bot」的主对话…」卡片和「打开 总管 Bot 的对话」按钮。原先用来验证的「Greeting」已被归档，桌面版提示「已归档对话暂时无法查看」，所以改用这个对话。 |
| 真正的群聊 | PASS | 「桌面验证群」仍是群聊输入框，带「对话」「管理群聊」页。 |
| 同一个空白会话连续选择 | PASS | 点「新会话」→ 选「杂活哥」→ 打一个字，跳到杂活哥的主对话；再点「新会话」（同一个空白会话，草稿还在，模式回到「标准模式」，没有跳走）→ 选「总管 Bot」→ 打字，跳到总管的主对话；再一次选回「杂活哥」，又跳到杂活哥的主对话。旧代码在第二次选择时会停在「正在打开」。 |
| 没有副作用 | PASS | 10:35 之后所有会话日志都没有新的轮次、消息或模型请求，也没有新建会话目录。测试用草稿已清空。 |

未在桌面版上做的项目，由回归测试覆盖：同批插话、早于 Bot 的会话、主对话已删除、委派子会话、两个 `prepare` 竞态、反馈草稿错误码，以及创建时就用群聊模式的普通会话。这些场景要删除会话、构造并发或发起真实委派，不适合在用户的日常环境里制造。为了在空白会话里打字，经用户批准短暂使用了全屏控制，其余为后台操作与只读的会话记录。

## 重新部署：「完全权限」由 Bot 自己决定（2026-12-09）

用户决定「完全权限」下由 Bot 自己决定与队友的协作，不再要确认。改动见 `docs/dsh-api-notes.md`「「完全权限」由 Bot 自己决定」。

| 步骤 | 结果 | 说明 |
| --- | --- | --- |
| review22：部署 | PASS | 退出前没有未结束的轮次。这次桌面版退出用了 30 多秒，第一份备份可能是在退出过程中打的；安装前已确认进程退出，数据清单前后只差安装文件。为稳妥起见，进程停稳后又打了一份冷备份 `dsh-stopped.tar.gz`（8,731 个条目），以它为准。目录 `.dsh-dev/desktop-install-1796787077/`。`dsh-botgroup-0.7.8-review22.tgz`（SHA-256 `c7488949…65ec`），1,008 个文件与包一致；数据清单只有 profile 的 `package.json`、`pnpm-lock.yaml` 和两份安装日志变了；`cordis.patch.yml` 未改动；约 2 秒后插件加载。 |
| 部署前的旧版行为 | 记录 | 11:13（仍是 review21）深度调研向总管提问，总管在「完全权限」下回复，按旧设计被扣下（`automation/approval-off`），插件给深度调研发了固定说明。随后用户把总管主对话切到「工作区内修改」。退出时 DSH 丢弃了一条尚未读到的权限变更提示（`agent/inbox/spliced` canceled，来源 `user-approval`），不是队友消息。来源：会话记录（只读，只读取事件类型和来源）。 |
| 「完全权限」实测 | 未执行 | 现在没有 Bot 主对话处于「完全权限」：总管已被用户切回「工作区内修改」，深度调研也是「工作区内修改」。切到「完全权限」要勾选原生风险确认，应由用户操作，所以没有代为切换。行为由回归测试覆盖。 |

## 回退

先正常退出桌面版，再任选一种方式回退：

- **移除插件**：`DSH_HOME="$HOME/.dsh" scripts/dsh plugin --profile desktop remove dsh-botgroup`，回到安装前"未安装插件"的状态。
- **退回发布版 0.7.8**：移除插件后，在桌面版「插件」页重新安装 `dsh-botgroup` 0.7.8，即 2026-12-07 部署 `review13.tgz` 之前的状态。`review13` 不迁移存储，聊天中未保存的角色拟稿只在内存里，退回不需要清理数据。
- **退回 review11 之前的包**：先在设置过「同时执行的成员数」的群里点「恢复默认」。群记录按严格结构校验，旧包可能读不出带这个字段的群。
- **整份恢复**：用相应备份目录里的 `dsh-before.tar.gz` 恢复整个 `~/.dsh`。这会丢弃安装后产生的全部数据，只在确实需要回到安装前快照时使用。
