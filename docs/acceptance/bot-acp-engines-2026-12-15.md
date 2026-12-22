# 本机 ACP 引擎验收记录

2026-12-15 · [设计及分期](../design/bot-acp-engines.md) · [DSH API 核实记录](../dsh-api-notes.md)

## 本版可用范围

本次实现 M6～M8 的自定义离线单聊和 Qwen Code 检测。测试使用 macOS Apple Silicon、DSH 0.3.0-rc.2 隔离 Web Host 和 Chrome。日常客户端、CLI 登录及模型配置均未变更。现有 Codex、Claude Code、OpenCode 保留各自的产品校验。这三个产品的真实账号本轮没有复测。

1. 在「Bots → 设置 → 执行引擎」添加一次连接。也可在研究员输入框打开「执行引擎 → 管理执行引擎…」。对话入口通过原生弹窗复用管理页，保持原 Bot 和草稿，免去跨页面跳转。点击「添加引擎」，在「常用引擎」里选程序，检查自动填写的路径和参数。找不到安装位置时可刷新或手动指定。
2. 只有列表里找不到所需程序时，才点「自定义本机 ACP」并输入显示名、绝对路径和逐行参数。参数和路径会保存在连接记录里，不能填写凭据。只有勾选信任并点击「检测连接」后才允许启动。检测只发 ACP v1 的初始化请求。连通后可以退出，状态为「已连接 · 待试用」。
3. 点击「试用两轮对话」。程序需能在临时目录独立运行，回答 OK 后准确返回上一轮收到的随机代号。通过后点击「用于研究员」，核对新消息范围，再确认切换。全局设置只保存连接，使用哪个引擎由每个 Bot 分别决定。
4. 通过原输入框连续发消息。回复署名仍是研究员，显示连接名称。停止、切回 DSH、停用或移除连接后，已显示的回复仍可查看。停用或重检不替用户改用其他引擎。再次启用需重新检测、试用和确认。移除后同名添加会获得新 ID。
5. 通用路径仅允许单聊的 Bot 显示名和新文字。不发送旧历史、角色、工作指令、技能、记忆或附件，不自动写回记忆，不允许派工、项目读写或群跟随。群内可单独指定 DSH 模型，或单独提及其他可用成员。M9 的产品授权和 M10 的在线目录未启用。

## 常用引擎目录增量

当前管理页统一使用「添加引擎」。[配置目录](../../packages/dsh-bot/src/shared/acp-catalog.ts)包含 16 组本地程序名与参数，选中后自动填写。安装候选按本机查找结果排序。没有确认前不启动目标程序，不切换 Bot，也不导入账号。

| 验收项 | 结果 | 依据 |
| --- | --- | --- |
| 入口与界面 | PASS | 隔离 DSH 0.3.0-rc.2 Web 中查看中文深色和英文亮色界面，主页面无单独的 Qwen 入口。窄屏无横向溢出，搜索无结果仍能手动配置。 |
| 查找与刷新 | PASS | 使用隔离 HOME 下的离线测试程序模拟新安装。从未找到到刷新命中后，界面显示完整路径和启动参数，无需填写表单。另测 Kimi 命令别名、修改路径后清除信任、空 Bot 设置页的草稿保护。 |
| 启动边界 | PASS | 16 组参数逐一检查，拒绝额外参数或未同意的请求。查找没有启动测试程序。普通配置写回原有通用连接，保留 `custom` 和 `qwen` 两种存储值。 |
| 两轮试用与切换 | PASS | 用放在 `goose` 路径的离线测试程序完成常用项试用、查看已添加连接及移除。再用自定义 Pine ACP 验证研究员连续追问、停止、切回 DSH、重检和历史保留。 |
| 第三方真实模型 | FAIL | 未实际运行 Goose 等 16 款产品的模型对话。以上验证覆盖配置流程和离线测试程序。Qwen Code 0.29.8 只验证真实离线初始化与退出。 |
| 日常客户端 | FAIL | 本轮只在仓库及隔离环境中实现和验证，没有更新日常客户端。 |

本轮涉及的文件如下，前四行相对 `packages/dsh-bot/`。

| 范围 | 文件 |
| --- | --- |
| 目录与 Host | `src/shared/{acp,acp-catalog}.ts`、`src/host/external-dispatch/{acp-directory,acp-program,cli-profile}.ts` |
| 界面 | `src/client/index.tsx`、`src/client/components/{EngineManager,EngineCatalog}.tsx`、`src/client/styles/engines.module.css` |
| 翻译 | `locale/{en,zh}.json` |
| 测试 | `tests/acp-catalog.spec.ts`、`tests/client/integrations.spec.tsx` |
| 隔离验证 | `scripts/{acp-browser,acp-offline}.mjs` |
| 文档 | `docs/design/bot-acp-engines.md`、`docs/acceptance/bot-acp-engines-2026-12-15.md` |

## 范围与限制

- `externalDispatch.enabled` 必须开启。当前自定义路径只接受经检查的独立 arm64 Mach-O 程序。须在禁网、无项目和账号目录、不能创建子进程的环境内工作。脚本、需要下载运行时、依赖外部模型文件或联网认证的 CLI 无法直接使用。程序即使支持 ACP，也不保证在此环境中可用。通用连接没有继承内置产品的权限。
- 首版使用串行检测。初始化默认 10 秒，空闲回收默认 10 分钟，分别由 `externalDispatch.acpProbeTimeoutMs` 和 `externalDispatch.acpIdleMs` 控制。普通关闭不请求删除通用 CLI 历史。仅保存程序引用、参数、指纹、修订号和检测结果等配置，聊天回执继续由原有服务保管。
- Qwen Code 的模板限定已核验的 npm 0.29.8 文件集及 Node 二进制指纹。此处用 Node 26.13.1 和隔离包验证，未找到可直接使用的本机 qwen 安装。离线模板没有外部认证能力，显示「仅握手 · 认证待支持」。不据初始化返回的认证方法推断登录有效。
- 第一次选用 ACP 后，旧版严格 v3 读取器会拒绝打开这个存储域。若需回退旧版，应停机恢复使用 ACP 之前的完整存储快照。删除连接不会移除版本标志或清掉历史。已验证存储层重新打开和拒绝旧读取器，未在日常客户端操作备份或回退。

## 结果和证据

| 验收项 | 状态 | 结果 |
| --- | --- | --- |
| A 数据与被动发现 | PASS | 严格旧版 v3 解码拒绝，新版重开保留 UUID 和连接。Web 打开关闭引擎菜单 50 次。另对 50 次列表和候选读取统计启动次数，增量为 0。 |
| B 添加和试用 | PASS | 中英文空 Bot 设置、离开草稿确认、无许可拒绝、同名拒绝、错误协议拒绝、仅能初始化的程序停在待试用、无模型列表可通过两轮试用。 |
| C 原会话 | PASS | 隔离 DSH Web 中的研究员，使用未登记的独立 C 测试程序 Pine ACP。两轮随机代号、停止第三轮、切回 DSH，共保留三条回复。测试程序按协议返回确定性回答。 |
| D 变更与重复操作 | PASS | 两次并发试用仅一次成功，旧预览和旧连接不能复用，重复发送不重复执行，文件权限变化要求重检，同名重加生成新 ID。 |
| E 隔离与回收 | PASS | 验证无继承测试环境标志、禁止读取外部标记文件、拒绝写模式、错误会话消息终止、正常取消后继续、忽略取消时关闭、20 次重新启动无历史和临时目录增量。 |
| F 界面 | PASS | Web Host 验证亮暗主题、535 像素宽视口、键盘确认和移除后返回焦点、重新检测、停用及移除。保留原连接器的密码框清理行为。 |
| Qwen Code 初始化 | PASS | 真实固定版本离线初始化和退出，未获授权的试用和绑定被拒绝。 |
| Qwen Code 真实问答 | FAIL | 未开放登录或云模型，未验证账号、真实模型、多轮和停止。 |
| 桌面和完整回退 | FAIL | 本次未部署桌面客户端，未执行桌面热重载、全量备份还原及真实账号切换。Web Host 与存储层结果仅覆盖上列场景。 |

## 仓库检查

- PASS · `scripts/pnpm check` 完成构建、测试、类型检查和 lint。加入常用引擎目录后，335 个测试文件通过，3,271 项通过，另有 3 项预期失败。lint 报告 375 条警告，没有错误。
- PASS · `scripts/pnpm check:lint-budget` 的警告上限为 378。`scripts/pnpm check:docs`、`scripts/pnpm check:format` 和 `git diff --check` 通过。
- PASS · 下列离线进程和浏览器脚本均正常退出。验证后隔离临时根目录无残留的 `dsh-bot-agent-*` 目录。

## 隔离环境复现

在仓库根执行。环境须具备项目依赖、隔离的 rc.2 Host 及 Chrome。离线脚本的第一个参数指向已装有 rc.2 本机 subprocess 服务和 Cordis 的测试 profile。第三个参数可省略，提供时须指向经过校验并解包的 Qwen npm 入口。示例路径为本次已有的仓库隔离缓存。脚本不自动安装 CLI。

```sh
export DSH_HOME="$PWD/.dsh-dev"
export TMPDIR="$DSH_HOME/acp-catalog"
mkdir -p "$TMPDIR"
scripts/pnpm check
scripts/pnpm check:docs
scripts/pnpm check:format
scripts/pnpm check:lint-budget
git diff --check
clang -isysroot /Library/Developer/CommandLineTools/SDKs/MacOSX.sdk \
  -fuse-ld=/Library/Developer/CommandLineTools/usr/bin/ld \
  packages/dsh-bot/tests/fixtures/offline-acp.c -o "$TMPDIR/offline"
node scripts/acp-offline.mjs "$DSH_HOME/multi15/profile" "$TMPDIR/offline" "$DSH_HOME/acp-impl/fixture/package/cli-entry.js"
node scripts/acp-browser.mjs "$TMPDIR/offline"
```

另做了一次停机恢复验证。待 Web 脚本退出后，把输出目录下的 `storage/dsh_bot_memory` 整体复制到隔离临时目录。用仓库的 Storage JSON 后端从副本打开同一个域。先使用旧版严格 layout 解码器，确认打开失败。再使用当前 memoryDomain，核对连接表为空，三条历史回执仍属于同一 Pine ACP 连接，其中两条 completed、一条 stopped。仅在副本上操作，原件保留。

Web 脚本使用隔离的 binding-direct-ui 测试配置，主界面为真实 DSH Web，研究员和 DSH 基础回复来自测试配置，ACP 程序通过 Host 的 subprocess 运行。脚本打印独立输出目录，里面有 `manager-zh.png`、`catalog-zh.png`、`found-zh.png`、`catalog.png`、`narrow.png`、`directory.png`、`replies.png`、`upgrade.png`。不要发布隔离 profile、Storage、临时登录链接或原始 Host 日志。

## M6～M8 原始改动文件

除最后两行外均相对 `packages/dsh-bot/`。花括号中每个名称表示一个文件。

| 区域 | 文件 |
| --- | --- |
| 语言 | `locale/{en,zh}.json` |
| 契约 | `src/shared/{acp,capabilities-contract,external-dispatch,groups}.ts` |
| Host 服务 | `src/host/{capabilities/remote,capabilities/service,groups/engines,memory/domain-v2,registry-config}.ts` |
| 引擎 | `src/host/external-dispatch/{acp-directory,acp-program,cli-profile,engine-thread,local-agent,products,runtime,service}.ts` |
| Client | `src/client/{index,codex-main-chat,main-chat-timeline,pages/BotsPage}.tsx`、`src/client/{main-chat-state,model-catalog-state}.ts`、`src/client/styles/engines.module.css` |
| 界面 | `src/client/components/{AcpSwitch,BotMaterialsWorkspace,ChatReceipt,EngineManager,ExternalDispatch,GroupOverview,GroupsPanel,MainChatActions,MainChatEngine,ManagementWorkspace}.tsx` |
| 回归 | `tests/client/{integrations,main-chat-composer-guard}.spec.tsx`、`tests/{continuous-agent/migration,external-dispatch,group-engines}.spec.ts`、`tests/fixtures/offline-acp.c` |
| 仓库脚本 | `scripts/{acp-browser,acp-offline}.mjs` |
| 文档 | `docs/dsh-api-notes.md`、`docs/design/bot-acp-engines.md`、`docs/acceptance/bot-acp-engines-2026-12-15.md` |
