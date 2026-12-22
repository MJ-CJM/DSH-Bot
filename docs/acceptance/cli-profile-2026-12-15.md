# 复用本机 CLI 的登录和模型

2026-12-15 · DSH 0.3.0-rc.2 · macOS arm64 · dsh-botgroup 0.7.10

## 如何使用

在 Bot 对话里打开「执行引擎」，选择 OpenCode，核对本机登录、模型、带入的角色和上下文后再切换。可以对不同 Bot 选不同模型。未明确配置模型时优先参考本机最近使用的模型，再检查 ACP 返回的可选项。每次绑定的身份和模型固定，身份或程序改变时需重新核对。独立任务委派有自己的权限和配置。

OpenCode 通过[官方 npm 包](https://opencode.ai/docs/)安装。日常升级执行 `opencode upgrade`，再用 `opencode --version` 核对。独立文件安装时升级器未识别安装方式，改用 npm 后已实际从 2.5.0 升至 2.5.1。升级 CLI 不会自动扩大插件允许的二进制版本范围。新版本未核验时，终端仍可使用，DSH 会暂停该连接。

本次仅支持能明确区分账号和模型的受支持配置。OpenCode 的数据库由本机 CLI 管理，单聊和各群创建独立会话。停止或切回取消执行、回收进程，不保证 CLI 数据库或服务商删除历史。普通对话不开放任意目录写入、命令或项目钩子。项目写入必须单独配置文件范围并授权。

## 隔离验收

| 项目 | 结论 | 验证范围 |
| --- | --- | --- |
| M1 查找与身份 | PASS | 新登录 shell 和 npm 都指向 2.5.1。OpenCode 查到 5 个可选模型，默认 GLM-5.4。Claude Code 2.1.335 识别到订阅 |
| M2 模型与会话 | PASS | 真实 GLM-5.4 两轮追问、停止、独立会话及关闭。两个真实 CLI 分别对本机模拟模型做两轮两请求、凭据失效及各 20 次冷启动回收 |
| M3 混合群 | PASS | 真实 OpenCode 和模拟 DSH 模型在两个群里完成协作，群间隔离，未授权请求被拒绝。Codex 另测同名替换、重载、重复确认等 6 种情况 |
| M4 限定写入 | PASS | 两个 CLI 使用模拟模型的固定补丁，独立运行分页测试从 1 项失败到 4 项通过。原测试和回执内容不变 |
| M4 OpenCode 在线自主修复 | PASS | 在临时项目中显式授予只写 pagination.py 的权限。真实 GLM-5.4 根据两个源码文件自主生成进位修复，Host 落盘。验证文件内容后独立运行 unittest，1 项失败变为 4 项通过，原测试和随机回执不变。未给日常 Bot 额外写权限 |
| M5 官方 Provider | PASS | OpenCode 经 0.3.0-rc.2 官方 Provider 取得真实 GLM 响应，使用隔离激活测试宿主。Claude Code 仅在模拟服务中通过 |
| Claude Code 在线推理 | FAIL | 当前为订阅登录，未发现可用于此 SDK 集成的 API 身份。依据 [Anthropic 认证边界](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use)，没有转用订阅令牌 |

## 复核命令

从仓库根目录运行，隔离宿主使用 `DSH_HOME="$PWD/.dsh-dev"`。真实模型验证会使用对应本机账号的配额。

- `scripts/pnpm check`、`scripts/pnpm check:format`、`scripts/pnpm check:docs`、`git diff --check`
- `node scripts/multi-engine-isolated.mjs "$(which opencode)" "$(which claude)" "$PROFILE" --cli-profile --cycles`。PROFILE 为已准备好的隔离宿主 profile。另跑独立 API 模式。
- `node scripts/external-dispatch-binding.mjs 0.3.0-rc.2 races`
- `DISPATCH_OPENCODE_MODEL=zhipuai-coding-plan/glm-5.4 node scripts/external-dispatch-binding.mjs 0.3.0-rc.2 direct-opencode`

## 本轮变更范围

- `packages/dsh-bot/src/host/external-dispatch/` 下的 `cli-profile.ts`、`cli-status.ts`、`products.ts`、`local-agent.ts`、`isolated-task.ts`、`engine-thread.ts`、`providers.ts`、`runtime.ts`、`service.ts`，以及 Host 的 `registry-config.ts`、`groups/engines.ts` 和 `src/shared/external-dispatch.ts`。
- Client 的 `components/MainChatEngine.tsx`、`codex-main-chat.tsx`、`main-chat-timeline.tsx`、`styles/main-chat.module.css` 和 `locale/{en,zh}.json`。
- 测试 `multi-engine.spec.ts`、`client/main-chat-composer-guard.spec.tsx`、`client/receipt-navigation.spec.tsx`、`external-dispatch-binding-profile.mjs`，脚本 `external-dispatch-binding.mjs`、`multi-engine-isolated.mjs`。
- 本文、[首次隔离记录](bot-multi-engine-2026-12-15.md)和[接口记录](../dsh-api-notes.md)。

## 日常桌面首次验收（锁屏前）

- PASS。首次更新后通过 Computer Use 在「研究员」原对话中选择本机 OpenCode 和 GLM-5.4，只勾选角色，历史和记忆均为 0。正确复述角色要求、首轮临时代号，第二轮无需重述即可回答，第三轮停止，切回 DSH 并观察到本次子进程退出。Claude Code 的订阅状态可见，未发送真实请求。
- 首次验证发现时间线固定显示 Codex。回执中三条记录均为 OpenCode，状态依次为完成、完成、停止。修正时间线并增加三个引擎的回归用例。普通聊天可沿用会话目录，仍仅授予对话能力。
- PASS。全量检查退出码 0，334 个测试文件，3246 项通过，3 项预期失败。lint 有 385 条警告。最终安装包 SHA-256 为 `89f0020e13f7ae21ca15e4606a9604b11fb7bb2e66d991807ae14688695f0ced`。冷备份后替换，1206 个插件文件校验一致，更新前的 49 条执行记录及会话状态未改动。
- PASS。重启后 Computer Use 确认历史回复和切换提示恢复为 OpenCode，工作目录自动带出，默认模型 GLM-5.4。研究员的新消息正确返回 Bot 名称及新代号，署名和回执一致。
- 锁屏时暂停了第二轮桌面验收。另在隔离宿主使用真实模型重跑，停止、两轮追问、独立会话、官方 Provider 回传及关闭均 PASS。解锁后实测见下节。

## 12 月 15 日解锁后桌面复测

- PASS。未重开研究员对话，跨锁屏追问且问题中不含答案，原线程回答「松果 Q8N6」。下一轮点击停止，状态依次为正在停止、回复已停止，继续发送成功。四条回执有相同的会话标识，状态分别为完成、完成、停止、完成。
- PASS。在本机验收群使用跟随各 Bot 配置，点名研究员与通用助手。确认窗口显示研究员使用 OpenCode 2.5.1、本机 CLI 和 GLM-5.4，仅对话。两位成员各回复一次「枫叶 F7R2」，对私聊代号均为 UNKNOWN。回到私聊再次追问，研究员正确复述「松果 Q8N6」，群代号为 UNKNOWN。
- PASS。切回 DSH 后本次由宿主启动的 OpenCode 进程退出，既有独立 CLI 进程保留。原生输入框中查询「最近一次 OpenCode 对话状态？」得到同一主会话的已回传状态和本地回执说明。
- PASS。研究员默认只允许委派 Codex。暂时勾选经核实的 OpenCode，选择「派个任务」，预览显示官方扩展 0.3.0-rc.2、权限 reject、GLM-5.4。确认一次。任务数从 6 到 7，独立算术任务返回 OP15-283。验收后恢复原委派权限。
- 复测发现群聊执行详情和返回草稿将 OpenCode 标记为 Codex。该草稿未发送。另发现切换一次性执行器后上方仍显示 Codex 扩展提示。修复范围包括 `GroupTurnExecution.tsx`、`GroupOverview.tsx`、`GroupsPanel.tsx`、`MainChatEngine.tsx`、`MainChatActions.tsx`、`ExternalDispatch.tsx`、`main-chat-timeline.tsx`、中英文 locale，以及 `supergroup-ui-projection.spec.tsx`、`receipt-navigation.spec.tsx`。历史群轮次从已记录的执行器生成名称，旧版无引擎字段的记录保持 Codex。返回草稿前再次比对会话、执行器和内容。

### 修正后日常客户端复测

- PASS。运行 `scripts/pnpm check`，334 个文件，3247 项通过，3 项预期失败，退出码 0。lint 仍有 386 条警告。单独跑 5 个相关界面测试文件，71 项通过，含多引擎历史记录、旧 Codex 记录兼容、切换任务执行器时隐藏无关的 Codex 提示。额外的 `scripts/pnpm typecheck`、`scripts/pnpm check:format`、`scripts/pnpm check:docs` 和 `git diff --check` 均通过。
- PASS。安装包 SHA-256 为 `d5222b092e5edb794bde0e431aeed95e4c75474a17db24e45a23d32adea4f20a`，校验 1206 个文件，更新前 54 条执行记录和聊天状态未被覆盖。备份和本地安装包保存在仓库忽略目录 `.dsh-dev/cli15d/`。桌面 profile 引用该目录下的 tgz，请保留安装包。
- PASS。Computer Use 复查原有验收群的两个历史轮次，分别显示 Codex 和 OpenCode。展开 OpenCode 轮次，成员为研究员，状态已完成。该轮没有可用的用量统计。群里真实发言和独立派工在本次署名修复前完成，修复后复查群详情，派工提示的修正由界面测试覆盖。
- PASS。日常 DSH 临时配置仅包含 `pagecase/pagination.py` 和 `test_pages.py`，仅前者可写，授权页面确认 0 轮历史、0 条记忆。研究员使用 OpenCode 本机 GLM-5.4，返回 Q5Y7 和修复摘要。核实写入内容后从项目目录独立运行 `/usr/bin/python3 -B -m unittest -v`，11 条记录的分页错误由 1 项失败变成 4 项全部通过，测试和随机回执的 SHA-256 未变。测试由验收端运行，模型没有命令执行权限。
- PASS。研究员继续追问正确复述 Q5Y7、pagination.py，随后停止第三条长回答。三条记录会话标识一致，分别为完成、完成、停止。切回 DSH 只勾选第二轮，草稿显示 OpenCode，未附带停止轮次。DSH 原生 glm-5.3-flash 准确复述引擎、代号和文件名。本轮两个 OpenCode 子进程均退出。
- PASS。临时项目配置按备份逐字节恢复。重启后仍能看到交接回答，研究员保持 DSH，OpenCode 仍识别本机 GLM-5.4，默认使用 Bot 会话目录，项目修改复选框禁用。未保留临时的 OpenCode 委派授权。
- 范围说明。Claude Code 前期测试对应 2.1.335，复测时本机为 2.1.347，当前插件不放行此版本。未变更系统代理、Claude 登录或全局版本，按要求停止该项排查。
