# Bot 主会话委派和 Codex 统计验收

## 验证环境

macOS 隔离目录，DSH 0.3.0-rc.1、官方同版本 Codex provider、Codex 0.153.4。DSH 侧用可控模型适配器选择工具，Codex 侧请求本地 Responses 服务。未加载日常账号。模型自主选择工具的概率、真实套餐额度和桌面交互效果不在本次实测范围。

## 主会话委派

测试 Bot 有 Codex 任务委派权限，主会话使用 DSH。通过所有者接口选中临时项目。给主会话加上独有的测试标记，分别记录宿主工具结果与本地 Responses 收到的请求。首次请求的任务正文不含测试标记。

| 场景 | 预期和实测 |
| --- | --- |
| 首次确认，同时选择临时只读 | PASS。展示任务原文，确认后执行一次，返回标记进入原生工具结果。同一 Bot 在同一轮再次调用模型并收到标记。 |
| 同一会话和目录，用户原文与只读任务完全相同 | PASS。再执行一次，无第二次确认。 |
| 模型把用户原话改写成另一个任务 | PASS。重新等待确认，取消后未发请求。 |
| 撤销临时只读授权，重新发送原话 | PASS。重新等待确认，取消后未发请求。 |
| 检查总次数与内容 | PASS。四轮共两次执行、两次取消。两次请求均包含任务和已选目录，均不含父会话测试标记。 |
| 审批面板 | PASS。组件测试展示目录和任务，临时授权默认未选，确认携带原始摘要。未在日常桌面点击。 |

显式“让 Codex …”仍保留原有手动派工入口。验证模型调用时可以使用“请独立复核这个工程的分页逻辑，拿到 Codex 的结论后由你解释边界情况”。真实模型可能自己回答，测试适配器则固定请求工具。

## 用量和稳定性

- PASS。两次完成的官方单次委派没有 token 明细，统计覆盖为 0/2。界面显示尚无用量报告。
- PASS。独立运行隔离 Codex app-server 的同一临时线程。两次请求各 71 个输入、5 个输出。原始累计 76、152，插件按轮记录 76、76。最后上下文为 76，窗口 258400。
- PASS。自动化检查覆盖错误线程、回合确认前通知、重复和乱序、停止、基线丢失、账号切换、群成员用量去重和缺报。账号额度测试使用模拟 RPC。
- PASS。注入启动失败，执行清理后再运行无关预设的请求，下游调用 1 次，错误阻拦 0 次。
- FAIL。未运行 Windows 真机路径验证。本次只在 macOS 验证了改用平台路径分隔符后的回归。
- FAIL。未使用日常客户端或真实模型账号验收。仓库规则限定隔离目录，禁止修改日常安装或开启需要模型密钥的真实会话。

实现约束见 [DSH API 核实记录](../dsh-api-notes.md)。

## 本轮改动清单

以下源文件和测试路径相对 `packages/dsh-bot/`。部分文件在本轮开始时已有其他改动。

| 范围 | 文件 |
| --- | --- |
| 启动和目录 | `src/host/memory/admission.ts`、`src/host/memory/owner-lease.ts` |
| 主会话工具 | `src/host/bot-context.ts`、`src/host/data-flow/tool-catalog.ts`、`src/host/data-flow/tool-guard.ts`、`src/host/external-dispatch/tool.ts`、`src/host/external-dispatch/tool-request.ts` |
| 执行与计量 | `src/host/external-dispatch/service.ts`、`src/host/external-dispatch/codex-thread.ts`、`src/host/external-dispatch/usage.ts` |
| 群成员和额度管家 | `src/host/groups/engines.ts`、`src/host/groups/turn-runner.ts`、`src/host/groups/tally-usage.ts` |
| 共享数据定义 | `src/shared/engine-usage.ts`、`src/shared/external-dispatch.ts`、`src/shared/groups.ts` |
| 界面和文案 | `src/client/components/MainChatActions.tsx`、`src/client/components/ChatReceipt.tsx`、`src/client/components/GroupStatistics.tsx`、`src/client/main-chat-state.ts`、`src/client/group-statistics.ts`、`src/client/styles/main-chat.module.css`、`locale/en.json`、`locale/zh.json` |
| 回归测试 | `tests/deepening/admission-startup-failure.spec.ts`、`tests/bundle.spec.ts`、`tests/codex-thread.spec.ts`、`tests/external-dispatch.spec.ts`、`tests/client/group-statistics.spec.ts`、`tests/client/main-chat-composer-guard.spec.tsx` |
| 测试空值检查 | `tests/client/group-export-queue.spec.tsx`、`tests/client/groups.spec.tsx`、`tests/client/native-group-routing.spec.tsx`、`tests/client/ux-workflow-redesign.spec.tsx` 和上述委派测试 |
| 仓库文档 | `docs/dsh-api-notes.md`、`docs/acceptance/codex-delegation-2026-12-14.md` |
