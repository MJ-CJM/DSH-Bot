# 常用引擎单聊验收 · 2026-12-15

对应[单聊设计](../design/bot-acp-live-chat.md)的 M9a.1 至 M9a.3。环境为 macOS arm64、DSH 0.3.0-rc.2 和 dsh-botgroup 0.7.10。这里记录可公开的测试边界。日常账号、截图、配置、安装包与备份仅留在本机。

## 连接和授权

1. 「管理执行引擎 → 添加引擎」只找程序。产品列表标注是否支持核对本机配置。手动添加同名程序不会获得对应产品的权限。
2. 先在隔离进程检查程序和协议。只有匹配已核对版本、可执行文件摘要与参数的产品才能进入配置预览。选择「核对本机 CLI 配置」后显示配置来源、服务地址和模型。Host 不向页面发送凭据。
3. 「连接并试聊」只发送两轮随机码。可能产生费用。票据绑定当前连接版本和配置，只允许执行一次。Host 重启后重新确认。配置来源、模型或登录发生变化时旧授权不得发出新请求。
4. 选用该连接时再按 Bot 确认模型、角色、工作指令、历史和记忆。试聊不含 Bot 资料。未开放群聊、单次委派和项目访问。群内需另选 DSH 模型或调整收件人。
5. 停止会回收批准过的 ACP 子进程。再次发言时重建，按当前授权、代际和长度预算，仅衔接同一逻辑会话内符合条件的完整问答。失败、取消、含记忆来源、已撤销、敏感文本均不从旧回合重放。重建可能减少可用历史。

## 逐产品结果

| 产品 | 已验证范围 | 日常登录和真实模型 |
| --- | --- | --- |
| OpenCode 2.5.1 | 原生 CLI 登录，GLM-5.4 连续问答、停止与接续，GLM-5.3-Flash 跨轮问答，复查默认值仍是 GLM-5.4 | PASS，隔离宿主使用本机账号 |
| Qwen Code 0.29.8 | 已核对 npm 文件和 Node 可执行文件。用户目录 settings.json 的 OpenAI 兼容条目须明确给出默认模型、服务地址和桌面可见的环境变量引用。真实进程与模拟服务通过两轮试聊、默认和备用模型、停止后恢复、回收 | FAIL，本机无可核验的 Qwen 登录配置 |
| Goose 1.63.0 | macOS arm64 官方独立程序，OpenAI 环境变量配置，仅核对默认模型。真实进程与模拟服务通过两轮试聊、停止、重建、禁用和回收。模型列表本机生成，标题请求不出机 | FAIL，本机无可核验的 Goose 登录配置 |
| DevEco Code | deveco acp 启动参数，隔离桩 | FAIL，未验证官方程序和登录 |
| Kimi Code | kimi 或 kimi-code，补充 .kimi-code/bin | FAIL，未验证登录 |
| Gemini CLI | gemini --acp --approval-mode default | FAIL，未验证登录 |
| GitHub Copilot | copilot --acp | FAIL，未验证登录 |
| CodeBuddy | codebuddy --acp | FAIL，未验证登录 |
| Qoder CN | qoderclicn --acp，补充 .qoder-cn/bin | FAIL，未验证登录 |
| Auggie | auggie --acp | FAIL，未验证登录 |
| Cline | cline --acp | FAIL，未验证登录 |
| Cursor Agent | cursor-agent --disable-auto-update acp | FAIL，未验证登录 |
| Kiro CLI | kiro-cli acp，限制为 CLI 认证参数 | FAIL，未验证登录 |
| Droid | droid exec --output-format acp | FAIL，未验证登录 |
| Kilo Code | kilo acp，补充 .kilo/bin | FAIL，未验证登录 |
| MiMo | mimo acp，补充 .mimocode/bin | FAIL，未验证登录 |
| Antigravity | agy acp | FAIL，未验证登录 |

未核验的 14 款保留固定参数、程序查找、隔离检测和可用时的离线试用。没有开放用户目录、系统钥匙串、OAuth 或全量环境继承。已实现的两款文字适配仅支持已核对的服务地址与变量组合，模型响应经完整校验才显示，尚无逐 token 流式验收。单次真实试聊只证明当时的默认模型，其他模型仍需实际请求验证。普通自定义 ACP 不会获得本机登录。

## 日常桌面验收

先完成隔离测试，退出日常应用，克隆并逐文件核对旧安装包、DSH 数据、偏好、应用和支持目录，再切换 desktop profile。安装包 SHA-256 为 `2f5d41429fd6b9d0d1dc5ff945ac62f885827373a7845e9509e7a3f815703f46`。安装后核对 1227 个文件。没有更换 DSH 应用或官方执行器。桌面验收使用 macOS 窗口截图、前台校验和键鼠事件，未使用专用 Computer Use 插件。

| 验收项 | 结果 |
| --- | --- |
| 添加引擎、路径检测、授权 | PASS，目录显示 16 款候选。手动选择已核对的两个本机程序后，Qwen 与 Goose 均握手成功，配置缺失时停止，无伪成功。两条临时连接已移除 |
| 真实账号和会话切换 | PASS，研究员从本机 OpenCode 默认 GLM-5.4 切到 GLM-5.3-Flash。两次均不共享旧历史、记忆、角色，不启用项目写入。第二个会话回答没有旧代号 |
| 对话、停止和恢复 | PASS，两款模型各 4 次发送。收到首条、复述随机码、长文请求停止、复述先前的码。追问均不含答案。8 个操作 ID 互异，六次完成、两次停止。消息留在研究员时间线 |
| 恢复原选择 | PASS，切回 DSH，当前会话绑定和 ACP 连接恢复为原值，原有 67 条执行记录逐文件核对无变化。测试子进程退出，本机默认模型仍为 GLM-5.4 |
| 16 款候选的日常登录 | FAIL，当前桌面没有发现这 16 款的常规安装，两个手动探测样本没有可复用的登录。OpenCode 是已有的独立适配，不计入此项 |

## 主要变更文件

- `packages/dsh-bot/src/host/external-dispatch/` 下的 `acp-directory.ts`、`acp-program.ts`、`acp-profile.ts`、`acp-text.ts`、`acp-recovery.ts`、`engine-thread.ts`、`local-agent.ts`、`service.ts`。
- `packages/dsh-bot/src/shared/` 下的 `acp.ts`、`external-dispatch.ts`。客户端的 `codex-main-chat.tsx`、`AcpSwitch.tsx`、`EngineCatalog.tsx`、`EngineManager.tsx`、`MainChatEngine.tsx`，以及中英文 locale。
- `scripts/acp-live.mjs`、`scripts/acp-live-browser.mjs`、`scripts/acp-offline.mjs`、`scripts/deepening/b4-web-host.mjs`、`packages/dsh-bot/tests/acp-live.spec.ts` 以及本记录和 DSH API 核实记录。

## 复验

从仓库根目录执行。下列三个参数分别指向已有隔离 DSH profile、核对过的 Qwen CLI 入口和 Goose 独立程序。隔离测试只用本机回环模拟服务，临时目录应为空。真实服务另行验证。

```sh
export DSH_HOME="$PWD/.dsh-dev"
export TMPDIR="$DSH_HOME/m9/live"
mkdir -p "$TMPDIR"
scripts/pnpm check
node scripts/acp-live.mjs "$PROFILE" "$QWEN_ENTRY" "$GOOSE_BIN"
node scripts/acp-live-browser.mjs "$QWEN_ENTRY"
```

- [CLI 测试](../../scripts/acp-live.mjs)核对两款进程共 13 次模型请求。测试服务只收到文本、指定模型和正确的服务凭据。重复确认没有额外请求，换号、禁用和重建 Host 不继承旧授权。
- [Web 验收](../../scripts/acp-live-browser.mjs)核对两次无 Bot 资料的试聊、四次研究员发言、备用模型、停止前后标记和切回 DSH 的时间线。
- [授权回归](../../packages/dsh-bot/tests/acp-live.spec.ts)覆盖同名模型、服务地址、内嵌密钥、环境变量变化、Remote 参数和恢复过滤。
- 旧版存储保护保持不变。恢复插件版本前核对数据格式，备份要同时覆盖原插件、配置和存储。恢复历史快照会覆盖之后的新消息。不要删除版本标记。
