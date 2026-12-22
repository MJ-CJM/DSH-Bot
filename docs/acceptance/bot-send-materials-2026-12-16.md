# M11 主会话资料与发送验收

2026-12-16，功能分支本地构建。沿用 DSH 原生会话草稿、时间线、所有者 Remote 和一次性授权。没有增加持久化表或模型请求。预览、移除列表和资料原文只在当前编辑器中使用。

## 交互与权限

- M11.1　Host 仍要求对动态资料生成本轮计划。没有命中记忆、没有受限历史及首次技能时可直接发送。已接收的记忆只用于核权，保持版本关联，不再拼入问题。首次带入受限历史和技能说明时也需确认。
- M11.2　输入暂停 300 毫秒后，使用 `planChat` 的只读预览。它不取代其他窗口的正式计划。点击发送时重新计算目标、正文、引用、来源与轮次摘要。新匹配的记忆可逐条移除，先排序再排除，避免另选一条补位。只读预览 ID 无法用于执行。正式发送仍验证操作 ID、计划 ID、摘要、有效期和出口授权。
- M11.3　普通消息回车发送。遇到新增资料时，回车只展示待确认内容，需点「确认并发送」或使用键盘激活该按钮。用量达到字符上限的 90% 时显示计数。「会话资料」展示当前连接和资料范围，已接收的记忆正文只在展开详情时由 `readMaterials` 读取。切换提示以时间线中已收到的轮次为准。
- M11.4　编辑、换引擎、切换账号或移除来源后，旧预览不能授权新内容。已收到的资料无法通过删除下一轮的文字撤回。缩减已披露范围需要在引擎设置中重开上下文。原草稿仍需用户明确采用。

## 隔离验证

| 项目 | 结果 | 验证内容 |
| --- | --- | --- |
| 0.2.1-rc.2、0.2.2-rc.5、0.3.0-rc.2 | PASS | 真实 DSH Web 宿主和插件，模拟模型与 Codex 传输。每版两轮，重复执行 0 次。逐字比对发送内容、选中与未选记忆、角色、工作指令、历史、记忆写回、切回 DSH 引用和线程关闭。rc.5 在独立运行时依赖中装入同一份构建，补齐测试副本的 cordis.patch.yml 后通过 |
| 0.3.0-rc.2 浏览器 | PASS | 本机 Chrome，真实输入框，模拟执行器。深色与浅色。6 条消息按顺序覆盖快速回车、跳过报告偏好、明确确认、沿用资料、删改草稿和再次快速追问。只在第 3 条附加报告偏好。连续回车没有发出新增记忆。空草稿下展开已接收记忆只看到已分享的 1 条。时间线标注 1 轮交接 |
| 0.3.0-rc.2 执行器竞态 | PASS | 同名替换、启动期间替换、确认前及启动中热重载、重复确认、未批准调用 |
| 共用输入框组件 | PASS | 模拟 Codex、Claude Code、OpenCode、ACP 路由，验证快速追问和一次发送。覆盖过期计划、受限历史、记忆版本变更、预算、恢复及跨会话保护 |
| 日常客户端、真实模型 | 未执行 | 本次仅做隔离验证，不更改用户的日常安装，不使用真实账号 |

全量检查 PASS。337 个测试文件通过，3,301 项通过、3 项预期失败。构建和类型检查通过。lint 有 376 条警告，与修改前相同，未超过 378 条预算。格式、文档链接与 Git 差异检查通过。

## 复核方式

在仓库根设置 `DSH_HOME="$PWD/.dsh-dev"`，用 `scripts/pnpm check` 构建并跑全套测试。完成构建后再运行宿主脚本，避免清理 lib 时读取旧产物。通过 `scripts/dsh --version` 确认所选 CLI，选择旧版本时提供匹配的 CLI 和隔离依赖。验收脚本使用合成数据。

```sh
export DSH_HOME="$PWD/.dsh-dev"
scripts/pnpm check
scripts/pnpm check:format
scripts/pnpm check:docs
scripts/pnpm check:lint-budget
git diff --check
scripts/dsh --version
node scripts/external-dispatch-binding.mjs 0.3.0-rc.2 materials
node scripts/external-dispatch-binding.mjs 0.3.0-rc.2 races
```

浏览器复核用例可在隔离环境创建两条互不相关的记忆，选中「报告格式」和「测试命名」。先发 hello，再输入「报告格式」并按两次回车，检查没有发出。点「本轮不带这条」再发。重新输入「报告格式」并确认。待回复后展开「会话资料」，只应能读取第一条。发送「继续」，再将「测试命名」改成「继续」并发送，最后快速输入一个无关问题并回车。核对执行器只收到六条问题，测试命名未发送。

## 改动文件

以下路径相对 `packages/dsh-bot/`。

- Host 与契约　`src/host/external-dispatch/service.ts`、`src/shared/external-dispatch.ts`
- 输入区与时间线　`src/client/codex-main-chat.tsx`、`src/client/main-chat-materials.tsx`、`src/client/main-chat-draft.ts`、`src/client/main-chat-state.ts`、`src/client/main-chat-timeline.tsx`、`src/client/styles/main-chat.module.css`
- 文案　`locale/zh.json`、`locale/en.json`
- 验证　`tests/external-dispatch.spec.ts`、`tests/codex-main-chat-profile.mjs`、`tests/client/main-chat-composer-guard.spec.tsx`、`tests/client/receipt-navigation.spec.tsx`
- 另附本验收记录。
