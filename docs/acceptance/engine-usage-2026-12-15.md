# M10.1～M10.3 执行引擎用量验收

2026-12-15，macOS 日常 DSH 0.3.0-rc.2，dsh-botgroup 0.7.10 本地构建。实测使用研究员和已有的临时项目验收群，外部主聊未勾选历史问答和长期记忆，群聊按次核对连接并只读发送。未更改 CLI 登录、模型配置或宿主扩展。

## 从界面复核

1. 打开研究员的执行引擎菜单，选择「用量统计…」。概览按会话汇总 DSH 投影以及每个引擎有报告的执行。点击行或顶部标签均可查看明细。
2. 外部主聊输入框下方显示当前对话段。点「统计详情」进入当前引擎在本会话的累计明细。对照最近执行与消息的执行详情。切换引擎后，旧引擎的统计保留，当前段从新连接开始。
3. 群聊底部「统计详情」按选中的问题显示执行引擎和成员。切到「整个群聊」查看按引擎和按问题两种明细。保留已有群聊的成员可读性和会话去重规则。
4. 有活动 Codex 连接时可手动查询当前账号额度。切到其他引擎后查看 Codex 历史时只显示查询条件，不向其他引擎发送额度请求。

## 隔离验证

- 使用本机受支持的 OpenCode 2.5.1 和隔离目录内受支持的 Claude Code 2.1.335 连接回环模拟服务。每轮独立计 20 个 Token，两轮之后停止和恢复，停止没有增加一轮虚构数据。另用 OpenCode 的缓存样本核对 15 普通输入、11 缓存读、7 缓存写、5 输出合计 38。
- 本机安装的 Claude Code 版本未通过现有支持清单，保留拦截。未调用 Claude 线上服务。Qwen Code 使用隔离的本机提供商模拟，完成三轮各 34，中途停止一轮，切回 DSH 后为 102，报告覆盖 3/4。
- 真实 DSH Web 隔离宿主验证中英文、明暗主题、空历史、切换、停止恢复、未知用量与窄窗口。群聊使用脚本模型，三个成员各 160，聚合 480。对照刷新、详情、关闭和窄屏可见性。
- 初轮回归发现未调度成员会提前标注 DSH，现等待状态不显示执行器。旧统计测试的原生激活参数已通过已有兼容层对齐。浏览器测试使用独立宿主环境，避免关闭时受系统 Chrome 更新进程影响。

## 日常客户端首轮实测

| 场景 | 界面与回执核对 | 结果 |
| --- | --- | --- |
| 切换前 | DSH 543,199，Codex 289,094，OpenCode 历史显示未报告。合计 832,293 | PASS |
| 研究员用 Codex 连续两轮 | 正确复述专用代号，13,561 + 13,590 = 27,151。历史累计增至 316,245。主动查询返回一个账号窗口 | PASS |
| 研究员切换 OpenCode | 复用本机 CLI 的 GLM-5.4，正确复述新代号。694 + 759 = 1,453。输入 1,350，输出 103，其中推理 95，推理未重复计入 | PASS |
| 切回 DSH | 合计 860,897，增加 28,604，等于上述四次单聊之和。活动外部主会话为 0 | PASS |
| 第一条混合群聊 | 研究员 Codex 16,297，通用助手 DSH 16,846，两位都回复 | PASS |
| 第二条混合群聊 | 研究员 OpenCode 3,736，通用助手 DSH 17,279，两位都回复 | PASS |
| 整个验收群 | 含历史的 Codex 45,640、DSH 128,738、OpenCode 3,736，合计 178,114。OpenCode 旧记录未报告，明确显示 1/2 | PASS |

首轮对照部署前的 75 条单聊执行和 43 条群投递记录，已有记录未变。两轮混合群聊未计入单聊，历史未报告的执行也没有补算。上述为验收时读数，后续对话会继续累加。

## 改动范围

- 统计契约与聚合在 `shared/engine-usage.ts`、`shared/usage-summary.ts`、`shared/external-dispatch.ts`。
- 协议与回执在 `host/external-dispatch/{agent-usage,acp-recovery,acp-text,engine-thread,local-agent,service}.ts` 和 `host/groups/tally-usage.ts`。
- 界面在 `client/codex-main-chat.tsx`、`client/group-statistics.ts`、`client/components/{MainChatActions,EngineUsage,ChatReceipt,GroupStatistics}.tsx`、`client/styles/main-chat.module.css` 和中英文 locale。
- 验证涉及 `tests/engine-usage.spec.ts`、`tests/client/main-chat-composer-guard.spec.tsx`、`tests/group-statistics-profile.mjs`、`scripts/{acp-browser,acp-live-browser,group-statistics-runtime,multi-engine-isolated}.mjs`。接口说明见 [DSH API 笔记](../dsh-api-notes.md)。

## 最终包与复测

实机发现百万 Token 窗口下的小占比会被取整为 0%。修正后，百分比在 1% 以下最多显示两位小数，非零且低于 0.01% 时显示小于 0.01%。第二次备份并更新的包仅改变 `lib/client.js` 与对应的 source map，宿主逻辑、模型、CLI 和执行器配置保持原样。

- PASS，重启后概览仍为 860,897，原 79 条单聊和 47 条群投递逐条一致。
- PASS，复测 DSH → OpenCode → Codex → DSH。OpenCode 本轮 670 / 1,000,000 显示为 0.07%，Codex 新段 13,566 / 258,400 显示为 5.3%。两次均收到真实回复。
- PASS，最终研究员概览为 543,199（DSH）+ 329,811（Codex）+ 2,123（OpenCode）= 875,133。本次 6 条单聊执行新增 42,840，均未选择历史对话和长期记忆。原有执行记录逐条不变，已切回 DSH，活动外部主会话为 0。
- PASS，重启后从群内成员、当前问题和整个群聊三处分别复核。OpenCode 成员用量仍为 3,736，上下文为 0.37%，与 DSH 混合执行的明细和整个群聊合计一致。
- PASS，最终包 SHA-256 为 `e32113c9d0f6fc4e4496b3d68fab63e074894c78e74ef7d33c3e96ec0dabca5e`。日常客户端安装的 1,233 个包文件与归档一致，官方 Codex 扩展未变。保留两次更新前的本地备份和本次测试记录。回退涉及新格式回执，需配合对应数据备份，先另存更新后的数据。

### 验证命令

- `scripts/pnpm check` 通过。最终 337 个测试文件，3,288 项通过、3 项预期失败。构建、类型检查和 lint 通过。另跑 `scripts/pnpm check:format`、`scripts/pnpm check:lint-budget` 和 `git diff --check`，警告 376 项，预算 378。
- `scripts/pnpm --filter dsh-botgroup exec vitest run --config ../../vitest.config.ts tests/client/main-chat-composer-guard.spec.tsx tests/engine-usage.spec.ts tests/client/group-statistics.spec.ts tests/client/group-statistics-ui.spec.tsx` 通过 62 项。
- 隔离配置下运行 `node scripts/multi-engine-isolated.mjs … --cli-profile`、`node scripts/acp-browser.mjs …`、`node scripts/acp-live-browser.mjs …`。群聊以 `scripts/group-statistics-runtime.mjs` 的独立输出副本运行中文深色详细模式，使用本机 Chrome 与脚本响应，核对 390、768、1440 像素宽度的布局。没有把隔离模拟数据当作线上实测。
- `scripts/pnpm --filter dsh-botgroup pack --pack-destination …` 生成本地包，停机后校验备份并替换桌面 profile。实机使用 macOS 窗口截图、鼠标和键盘操作，再以只读记录核验。没有使用 API 模拟点击或改写用量。
