# 日常安装包的 58 组 DSH 运行检查

本页保留 `b815f0aed2e0` 的历史结果。新候选包见[当前场景与命令](scenarios-candidate.md)。

[发版验收](release-0.10.0.md) · [脱敏记录中的 hostAndUI](evidence/rc-0.10.0.json) · [电脑与飞书专项](reproduce.md)

46 组使用 0.4.0-rc.1，11 组使用 0.2.1-rc.2，另有 1 组在两者之间升级和回退。表中记录每个组合最终通过的那一次，耗时仅作复测参考。前几次运行失败的原因及修正见[验收记录](release-0.10.0.md#回归时修正的测试程序和复测记录)。同一个脚本可能包括多次重启或几十个断言，未重复计数。

## 运行前准备

先将 `CHROME` 设为 Chrome 可执行文件的绝对路径。在独立工作树根目录完成[构建、版本选择与离线缓存准备](../../testing.md)。使用隔离的 DSH 配置、C 编译器和已安装的 Chrome。模型由回环测试端点响应。各项顺序运行。第一张表最后两项分别检查桌面版的 CLI 和签名桌面进程，其余主要使用 Web 或原生 Host。以下命令使用同一份经过核验的候选包。部分程序直接加载同一次构建的 `packages/dsh-bot/lib`，先核对该目录和归档内容是否一致。

```sh
export DSH_HOME="$PWD/.dsh-dev"
artifact="$PWD/dist/release-candidates/v0.10.0-b815f0aed2e0/dsh-botgroup-0.10.0.tgz"
digest=b815f0aed2e0eda1fcb9b23b6cd5ee9f74e97c70ef9f4734c4c46a79d1b43d41
printf '%s  %s\n' "$digest" "$artifact" | shasum -a 256 -c -
mkdir -p "$DSH_HOME"
qa="$(mktemp -d "$DSH_HOME/release-check-XXXXXX")"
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

## 桌面版配套 Host 和签名桌面版（46 项）

DSH `0.4.0-rc.1`

| 范围 | 数据中的名称 | 运行命令 | 耗时 | 结果 |
| --- | --- | --- | ---: | --- |
| [切换执行引擎与记住来源](../../../scripts/engine-defaults-browser.mjs) | `preferences` | `node scripts/engine-defaults-browser.mjs --mock-only "$artifact"` | 54 秒 | PASS |
| [ACP 连接和两轮对话](../../../scripts/acp-browser.mjs) | `acp-ui` | `node scripts/acp-browser.mjs "$acp" "$artifact"` | 53 秒 | PASS |
| [首次启用外部引擎](../../../scripts/engine-settings-browser.mjs) | `engine-settings` | `node scripts/engine-settings-browser.mjs "$artifact"` | 34 秒 | PASS |
| [管理已有引擎](../../../scripts/engine-settings-browser.mjs) | `engine-settings-existing` | `node scripts/engine-settings-browser.mjs "$artifact" --existing` | 34 秒 | PASS |
| [原生工作记录](../../../scripts/bot-work-review-native.mjs) | `work-native` | `node scripts/bot-work-review-native.mjs` | 12 秒 | PASS |
| [回执与待审批](../../../scripts/bot-work-review-ui.mjs) | `work-review` | `node scripts/bot-work-review-ui.mjs` | 51 秒 | PASS |
| [冷启动恢复工作记录](../../../scripts/bot-work-review-restart.mjs) | `work-restart` | `node scripts/bot-work-review-restart.mjs "$reviewNew"` | 8 秒 | PASS |
| [原生 Bot 目录](../../../scripts/native-bots-browser.mjs) | `native-directory` | `node scripts/native-bots-browser.mjs --mock-only "$artifact"` | 34 秒 | PASS |
| [新建到续聊](../../../scripts/bot-journey-browser.mjs) | `bot-journey` | `node scripts/bot-journey-browser.mjs --mock-only "$artifact"` | 23 秒 | PASS |
| [协作设置](../../../scripts/bots-collaboration-settings-browser.mjs) | `collaboration` | `node scripts/bots-collaboration-settings-browser.mjs "$artifact" "$digest"` | 17 秒 | PASS |
| [自动分配预览](../../../scripts/group-preflight-browser.mjs) | `group-preflight` | `node scripts/group-preflight-browser.mjs --mock-only "$artifact"` | 31 秒 | PASS |
| [群历史分页与定位](../../../scripts/group-history-browser.mjs) | `group-history` | `node scripts/group-history-browser.mjs --mock-only "$artifact"` | 35 秒 | PASS |
| [折叠回复与草稿](../../../scripts/group-reply-fold-browser.mjs) | `group-reply` | `node scripts/group-reply-fold-browser.mjs --mock-only "$artifact"` | 24 秒 | PASS |
| [过期的群回复](../../../scripts/group-expiry-browser.mjs) | `group-expiry` | `node scripts/group-expiry-browser.mjs "$artifact" --expected-sha="$digest"` | 19 秒 | PASS |
| [群详情标签](../../../scripts/group-tabs-browser.mjs) | `group-tabs` | `node scripts/group-tabs-browser.mjs` | 21 秒 | PASS |
| [小镇入口](../../../scripts/bot-town-browser.mjs) | `town` | `node scripts/bot-town-browser.mjs "$artifact"` | 37 秒 | PASS |
| [默认团队首轮与归组](../../../scripts/default-team-browser.mjs) | `first-chat` | `node scripts/default-team-browser.mjs --first-chat "$artifact"` | 16 秒 | PASS |
| [默认队友列表](../../../scripts/default-team-browser.mjs) | `default-list` | `node scripts/default-team-browser.mjs --directory "$artifact"` | 9 秒 | PASS |
| [首轮传话](../../../scripts/bot-message-first-turn-runtime.mjs) | `bot-first-turn` | `node scripts/bot-message-first-turn-runtime.mjs --mock-only "$artifact" --only desktop040` | 11 秒 | PASS |
| [超级群内传话](../../../scripts/supergroup-collaboration-runtime.mjs) | `supergroup-collab` | `node scripts/supergroup-collaboration-runtime.mjs --mock-only "$artifact" --only desktop040` | 36 秒 | PASS |
| [在线与忙碌状态](../../../scripts/bot-message-presence-runtime.mjs) | `bot-presence` | `node scripts/bot-message-presence-runtime.mjs --mock-only "$artifact"` | 47 秒 | PASS |
| [群权限](../../../scripts/group-permission-runtime.mjs) | `group-permission` | `node scripts/group-permission-runtime.mjs --mock-only` | 21 秒 | PASS |
| [群失败恢复](../../../scripts/group-failure-runtime.mjs) | `group-failure` | `node scripts/group-failure-runtime.mjs --mock-only` | 13 秒 | PASS |
| [执行回执和拒绝](../../../scripts/external-dispatch-browser.mjs) | `dispatch-review` | `node scripts/external-dispatch-browser.mjs` | 23 秒 | PASS |
| [主动提醒与后台工作](../../../scripts/proactive-bot-suite.mjs) | `followups-desktop040` | `node scripts/proactive-bot-suite.mjs "$artifact" "$DSH_BOT_FIXTURE_PACKAGE/lib/proactive-coordinator/main.mjs"` | 432 秒 | PASS |
| [设置主动提醒](../../../scripts/proactive-bot-setup.mjs) | `setup` | `node scripts/proactive-bot-setup.mjs "$artifact"` | 29 秒 | PASS |
| [工作移交与恢复](../../../scripts/proactive-bot-cd.mjs) | `task-transfer-desktop040` | `node scripts/proactive-bot-cd.mjs "$artifact" --ui` | 55 秒 | PASS |
| [群命令入口](../../../scripts/group-composer-commands-runtime.mjs) | `composer` | `node scripts/group-composer-commands-runtime.mjs --mock-only` | 24 秒 | PASS |
| [原生群事件](../../../scripts/group-native-api-runtime.mjs) | `group-native` | `node scripts/group-native-api-runtime.mjs --mock-only` | 7 秒 | PASS |
| [访客展示](../../../scripts/group-guest-browser.mjs) | `group-guest` | `node scripts/group-guest-browser.mjs "$artifact"` | 45 秒 | PASS |
| [消息统计](../../../scripts/group-statistics-runtime.mjs) | `group-stats` | `node scripts/group-statistics-runtime.mjs --mock-only` | 106 秒 | PASS |
| [统计菜单](../../../scripts/group-statistics-menu-runtime.mjs) | `group-stats-menu` | `node scripts/group-statistics-menu-runtime.mjs --mock-only` | 43 秒 | PASS |
| [超级群直接执行](../../../scripts/supergroup-runtime.mjs) | `sg-direct` | `node scripts/supergroup-runtime.mjs --mock-only` | 13 秒 | PASS |
| [超级群与群协作](../../../scripts/supergroup-group-collaboration-runtime.mjs) | `sg-group` | `node scripts/supergroup-group-collaboration-runtime.mjs --mock-only "$artifact" --only desktop040` | 35 秒 | PASS |
| [超级群设置重开](../../../scripts/supergroup-settings-browser.mjs) | `sg-settings` | `node scripts/supergroup-settings-browser.mjs --mock-only` | 25 秒 | PASS |
| [超级群执行界面](../../../scripts/supergroup-browser.mjs) | `sg-browser` | `node scripts/supergroup-browser.mjs --mock-only` | 38 秒 | PASS |
| [角色变更与生效](../../../scripts/live-persona-runtime.mjs) | `native-persona` | `node scripts/live-persona-runtime.mjs --mock-only` | 11 秒 | PASS |
| [群聊并发限制](../../../scripts/group-concurrency-settings-browser.mjs) | `group-concurrency-settings` | `node scripts/group-concurrency-settings-browser.mjs --mock-only` | 25 秒 | PASS |
| [角色材料与笔记](../../../scripts/role-description-browser.mjs) | `role-file-details` | `node scripts/role-description-browser.mjs --mock-only` | 42 秒 | PASS |
| [旧版小镇升级](../../../scripts/bot-town-upgrade.mjs) | `town-upgrade` | `node scripts/bot-town-upgrade.mjs "$old091" "$artifact"` | 9 秒 | PASS |
| [重装欢迎流程](../../../scripts/onboarding-native-runtime.mjs) | `onboarding-reinstall` | `node scripts/onboarding-native-runtime.mjs --mock-only` | 17 秒 | PASS |
| [欢迎流程中断恢复](../../../scripts/onboarding-crash-runtime.mjs) | `onboarding-crash` | `node scripts/onboarding-crash-runtime.mjs --mock-only` | 34 秒 | PASS |
| [批量转发回复](../../../scripts/group-export-host.mjs) | `group-batch-export` | `node scripts/group-export-host.mjs "$artifact" --browser` | 23 秒 | PASS |
| [三人群与私密回复授权](../../../scripts/three-person-postinstall.mjs) | `group-three` | `node scripts/three-person-postinstall.mjs "$artifact" --native --precheck --expected-sha="$digest"` | 23 秒 | PASS |
| [实际 CLI 安装](../../../scripts/desktop-compat-runtime.mjs) | `compat-cli` | `node scripts/desktop-compat-runtime.mjs --mock-only --cli` | 80 秒 | PASS |
| [签名桌面安装](../../../scripts/desktop-compat-runtime.mjs) | `compat-desktop` | `node scripts/desktop-compat-runtime.mjs --mock-only` | 142 秒 | PASS |

## 锁定的旧版 Host（11 项）

DSH `0.2.1-rc.2`

| 范围 | 数据中的名称 | 运行命令 | 耗时 | 结果 |
| --- | --- | --- | ---: | --- |
| [回执与待审批](../../../scripts/bot-work-review-ui.mjs) | `work-review-rc2` | `node scripts/bot-work-review-ui.mjs` | 38 秒 | PASS |
| [冷启动恢复工作记录](../../../scripts/bot-work-review-restart.mjs) | `work-restart-rc2` | `node scripts/bot-work-review-restart.mjs "$reviewOld"` | 12 秒 | PASS |
| [旧版默认团队首轮](../../../scripts/default-team-browser.mjs) | `first-chat-rc2` | `node scripts/default-team-browser.mjs --first-chat "$artifact"` | 29 秒 | PASS |
| [设置主动提醒](../../../scripts/proactive-bot-setup.mjs) | `setup-rc2` | `node scripts/proactive-bot-setup.mjs "$artifact"` | 51 秒 | PASS |
| [原生群事件](../../../scripts/group-native-api-runtime.mjs) | `group-native-rc2` | `node scripts/group-native-api-runtime.mjs --mock-only` | 5 秒 | PASS |
| [超级群与群协作](../../../scripts/supergroup-group-collaboration-runtime.mjs) | `sg-group-rc2` | `node scripts/supergroup-group-collaboration-runtime.mjs --mock-only "$artifact" --only rc2` | 40 秒 | PASS |
| [首轮传话](../../../scripts/bot-message-first-turn-runtime.mjs) | `bot-first-turn-rc2` | `node scripts/bot-message-first-turn-runtime.mjs --mock-only "$artifact" --only rc2` | 11 秒 | PASS |
| [超级群内传话](../../../scripts/supergroup-collaboration-runtime.mjs) | `supergroup-collab-rc2` | `node scripts/supergroup-collaboration-runtime.mjs --mock-only "$artifact" --only rc2` | 47 秒 | PASS |
| [角色变更与生效](../../../scripts/live-persona-runtime.mjs) | `native-persona-rc2` | `node scripts/live-persona-runtime.mjs --mock-only` | 8 秒 | PASS |
| [工作移交与恢复](../../../scripts/proactive-bot-cd.mjs) | `task-transfer-rc2` | `node scripts/proactive-bot-cd.mjs "$artifact" --ui` | 28 秒 | PASS |
| [主动提醒与后台工作](../../../scripts/proactive-bot-suite.mjs) | `followups-rc2` | `node scripts/proactive-bot-suite.mjs "$artifact" "$DSH_BOT_FIXTURE_PACKAGE/lib/proactive-coordinator/main.mjs"` | 251 秒 | PASS |

## 跨版本升级与回退（1 项）

DSH `0.2.1-rc.2 → 0.4.0-rc.1 → 0.2.1-rc.2`

| 范围 | 数据中的名称 | 运行命令 | 耗时 | 结果 |
| --- | --- | --- | ---: | --- |
| [跨版本升级和回退](../../../scripts/bot-work-review-restart.mjs) | `work-restart-migrate` | `node scripts/bot-work-review-restart.mjs "$reviewOld" "$oldDev"` | 26 秒 | PASS |
