# 一期 Bot 文件页验收记录

入口为「Bot 主聊天 → 右栏 → 文件」或「Bots → 选择 Bot → 文件」。第一屏是折叠的 `memory` 文件夹和五个根文件。更多菜单显示 Host 实际目录，可交给系统文件管理器打开。跨会话预览从个人资料入口进入，文件列表只向 owner 返回。二期外部执行器仍按独立路线图验收。

## 本期改动

| 范围 | 文件（相对 packages/dsh-bot） |
| --- | --- |
| 文件协议、Host 文件读写 | `src/shared/bot-files.ts`、`src/shared/capabilities-contract.ts`、`src/host/bot-files.ts`、`src/host/capabilities/{service,remote}.ts` |
| 创建、更新、删除 | `src/host/registry.ts`、`src/host/registry/{lifecycle,mutations}.ts` |
| 记忆与遗忘 | `src/host/memory/{facade,forget-service,forget-runner}.ts` |
| 主聊与详情界面 | `src/client/components/{BotFileBrowser,BotMaterialsWorkspace,BotRightPanel,SessionBotBadge}.tsx`、`src/client/pages/BotsTab.tsx`、`src/client/index.tsx`、`src/client/model-catalog-state.ts`、`src/client/styles/bot-files.module.css`、`locale/{zh,en}.json` |
| 验证 | `tests/{bot-files,memory-remote}.spec.ts`、`tests/client/bot-panel.spec.tsx`、`tests/client/platform-primitives.tsx`、`tests/role-description-profile.mjs`、仓库根的 `scripts/role-description-browser.mjs` |
| 设计和记录 | 仓库根的 `docs/design/bot-files-workspace.md`、`docs/dsh-api-notes.md` 和本文 |

资料位于隔离 Host 的 `$DSH_HOME/dsh-bot/bot-files/<Bot ID>/<创建时间>/`，与多人共用的聊天 cwd 分开。目录绑定代际及 inode。同名位置被占用时另建目录。新 Bot 创建后初始化，历史 Bot 在首次打开时补齐。选择删除私人目录时一并清理该代际的资料。

| 文件 | 验收行为 |
| --- | --- |
| SOUL.md | 查看真实角色前缀，接受聊天提案、编辑并保存。下一轮使用更新后的角色。检测磁盘漂移及配置版本冲突，保留草稿供核对。 |
| AGENTS.md、CLAUDE.md | 打开生成的 Bot 指令，从 Claude 的相对引用跳转到 AGENTS.md。外部改动可比较并手动恢复。 |
| bot.json | 显示 Bot 身份、主聊执行器、默认模型、技能来源等配置。在设置中编辑，随后从同一记录生成快照。 |
| MEMORY.md | 编辑索引说明，打开主题。新增、修订私有事实，进入原有记忆管理页预览和执行遗忘。自动维护的引用只记录 ID。 |
| memory/ | 创建、修改、改名、归档、移出归档及删除主题。按名称筛选，显式搜索正文。将笔记转入私有记忆后，文件正文替换为引用。 |

## 验证环境

命令均从仓库根执行，`DSH_HOME="$PWD/.dsh-dev"`。浏览器夹具在该目录下创建独立 Host、合成账号和回环模型，使用构建后的插件。桌面安装及日常用户数据由编排方管理。

| 验收项 | 实测 |
| --- | --- |
| 新建、历史补齐、重启、同 ID 重建 | PASS。隔离 Host 关闭后移走一个旧 Bot 的资料目录。重启后从已有角色补齐，另一个 Bot 的原会话和归档主题均可恢复。文件层回归覆盖保留同名旧目录。 |
| 右栏、详情与键盘 | PASS。实际浏览器打开六项入口，从 Claude 引用跳到 AGENTS，使用保存快捷键。分别检查中英文、亮暗主题和 390 / 1280 像素窗口。 |
| 角色与冲突 | PASS。文件编辑器接受主聊提案，模拟模型的下一次请求收到修改后的角色。两扇浏览器窗口写同一文件时能核对新版本和草稿，手动确认后覆盖。文件层回归另外覆盖外部改写和恢复生成件。 |
| 主题与索引 | PASS。保存、搜索正文、改名、归档、从索引打开、删除及中断改名恢复均有覆盖。 |
| 记忆与遗忘 | PASS。普通笔记未进入下一次请求。转入私有事实后，同一 Bot 的下一轮请求含该事实。实际 Host 的遗忘回执为 verified，清理后有一次模型调用，未含该事实。冷启动后再次核验。 |
| 私有目录 | PASS。macOS 系统接受了隔离样例目录的打开请求，同一路径读回的角色与 Bot 记录一致。服务入口限制 owner 并校验 Bot 代际。路径穿越、符号链接和旧代际回归有覆盖。 |

事实正文通过 DSH 既有授权与遗忘机制加载。文件管理器和磁盘位置属于运行 Host 的机器。这里的 Bot 目录隔离覆盖插件文件接口和共享 cwd 枚举，操作系统账户仍有自己的文件访问权限。外部 coding agent 的进程权限、任务上下文与配置注入归入二期。

## 命令与证据

- `scripts/pnpm check` 通过构建、全量测试、类型检查和 lint。283 个测试文件通过，2571 条用例通过，另有 3 条仓库既有的预期失败。lint 报告 398 条 warning 和 143 条 info，退出码为 0。
- `scripts/pnpm --filter './packages/dsh-bot' exec vitest run --config ../../vitest.config.ts tests/bot-files.spec.ts tests/memory-remote.spec.ts tests/client/bot-panel.spec.tsx tests/client/ui-editor.spec.tsx` 通过 49 条定向回归。
- `scripts/pnpm --filter './packages/dsh-bot' build` 后执行 `node scripts/role-description-browser.mjs --mock-only`，66 项浏览器流程断言和 10 项 Host 断言通过。最终构建在隔离客户端实测，桌面宽窗编辑区匹配会话列，左侧导航和右侧文件树保持可见。
- 本机证据位于 `.dsh-dev/role-description/1796894028133-59123/`。其中 `screens/file-editor-zh-1280.png` 和 `screens/file-editor-zh-390.png` 可直接审阅，`summary.json`、`cold-result.json` 与 `forget-receipt.json` 分别记录交互、重启和遗忘结果。
- 通过构建后的 Host 执行 `BotFiles.run(..., { op: 'reveal' }, ...)`，macOS 返回成功，读回真实文件一致。用于现场核对的目录位于 `.dsh-dev/bot-files-review/finder-ULcphL/dsh-bot/bot-files/researcher/1796893866414/`。
- `git diff --check` 和 `node scripts/check-doc-links.mjs` 均通过。

### 记忆目录调整的补充验收

| 验收项 | 结果 |
| --- | --- |
| 新旧笔记和归档 | PASS。隔离 Host 在 `notes/`、`archive/` 和旧 `memory/` 根目录中分别读回同名笔记。归档目标重名时未覆盖数据。重启后索引保留三条不同路径。旧版已有文件或符号链接占用 `notes` 时，仍可维护根目录笔记和归档。 |
| 文件页 | PASS。实际浏览器展开空 `memory/` 后可看到两个子目录，验证新建、保存、改名、归档、移出归档及从索引打开主题。覆盖中英文、亮暗主题和宽窄窗口。 |
| 记忆正文与遗忘 | PASS。新路径下的普通笔记没有进入模拟模型请求；纳入记忆后下一次请求带入正文，遗忘后清理对应引用并在冷启动后复核。 |
| 全仓检查 | PASS。`scripts/pnpm check` 完成构建、测试、类型检查和 lint。283 个测试文件通过，2575 条用例通过，3 条为仓库预期失败。lint 报告 402 条 warning 和 153 条 info，退出码为 0。文档链接和 `git diff --check` 亦通过。 |

命令从仓库根运行，使用隔离目录 `DSH_HOME="$PWD/.dsh-dev"`。`node scripts/role-description-browser.mjs --mock-only` 通过 68 项浏览器检查与 10 项 Host 检查。本次记录位于 `.dsh-dev/role-description/1796895184412-62844/`。

本次改动文件如下。除单独注明外，路径相对于 `packages/dsh-bot/`。

| 范围 | 文件 |
| --- | --- |
| 文件协议和磁盘目录 | `src/shared/bot-files.ts`、`src/host/bot-files.ts` |
| 文件页和样式 | `src/client/components/BotFileBrowser.tsx`、`src/client/styles/bot-files.module.css` |
| 回归验证 | `tests/bot-files.spec.ts`、`tests/client/bot-panel.spec.tsx`、`tests/role-description-profile.mjs`，以及仓库根的 `scripts/role-description-browser.mjs` |
| 文档 | 本文和[目录设计](../design/bot-files-workspace.md) |

## 2026-12-10 一期发布前修订

本节记录两目录布局的最终验收。上节的“三个位置”是升级前版本的行为。每代 Bot 的正式笔记目录现为 `memory/notes/` 和 `memory/archive/`。在 Finder 后加到旧根的文件保留在原处，文件页提示整理。聊天事实、偏好及经历沿用原存储域。

| 范围 | 改动文件 |
| --- | --- |
| 目录、索引、引用及迁移 | `src/shared/bot-files.ts`、`src/host/bot-files.ts`、`src/host/bot-file-inventory.ts` |
| 两个真实目录的位置查询 | `src/host/home.ts`、`src/host/registry.ts`、`src/shared/capabilities-contract.ts`、`src/host/capabilities/remote.ts`、`src/host/capabilities/service.ts` |
| 文件页及删除确认 | `src/client/components/BotFileBrowser.tsx`、`src/client/styles/bot-files.module.css`、`src/client/model-catalog-state.ts`、`src/client/index.tsx`、`src/client/pages/BotDialogs.tsx`、`src/client/pages/bots-page-types.ts`、`locale/{en,zh}.json` |
| 验收 | `tests/bot-files.spec.ts`、`tests/bot-files-finder.spec.ts`、`tests/client/bot-panel.spec.tsx`、`tests/client/delete-bot.spec.tsx`、`tests/registry.spec.ts`、`tests/memory-remote.spec.ts`、`tests/role-description-profile.mjs`、仓库根的 `scripts/role-description-browser.mjs` |
| 文档 | [目录设计](../design/bot-files-workspace.md)、[DSH 接口笔记](../dsh-api-notes.md)及本文 |

| 验收项 | 结果与证据 |
| --- | --- |
| 迁移与隔离 | PASS。隔离文件服务验证旧根一次性迁移、同名保留两份、占用与中断可恢复、同 ID 重建的代际隔离。已提交但尚未写回的旧记忆引用可恢复后迁移。 |
| Finder 与长索引 | PASS。隔离浏览器用真实磁盘文件验证中文标点和点号、异常文件原因、正文搜索、索引跳转、保存后读盘。文件回归同时覆盖 128 个长文件名与 64 KiB 手写索引共存，溢出的笔记仍能从文件树打开。 |
| 普通笔记与受管记忆 | PASS。合成模型请求区分普通笔记、已纳入及已遗忘的事实，新旧两种引用支持修订与遗忘。单条事实限 2 KiB。支持新建或编辑的普通笔记限 64 KiB。 |
| 日常桌面文件页 | PASS。用 Computer Use 重启 DeepSeek Harness，分别从 Bots 详情和主聊右栏打开研究员的文件页。看到六个入口、两个子目录、创建日期及索引说明。“管理记忆”进入原有记忆页，“在文件管理器中显示”打开本代真实目录。 |
| 日常桌面保存与清理 | PASS。通过桌面新建含中文标点及点号的专用笔记，保存后从 MEMORY.md 重新打开，再归档和移出归档。核对磁盘正文后把该次新建的文件移入验收证据目录，刷新并重启后索引恢复。创建 Bot 表单提示会发起模型问候，因而改用已有研究员的专用临时笔记。 |
| 删除预览 | PASS。日常客户端显示研究员的两个真实目录、默认保留提示及独立的记忆选项，查看后取消。保留和实际删除由隔离的注册表测试验证，中英文弹窗回归覆盖确认范围。 |
| 日常数据及安装 | PASS。退出前 54 个会话均无进行中轮次。首次安装前的完整冷备份核验 9,071 项。使用桌面自带 CLI 原位安装，最终 1,023 个包文件逐一核对哈希。安装步骤前后会话目录、存储域、Bot 数据、主动跟进数据和插件配置一致。桌面操作及两次启动后复核原会话历史，保留 54 个会话，追加 6 个群设置控制轮，新增模型步骤、聊天消息均为 0。 |

实测命令与本机证据如下。每日使用的 `desktop` profile 引用下列最终 tarball，请保留该文件。

- 全仓执行 `DSH_HOME="$PWD/.dsh-dev" scripts/pnpm check`，退出码 0。284 个测试文件，2,586 条通过，3 条仓库标记为预期失败。类型检查通过，lint 为 0 错误、410 条 warning、159 条 info。日志为 `.dsh-dev/bot-files-final-delivery/accepted-check.log`。`git diff --check` 和 `node scripts/check-doc-links.mjs` 通过。
- 隔离客户端执行 `DSH_HOME="$PWD/.dsh-dev" node scripts/role-description-browser.mjs --mock-only`，73 项浏览器检查及 11 项 Host 检查通过。运行证据在 `.dsh-dev/role-description/1796897641205-70650/`。桌面操作未发起真实模型请求。
- 构建后执行 `scripts/pnpm -C packages/dsh-bot pack --pack-destination <目录>`，用 `auditArtifact` 验证产物，再用 `scripts/dsh plugin --profile desktop add <绝对包路径>` 安装并执行 `auditInstalled`。本机安装根为 `.dsh-dev/desktop-files-final-h8gw3hPl/`。最终包为 `final/dsh-botgroup-0.7.8.tgz`，SHA-256 为 `799fb2537f81d4593bd259ff7f73a78e486086bd29770bcccc0de5d95bdc0a15`。版本沿用 0.7.8。
- 同一目录保存 `desktop-final-sidebar.png`、`desktop-final-index.png`、`desktop-note-reopened.png`、`desktop-delete-preview.png`。首次桌面编辑与最终包的运行代码相同，两个包仅有客户端调试映射不同。最终安装回执和会话核对位于 `final/installed.json` 和 `final/session-audit.json`。
- 最终桌面验收结束后再次核对，`storages/dsh_bot_memory/` 的 539 项和 Bot 注册表 `storages/dsh_bot.json` 与首次安装前一致。

## 2026-12-10 · AGENTS.md 自定义工作指令

日常客户端的入口是「研究员 → 文件 → AGENTS.md → 自定义工作指令」。保存会更新该 Bot 的指令和磁盘文件；自动生成的说明在下方单独展示。用户可保存空值。

| 验收项 | 结果 |
| --- | --- |
| 同一主聊的下一轮 | PASS。先打开主聊，再从界面保存指令。同一会话的下一次模拟模型请求同时带有新指令和原角色。清空后的下一次请求保留角色，自定义指令已消失。核对的是实际交给模拟适配器的有效系统提示。 |
| 跨 Bot、改名与重启 | PASS。共用聊天工作目录的另一个 Bot 仅收到自己的指令。保存另一条规则后改名并冷启动，恢复原会话后的请求收到了保留的规则。普通和完整角色模式、模板字面量和子作用域另有单测覆盖。 |
| 文件与客户端兼容 | PASS。覆盖旧版生成文件升级、磁盘外部修改、旧窗口版本冲突、UTF-8 16 KiB 上限、中英文与亮暗窄屏。旧整文写入会被拒绝。管理工具的查询与写参数不向其他模型开放工作指令字段。 |
| 日常桌面编辑 | PASS。Computer Use 在真实桌面保存临时指令，切换到 CLAUDE.md 并重新打开 AGENTS.md，全文包括 `{{ticket_id}}` 均一致。磁盘中出现一次，注册表读回相同。随后在同一编辑器恢复原值并复核，研究员仅更新了修改时间，其他 Bot 与长期记忆保持原样。日常客户端没有新增模型步骤或聊天消息。 |
| 部署 | PASS。安装前确认 54 个会话均无进行中轮次，正常退出后校验冷备份 9,085 项。DSH 桌面自带 CLI 在 `desktop` 配置中原位安装，已安装的 1,023 个文件与产物一致。包版本为 0.7.8，SHA-256 为 `58c1aa572d4d0066b1497483726f37c272939d2433454335f79e1ec1da678a55`。 |

**命令与本机证据**

- `DSH_HOME="$PWD/.dsh-dev" scripts/pnpm check` 退出码 0。构建、类型检查、lint 通过；284 个测试文件，2,590 条用例通过，3 条预期失败。lint 报告 421 条 warning 和 165 条 info。另执行 `git diff --check` 和 `node scripts/check-doc-links.mjs`，均通过。
- `DSH_HOME="$PWD/.dsh-dev" node scripts/role-description-browser.mjs --mock-only` 通过 76 项浏览器检查和 14 项 Host 检查。隔离运行证据位于 `.dsh-dev/role-description/1796904001468-80380/`。
- 使用 `scripts/pnpm -C packages/dsh-bot pack --pack-destination <验收目录>` 和 `scripts/dsh plugin --profile desktop add <绝对包路径>` 打包、安装。验收目录为 `.dsh-dev/desktop-work-instructions-jERt6YOB/`，其中保留被日常 profile 引用的安装包、`installed.json`、`session-audit.json`、`desktop-acceptance.json`、保存和复原后的两张桌面截图。

本轮改动位于 `packages/dsh-bot/` 下的 `src/shared/{schema,bot-files}.ts`、`src/host/{bot-files,registry,bot-context,live-persona}.ts`、`src/host/tools/bot-manage.ts`、`src/client/components/BotFileBrowser.tsx`、`src/client/styles/bot-panel.module.css`、`locale/{en,zh}.json`、`tests/{bot-files,bot-manage,live-persona,registry}.spec.ts`、`tests/client/bot-panel.spec.tsx` 和 `tests/role-description-profile.mjs`。仓库根另更新了 `scripts/role-description-browser.mjs`、[文件页设计](../design/bot-files-workspace.md)、[二期执行器方案](../design/bot-external-agents-roadmap.md)、[API 笔记](../dsh-api-notes.md)及本文。
