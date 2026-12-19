# Codex 运行来源解耦验收

2026-12-14 · DSH 0.3.0-rc.2 · macOS arm64 · [方案](../design/codex-runtime-decoupling.md) · [接口与配置](../dsh-api-notes.md)

## 场景和证据

使用仓库内独立的 DSH_HOME，每个模式使用新的 profile。真实 Codex 使用本机登录与 gpt-6-astra，原生 DSH 模型在隔离宿主中使用固定测试适配器。以下模式在仓库根执行，真实对话会使用账号额度。direct 开头的 profile 不安装官方 Codex 扩展。

```sh
export DSH_HOME="$PWD/.dsh-dev"
export DISPATCH_CODEX_MODEL=gpt-6-astra
node scripts/external-dispatch-binding.mjs 0.3.0-rc.2 direct-probe
node scripts/external-dispatch-binding.mjs 0.3.0-rc.2 bundled-probe
node scripts/external-dispatch-binding.mjs 0.3.0-rc.2 direct-chat
node scripts/external-dispatch-binding.mjs 0.3.0-rc.2 direct-note
node scripts/external-dispatch-binding.mjs 0.3.0-rc.2 direct-group
node scripts/external-dispatch-binding.mjs 0.3.0-rc.2 races
node scripts/external-dispatch-binding.mjs 0.3.0-rc.2 unified-settings
node scripts/external-dispatch-binding.mjs 0.3.0-rc.2 materials
```

| 验收项 | 结果 | 实际验证 |
| --- | --- | --- |
| M0 本机与附带版 | PASS | 两个 npm 平台归档经 SHA-512 核验，原生文件 SHA-256 与固定值一致。0.172.0 和 0.153.4 均完成随机标记、追问、停止和退出确认。软链接改指未知程序后原句柄立即失效，重扫仍拒绝。 |
| M1 独立对话 | PASS | 无委派权限、无官方扩展。重复提交只启动一次，原时间线只有一条操作记录。拒绝变更正文、错会话及非所有者重放。切回 DSH 后原生模型没有收到未引用的外部结果。 |
| M1 私有记忆 | PASS | 真实 Codex 两条独立线程，保存一项，重复写入为零，第二线程历史选择为零，仅读回明确选择的记忆。初测发现握手期间的账号通知会中断连接，增加二次核对后重测。 |
| M1 派工与绑定 | PASS | 官方扩展在真实宿主注册，竞态测试替换最后的执行函数，覆盖同名替换、启动中替换、确认前及启动中重载、重复确认、未授权六项。另用真实附带版核对账号、模型、过期绑定和读写切换。 |
| M2 群聊 | PASS | 私聊和两个群加一次性委托共四个不同的实际 Codex 线程。混合群中原生成员使用测试模型。群内未经核对的发送被拒绝，群二未读到群一随机值。 |
| M3 无扩展界面 | PASS | direct-ui 模式通过 Computer Use 在原生 Web 客户端选择 Local Codex 0.172.0，取消历史，确认写入临时目录。首轮返回 Bot 名、角色与工作指令，次轮修复分页并回传首轮校验词、回执值和四项结果。独立复跑从 1 项失败变为 4 项通过，测试与回执哈希保持一致。 |
| M3 冷启动 | PASS | unified-restart 在相同 profile 停止再启动宿主，保留 Bot 原主会话和偏好，旧写入句柄不能再发消息，无重放。重新建立只读线程。 |
| M3 回执和交接 | PASS | chat 模式通过真实附带版连续追问、停止、重复确认、过期预览、仅引用节选和关闭后历史读取。独立任务模拟 Provider 最终执行，验证只调用一次。 |

## 本轮涉及的文件

以下路径以 packages/dsh-bot 为基准，仓库级路径单独列出。保留工作区中已有的其他修改。

- 依赖和打包涉及 `package.json`、`build/host-versions.mjs`、仓库根 `pnpm-lock.yaml`。
- Host 涉及 `src/host/registry-config.ts`，`src/host/external-dispatch/` 下的 `chat.ts`、`codex-thread.ts`、`local-program.ts`、`official.ts`、`providers.ts`、`runtime.ts`、`service.ts`、`tool.ts`、`wire.ts`，以及 `src/host/groups/` 下的 `engines.ts`、`remote.ts`、`service.ts`、`turns.ts`。
- 协议涉及 `src/shared/` 下的 `external-dispatch.ts`、`groups-contract.ts`。
- Client 涉及 `src/client/components/` 下的 `BotMaterialsWorkspace.tsx`、`ChatReceipt.tsx`、`ExternalDispatch.tsx`、`GroupsPanel.tsx`、`MainChatActions.tsx`、`MainChatEngine.tsx`，以及 `locale/en.json`、`locale/zh.json`。
- 测试涉及 `tests/` 下的 `bundle.spec.ts`、`codex-thread.spec.ts`、`external-dispatch-binding-profile.mjs`、`external-dispatch.spec.ts`、`group-engines.spec.ts`、`remote-contract.spec.ts`，`tests/client/` 下的 `helpers.tsx`、`main-chat-composer-guard.spec.tsx`、`remote-double.ts`，以及仓库根 `scripts/external-dispatch-binding.mjs`。
- 仓库根文档涉及 `docs/design/codex-runtime-decoupling.md`、`docs/dsh-api-notes.md` 和本记录。

## M3 日常桌面验证

2026-12-14 经本次明确授权更新 desktop profile 中的 dsh-botgroup，版本号沿用 0.7.10。未更新 DSH 应用、官方扩展、模型配置、账号或全局 CLI。交付归档 SHA-256 为 `ded792f836d5d54a16fec352f9dc730e8dd18f82a8cb9717e9f4eecc9f8d81c5`。本机 `.dsh-dev/direct-NgskFS/` 下包含正在引用的 tgz、dsh-before 备份、desktop-offline 回滚副本及测试项目。请保留，不要共享私人备份。

| 验收项 | 结果 | 实测依据 |
| --- | --- | --- |
| 备份、回滚演练和安装 | PASS | 在独立桌面副本演练切换与还原并比对哈希。正式更新前正常退出并备份，部署前后 40 条原执行回执与偏好一致。重新校验 1,185 个归档文件、官方扩展入口和桌面配置。 |
| 私聊与停止 | PASS | Computer Use 展开研究员的运行来源，本机 nvm 0.172.0 默认选中，附带版 0.153.4 可选。实际运行路径为 nvm 下原生程序。零历史首次回答给出名字、角色要求和标记，下一轮不提供答案也正确复述，长答停止后可继续发言。 |
| 分页实改 | PASS | 第二份独立项目初始 1 项失败。仅 pagination.py 变更，整数向上取整。研究员同一条回复直接给出文件名、4 通过 0 失败、磁盘校验值和首轮标记。独立执行 /usr/bin/python3 -B -m unittest -v 通过，额外大整数校验通过，测试和回执文件 SHA-256 不变。 |
| 普通群 | PASS | 在已有分页验收群同一条消息同时点名研究员和通用助手。核对本机版本、实际账号和模型后只读发送。两位各回一次，均答对群标记，均未取得私聊标记。群显示已空闲。另一个群的隔离由独立宿主双群用例验证。 |
| 切回、交接、派工 | PASS | 切回 DSH 前仅选中分页一轮，确认进入草稿后手动发送。原生 glm-5.3-flash 正确提取文件名、计数和回执。状态问句读到已回传记录。单次只读派工使用官方扩展 0.3.0-rc.2 下独立程序，已结束任务由 5 变 6，唯一新结果与文件相符。 |
| 授权写回及重新读取 | PASS | 旧会话按原权限拒绝复制回复，明确提示未写入。另从空白表单创建一条独立验收笔记。新只读线程仅选这一条、0 轮历史、发送前再次核对。正确复述独立值，旧私聊与群标记均答 UNKNOWN。普通会话模型来源写回由隔离 direct-note 验证。 |
| 回收与恢复 | PASS | 私聊与群聊分别有独立进程。切走后两者和关联子进程退出，派工完成后官方 CLI 退出。第二个只读线程切回后不再有本轮 app-server，偏好还原，输入框为空。保留测试消息、独立验收笔记和回执。 |
| 亮暗主题 | PASS | 在隔离 DSH Web 版分别打开深色、浅色的运行来源行，检查版本、脱敏位置、重新检测及项目输入区。未修改日常主题。 |

## 工程检查

- PASS · scripts/pnpm check，333 个测试文件通过，3,221 项通过。3 个事先标记的 it.fails 为既有共享记忆 S01–S03，未作为本轮修复。类型检查与 lint 通过，374 条警告在 378 条预算内。
- PASS · 9 个聚焦测试文件 152 项通过。scripts/pnpm check:docs、scripts/pnpm check:format、scripts/pnpm check:lint-budget 和 git diff --check 通过。
- PASS · 在 packages/dsh-bot 通过 ../../scripts/pnpm pack 制包，并逐文件核验 lib 和 locale。通过仓库内临时备份脚本更新桌面，仅更新 Bot 归档和对应依赖锁定信息。回滚应先退出并确认无活动线程，再恢复桌面配置副本，保留新增对话与回执，不能整库覆盖。
- 范围外 · 未在 Windows、Linux 或 Intel Mac 实测直连，未接入其他执行器。未提交、未推送。
