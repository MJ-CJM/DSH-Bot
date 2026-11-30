# 默认三位 Bot 验收记录

本次在 0.7.5 发布基线 `9dbdd73` 上实现，使用隔离工作树与独立 DSH 配置。派工与查账验收包为 `dist/dsh-botgroup-0.7.5.tgz`，SHA-256 为 `54653bca2e2a2bac256deb64b61c7ae526735258aeb581ac064275208f488492`。后续开场提示验收包的 SHA-256 为 `b8379e493b7f537f6c0fa87158cfb49a2cae59fe3bd52b67ca9cea40130eafa3`，仅更新客户端及中英文词条。两次开发包均沿用基线版本号。原卡、默认提示词和中英文示例见[设计方案](../design/default-bot-team.md)。

| 验收项 | 结果 | 观察 |
| --- | --- | --- |
| 首装与重启 | PASS | 新配置按 Chief、Sidekick、Tally 顺序初始化，首装零模型调用。重启后三个实例创建时间一致。 |
| 原版升级 | PASS | 用原 0.7.5 包改名、改人设，创建同 ID 的私人 Sidekick，保存记忆并完成一次会话。更新包后，名册、记忆、会话标识和六条消息记录逐项相同。手动添加内置角色时拒绝覆盖占用的 ID。 |
| 中英文点名 | PASS | 在两个真实 Host 版本的群中分别发送六种主名称，每次只投递到期望成员的相同代际。 |
| Chief 派工并交付 | PASS | 分别用中英文把读书会通知交给 Chief。Sidekick 使用选定的 economy 模型并回传译文和三个英文标题，Chief 原对话收到成品。未加引号的多分句另经原生审批，审批请求包含实际材料和模型。 |
| 私聊与群查账 | PASS | 两笔私单各为 60 tokens，分为 Chief 分析及汇总 30、起草 15、Sidekick 执行 15，覆盖 4/4。额度管家查询零新增模型请求；多个候选要求选择。引用群消息只返回对应群轮次。 |
| 缺测与重读 | PASS | 刻意省略执行阶段用量时，Tally 给出已知 45 tokens、覆盖 3/4，并把执行标记为未知。关闭 Host 并在没有注册测试模型的情况下重读第一单，结果仍为 60。 |
| 全仓检查 | PASS | `scripts/pnpm check` 退出 0。264 个测试文件通过，2,354 个用例通过，3 个标记为预期失败。构建及类型检查通过。Lint 报 367 项 warning、133 项 info。 |
| 路线限制 | PASS | 删除 Sidekick 执行模型后，直接请求未进入默认模型。整单要求免费但价格不可核实时，进入供应商的请求为零。 |
| 浏览器完整首单 | PASS | 在新的隔离安装从原生编辑器输入中文和英文指令，各自等待 Chief 在原对话交付。随后进入 Tally 私聊，用中文指代唯一任务、用英文传入第二笔的 ID，均取回对应 ID、60 tokens 和 4/4。 |
| 空白会话开场 | PASS | 简体中文和英文分别打开三位内置 Bot 的空白主会话，六处都展示角色职责及一条示例。日常桌面重启后也显示了新的开场，原 Bot 与历史日志内容通过本地比对。 |
| 浏览器回执 | PASS | Chromium 中，简体中文浅色和英文深色各显示三位。在中文界面输入英文名，在英文界面输入中文名，六次候选选择均填入当前语言的正确成员。点击回执内的查询按钮，检查语言、60 tokens、4/4 和准确任务 ID。 |

测试通过本地模型适配器产生可预测的文本、工具调用与 token 记录。调度、审批、回执、持久化、用量计算和浏览器界面均运行真实插件。真实供应商的输出质量、节省的金额及剩余额度未实测。首版私下派工传递文本，私下附件不自动转发。Sidekick 回执可能先于 Chief 的汇总到达，此时点查账会显示暂不可核实或覆盖不完整；交付结束可再次点击同一按钮。侧栏既有会话标题保留创建时的语言。

## 复现与原始结果

在本工作树根运行命令。每个 Host 脚本会在 `.dsh-dev/proactive-bot` 下输出独立目录。Host 进程由脚本调用 `scripts/dsh` 启动，凭据、会话与存储均位于隔离目录。

```sh
export DSH_HOME="$PWD/.dsh-dev"
NODE_OPTIONS=--no-experimental-webstorage scripts/pnpm check
scripts/pnpm --filter dsh-botgroup pack --pack-destination "$PWD/dist"
archive=dist/dsh-botgroup-0.7.5.tgz
digest=$(shasum -a 256 "$archive" | cut -d' ' -f1)
node scripts/default-team-host.mjs "$archive" "$digest"
DSH_BOT_DSH_BIN="$rc2_dsh_cli" node scripts/default-team-host.mjs "$archive" "$digest"
node scripts/default-team-upgrade.mjs "$legacy_archive" "$legacy_audit_manifest" "$archive"
node scripts/default-team-browser.mjs "$verified_rc5_directory" "$archive"
node scripts/default-team-browser.mjs --first-chat "$archive"
git diff --check
```

设置 `rc2_dsh_cli` 为本机 rc.2 CLI 路径。升级脚本的前两个参数是原版归档及与其 SHA-256 相符的旧审计清单。浏览器脚本接受 rc.5 Host 验收的输出目录，或用 `--first-chat` 启动新配置。

README 和社区图集使用两种隔离场景。`--directory` 在打开任何 Bot 会话之前捕获首装名册，检查三条职责均已显示。`--first-chat` 捕获交付和用量。每个场景可在归档路径后传入 `zh-CN` 或 `en-US`，让不同语言的内容各自从空白配置开始。例如：

```sh
for locale in zh-CN en-US; do
  node scripts/default-team-browser.mjs --directory "$archive" "$locale"
  node scripts/default-team-browser.mjs --first-chat "$archive" "$locale"
done
```

输出目录中名册场景的 `-bots.png` 和首单场景的 `-handoff.png`、`-tally.png`，分别对应图集的 `-team.png`、`-handoff.png`、`-usage.png`。

每次运行后，可在脚本打印的目录查看 Host 的 `verified.json` 和 `verified-cold.json`、升级的 `upgrade.json`、浏览器的 `browser.json` 和截图。

## 改动文件

以下路径相对插件仓库根目录。Host、Client、共用类型与双语词条随插件包分发，验收脚本、测试和文档留在仓库。

- `README.en.md`
- `README.md`
- `docs/acceptance/default-bot-team.md`
- `docs/design/default-bot-team.md`
- `docs/dsh-api-notes.md`
- `packages/dsh-bot/locale/en.json`
- `packages/dsh-bot/locale/zh.json`
- `packages/dsh-bot/src/client/builtin-cards.ts`
- `packages/dsh-bot/src/client/components/BotList.tsx`
- `packages/dsh-bot/src/client/components/BotRightPanel.tsx`
- `packages/dsh-bot/src/client/components/FirstChatHint.tsx`
- `packages/dsh-bot/src/client/components/GroupsPanel.tsx`
- `packages/dsh-bot/src/client/group-trigger.ts`
- `packages/dsh-bot/src/client/index.tsx`
- `packages/dsh-bot/src/client/messaging.tsx`
- `packages/dsh-bot/src/client/pages/BotsPage.tsx`
- `packages/dsh-bot/src/client/pages/BotsTab.tsx`
- `packages/dsh-bot/src/client/pages/BuiltinPicker.tsx`
- `packages/dsh-bot/src/client/pages/RecentConversations.tsx`
- `packages/dsh-bot/src/client/pages/bots-page-types.ts`
- `packages/dsh-bot/src/client/pages/native-directory.ts`
- `packages/dsh-bot/src/host/bot-context.ts`
- `packages/dsh-bot/src/host/groups/tally-usage.ts`
- `packages/dsh-bot/src/host/groups/turns.ts`
- `packages/dsh-bot/src/host/groups/worker-tool.ts`
- `packages/dsh-bot/src/host/messaging/result-recall.ts`
- `packages/dsh-bot/src/host/messaging/scoped-projection.ts`
- `packages/dsh-bot/src/host/messaging/team-usage.ts`
- `packages/dsh-bot/src/host/messaging/tool.ts`
- `packages/dsh-bot/src/host/registry.ts`
- `packages/dsh-bot/src/host/registry/builtin-seed.ts`
- `packages/dsh-bot/src/host/registry/lifecycle.ts`
- `packages/dsh-bot/src/host/registry/mutations.ts`
- `packages/dsh-bot/src/host/stores/bots.ts`
- `packages/dsh-bot/src/host/supergroup/collaboration.ts`
- `packages/dsh-bot/src/host/supergroup/peer-task.ts`
- `packages/dsh-bot/src/host/supergroup/service.ts`
- `packages/dsh-bot/src/host/tools/bot-manage.ts`
- `packages/dsh-bot/src/shared/addressed-bot.ts`
- `packages/dsh-bot/src/shared/builtin-team.ts`
- `packages/dsh-bot/src/shared/group-mentions.ts`
- `packages/dsh-bot/src/shared/groups.ts`
- `packages/dsh-bot/src/shared/messaging.ts`
- `packages/dsh-bot/src/shared/remote-contract.ts`
- `packages/dsh-bot/src/shared/schema.ts`
- `packages/dsh-bot/src/shared/usage-query.ts`
- `packages/dsh-bot/tests/bundle.spec.ts`
- `packages/dsh-bot/tests/client/home-chat.spec.tsx`
- `packages/dsh-bot/tests/client/native-directory.spec.tsx`
- `packages/dsh-bot/tests/default-team-profile.mjs`
- `packages/dsh-bot/tests/default-team-upgrade-profile.mjs`
- `packages/dsh-bot/tests/group-mentions.spec.ts`
- `packages/dsh-bot/tests/client/onboarding.spec.tsx`
- `packages/dsh-bot/tests/peer-task.spec.ts`
- `packages/dsh-bot/tests/registry-part4.spec.ts`
- `packages/dsh-bot/tests/remote-contract.spec.ts`
- `scripts/default-team-browser.mjs`
- `scripts/default-team-host.mjs`
- `scripts/default-team-upgrade.mjs`
