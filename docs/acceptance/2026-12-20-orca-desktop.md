# DSH-Bot 本地客户端复验与 Orca 交互对照

本轮起于 2026-12-19 16:15 UTC 左右，已跨本地日期。下文采用 UTC，标注 +08 的时间除外。范围限本机插件及当前会话。按用户最新授权在日常客户端验证后本地提交，未推送、未发布。PASS 仅覆盖该行描述的行为。未执行或证据不足的验收项记为 FAIL。

已在当前日常 Desktop 验证群聊的成员数、回复定位、取消状态，直聊的引擎入口、新建群聊候选与只读提示。签名的 agy 在隔离环境用模拟凭据通过握手及选模。未代替用户登录或推理。没有把这些结果升格为公开发布验收。

**日常安装结果**。本机已更新到 `dsh-botgroup@0.8.0` 构建 `7fb61a439b`，原 Desktop 0.3.0-rc.4 保持打开。首份可用提交 `bf17b1e` 对应 `6c216e5105`。两次构建的差异只有群聊重新加载界面和两份翻译。默认回归最新为 3652 通过，既有 3 项预期失败和 1 项默认跳过另列。完整的最后一轮结果见[最终工作树及本机包](#最终工作树及本机包)。

## 来源与时间

| 时点 | 证据及适用范围 |
| --- | --- |
| 12 月 19 日 01 时至 08:46 +08 | 任务总记录、人工观察、DSH-Bot 修复、工作环境修复和独立审阅、模型错误恢复、委派与成员列表，合计七份。OBS-01 至 06 围绕引擎识别、工作目录、额度、成员列表、子会话模型和本地性。旧 task-451 有 5 个文件 7 个失败。仅两条有明确回环 EPERM。旧 15 文件 189 通过属当时选集。 |
| 12 月 19 日 15:39:56、17:05:23、21:20:30 +08 | 按 Git 顺序核对 3ddbe4a、16e40df、92b72f0。工作区和模型修复、Leader 监督合入及委派兼容修复均已在接手基线上。仓库 [API 笔记](../dsh-api-notes.md) 的上一阶段桌面记录包含 Codex、工作区、受控 429 和两测试模型，按历史报告引用。 |
| 12 月 19 日 15 时至 16:10 UTC | Orca 对照报告和 15 张截图。双方各六 Bot 的排序样本均为 A、C、B，部分延续旧上下文。Orca 角色引擎与 DSH 的一个 Codex 和五个原生 Bot 不等价。父对话可展开委派结果，迟到汇总、部分取消和全取消有单轮记录。缺失文件示例只有 Orca 截图呈现工具失败，DSH 的旧回复没有命令证据。网页截图、实现者自报和只读审查意见均未用于代替客户端验收。 |
| 16:17 UTC 起 | 接手后在改前快照复现 8 文件中 2 文件失败、102 例中 3 失败和 99 通过。两处同名拒绝提示和一处导出待审均可复现。后续每组验证记录快照目录，重叠用例不相加。 |

接手分支 `feat/bot-files-and-external-agents`，接手时 HEAD `92b72f0e7e6a4df16622dee51fb4e20ddf93823e`。起初 22 个跟踪文件有改动，4 个未跟踪。保留原改动、另外两棵工作树、未发队列和既有产物。读取根规则、任务和项目笔记。指定的 deepseek-harness 参考检出在本机不可见。开发依赖及宿主版本分开核验，未改锁文件。没有按历史记录自动派发、安装、清理或提交，只执行本轮用户授权。

## 本轮代码和交互

- **群状态**。用原生 delivery 状态、审核 flowId、成员版本和开始结束时间展示。排队没有伪造耗时。导出待审、成员自报阻塞和复核不通过有独立颜色及文案。待审测试构造 Host 实际所需的 flowId，并保留缺失、过期、无回帖的反例。拒批提示只对当轮同名参与者消歧，成员条、回帖和引用按群内身份补 Bot ID。保留原有拒绝提示断言。
- **定位与停止**。同一子会话保留一个执行卡和分步状态，折叠优先显示运行、待审及最近有效回帖。点击后先展开隐藏内容，再按需加载和定位。切轮、卸载或连点取消过期跳转。当前版本的整轮停止与单人停止分开，失效操作拒绝提交。Leader 派工、验证、复查、汇总按事件区分。自然派工展示实际成员数、回帖人数、回传后的更新序号及分步链接。
- **真实客户端促成的返工**。第一次更新后，历史自然派工标题为 1 人，折叠条却有 3 人。按初始点名与实际执行者的并集计算人数，排除纯发布回执和加入请求。另有两个更新都来自同一个工作结果。隔离 Host 复现 A 两次、C 一次加入 B 的同一执行，B 一次回复引发三条回传。现在仅在单个输出内按接收成员去重，三条原请求保留，A、C 各收到一次。旧记录照实显示，不重写历史。
- **委派与错误**。分清委派执行和发送内容两项授权，保留原范围和确认。Codex 主聊只认已确认 thread 和 turn 下的 commandExecution 终态。按事件 ID 去重，至多 16 条，仅保留顺序、状态及实际报告的退出码，超出提示截断。命令失败与正文完成分别显示。不保存命令行、目录和输出。无事件的历史继续注明未采集。
- **Antigravity**。对照 [Orca 固定版本 ACP 方言](https://github.com/stablyai/orca/blob/0c8b3928becdcb28cf25f7e8aadb133d3d7176dd/src/main/acp/acp-dialects/antigravity-dialect.ts#L333) 的模型目录及斜杠处理。实际使用 `agy`。保留 Host 对可执行文件、权限和会话的校验，主聊可见，原有第一个就绪 ACP 快捷项仍可见。排除通用 ACP 的重复入口及同名软链接。单次派工不暴露未实现的执行器，也不拦截普通文本。
- **连接核对**。打开 Antigravity 卡不启动检测。手动离线检测区分登录、凭据来源、模型目录、握手和进程回收。明确区分 `GEMINI_API_KEY` 与 `DSH_BOT_ANTIGRAVITY_API_KEY`，不显示值。CLI 登录状态不能代替 API 授权，退出码 0 不单独作为已登录依据。校验 default 权限、session.modes、模式变化通知和配置确认。拒绝错会话、缺省或冲突权限、模型不匹配等情况。一个来源失败不会复活旧目录或抹掉另一个已验证来源。群冷启动缺少就绪连接时引导手动核对，保留群权限审批。
- **目录提示**。本地实测工作区限制写入，批准的原生读取可返回相邻 Bot 的合成标记。修正了建群、权限和 Bot 默认目录提示，说明目录外读取可能发生。修正留空时误指向共享 Bots 工作区的校验提示。未更改用户的权限策略。

## 旧任务逐项核实

### OBS-01 引擎探测

PASS 到本机二进制和离线协议边界。Codex 0.172.0 的 SHA-256 为 `f30a99714dc984876864239ef60563949b1e21421a7c9180422f51fd39186bc6`。用最终包同字节的 Codex Host 模块、临时 HOME 和 CODEX_HOME、禁网、限制读文件和系统服务的子进程运行 `node codex-audit3.mjs <codex入口>`，退出 0。只允许 initialize、initialized 和不刷新的 account/read。空环境返回 `dsh-bot/codex-sign-in-required` 并退出，没有 thread/start。前两次临时适配器误把 DSH stdio 对象交给 Node，均退出 1，修正为三路数组后通过。真实订阅、发送和缺失文件实机复现 FAIL，未使用用户账号。

### OBS-02 工作目录

PASS 到受控 Host 路径、写入及重载边界。实测两个默认 Bot、一个自选目录 Bot、两个默认群和一个指定旧路径群，六个根不同。六个根的 cwd、workingDirectory、sandboxPolicy.workspaceRoot 一致，六个群子会话也匹配各自群根。按会话路径写入同名不同内容的标记，群内另一成员路径可读，重载后原值仍在。组内文件传递、控制器先恢复和旧路径重开有单独断言。

在官方 CLI 原生工具上以五次精确合成审批验证了本目录 write、read、bash。尝试跨 Bot 写入时，原生 bash 结果报告 workspace-write 拒绝，退出码 1，目标文件不存在。宿主工具包装的 `isError` 仍为 false，所以验证同时检查沙箱诊断、退出码与落盘状态。读取另一个 Bot 的合成标记经批准成功。**目录独立不提供同一系统用户下的读隔离**。禁止跨目录读取的强保证 FAIL，未更改系统策略。没有在日常资料上做读写越界实验。

### OBS-03 与 OBS-04 模型错误及建群候选

- PASS，CLI 真实 Host 启用原生 llm-retry 和本机确定性提供方。HTTP 429、1113、余额不足只尝试一次，开场失败原因为 `quota-exhausted`。切换到另一个合成模型并手动重试后完成。普通短期限流又触发一次 `llm/retry`、`llm/retry-started` 后完成。三轮共四次适配器调用，真实模型请求为 0。没有充值，没有制造真实限流。
- PASS 到自动测试涉及的建群、刷新、成员和开场竞态路径。日常客户端中新建真实失败开场 Bot，再从失败到成功对比候选列表的整条路径 FAIL，未向日常资料写入测试 Bot 或发起模型调用。早期看到的缺项不能倒推出唯一原因。

### OBS-05 原生委派及历史请求

**本轮新观察**。用仅输出元数据的本地解析器，限指定测试 Bot 的主会话绑定、subagent/catalog 指向的子会话和指定六 Bot 测试群。核对父子 ID、目标 preset、压缩 JSONL 的 descriptor、model/selection、request/header.config 等字段。没有复制聊天正文、密钥或个人账号资料到报告。

| 对象 | 实际记录 | 可下结论 |
| --- | --- | --- |
| 12 月 19 日 01:11:26 +08 的旧复核子任务 | 目标当前模型为 `claude/claude-opus-5-5`，记录最后编辑在创建子任务之前。子会话 selection 和唯一请求头均为 `deepseek-account/deepseek-flash`，父子关系和 preset 正确 | 当时的偏差已进入请求配置，超出了 UI 标签层面。当前配置和时间戳不能还原全部历史配置，也没有从提供方侧核验实际推理 |
| 12 月 19 日 23:25:49 +08 的六 Bot 对照直聊委派 | 复核 Bot 未显式配置模型。父请求和子会话 selection、唯一请求头均指向 deepseek-flash | 这一轮与继承一致。两个历史子任务的 descriptor 均为 v3、spawn、continuable，无 model 字段 |
| 旧六 Bot 测试群 | 7 轮、32 条 delivery、19 个不同子 ID。17 份原生子会话与父 ID、preset、群 cwd 全部相符，共 19 个请求头，路由为 deepseek-flash。群根零请求头 | 另 2 个 ID 属 Codex 外部执行，无对应 DSH JSONL。未把它们计作原生模型执行。历史记录不会因安装新版而改变 |
| 新包与独立 CLI | 真实 Host，合成模型，显式和继承两组均先运行再冷恢复。显式子会话 selection 和 header 同为 `mock-other/target-model`，未设模型时两者同为父模型 `dp-b6b/fixture` | 当前两条路径的原生路由 PASS。真实 Claude 请求和对应桌面模型栏复验 FAIL，遵照用户要求不配置 Claude |

### OBS-06 本地性

本机安装包 app.asar 内 `dsh-llm-deepseek-account/lib/index.js` 通过账号鉴权和 Messages 路由发起请求。`dsh-llm-deepseek/lib/index.js` 第 355、456 行的默认地址为 api.deepseek.com，允许配置影响地址。现有历史请求头只支持确认提供方与模型。没有历史网络观测可证实际终点，不能把本地客户端等同本地推理。对“已证明纯本地推理”的验收为 FAIL。

## 离线 ACP 证据

1. 核验 Apple 签名及发布摘要。Antigravity CLI 1.6.0 为 `9889c696113f356c7e76061a569c38a992d375c55b611a27b4081a3f8ca74a4f`。用空 HOME、CFFIXED_USER_HOME、单独临时目录、禁网、限制系统服务和文件访问。空环境 `agy login --status` 本身退出 1，识别未登录的检查器退出 0。没有检查日常登录。
2. 用同一 Host 代码运行 `node probe.mjs <agy>`、`node method-names.mjs <agy>`，退出 0。ACP v1 stdio 确认有 oauth-personal、gemini-api-key 和 agent-platform 三个方法。本插件本轮只走 gemini-api-key，使用合成占位值。session/new 获得 8 个模型，默认 gemini-3.1-pro，包含 gemini-4-neon 和 gemini-4-hydrogen，default 及切换非默认模型均收到确认。无 prompt，不能证明线上可用。
3. 签名 CLI 的离线 opt-in 测试另行开启，保留产品沙箱。错模式、取消、失联、权限、伪造身份、错模型、缓存和来源错误使用模拟 ACP 对端。未将模拟端的对话、取消或清理视作真实服务端证明。
4. 额外贯通 ProductDirectory → openAgent → 真实 agy。首个临时检查器未按 UTF-8 解码二进制帧，退出 1。修正检查器后发现，完全禁止绑定本机地址会让初始化在 authenticate 阶段以 -32603 拒绝启动本地语言服务。仅为 agy 目录发现放行回环监听和绑定，去掉原先可向回环发起连接的宽泛规则。线上对话仍需服务商连接，本轮没有使用。限定只运行握手和配置方法，在相同的离线限制下验证两种占位密钥来源各 8 个选项，实际启动两个非默认模型配置，四个进程全部退出 0。2 至 4 号探针保留失败，5 号验证该本机监听条件，最终 `proof/packages/dsh-bot/engine-check.mjs` 以产品发现参数再测，退出 0。增加可选实 CLI 测试覆盖非默认模型确认和关闭。

## 可核对的运行记录

审计目录 `R=.dsh-dev/orca-audit-dEiuxn`。每次 `node "$R/snapshot.mjs" <名称>` 新建独立快照，按 Git 跟踪和未忽略未跟踪清单复制文件，链接既有依赖，不在共享工作树运行 clean 或覆盖 lib。每个命令的同名日志保留时间与终态。全量检查使用空环境、独立 HOME、CFFIXED_USER_HOME、DSH_HOME、TMPDIR 和离线包管理，测试自带沙箱。外层 macOS 限制用于可兼容的定向验证。需要本机回环的用例放行回环。需要原生子沙箱的用例未再套一层系统沙箱，不能由离线标记推断所有进程零外联。

- 版本为 macOS arm64、Node 26.13.1、`scripts/pnpm -v` 11.25.0（仓库声明 11.28.5）、Vitest 4.1.11、TypeScript 6.0.3、开发依赖 DSH 0.2.1-rc.2、Cordis 4.0.5、Schemastery 3.18.5。CLI 和日常 Desktop 都是 0.3.0-rc.4。插件沿用 0.8.0，以包 SHA-256 区分构建。
- `accepted/sources.sha256` 有 2598 个文件，清单摘要 `28cc00d616352165a80a2381596778dc0b90ec8542ae67c1a4021b5ec4e0372b`。文档在验收后另加。中间版 verified 与 release 的源文件差异仅为 groups-model-profile.mjs，重新构建打包后用 cmp 确认包逐字节相同。daily 相对 verified 进一步收窄 agy 发现沙箱并增加实 CLI 测试。accepted 与 daily 仅两份 CLI 测试文件不同，复建后使用 cmp、diff -qr 核对包与 lib 一致。proof 使用与 accepted 相同的包、同 lib 和单独生成的合成 Host 探针。没有用旧网页截图替代客户端。
- 首份已提交构建 accepted 的包 SHA-256 `6c216e51050baf59cae0a5f6cb852d0200c92984c17af0baa37d1b6e902aac6a`。客户端 lib/client.js 摘要 `b0c1d3b687b6da1aefebd8984157e4a589b8f3eadf79888c3ed0d4d14bb82ac5`。客户端文件与 verified 一致。

### 复跑命令

下面命令在对应快照根执行。DSH CLI 由 desktop-compat-runtime.mjs 使用 `scripts/dsh`。临时脚本在审计目录内，依赖本机签名程序及既装依赖。没有向真实模型发送请求。

```sh
export DSH_HOME="$PWD/.dsh-dev"
export pnpm_config_offline=true pnpm_config_verify_deps_before_run=false
scripts/pnpm check
scripts/pnpm -C packages/dsh-bot exec vitest run tests/client/{group-turn-execution-status.spec.tsx,group-inline-execution.spec.tsx,group-reply-fold-card.spec.tsx,group-reply-folds.spec.ts,ux-workflow-redesign.spec.tsx,supergroup-ui-projection.spec.tsx,issue-60-ui-a11y-i18n.spec.tsx,theme-tokens.spec.ts}
scripts/pnpm -C packages/dsh-bot exec vitest run tests/client/{group-turn-execution-status.spec.tsx,group-inline-execution.spec.tsx,group-reply-fold-card.spec.tsx,group-reply-folds.spec.ts,ux-workflow-redesign.spec.tsx,supergroup-ui-projection.spec.tsx,issue-60-ui-a11y-i18n.spec.tsx,theme-tokens.spec.ts} tests/{bundle,codex-thread,external-dispatch}.spec.ts tests/client/receipt-navigation.spec.tsx
DSH_BOT_TEST_LOCAL_AGY=1 scripts/pnpm --filter dsh-botgroup exec vitest run tests/{antigravity-engine,acp-catalog,acp-live,engine-login,engine-settings,engine-usage,group-engines,multi-engine,peer-engines,external-dispatch}.spec.ts tests/client/{antigravity-engine-ui,acp-switch}.spec.tsx
scripts/pnpm -C packages/dsh-bot exec vitest run --maxWorkers=1 --no-file-parallelism tests/{group-native-tools,memory-loop,integration-connectors,proactive-review,deepening/network-guard,workspace-binding-regression,workspace-binding-security,model-failure,onboarding-race,codex-probe,delegate-model,main-session}.spec.ts tests/client/{group-create,bot-directory}.spec.tsx
scripts/pnpm typecheck
scripts/pnpm lint
scripts/pnpm check:lint-budget
scripts/pnpm check:tooling
scripts/pnpm check:format
scripts/pnpm check:docs
scripts/pnpm --filter dsh-botgroup pack --pack-destination "$PWD/.dsh-dev"
export DSH_BOT_ARTIFACT="$PWD/.dsh-dev/dsh-botgroup-0.8.0.tgz"
node scripts/desktop-compat-runtime.mjs --mock-only --cli groups-model
node scripts/desktop-compat-runtime.mjs --mock-only --cli background-natural main-session-fresh delegate-continuation groups-model groups-natural groups-concurrent groups-workspace onboarding-native supergroup-runtime supergroup-promotion
node scripts/desktop-compat-runtime.mjs --mock-only --cli native-tools
```

以上是命令主体。选定用例使用 zsh 花括号展开。实际入口见 `$R/native`、`$R/offline`、`$R/agy-run`、`$R/tooling`、`$R/host3` 和 `$R/host-native`。限本轮测试目录，不在日常 profile 运行。下列命令在 proof 的独立环境运行，都以合成模型作为唯一提供方，结果目录中的 summary.json 均核包摘要、宿主、分阶段状态。

```sh
node scripts/audit-explicit.mjs --mock-only --cli delegate-continuation
node scripts/audit-inherit.mjs --mock-only --cli delegate-continuation
node scripts/joined-audit.mjs --mock-only --cli groups-natural
node scripts/rate-audit.mjs --mock-only --cli onboarding-native
node scripts/roots3-audit.mjs --mock-only --cli groups-workspace
node scripts/perimeter2-audit.mjs --mock-only --cli native-tools
```

六组命令分别对应 `desktop-compat-` 下后缀 `R5rXrA`、`BZZRVH`、`QSTjEo`、`rtHAeb`、`2mIOXg`、`eZloZn`，均退出 0。历史读取为 `node "$R/historical-models.mjs"`，退出 0，读取时不写入用户会话。合成原生会话的独立解析用 `node "$R/frames-daily.mjs" accepted <完整包摘要> hostall`。检查显式和继承各 5 份、群模型 45 份会话的 Zstandard 帧，按子会话、父群根、路由对照 27 条群模型调用，其中 3 条经冷启动恢复。

### 失败记录与修正过程

| 快照 | 历史结果及处理 |
| --- | --- |
| before、ui、ui2 | 初次离线 pnpm 预检因无离线元数据退出 1，未安装。关闭依赖自动复检后原群回归退出 1。随后修正复用会话的卡片数量、停止时的版本夹具。未构建时类型检查退出 2，构建后重跑。 |
| ui3、acp | ui3 局部通过，全量退出 1。Harmony 测试的硬编码临时路径改用 tmpdir，原生沙箱不在外层沙箱中重复嵌套。ACP 定向起初缺 lib，构建后可运行。修复 effect 依赖等 lint 诊断。 |
| candidate、more | candidate 全量 3644 通过，仅当次。早期 CLI 探针受只读仓库路径权限和启动时序影响。more 的新增停止按钮改变可访问名称及按钮数量，使用独立的停止与回复定位断言，修正列表 key。 |
| run2 | 全量退出 0，3649 通过，早期 UI 105 通过。CLI 原生工具在嵌套外层沙箱下失败，单独保留原生沙箱复跑通过。实际桌面发现自然派工偏差，补充 joined 探针，修复前退出 1，单个输出错误地返回三次。 |
| final、ship | 新用例把隐藏详情与可见折叠条一起计数，final 退出 1。改为分别断言可见条、早期步骤链接、可访问标签和错误接收者不显示序号。ship 退出 0，3650 通过。独立探针曾临时写在该快照的测试目录下，故不用其 lint 数量作为最终依据。 |
| ship 附加探针 | roots 未声明 sandboxPolicy 注入而退出 1。roots2 新增群未像另两群一样由控制器先恢复，ownedRoots 为 1，退出 1。roots3 补齐第三群预恢复并保留 0 的断言。perimeter 误用工具 isError，退出 1。perimeter2 检查具体拒绝诊断、退出码、目标不存在和原始标记不变。 |
| release、evidence | 独立 CLI 探针首次缺 lib，退出 1，核对复制 lib 后重跑。release 的 groups-model 冷启动报 Remote 未导出，hostall 退出 1。源码表明服务提供在先，待 Supergroup 启动后才导出群 Remote。修正测试启动条件，先等待公开的 dshBotAutomation.status() 就绪，启动失败立即报错，不重试 send，不改生产调度。 |
| verified | 上述修订后 groups-model 的首次与冷恢复共三轮均退出 0，三次 JSONL 检查各核对 27 条，未将重复轮次相加。f1a734f3ac 已暂存，未更新到日常。接着对验证中发现的 agy 本机监听依赖进行收敛，形成 daily 包。 |

| daily | 10 套件的 CLI 命令退出 1，另跑 native-tools 退出 0。groups-workspace 的控制器先恢复测试在插件重载后立即调用 open，遇到严格定义已撤回。逐行核对 Host index.ts，提供服务后还需注册 Remote。该情形证明测试时序有漏洞，无法据此判定日常用户触发过相同故障。 |
| accepted、readiness | groups-workspace 在每次激活后获取该次实例的就绪状态。groups-concurrent 的冷启动也使用相同判断，保持原幂等断言，未添加请求重放。对两个文件的修订均不打入安装包。 |

## 第一份本地提交的检查表

下表以 accepted 为准。daily 的默认 check 也以 0 退出，但另跑的 CLI 套件曾失败，两个结果分开记录。测试范围有重叠，禁止相加。

| 项目 | 结果 | 证据与限制 |
| --- | --- | --- |
| 默认 `scripts/pnpm check` | PASS，退出 0 | 365 个文件，3650 通过，另有 3 个预期失败和 1 个默认跳过。构建、测试、typecheck、lint 均完成。 |
| 共享记忆 S01、S02、S03 | FAIL，既有预期失败 | `tests/deepening/shared-contracts.spec.ts` 的 it.fails 在私有 v1 上表达尚未实现的共享 v2 合同。未启用跨 Bot 共享。 |
| 两个新增 UI 文件、原群回归、扩展回归 | PASS，均退出 0 | 2 文件 15 例、8 文件 106 例、12 文件 214 例。保留折叠拒绝提示和导出审批前置条件。 |
| 引擎与 ACP | PASS，退出 0 | 12 文件 170 例。显式开启默认跳过的实签名 agy 测试，校验离线模型列表、配置变更和资源释放。 |
| 串行复验 | PASS，退出 0 | 14 文件 182 例。含旧 task-451 五个文件和本机回环相关测试。旧 15 文件 189 例不作为新计数。 |
| 真实 DSH CLI 配合合成模型 | PASS，两个命令均退出 0 | `accepted/hostall.log` 中 10 套件 14 个阶段，`hostnative.log` 中 1 套件 1 个阶段。核验 11 个首次启动和 4 个冷恢复，覆盖委派、成员路由、并发、取消、文件、工作区、开场及 Supergroup。目录后缀 `dd3oFO` 和 `JRQfp8`。 |
| 独立复跑启动与恢复 | PASS，均退出 0 | `readiness/cycle1.log` 与 `cycle2.log`，相同清单、lib 和 tgz，命令 `node scripts/desktop-compat-runtime.mjs --mock-only --cli groups-workspace groups-concurrent groups-model`。后缀 `g0NyOz` 和 `mTBBbo`。每次 5 个阶段，逐次核验 27 条路由。 |
| 构建与检查 | PASS，均退出 0 | 独立 typecheck 及根目录、插件、构建、coordinator 四份配置分别执行 `scripts/pnpm exec tsc -p <配置> --noEmit`。插件的三份使用 `-C packages/dsh-bot`。pack 退出 0。 |
| lint 与预算 | PASS，退出 0 | 1278 个文件，0 错误、377 警告、509 条信息，预算 378。对 before 和 accepted 另跑 `scripts/pnpm exec biome lint packages --reporter=json`，退出码分别为 1 和 0。按文件、规则和消息前缀汇总，警告无新增，移除一项 useExhaustiveDependencies 错误。初次临时报表解析误判字段类型，改按原始 JSON 字段核对。 |
| 语言、主题、文档与格式 | PASS，退出 0 | `node "$R/locale-check.mjs" "$R/accepted"` 核对中英 3337 个字符串及占位符，含 3209 个 UI 键、113 个工具键。初版解析器不能处理嵌套配置，已改为递归。亮暗主题仅验证两套 token 定义和样式使用。check:docs、check:format 及 git diff --check 均通过。 |
| 工具链 | PASS，退出 0 | check:tooling 的 85 项通过，1 项因未提供旧版 rc.3 官方归档而跳过，该归档核对记 FAIL。 |
| 旧版专用升级套件 | FAIL，预检退出 1 | `node packages/dsh-bot/tests/deepening/release-fixtures.mjs` 检出 dist 缺原版 0.3.2、0.4.0、0.4.1 的三个 tgz。默认 check 不含 *.release.spec.ts，未跑 test:release，未用现有源码补造旧包。当前包自身的冷加载与损坏检测另有默认用例覆盖。 |

## Desktop 安装核验

### 隔离尝试和旧预览

- 独立 Desktop 全套交互验收 FAIL。用户指定仅使用现有日常客户端之前，曾在单独 HOME、profile、模拟数据和外层沙箱尝试官方程序，外层沙箱与 Chromium 子沙箱不兼容，未获得可验窗口。经用户允许保留应用原生沙箱，另用独立 HOME、CFFIXED_USER_HOME、本机拒绝代理和 Host 网络限制。一次无有效窗口，另一次看到六 Bot 的离线验收群、离线回帖和引导层，未完成交互。进程 38946、40971、41901 都已退出。启动结果与界面可用性分开记录。未将早期隔离包或网页结果计入最终客户端。
- 用户随后指定只在已登录的日常客户端中更新和验证。没有再启动其他客户端。日常客户端沿用自身账户及网络环境，未使用额外的离线拦截。无法据此保证客户端自身无后台联网。没有发起真实登录、推理、测试消息、排队发送或授权确认。
- 旧代理报告曾递归重建 `.dsh-dev/desktop-antigravity-preview` 下的预览内容，记录中也有更早的目录初始化动作。保留原文与目录。当前两份客户端副本摘要前后一致，分别为 lib/client.js `25e390ef7bb31800ede9580c360b9d04a9d58b6ac70e2d623af8fa7c546498c7`、module-manifest.json `f5ab1af540918ef4880d897626161d99a2a3d661dc2d45e165651e9a265b03c8` 和 index.js `e3f155d6ca535d9d54f95cf79b3d74349be7759d5cf48da4fe99e81249b2210d`。删除前范围与是否独占无法追溯，核实为 FAIL。本轮未运行旧预览脚本，未清理或重建既有目录。

### 日常客户端

经用户授权仅更新当前日常 profile 的 dsh-botgroup 插件和必要的四个插件安装元数据文件。核验官方 `/Applications/DeepSeek Harness.app` 的签名和 0.3.0-rc.4 版本。按实际 file 引用解析旧包，先核对包条目、文件类型、字节摘要、依赖、路径和归属。当前测试群显示空闲、无待处理请求时通过应用菜单正常退出，核对冷态后备份，逐项原子交换，每步检查，异常按相反顺序恢复。未替换应用本体、系统设置、用户配置或聊天库。客户端正常使用所产生的状态写入未做回滚。

涉及 `~/.dsh/profiles/desktop` 下的 `node_modules/dsh-botgroup`、`package.json`、`pnpm-lock.yaml`、`node_modules/.pnpm/lock.yaml`、`node_modules/.modules.yaml`。备份覆盖插件目录及这四个文件，不含账号或会话库的全量备份。记录位于 `$R/installation-<新包前十位>/` 中的 prepared、backup-verified、installed JSON 和 backup 子目录。备份及原位安装包均保留。不复制这些备份到报告中。

| 时间及构建 | 核验 |
| --- | --- |
| 开始时 0.8.0 | `43001d971de468afc8718e935bdcd934af3ff7751b11ebac1838719ccd7894f2`，与原安装的 1320 个文件匹配。 |
| 16:48:57，run2 | `f3c7a61f1aeeee9264adddc0d4fe3e2cf15903d19790d45e716a65d9a58d7f99`，94 个文件变化。备份 `$R/installation-f3c7a61f1a/backup`。正常重启后复核插件、元数据和原包。 |
| 17:29:23，accepted | `6c216e51050baf59cae0a5f6cb852d0200c92984c17af0baa37d1b6e902aac6a`，较上次 9 个文件变化。备份 `$R/installation-6c216e5105/backup`。本次引用 `.dsh-dev/compat-6c216e5105/dsh-botgroup-0.8.0.tgz`。 |

第一次更新后，日常客户端中看到六人取消轮，四人有耗时，另两位没有伪造时长。另一轮两人中一人完成用时 17 秒，一人取消用时 6 秒。定位已完成回复后焦点移到目标，能展开和收起执行详情。此时发现实际派工人数与标题不符，返回代码修复，未把第一次更新作为最终验收。

17:29 至 17:31，在同一日常 Desktop 的 `dsh-app://app/` 窗口中重新核验。通过 macOS 辅助功能树检查控件名称、状态、焦点和实际点击结果，没有另开网页或运行调试脚本注入客户端。

- PASS。原六 Bot 群七轮历史均在。六人广播有六条可定位状态。自然派工从旧标题 1 人变为 3 人，成员已回帖 2/2 人。展开的两个更新入口分别聚焦到第一次与第二次汇总。六人广播中折叠的复核回复经点击后展开并聚焦。部分取消轮的完成者仍能展开 23:46 的长回复。单人和两人轮次计数分别保持 1、2。
- PASS。直聊引擎菜单保留 DSH、Codex、Claude Code、OpenCode 和 Antigravity。进入 Antigravity 显示 1.6.0、尚未核对、离线检测按钮、两种环境变量名、仅登录 CLI 无法授权的提示。未点检测、未绑定，取消后原有模型和推理等级未变。
- PASS。新建群聊面板中六位对照成员都可选，未选择、未建群。更多设置提示每群默认独立目录并提示工具可能读取目录外文件。Codex 旧回复虽在正文提到退出码，展开详情明确只有文字，未采集文件差异、命令退出码或测试记录。切回测试群，输入可用，状态空闲。
- 新观察。冷启动中一度出现群聊发送保护，要求刷新且输入禁用，未显示就地刷新入口。随后自动恢复，未重新发消息。原生顶部曾短暂出现内部模式名称，切回后显示为群聊。未假设该现象与 CLI 测试相同，也未改写宿主内部状态。

在用户追加允许验完提交后，于 17:32:13 先保存可用版本 `bf17b1e51d9baa486094eea9419d7977437ba092`。按精确路径提交与群状态、引擎及回归有关的 45 个文件，包括接手时的相关未提交实现。逐文件与 accepted 比较一致。之后才继续以下独立优化。

## 冷启动期间的群聊恢复

保留上一个可用包，在其基础上单独改进启动时的发送保护。正在读取时显示进度。首次读取失败或群聊尚未出现在目录中时，提示保留草稿并给出“刷新群聊”。只更新群目录，刷新中锁定按钮，不确认、不重放发送，恢复前继续禁止输入。首个订阅已经发起读取时不再立刻覆盖该请求。保留原有发送错误文案和确认边界。

- 新增差异限于 `src/client/workspace-group.tsx`、`locale/en.json`、`locale/zh.json`、`tests/client/issue-60-ui-a11y-i18n.spec.tsx`。快照 `recovery/sources.sha256` 共 2598 个文件，清单摘要 `f5d91124ef8c757116b600533306ab6c3e7883eb6c6bd92c2708a6dd41750309`。两次打包的 1320 个条目全部逐项比较，仅 lib/client.js、其 map 和两种 locale 字节不同。Host 与前一包一致。
- 新包 `7fb61a439b46e283a50c2f6b72b19434642f7d3622be4d69074c6d01348b67d6`。lib/client.js 的 SHA-256 为 `5c504bb39d6bd51ac69ddfa7f22e627a3cf1a29e176d7bb4b3dfb6c935098697`。新增的按钮不启用任何额外权限。
- 初次并发运行单独的 tsc 时 lib 尚未构建完成，tsfocus 退出 2，保留日志。构建结束后根配置和插件的三份配置串行全部退出 0。默认 typecheck 也退出 0。
- 新增 `scripts/pnpm -C packages/dsh-bot exec vitest run tests/client/{group-routing,issue-60-ui-a11y-i18n,use-style-sheet}.spec.tsx` 退出 0，3 文件 41 例。中英文分别验证远端未注册、重试后目录为空、读取中再次点击、恢复原草稿且发送为 0。
- 另在与 recovery 一致的独立副本中用合成数据运行 `scripts/pnpm -C packages/dsh-bot exec vitest run tests/client/sixteen-audit.spec.tsx`，日志 `sixteen/matrix.log`。退出 0，中英两例通过。16 名同名并发成员各有唯一停止标签，折叠与展开按轮共用一个计时器，连续 10 次计时一致，结束后仅 8 个完成成员有回复链接，8 人取消，计时器回收。该验证为 jsdom，不能证明窄屏像素布局、对比度和实际帧率。

### 最终工作树及本机包

下表只统计 `recovery`，日志与 accepted 的同名命令对应。源码和产物摘要见上。两套结果独立保留。

| 验收 | 实际结果 |
| --- | --- |
| PASS 默认回归 | `scripts/pnpm check` 退出 0，365 文件，3652 通过，3 个既有预期失败，1 项默认跳过。单独启用该项后引擎组 12 文件 170 例通过。 |
| PASS 定向回归 | 双文件 15 例，群 8 文件 108 例，扩展 12 文件 216 例，串行 14 文件 182 例，均退出 0。上述新增 3 文件恢复测试与各组重叠，不累加。 |
| PASS 工具检查 | lint、预算、类型、打包、格式、文档及工具测试退出 0。0 错误，377 警告，509 条信息。工具测试 85 通过，原 rc.3 归档项仍跳过。语言校验覆盖中英 3339 个字符串，含 UI 键 3211。 |
| PASS CLI | 新包跑 11 套件 15 阶段通过。两个目录后缀 `dm5SsY`、`Ae6oLh`。第二轮独立探针在 proof2，六个目录后缀 `8p6Eup`、`SeaNjV`、`gydZJc`、`Vop1hO`、`TOYVR0`、`dvZGvU`。用 `node "$R/frames-recovery.mjs" recovery <完整包摘要> hostall` 核对显式、继承和 27 条群路由，退出 0。 |
| PASS 本机安装 | 17:40:06 UTC，`$R/installation-7fb61a439b/backup` 保留上一版本及元数据。日常引用 `.dsh-dev/compat-7fb61a439b/dsh-botgroup-0.8.0.tgz`。正常重启后插件、锁、包引用及备份逐项匹配，抽查的 cordis.patch.yml、cordis.yml、pnpm-workspace.yaml 和 pnpm 工作区状态文件摘要均未变化。 |

安装前运行 `python3 "$R/plugin-recovery.py" install <完整包摘要> recovery --preflight`。正常退出客户端后运行同样的命令去掉 `--preflight`，再运行 `python3 "$R/plugin-recovery.py" verify <完整包摘要> recovery`，启动后重验，均退出 0。这里记录当时的操作，工具只适用于当次封存的文件和基线，不能照搬到其他安装。

最终客户端实测 PASS。17:40 至 17:41，在日常 Desktop 看到群聊恢复提示、“刷新群聊”和禁用的输入框。点击刷新后七轮历史仍在，输入恢复可编辑，未出现新轮次或自动发送。由于自动读取也在工作，不能仅凭这个时间顺序判断是哪次读取完成了恢复。没有向现有草稿写测试内容，保留非空草稿的验证来自自动测试。

再次点击第一次、第二次回传的定位按钮，焦点到达不同的对应回帖。点击折叠状态条中的复核成员后，长回复展开并获得焦点。六人取消和双人部分取消均显示原始状态与耗时，双人轮中完成者的长回复能展开。重查五个引擎入口、Antigravity 被动连接卡、历史 Codex 证据提示、六名建群候选和目录外读取提示。取消连接卡未改变模型。未在日常账户点击离线检测、创建群或发送消息。保留原窗口在六 Bot 测试群，输入正常，群空闲。原生标题旁的模式名在冷启动时仍可能先显示 `dsh-bot-group-root`，切回该群后显示“群聊”。该项是当前可见的显示局限。

## 验收边界及后续

- FAIL。登录、实际推理、线上额度、真实 OAuth 或 API 密钥有效性留给用户。Antigravity 仅启用已核验的 API 密钥路径，用户自行在启动环境提供一种来源后主动离线检测。仅登录 CLI 不能授权聊天。模型列表可读不保证能发起请求。Claude 未配置。真实群内取消后的后台副作用、工具失败事件、发送审批与实际委派模型栏未在日常账号发新请求验证。
- FAIL。没有在真实 profile 创建测试成员、制造失败开场或触发限流。历史记录能验证读取、展示和切换，不能验证新版实时生成。没有改日常主题或窗口偏好，亮色、16 人窄屏实际渲染、真实跨页滚动和长时间运行性能仍缺客户端证据。没有验证其他系统及 DSH 版本。
- FAIL。旧版升级专用归档缺失、私有记忆与共享 v2 的三条合同差距、旧预览清理范围都保留为未决。未合入额外用户配置，未自动发送旧队列或改系统安全策略。遵从用户本轮明确的保留要求，未清理 `.dsh-dev`。
- 本地可回退点为 `bf17b1e` 与 `compat-6c216e5105`，原始安装备份在 `installation-f3c7a61f1a/backup`。未执行实际回滚。后续启动体验改进与本验收记录在同一份本地提交，外部两份总记录附其提交号。

## 变更清单

相对接手快照改动的 39 个文件如下。均位于 `packages/dsh-bot/`。

- `locale/en.json`
- `locale/zh.json`
- `src/client/components/ChatReceipt.tsx`
- `src/client/components/EngineCatalog.tsx`
- `src/client/components/EngineManager.tsx`
- `src/client/components/GroupTimeline.tsx`
- `src/client/components/GroupTurnExecution.tsx`
- `src/client/components/GroupsPanel.tsx`
- `src/client/components/MainChatActions.tsx`
- `src/client/components/MainChatEngine.tsx`
- `src/client/group-turn-status.ts`
- `src/client/styles/groups.module.css`
- `src/client/workspace-group.tsx`
- `src/host/data-flow/outlets.ts`
- `src/host/external-dispatch/acp-directory.ts`
- `src/host/external-dispatch/acp-program.ts`
- `src/host/external-dispatch/cli-status.ts`
- `src/host/external-dispatch/codex-thread.ts`
- `src/host/external-dispatch/local-agent.ts`
- `src/host/external-dispatch/products.ts`
- `src/host/external-dispatch/service.ts`
- `src/host/groups/turn-runner.ts`
- `src/shared/acp-catalog.ts`
- `src/shared/acp.ts`
- `src/shared/external-dispatch.ts`
- `tests/antigravity-engine.spec.ts`
- `tests/bundle.spec.ts`
- `tests/client/antigravity-engine-ui.spec.tsx`
- `tests/client/group-inline-execution.spec.tsx`
- `tests/client/group-turn-execution-status.spec.tsx`
- `tests/client/issue-60-ui-a11y-i18n.spec.tsx`
- `tests/client/receipt-navigation.spec.tsx`
- `tests/codex-thread.spec.ts`
- `tests/external-dispatch.spec.ts`
- `tests/group-concurrent-profile.mjs`
- `tests/groups-concurrent-profile.mjs`
- `tests/groups-model-profile.mjs`
- `tests/groups-workspace-profile.mjs`
- `tests/harmony-migration.spec.ts`

另有以下 7 个接手时已改动文件。它们保留了接手时的字节，与本轮代码共同构成已验证的本地提交。

- `src/client/group-reply-folds.ts`
- `src/host/external-dispatch/cli-profile.ts`
- `src/host/external-dispatch/peer.ts`
- `src/host/external-dispatch/providers.ts`
- `src/host/external-dispatch/settings.ts`
- `src/host/external-dispatch/status-query.ts`
- `src/host/registry-config.ts`

另新增本验收文档，附加目录只向两份获准的总记录末尾追加。运行日志、构建副本及安装备份留在本地受限审计目录。
