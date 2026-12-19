# Bot 统一资料与会话接续验收 · 2026-12-14

[原设计与分期](../design/bot-unified-context.md) · [接口核对](../dsh-api-notes.md) · [前一版基线](continuity-2026-12-14.md)

本记录分为隔离验收与用户追加授权后的日常客户端验收。三个隔离版本均运行了真实的 DSH Host、Remote、会话、时间线与记忆服务。隔离环境的 DSH 模型使用回环适配器，Codex 的连接、校验及回复使用可记录请求的测试适配器。

## 日常客户端实测 · 2026-12-14

日常 DSH 0.3.0-rc.1，插件 dsh-botgroup 0.7.10，本地包 SHA-256 为 `f20d193a100cb18e798bba27cabf429b01df9da2cd7c4d2e34d44129cc242776`。通过 Computer Use 操作「研究员」，使用已配置的 glm-5.3-flash 和 Codex gpt-6-astra。只选择临时生成的一轮问答和两条合成偏好，使用空白项目及只读权限。

| 实机验收项 | 结果 |
| --- | --- |
| 安装 | PASS。使用 scripts/pnpm pack、离线暂存、冷备份和 desktop profile 目录交换。安装后和再次启动后核对 1176 个文件、官方 Codex 适配器和配置。部署前 165 项定向测试通过，重新执行 scripts/pnpm check 通过 |
| 首轮 | PASS。DSH 基线问答只含临时代号 HR57，Bot 自定义指令包含 WQ83。首问未给答案，Codex 返回研究员、事实／推断／假设、HR57、WQ83、PA73。首轮预览新增一条记忆 |
| 连续追问 | PASS。预览仅新增测试命名 NB62，返回 HR57 NB62 26BN。第二轮回执显示新增 1 条、累计 2 条 |
| 停止及交接 | PASS。无关问题新增 0 条，点击停止后显示回复已停止。切回窗口只有两组完整问答。只选第二轮，原生草稿有正确引用，未自动发送。手动附上问题并发送后 DSH 独立返回 26BN。切回后确认被跟踪的 Codex 父子进程都已退出 |
| 建议记住 | FAIL。编辑并保存的临时笔记 CM92 落盘，来源为 model。但该研究员历史会话在本轮之前已有空 readers 与 no-egress。写回合并来源后 readers 仍为空，当前 Bot 私有及全部条目视图均看不到，界面却提示已保存。不能把保存返回 ID 当作可检索的证据。建议写入前检查合并后的可读范围，不可读时明确阻止或提示，禁止通过放宽旧权限解决 |
| 清理与回退 | PASS。常规遗忘会按 epoch 清除较早外部回执的正文。为保护既有数据，停止客户端后对比仅本次新增的会话事件、记忆和文件变更，以可逆交换方式还原验收前的数据。再次启动后核对原有 103 条记忆操作、记忆正文集合和 34 条执行记录完全一致。研究员保留原 DSH 引擎。日常 profile 依赖仓库的 .dsh-dev/unified-desktop-z824Sk 内安装包，切勿随意清理该目录 |

## 如何复核

1. 在同一 Bot 的文件页分别保存角色与自定义工作指令。在 DSH 里先完成一轮带独特代号的问答。在管理记忆中准备两条不同主题的偏好和一条同主题对照记录。
2. 从「执行引擎」选择 Codex，核对账号、项目、权限、角色和指令。勾选需要的完整问答与两条偏好，保留第三条未选。对有受限来源的历史必须另行勾选。点击切换时没有模型回合。
3. 分别问「报告格式」和「测试命名」。查看输入框的本轮资料与折叠原文，再确认发送。两轮都只应新增一个匹配项。第二轮累计接收两条。修改问题后需要重新核对。执行详情能区分本轮与累计数量。
4. 对第二条回复点「建议记住」，修改后保存。在管理记忆核对来源。再次分享给 Codex 时仍须另选。取消不会调用保存操作。
5. 切回 DSH，只选第二轮。确认草稿中只有这一轮问答，原消息不被改写。编辑或删除引用，主动提交才会发起 DSH 请求。若输入框正处理附件、存在待确认操作或草稿归属不明，拒绝覆盖，仍可手动引用。
6. 另开一轮，修改当前 Bot 的工作指令。文件页可展开保存前内容，「保存并核对 Codex 资料」等文件版本与 Bot 记录一致后再打开核对窗口。旧线程关闭，新授权前不会对外发送。切换群、切换项目或撤销授权后，旧确认均不应继续使用。

## 交付范围

| 阶段 | 当前实现 | 结果 |
| --- | --- | --- |
| U0 | 核对公开上下文和本地 Codex 稳定协议，三版隔离运行材料交接 | PASS，采用下述两项兼容方案 |
| U1 | 角色、工作指令、历史独立选择，保存后重新核对。原会话接续，切回可带回选中的已完成问答 | PASS，DSH 草稿路径 |
| U2 | 现有可读记忆过滤后，仅用获准且未接收的版本做本地 BM25 排序。精确预览、问题和操作 ID 绑定，过期、换目标或版本失效阻止沿用 | PASS，含重复确认、编辑失效和单轮关闭 |
| U3 | 确认后写入模型来源的私人笔记。只分享本 Bot 经核对的技能说明，修改后原授权失效 | PASS，技能不自动运行 |
| U4 | 群跟随引擎，沿用群材料范围及独立线程。撤权中断，发布前重验。保持单次派工独立 | PASS，Host 取材与确认卡路径。没有注册原生动态工具 |

**兼容方案与限制**

- DSH 的公开上下文接口不能可靠证明一次回调只属于指定的用户提交。采用逐行问答引用草稿，回切不自动发送。取最近合格的完整问答，跳过超限和不宜传出的内容，不生成后台摘要。不能保证 DSH 编辑器中已粘贴的文字能随来源撤回。
- 本地 Codex 0.153.4 的稳定协议没有满足本方案的动态工具契约。保留 Host 取材、用户确认保存与已选技能文本，不挂全局 MCP。没有开放直接遍历 Bot 文件目录、自动读写全部记忆或执行技能脚本。项目只读权限也不构成系统级文件读取隔离。
- 没有将已有 Bot 的长期记忆批量复制到 Codex。默认历史上限 6 轮共 3000 字，最多展示 32 条合格记忆，连接最多选择 10 条，逐轮默认最多 3 条共 800 字，仍受整条请求默认 8192 字限制。单轮模式会按勾选内容核对并在结束后关闭线程。已经发出的资料无法从外部撤回。
- 保留 `externalDispatch.enabled` 原默认值。启用后可分别通过 `dynamicMemory`、`skillGuidance`、`memorySuggestions`、`returnQuotes` 控制逐轮取材、技能说明、建议保存和切回引用。关闭逐轮取材时使用旧的首轮选择流程，依赖逐轮核对的技能入口一并隐藏。

## 运行证据

| 项目 | 结果 |
| --- | --- |
| 全量测试 | PASS。333 个文件，3207 项通过。另有 3 项仓库已标记的预期失败，涉及跨 Bot 更正、转述和时间可信度，见 [共享记忆契约](../../packages/dsh-bot/tests/deepening/shared-contracts.spec.ts)。中途一次并行构建清理了测试正在读取的 lib，串行重跑后全量通过，受影响套件与文件页独立回归 71 项通过 |
| 0.2.1-rc.2、0.2.2-rc.5、0.3.0-rc.1 的 materials | PASS。三版各 2 轮，重复执行 0 次。首问含角色、指令、前一轮和 REPORT_A17，追问只新增 NAMING_B22。未选的 UNSELECTED_R99 两轮均未发出。记录的请求与预览逐字相同 |
| 保存及切回 | PASS。保存编辑后的建议，切换本身不触发 DSH 请求。测试显式提交第二轮引用，回环请求只含第二轮的回复标记 |
| 三版 races | PASS。同名替换、启动中替换、确认前和启动中重载、重复确认、未授权调用。最终连接为替身 |
| 0.3.0-rc.1 隔离 Web UI | PASS。Playwright 在浅色 1350 像素与暗色 790 像素视口核对两次发送、折叠原文、保存建议、只带回最后一轮。暗色测试先打开会话再缩窄。两个窗口大小各记录 2 次请求，报告格式命中 [是，否]，测试命名命中 [否，是]，第三条始终未发出 |
| 0.3.0-rc.1 受管进程回收 | PASS。模拟账号，50 次连接检查与切换，100/100 个真实 Codex 子进程退出，提前报告关闭 0 次，最慢 44.5 毫秒。采样时相关活动资源保持 2 个。未做长时间在线压力测试 |
| rc.5 直接链接开发目录 | FAIL。Host 无法解析 `@deepseek-ai/dsh-tool-executor-native`。使用隔离的 rc.5 扁平安装目录和同一构建副本后，materials 与 races 均通过。没有修改日常安装或依赖锁文件 |
| 双桌面窗口端到端 | FAIL，未执行。并发与旧窗口由协议和组件测试覆盖，不能代替双窗口实测。单窗口在线结果见上方日常客户端实测 |

## 命令与文件

从仓库根执行 `export DSH_HOME="$PWD/.dsh-dev"`。使用 `scripts/pnpm check`、`scripts/pnpm check:docs`、`scripts/pnpm check:format`、`scripts/pnpm check:lint-budget` 和 `git diff --check`。构建会清理 lib，不能和读取 lib 的测试重叠。宿主运行 `node scripts/external-dispatch-binding.mjs <版本> materials` 和 `races`，旧版使用对应隔离 CLI 与安装模板。浏览器与进程压力核对使用隔离目录中的临时验收脚本。

本轮代码集中在以下文件，路径相对于 packages/dsh-bot。原工作区中的其他变更保留。

- 共享协议与 Host 包括 `src/shared/external-dispatch.ts`、`src/host/external-dispatch/{context,service,codex-thread}.ts`、`src/host/groups/engines.ts`、`src/host/registry-config.ts`、`src/host/bot-files.ts`。
- 界面包括 `src/client/components/{MainChatEngine,BotFileBrowser,BotMaterialsWorkspace,BotRightPanel,ChatReceipt}.tsx`、`src/client/{codex-main-chat,main-chat-timeline}.tsx`、`src/client/main-chat-state.ts`、`locale/{zh,en}.json`。
- 验证包括 `tests/client/{bot-panel,main-chat-composer-guard}.spec.tsx`、`tests/{external-dispatch,group-engines}.spec.ts`、`tests/{codex-main-chat,external-dispatch-binding}-profile.mjs` 与仓库根的 `scripts/external-dispatch-binding.mjs`。
- 文档包括本记录、[方案](../design/bot-unified-context.md) 与 [DSH API 核实记录](../dsh-api-notes.md)。
