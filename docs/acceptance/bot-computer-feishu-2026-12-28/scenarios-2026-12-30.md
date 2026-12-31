# 0.10.0 的宿主与界面回归 · 2026 年 12 月 30 日

[日常客户端验收](live-2026-12-30.md) · [通道、电脑和多应用复测步骤](reproduce.md) · [每次运行记录](evidence/rc-0.10.0-fc3e1c4b9a81.json)

本表对应 `fc3e1c4b9a81`。80 组逐项运行，使用冻结的插件或经逐文件比对的同版本构建。测试账号、输入和回复为虚构样本。命令中出现的已发布旧包、原客户端包和离线 ACP 程序仅用于对照。单独标注的崩溃演练会主动终止测试进程。

初次未通过的场景为 engine-settings、engine-settings-existing、followups-desktop040。表中保留完整通过的一次，失败尝试和日志摘要在运行记录中另列。

## 准备

在独立工作树根目录按[测试说明](../../testing.md)准备相应运行时、依赖、测试专用离线缓存和 Chrome。将 `CHROME` 设为 Chrome 可执行文件的绝对路径。使用虚构项目和模型响应。除签名桌面专项外，使用实际 Host 配合 Web 界面或原生服务。

```sh
export DSH_HOME="$PWD/.dsh-dev"
artifact="$PWD/dist/release-candidates/v0.10.0-fc3e1c4b9a81/dsh-botgroup-0.10.0.tgz"
digest=fc3e1c4b9a8147927802789a2093cb59b89469b907048763b293d20d4e46308b
printf '%s  %s\n' "$digest" "$artifact" | shasum -a 256 -c -
mkdir -p "$DSH_HOME"
qa="$(mktemp -d "$DSH_HOME/release-check-XXXXXX")"
# 引擎设置的浏览器检查只接受位于隔离目录内的插件包。
cp "$artifact" "$qa/dsh-botgroup-0.10.0.tgz"
artifact="$qa/dsh-botgroup-0.10.0.tgz"
printf '%s  %s\n' "$digest" "$artifact" | shasum -a 256 -c -
tar -xzf "$artifact" -C "$qa"
export DSH_BOT_ARTIFACT="$artifact" DSH_BOT_FIXTURE_PACKAGE="$qa/package"
diff -qr packages/dsh-bot/lib "$DSH_BOT_FIXTURE_PACKAGE/lib"
export DSH_TELEMETRY_DISABLED=1
export DSH_BOT_CHROMIUM="${CHROME:?Select Chrome}"
export CHROMIUM_EXECUTABLE_PATH="$CHROME" DSH_CHROME_BIN="$CHROME" CHROME_BIN="$CHROME"
acp="$qa/acp"
cc -O1 packages/dsh-bot/tests/fixtures/offline-acp.c -o "$acp"
```

- 第一组设 `DSH_BOT_DSH_BIN` 为桌面 CLI 入口，`DSH_BOT_PROACTIVE_RUNTIME=desktop040`。第二组改用锁定的 CLI，`DSH_BOT_PROACTIVE_RUNTIME=rc2`，`DSH_BOT_RC2_DSH_BIN="$DSH_BOT_DSH_BIN"`。这些变量需要导出。用 `scripts/dsh --version` 逐次确认。依赖系统搜索路径的脚本也要能找到同版 CLI。
- 只有完成离线缓存准备后才启用 `DSH_BOT_INSTALL_OFFLINE=1`。原生群事件、群统计、超级群及其界面检查同时使用 `DSH_BOT_E2E_PACKAGE="$artifact"`。两版工作记录的 Web 测试都要求对应版本的 `@deepseek-ai/dsh-sdk-protocol` 已安装在隔离配置 `$DSH_HOME/dispatch-2a/<desktop040 或 rc2>/profiles/web/node_modules` 下。
- `reviewNew` 和 `reviewOld` 分别取该版 `bot-work-review-ui.mjs` 打印的输出目录。确认其中有 `verified.json` 再运行重开测试。跨版本回退时 `DSH_BOT_DSH_BIN` 选 0.4.0-rc.1，`DSH_BOT_BASELINE_DSH_BIN` 选 0.2.1-rc.2。使用旧配置的副本演练，不覆盖日常数据。
- `old091` 是原版 npm 归档，SHA-256 为 `972dde00166e0e94682c05db1de5951840a27e8d394ba29ea3c70af144c1dbae`。`oldDev` 是先前日常开发包 `3df6dc13c453dae303cd32b35d15efe7f0c3ff517649cf7302fa1ff830a2853f` 在 `.dsh-dev` 下解出的 `package` 目录，未混入依赖目录。两者都显示为 0.9.1，需按摘要区分。
- 旧 Host 的插件安装命令还需要从进程的 `PATH` 找到仓库包装的 pnpm。将它放在隔离工具目录并转交 `scripts/pnpm`，确保包装脚本内部能找到锁定的 pnpm。`group-safety-host.mjs --rc2` 从 `$DSH_HOME/proactive-bot/host-runtime/node_modules/.bin/dsh` 选旧版。
- 群并发及飞书脚本为每次运行分配单独的 DSH 目录。重启、恢复与回退才复用对应场景的数据。长任务会运行五分钟以上。崩溃演练只中断脚本创建的专用 Host。

## DSH 0.4.0-rc.1 的桌面配套 Host 与签名客户端（46 组）

| 范围 | 记录名 | 运行命令 | 耗时 | 结果 |
| --- | --- | --- | ---: | --- |
| [切换执行引擎与记住来源](../../../scripts/engine-defaults-browser.mjs) | `preferences` | `node scripts/engine-defaults-browser.mjs --mock-only "$artifact"` | 68.73 秒 | PASS |
| [ACP 连接和两轮对话](../../../scripts/acp-browser.mjs) | `acp-ui` | `node scripts/acp-browser.mjs "$acp" "$artifact"` | 78.29 秒 | PASS |
| [首次启用外部引擎](../../../scripts/engine-settings-browser.mjs) | `engine-settings` | `node scripts/engine-settings-browser.mjs "$artifact"` | 40.33 秒 | PASS |
| [管理已有引擎](../../../scripts/engine-settings-browser.mjs) | `engine-settings-existing` | `node scripts/engine-settings-browser.mjs "$artifact" --existing` | 35.77 秒 | PASS |
| [原生工作记录](../../../scripts/bot-work-review-native.mjs) | `work-native` | `node scripts/bot-work-review-native.mjs` | 21.82 秒 | PASS |
| [回执与待审批](../../../scripts/bot-work-review-ui.mjs) | `work-review` | `node scripts/bot-work-review-ui.mjs` | 59.44 秒 | PASS |
| [冷启动恢复工作记录](../../../scripts/bot-work-review-restart.mjs) | `work-restart` | `node scripts/bot-work-review-restart.mjs "$reviewNew"` | 18.65 秒 | PASS |
| [原生 Bot 目录](../../../scripts/native-bots-browser.mjs) | `native-directory` | `node scripts/native-bots-browser.mjs --mock-only "$artifact"` | 53.75 秒 | PASS |
| [新建到续聊](../../../scripts/bot-journey-browser.mjs) | `bot-journey` | `node scripts/bot-journey-browser.mjs --mock-only "$artifact"` | 25.95 秒 | PASS |
| [协作设置](../../../scripts/bots-collaboration-settings-browser.mjs) | `collaboration` | `node scripts/bots-collaboration-settings-browser.mjs "$artifact" "$digest"` | 36.51 秒 | PASS |
| [自动分配预览](../../../scripts/group-preflight-browser.mjs) | `group-preflight` | `node scripts/group-preflight-browser.mjs --mock-only "$artifact"` | 26.35 秒 | PASS |
| [群历史分页与定位](../../../scripts/group-history-browser.mjs) | `group-history` | `node scripts/group-history-browser.mjs --mock-only "$artifact"` | 73.28 秒 | PASS |
| [折叠回复与草稿](../../../scripts/group-reply-fold-browser.mjs) | `group-reply` | `node scripts/group-reply-fold-browser.mjs --mock-only "$artifact"` | 49.20 秒 | PASS |
| [过期的群回复](../../../scripts/group-expiry-browser.mjs) | `group-expiry` | `node scripts/group-expiry-browser.mjs "$artifact" --expected-sha="$digest"` | 66.98 秒 | PASS |
| [群详情标签](../../../scripts/group-tabs-browser.mjs) | `group-tabs` | `node scripts/group-tabs-browser.mjs` | 36.39 秒 | PASS |
| [小镇入口](../../../scripts/bot-town-browser.mjs) | `town` | `node scripts/bot-town-browser.mjs "$artifact"` | 62.87 秒 | PASS |
| [默认团队首轮与归组](../../../scripts/default-team-browser.mjs) | `first-chat` | `node scripts/default-team-browser.mjs --first-chat "$artifact"` | 27.96 秒 | PASS |
| [默认队友列表](../../../scripts/default-team-browser.mjs) | `default-list` | `node scripts/default-team-browser.mjs --directory "$artifact"` | 17.20 秒 | PASS |
| [首轮传话](../../../scripts/bot-message-first-turn-runtime.mjs) | `bot-first-turn` | `node scripts/bot-message-first-turn-runtime.mjs --mock-only "$artifact" --only desktop040` | 17.47 秒 | PASS |
| [超级群内传话](../../../scripts/supergroup-collaboration-runtime.mjs) | `supergroup-collab` | `node scripts/supergroup-collaboration-runtime.mjs --mock-only "$artifact" --only desktop040` | 58.73 秒 | PASS |
| [在线与忙碌状态](../../../scripts/bot-message-presence-runtime.mjs) | `bot-presence` | `node scripts/bot-message-presence-runtime.mjs --mock-only "$artifact"` | 62.19 秒 | PASS |
| [群权限](../../../scripts/group-permission-runtime.mjs) | `group-permission` | `node scripts/group-permission-runtime.mjs --mock-only` | 42.62 秒 | PASS |
| [群失败恢复](../../../scripts/group-failure-runtime.mjs) | `group-failure` | `node scripts/group-failure-runtime.mjs --mock-only` | 35.11 秒 | PASS |
| [执行回执和拒绝](../../../scripts/external-dispatch-browser.mjs) | `dispatch-review` | `node scripts/external-dispatch-browser.mjs` | 49.69 秒 | PASS |
| [主动提醒与后台工作](../../../scripts/proactive-bot-suite.mjs) | `followups-desktop040` | `node scripts/proactive-bot-suite.mjs "$artifact" "$DSH_BOT_FIXTURE_PACKAGE/lib/proactive-coordinator/main.mjs"` | 426.61 秒 | PASS |
| [设置主动提醒](../../../scripts/proactive-bot-setup.mjs) | `setup-desktop040` | `node scripts/proactive-bot-setup.mjs "$artifact"` | 35.68 秒 | PASS |
| [工作移交与恢复](../../../scripts/proactive-bot-cd.mjs) | `task-transfer-desktop040` | `node scripts/proactive-bot-cd.mjs "$artifact" --ui` | 45.16 秒 | PASS |
| [群命令入口](../../../scripts/group-composer-commands-runtime.mjs) | `composer` | `node scripts/group-composer-commands-runtime.mjs --mock-only` | 22.17 秒 | PASS |
| [原生群事件](../../../scripts/group-native-api-runtime.mjs) | `group-native` | `node scripts/group-native-api-runtime.mjs --mock-only` | 5.94 秒 | PASS |
| [访客展示](../../../scripts/group-guest-browser.mjs) | `group-guest` | `node scripts/group-guest-browser.mjs "$artifact"` | 34.91 秒 | PASS |
| [消息统计](../../../scripts/group-statistics-runtime.mjs) | `group-stats` | `node scripts/group-statistics-runtime.mjs --mock-only` | 93.38 秒 | PASS |
| [统计菜单](../../../scripts/group-statistics-menu-runtime.mjs) | `group-stats-menu` | `node scripts/group-statistics-menu-runtime.mjs --mock-only` | 61.22 秒 | PASS |
| [超级群直接执行](../../../scripts/supergroup-runtime.mjs) | `sg-direct` | `node scripts/supergroup-runtime.mjs --mock-only` | 13.30 秒 | PASS |
| [超级群与群协作](../../../scripts/supergroup-group-collaboration-runtime.mjs) | `sg-group` | `node scripts/supergroup-group-collaboration-runtime.mjs --mock-only "$artifact" --only desktop040` | 55.66 秒 | PASS |
| [超级群设置重开](../../../scripts/supergroup-settings-browser.mjs) | `sg-settings` | `node scripts/supergroup-settings-browser.mjs --mock-only` | 33.06 秒 | PASS |
| [超级群执行界面](../../../scripts/supergroup-browser.mjs) | `sg-browser` | `node scripts/supergroup-browser.mjs --mock-only` | 38.96 秒 | PASS |
| [角色变更与生效](../../../scripts/live-persona-runtime.mjs) | `native-persona` | `node scripts/live-persona-runtime.mjs --mock-only` | 16.24 秒 | PASS |
| [群聊并发限制](../../../scripts/group-concurrency-settings-browser.mjs) | `group-concurrency-settings` | `node scripts/group-concurrency-settings-browser.mjs --mock-only` | 23.90 秒 | PASS |
| [角色材料与笔记](../../../scripts/role-description-browser.mjs) | `role-file-details` | `node scripts/role-description-browser.mjs --mock-only` | 46.66 秒 | PASS |
| [旧版小镇升级](../../../scripts/bot-town-upgrade.mjs) | `town-upgrade` | `node scripts/bot-town-upgrade.mjs "$old091" "$artifact"` | 9.09 秒 | PASS |
| [重装欢迎流程](../../../scripts/onboarding-native-runtime.mjs) | `onboarding-reinstall` | `node scripts/onboarding-native-runtime.mjs --mock-only` | 17.72 秒 | PASS |
| [欢迎流程中断恢复](../../../scripts/onboarding-crash-runtime.mjs) | `onboarding-crash` | `node scripts/onboarding-crash-runtime.mjs --mock-only` | 38.77 秒 | PASS |
| [批量转发回复](../../../scripts/group-export-host.mjs) | `group-batch-export` | `node scripts/group-export-host.mjs "$artifact" --browser` | 25.23 秒 | PASS |
| [三人群与私密回复授权](../../../scripts/three-person-postinstall.mjs) | `group-three` | `node scripts/three-person-postinstall.mjs "$artifact" --native --precheck --expected-sha="$digest"` | 32.13 秒 | PASS |
| [实际 CLI 安装](../../../scripts/desktop-compat-runtime.mjs) | `compat-cli` | `node scripts/desktop-compat-runtime.mjs --mock-only --cli` | 86.44 秒 | PASS |
| [签名桌面安装](../../../scripts/desktop-compat-runtime.mjs) | `compat-desktop` | `node scripts/desktop-compat-runtime.mjs --mock-only` | 199.75 秒 | PASS |

## DSH 0.2.1-rc.2（11 组）

| 范围 | 记录名 | 运行命令 | 耗时 | 结果 |
| --- | --- | --- | ---: | --- |
| [回执与待审批](../../../scripts/bot-work-review-ui.mjs) | `work-review-rc2` | `node scripts/bot-work-review-ui.mjs` | 46.75 秒 | PASS |
| [冷启动恢复工作记录](../../../scripts/bot-work-review-restart.mjs) | `work-restart-rc2` | `node scripts/bot-work-review-restart.mjs "$reviewOld"` | 10.24 秒 | PASS |
| [旧版默认团队首轮](../../../scripts/default-team-browser.mjs) | `first-chat-rc2` | `node scripts/default-team-browser.mjs --first-chat "$artifact"` | 21.70 秒 | PASS |
| [设置主动提醒](../../../scripts/proactive-bot-setup.mjs) | `setup-rc2` | `node scripts/proactive-bot-setup.mjs "$artifact"` | 36.39 秒 | PASS |
| [原生群事件](../../../scripts/group-native-api-runtime.mjs) | `group-native-rc2` | `node scripts/group-native-api-runtime.mjs --mock-only` | 6.60 秒 | PASS |
| [超级群与群协作](../../../scripts/supergroup-group-collaboration-runtime.mjs) | `sg-group-rc2` | `node scripts/supergroup-group-collaboration-runtime.mjs --mock-only "$artifact" --only rc2` | 39.12 秒 | PASS |
| [首轮传话](../../../scripts/bot-message-first-turn-runtime.mjs) | `bot-first-turn-rc2` | `node scripts/bot-message-first-turn-runtime.mjs --mock-only "$artifact" --only rc2` | 10.83 秒 | PASS |
| [超级群内传话](../../../scripts/supergroup-collaboration-runtime.mjs) | `supergroup-collab-rc2` | `node scripts/supergroup-collaboration-runtime.mjs --mock-only "$artifact" --only rc2` | 38.30 秒 | PASS |
| [角色变更与生效](../../../scripts/live-persona-runtime.mjs) | `native-persona-rc2` | `node scripts/live-persona-runtime.mjs --mock-only` | 8.92 秒 | PASS |
| [工作移交与恢复](../../../scripts/proactive-bot-cd.mjs) | `task-transfer-rc2` | `node scripts/proactive-bot-cd.mjs "$artifact" --ui` | 40.36 秒 | PASS |
| [主动提醒与后台工作](../../../scripts/proactive-bot-suite.mjs) | `followups-rc2` | `node scripts/proactive-bot-suite.mjs "$artifact" "$DSH_BOT_FIXTURE_PACKAGE/lib/proactive-coordinator/main.mjs"` | 413.93 秒 | PASS |

## 从旧宿主升级再回退（1 组）

| 范围 | 记录名 | 运行命令 | 耗时 | 结果 |
| --- | --- | --- | ---: | --- |
| [跨版本升级和回退](../../../scripts/bot-work-review-restart.mjs) | `work-restart-migrate` | `node scripts/bot-work-review-restart.mjs "$reviewOld" "$oldDev"` | 24.04 秒 | PASS |

## DSH 0.4.0-rc.1 的专项复测（14 组）

| 范围 | 记录名 | 运行命令 | 耗时 | 结果 |
| --- | --- | --- | ---: | --- |
| [五人并发、暂停与长任务](../../../scripts/group-concurrent-runtime.mjs) | `long` | `node scripts/group-concurrent-runtime.mjs --mock-only --long` | 319.44 秒 | PASS |
| [中断与恢复](../../../scripts/group-concurrent-runtime.mjs) | `crash` | `node scripts/group-concurrent-runtime.mjs --mock-only --crash-recovery` | 30.37 秒 | PASS |
| [多项任务并发与独立取消](../../../scripts/groups-concurrent-runtime.mjs) | `parallel` | `node scripts/groups-concurrent-runtime.mjs --mock-only` | 11.61 秒 | PASS |
| [群工作区与历史目录](../../../scripts/groups-workspace-runtime.mjs) | `group-workspace` | `node scripts/groups-workspace-runtime.mjs --mock-only` | 7.01 秒 | PASS |
| [成员模型与权限继承](../../../scripts/groups-model-runtime.mjs) | `mix-models` | `node scripts/groups-model-runtime.mjs --mock-only` | 24.51 秒 | PASS |
| [自然协作、工具与附件](../../../scripts/groups-natural-runtime.mjs) | `natural` | `node scripts/groups-natural-runtime.mjs --mock-only` | 7.10 秒 | PASS |
| [成员增删与私聊保留](../../../scripts/group-members-host.mjs) | `group-members` | `node scripts/group-members-host.mjs desktop040 "$artifact"` | 33.07 秒 | PASS |
| [同名群删除和恢复文件](../../../scripts/group-delete-host.mjs) | `group-delete` | `node scripts/group-delete-host.mjs "$artifact"` | 36.53 秒 | PASS |
| [群内工具授权](../../../scripts/group-tool-permissions-host.mjs) | `group-tool-grants` | `node scripts/group-tool-permissions-host.mjs "$artifact"` | 27.89 秒 | PASS |
| [私密信息与历史边界](../../../scripts/group-safety-host.mjs) | `group-safety` | `node scripts/group-safety-host.mjs "$artifact"` | 24.79 秒 | PASS |
| [群历史原生检索](../../../scripts/group-recall-native.mjs) | `recall-native` | `node scripts/group-recall-native.mjs --artifact "$artifact"` | 32.05 秒 | PASS |
| [历史引用与私聊草稿](../../../scripts/group-recall-web.mjs) | `recall-web` | `node scripts/group-recall-web.mjs "$artifact"` | 53.41 秒 | PASS |
| [多人执行界面](../../../scripts/group-execution-ui.mjs) | `live-group-ui` | `node scripts/group-execution-ui.mjs --mock-only` | 52.09 秒 | PASS |
| [欢迎流程、首次打开与空白主会话](../../../scripts/onboarding-ui.mjs) | `native-blank` | `node scripts/onboarding-ui.mjs --mock-only` | 122.41 秒 | PASS |

## DSH 0.2.1-rc.2 的专项复测（7 组）

| 范围 | 记录名 | 运行命令 | 耗时 | 结果 |
| --- | --- | --- | ---: | --- |
| [群历史原生检索](../../../scripts/group-recall-native.mjs) | `recall-native-rc2` | `node scripts/group-recall-native.mjs --artifact "$artifact"` | 23.08 秒 | PASS |
| [历史引用与私聊草稿](../../../scripts/group-recall-web.mjs) | `recall-web-rc2` | `node scripts/group-recall-web.mjs "$artifact"` | 52.65 秒 | PASS |
| [多人执行界面](../../../scripts/group-execution-ui.mjs) | `live-group-ui-rc2` | `node scripts/group-execution-ui.mjs --mock-only` | 70.42 秒 | PASS |
| [成员增删与私聊保留](../../../scripts/group-members-host.mjs) | `group-members-rc2` | `node scripts/group-members-host.mjs rc2 "$artifact"` | 21.34 秒 | PASS |
| [缺少日志位置时拒绝删除并保全历史](../../../scripts/group-delete-host.mjs) | `group-retention-rc2` | `node scripts/group-delete-host.mjs "$artifact" --expect-retained` | 7.33 秒 | PASS |
| [群内工具授权](../../../scripts/group-tool-permissions-host.mjs) | `group-tool-grants-rc2` | `node scripts/group-tool-permissions-host.mjs "$artifact"` | 25.87 秒 | PASS |
| [私密信息与历史边界](../../../scripts/group-safety-host.mjs) | `group-safety-rc2` | `node scripts/group-safety-host.mjs "$artifact" --rc2` | 12.40 秒 | PASS |

## 同一任务转入多人群聊（1 组）

| 场景 | 标识 | 命令 | 耗时 | 结果 |
| --- | --- | --- | ---: | --- |
| [同一工作从一对一协作转到三人群](../../../scripts/desktop-compat-runtime.mjs) | `promotion` | `node scripts/desktop-compat-runtime.mjs --mock-only supergroup-promotion` | 24.74 秒 | PASS |
