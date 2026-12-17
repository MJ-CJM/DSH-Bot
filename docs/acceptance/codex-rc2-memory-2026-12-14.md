# DSH 0.3.0-rc.2 的 Codex 和记忆写回验收

2026-12-14 在 macOS 验证。日常 desktop profile 使用本地 dsh-botgroup 0.7.10，归档 SHA-256 为 `19bb2e2fa58c183548091bb295e65af253cc3190615755b842f19ef33e4e56e2`。未改 DSH 应用、账号、模型配置和全局 CLI。安装包和回滚副本在本机仓库 .dsh-dev/rc302-JTyyuI 下，桌面配置引用该归档，请保留。不要共享包含个人数据的备份。

## 结论与边界

- PASS · 旧插件在总管 Bot 点「重新检测 Codex」仍显示不兼容。原连接表缺少 0.3.0-rc.2。官方 rc.1 和 rc.2 的入口文件一致，包完整性值不同。增加精确绑定，校验扩展位置、版本、锁文件、入口和 CLI，拒绝未审核版本。客户端按失败阶段显示原因和已取得的版本。详见 [接口记录](../dsh-api-notes.md)。
- PASS · 旧写回路径可能返回记录 ID，但当前 Bot 的读者交集为空。普通会话现在先核对来源、权限和有效期，排队提交时复查，按当前 Bot 所有的私有可读记忆回查才报告成功。重复确认不改旧来源。
- PASS · 旧会话受限时拒绝复制，不扩大历史读取范围。可点「另写私人笔记」，从空白表单独立录入。此入口不自动修复或重标已有受限资料。群聊、来源撤销和遗忘限制仍有效。
- FAIL · 隔离 Host 初次使用本机 CLI 默认模型时首轮返回 Codex · other，没有足够信息断定上游原因。改用 desktop 原有的 gpt-6-astra 后全部目标场景通过。未设置自动降级。

## 隔离测试

从仓库根运行，DSH_HOME 指向仓库内 .dsh-dev。下列 live-note 和 chat 会使用真实 Codex 登录。其余两组测试使用真实 rc.2 宿主和受控的执行替身。

```sh
export DSH_HOME="$PWD/.dsh-dev"
node scripts/inspect-codex-release.mjs 0.3.0-rc.1 0.3.0-rc.2
node scripts/external-dispatch-binding.mjs 0.3.0-rc.2 races
node scripts/external-dispatch-binding.mjs 0.3.0-rc.2 materials
DISPATCH_CODEX_MODEL=gpt-6-astra node scripts/external-dispatch-binding.mjs 0.3.0-rc.2 chat
DISPATCH_CODEX_MODEL=gpt-6-astra node scripts/external-dispatch-binding.mjs 0.3.0-rc.2 live-note
```

- PASS · races 覆盖同名替换、启动时替换、确认前和启动中热重载、重复确认、未授权请求。
- PASS · materials 覆盖角色、工作指令、历史、按轮追加记忆、排除未选项、两种写回、去重、交接与关闭。
- PASS · chat 使用真实主线程验证连续追问、停止、新线程、失效确认及引用选段。该组独立任务使用替身，真实派工另见桌面验收。
- PASS · live-note 在干净的 Bot 上用两条真实只读线程验证。第一条回复经两次确认，生成一条来源为模型的记录。第二条不带入历史，只选择此记录，答出问题中未提供的随机校验值。
- PASS · scripts/pnpm check 覆盖 333 个测试文件，3216 通过、3 个已有的预期失败（shared-contracts 的 S01–S03），类型检查通过。专项复测 147 通过。lint 有 374 个警告，预算 378。检查脚本包括 scripts/pnpm check:lint-budget、check:format、check:docs 及 git diff --check。

## 日常客户端 · Computer Use

| 验收项 | 观察结果 |
| --- | --- |
| 安装与启动 | PASS · 1176 个包文件核对一致，总管 Bot 的 Codex 可选。研究员在相同时间线工作 |
| 角色、追问、停止 | PASS · 研究员回答事实、推断、假设，第二轮复述 RX71。停止后显示回复已停止，下一轮可发 |
| 旧会话与回读 | PASS · 原回复受限，明确提示未写入。另写私人笔记后管理页显示用户添加。重新连接只读线程，选择 0 轮历史和 1 条记忆。经预览确认，接收数从 0 到 1，实际回答青柚 M74Q |
| 临时项目 | PASS · 原有 4 项中 1 项失败。Codex 只改 pagination.py 的整除计算，研究员直接回复 4 通过、0 失败、BR-d3ed7079。独立运行 /usr/bin/python3 -B -m unittest -v 全过，测试和 receipt.txt 的 SHA-256 未变 |
| 普通群 | PASS · 专用验收群只读授权。研究员返回 HZ85 和 UNKNOWN，没有读出私聊代号。通用助手使用原生 DSH 接续，答出 HZ85 |
| 回到 DSH | PASS · 只把勾选的问答放入草稿，删去原任务指令后手动发送，glm-5.3-flash 返回相同的文件、通过数、失败数和校验值 |
| 单次派工 | PASS · 官方扩展 0.3.0-rc.2，只读任务返回 BR-d3ed7079 和 pages(11,5) = 3 |
| 回收及数据 | PASS · 私聊和群聊两个桌面 Codex 进程切回后退出，最后一个新线程也已关闭。原 34 条回执逐字节一致，新增 6 条单聊与派工回执。保留验收消息和一条标明仅供测试的私人笔记，未执行全局遗忘或删除历史。Computer Use 两次操作返回超时，重新接入后核对界面与回执，没有重复发送 |

## 本轮涉及的文件

以下路径相对 packages/dsh-bot，仓库根路径另列。已有工作区改动未清理。

- src/host/external-dispatch/{official,providers,codex-thread,service}.ts
- src/host/memory/{service,port,store-v2}.ts
- src/shared/external-dispatch.ts、src/client/main-chat-state.ts
- src/client/components/{MainChatEngine,ChatReceipt}.tsx、locale/{zh,en}.json
- tests/{official-dispatch,external-dispatch}.spec.ts、tests/client/main-chat-composer-guard.spec.tsx
- tests/{codex-main-chat,external-dispatch-binding}-profile.mjs
- 仓库根下 scripts/{external-dispatch-binding,inspect-codex-release}.mjs、docs/dsh-api-notes.md 和本文
