# Bot 多执行引擎隔离验收

2026-12-15 · macOS arm64 · DSH 0.3.0-rc.2 · [设计](../design/bot-multi-engine.md) · [接口核对](../dsh-api-notes.md)

后续版本见[本机 CLI 验收](cli-profile-2026-12-15.md)。以下为首次隔离测试时的记录。

**交付判断：保留日常版。** Codex 的真实回归通过。Claude Code、OpenCode 接入可供隔离评审，未通过线上账号验收。新入口须在 Host 单独配置并启用，默认不启动程序、不共享 Bot 资料。此次没有更新日常客户端，没有提交或推送。

## 验收分层

| 阶段 | 测试与结论 | 仍未通过 |
| --- | --- | --- |
| M0 | PASS，两个真实 CLI 经 DSH 子进程服务连接到本机模拟模型。未提供独立凭据时显示身份不可用，程序或凭据变化使连接失效 | FAIL，两个新引擎均无可用的独立 API 身份，无法证明真实服务认证、限额与外部留存 |
| M1 | PASS，隔离宿主真实 Codex 的单次发送、重复操作、同名替换、重载、追问、停止、关闭重开、回执引用、记忆写回及去重 | FAIL，未在日常桌面回滚或重新验收 |
| M2 | PASS，真实 CLI 各两次发送对应两次本机模型请求，第二次包含第一轮随机值与回答。长答停止后原连接继续，凭据变化后拒绝。各 20 次独立打开关闭无模型请求，进程退出监听数回到基线，临时目录清空 | FAIL，新引擎的云端模型回答、认证过期、项目钩子及非模拟网络边界尚未完整验收 |
| M3 | PASS，真实 Codex 私聊、双群和一次性任务使用 4 条线程，DSH 成员使用固定测试模型。两款新引擎在 Host 测试中跟随成员、隔离两群、拒绝未授权写入。客户端测试覆盖无委派授权且没有 Codex 时仍能发送一次 | FAIL，未通过两个新引擎的真实在线混合群和桌面亮暗主题验收 |
| M4 | PASS，真实 CLI 接收限定源码快照，模拟模型给出固定替换，Host 核对并落盘。独立 Python 测试从 1 项失败到 4 项通过，测试文件及回执逐字节不变。单测覆盖越界、软硬链接、凭据、并发改动、撤权及只读 | FAIL，未验证新引擎独立生成修复、真实单成员群写入及对话内运行测试。未向新引擎开放任意命令 |
| M5 | PASS，两款 0.3.0-rc.2 官方 Provider 经隔离注册和本地激活测试返回一次结果。使用真实 Provider、CLI、子进程服务，激活宿主和模型端为测试替身。Qwen Code 0.29.8 复用 ACP 初始化，在禁网下报告协议 1 并正常退出 | FAIL，新引擎完整桌面派工、群临时委派仍待独立放行。Qwen 只有握手证据，DevEco Code 未验证，均不能发任务 |

## 新产品边界

| 项目 | Claude Code | OpenCode |
| --- | --- | --- |
| 核验的程序 | 2.1.335 原生 arm64 可执行文件 | 2.5.0 原生 arm64 可执行文件 |
| 路由 | Claude Agent SDK，限定 firstParty API | ACP，限定 Anthropic，显式设置模型 |
| 测试模型名 | `claude-haiku-4-5-20251001` | `anthropic/claude-haiku-4-5-20251001` |
| Host 环境变量名 | `DSH_BOT_CLAUDE_API_KEY` | `DSH_BOT_OPENCODE_ANTHROPIC_API_KEY` |
| 指令、权限与留存 | preset 追加指令、禁用内置工具、独立配置、关闭 SDK 持久化 | 临时 AGENTS.md，关闭自动标题，拒绝工具权限，不提供 ACP 文件或终端接口 |
| 停止与回收 | interrupt 后等结果终态，20 次冷连接的最大关闭耗时为 56 ms | cancel 后等 cancelled，20 次冷连接的最大关闭耗时为 83 ms |

两者的身份提示仅为凭据指纹。模型服务只接收本次允许的 Bot 资料和用户消息，所选版本与原有记忆规则一致。临时目录的删除只覆盖本机受管文件。测试脚本额外限制网络到本机，正式网络出口未验收。缺项的用量保持缺失，Codex 额度与汇总保持独立。

Host 的 `externalDispatch.agents` 数组按产品设置 `id`、`enabled`、绝对程序路径 `path` 和 `model`。密钥不写进配置。指定新产品之前保持数组为空即可。未通过核验的选择不能自动改走 Codex 或原生模型。单次委派仍需 Bot 的 `allowedExecutors` 和已核验的官方扩展。新产品派工只处理用户批准的文本，项目目录不交给 Provider。

可选 `project` 指向一个已核对的绝对目录 `directory`，`files` 为根目录内 1 至 8 个源码文件名，总计最多 32 KiB。可指定一个 `editable` 文件，仍须在会话中授予写权限。只在目录匹配时带入快照。Host 只接受一处唯一匹配的文本替换，更新前重核原内容与授权，用同目录临时文件替换并返回差异。当前实现依赖本机文件系统与协作写锁，不能保证抵御独立进程在最后一次核对与重命名之间竞争。只在隔离项目中验证过。关闭引擎不会撤销已完成的修改。

## 实测与复现

- 执行过 `scripts/pnpm -C packages/dsh-bot add --save-exact @agentclientprotocol/sdk@1.4.0 @anthropic-ai/claude-agent-sdk@0.3.263 --ignore-scripts`。单独的测试 profile 用 `scripts/pnpm -C .dsh-dev/multi15/profile install --ignore-workspace --ignore-scripts` 安装两款官方扩展、subagent、subprocess-local 同版本及 Cordis 4.2.0。安装成功，有 peer 提示。测试二进制及临时 profile 不随代码提交。
- 真实 Codex 使用本机已有登录。最初宿主选择的 `gpt-6.3-astra` 返回 turnFailed，改用已验证的 `gpt-6-astra` 后通过，未修改用户默认模型。以下命令在仓库根执行，真实请求会使用额度。

```sh
export DSH_HOME="$PWD/.dsh-dev"
export DISPATCH_CODEX_MODEL=gpt-6-astra
for mode in races direct-chat direct-group direct-note chat
do
  node scripts/external-dispatch-binding.mjs 0.3.0-rc.2 "$mode"
done
```

- 两款新引擎的测试使用已核验的 npm 原生包与临时模型服务。分页替换内容由模拟服务固定给出。测试驱动核对修改后文件精确匹配固定样例才执行 Python，未执行任意模型生成代码。离线探针只做初始化。

```sh
export DSH_HOME="$PWD/.dsh-dev"
export TMPDIR="$DSH_HOME/multi15"
node scripts/multi-engine-isolated.mjs "$TMPDIR/oc/package/bin/opencode" "$TMPDIR/claude/package/claude" "$TMPDIR/profile" --cycles
node scripts/multi-engine-acp.mjs "$TMPDIR/qwen.tgz"
```

## 工程验证

- PASS，`scripts/pnpm check` 完成构建、测试、类型检查和 lint。334 个测试文件通过，3,239 项通过，另有 3 项预期失败。首次检查中发现的类型和 lint 错误已修复。
- PASS，修正可选项目配置和面板无障碍属性后，重新执行 `scripts/pnpm build`，并用 `scripts/pnpm -C packages/dsh-bot exec vitest run --config ../../vitest.config.ts` 指定多引擎、派工、群、Remote、官方绑定和两个客户端测试文件，7 个文件共 148 项通过。另用构建后的 Config 分别解析两个产品有无项目的四种配置。定向测试与全量测试有重叠。
- PASS，`scripts/pnpm check:lint-budget` 结果为 374 项警告，预算为 378。`scripts/pnpm check:docs`、`scripts/pnpm check:format` 和 `git diff --check` 通过。
- FAIL，没有可用于新产品的独立线上凭据。未进行日常客户端部署、Computer Use 实机验收和日常版回滚验证。未改用户登录、全局设置或日常数据。隔离版恢复时可先从引擎设置切回 DSH，再禁用新增 agents 并重载隔离插件。

## 本轮涉及的文件

相对 `packages/dsh-bot/` 列出本轮增量，保留分支原有改动。

- 依赖与文案涉及 `package.json`、`locale/{zh,en}.json`、仓库根 `pnpm-lock.yaml`。
- 协议涉及 `src/shared/{external-dispatch,codex-chat-task,groups,group-engine}.ts`。
- Host 涉及 `src/host/registry-config.ts`、`src/host/external-dispatch/{products,local-program,local-agent,engine-thread,project-snapshot,isolated-task,official,bound-activation,providers,runtime,service,context,chat,status-query}.ts` 和 `src/host/groups/{engines,turns,turn-runner,concurrent,messages}.ts`。
- UI 涉及 `src/client/{codex-main-chat,dispatch-chat}.tsx` 与 `src/client/components/{MainChatEngine,MainChatActions,ChatReceipt,BotMaterialsWorkspace,ExternalDispatch,GroupsPanel,GroupTimeline}.tsx`。
- 验证涉及 `tests/{multi-engine,external-dispatch,group-engines}.spec.ts`、`tests/client/main-chat-composer-guard.spec.tsx`、仓库根 `scripts/{multi-engine-isolated,multi-engine-acp}.mjs`。
- 文档涉及本记录、`docs/dsh-api-notes.md` 和 `docs/design/bot-multi-engine.md`。
