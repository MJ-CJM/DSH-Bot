# 复测与部署记录

[验收结论](README.md) · [操作指南](guide.md) · [源码变更清单](changes.md)

本轮在 `codex/bot-body-feishu` 独立工作树实现。基线 `b31381fe133e0d67fcb3c46ec67af1069f6d441b`。未切换正在开发的主工作树。未改 DSH 参考源码、应用签名或全局依赖。先在 `0.4.0-rc.1` 上只更新日常客户端的 Bot 插件，分阶段新建 7 个验收 Bot 和 3 个本地群。随后按授权将同一日常客户端升级到 `0.4.0-rc.2`，继续用「DSH 小测」原有飞书授权和电脑。下面的命令用于隔离复测。

## 0.10.0 候选版复测

[桌面升级与侧栏实测](desktop-rc2.md) · [升级前实测](in-place-2026-12-30.md) · [第一阶段实测](live-2026-12-30.md) · [前一包的验收](release-candidate.md) · [80 组场景与命令](scenarios-2026-12-30.md) · [入口与引擎设置](engine-switch.md) · [图文指南](guide.md) · [日常旧包](release-0.10.0.md)

本页保留早期只读模式、多个 0.9.1 开发包与日常客户端的现场记录。复测 0.10.0 时不要把不同包按版本号互换。以报告中的 SHA-256 核对目标包、历史原包和已解开的运行文件。主会话、工作区和 IM 配置升级应先保存完整旧配置与对应的数据副本，只在隔离目录中演练。

### 当前构建的复测

**原客户端内操作。** 在升级前备份应用和数据，等任务结束，复制草稿和暂停队列的待发内容。通过日常客户端的插件管理器安装已校验的本地压缩包。安装器提示重启或旧会话暂停时，先确认没有未完成的任务，正常退出，再重新打开同一客户端。核实原有主会话、插件和任务记录，确认未送达后再补发。不要在第二个客户端打开同一份资料。原生自动更新如果没有收到安全停止确认，先核查活动任务和官方安装包签名，勿强行中断工作。

1. 在已有 Bots 中新建一位测试 Bot。先以 Flash 回答一道题，切换到已登录的本机 Codex，限定只读，确认一轮历史共享。切回 DSH 再选 Codex，核对复用目录、账号和模型。再试一次不共享历史，确认主会话不变。
2. 新建三人群，加入上述 Bot、一位已绑定飞书的 Bot 和一位本地 Bot。提问“盘点 A12。15 箱各 9 瓶，加 12 瓶再减 31 瓶，剩多少？”三人都应答 116。通过“选择多人…”只点两人，要求“沿用 A12 的剩余量，又收 13 瓶”，应各答 129。在另一个群直接引用 A12，不能取到本群记录。
3. 在五人群用“所有 Bot”派发独立任务。再用两个 @ 做下一轮。核对各自的投递与作者，未被点名的成员没有执行。通道消息、发送记录和任务数应不变。
4. 只在本人授权的飞书私聊里问一个新问题，在 DSH 续问，再回飞书续问。再从两端分别派发带“不要安装新工具”的虚构任务，核对两端任务号、退出码和原有工具环境。
5. 单人联调群内先不点名，再 @ 机器人提问，最后要求执行一项群内未授权的任务。核对拒绝未产生作业或任务号。从主聊选群目标接话，完成后切回私聊。

6. 在小测主会话选择“仅 DSH”。先问电脑是否在线，确认没有新增任务。再让它用自己的电脑计算一组虚构变动，保存、读回一个不带换行的数字文件。在 **设置 → Bot 的电脑 → 任务与成果** 核对来源、脚本、退出码、文件长度和内容。确认没有飞书投递后恢复原目标。
7. 用新 Bot 建一个三人群，核实侧栏只增加一条群会话，并能在群里使用其原有引擎。先发给一个成员，再发给全员，最后在一条回答下点“回复”。分别比对被派发成员、实际答复人和答案。若出现分歧，保留原结果，分开核对问题措辞、可见历史和模型回答。

**专门复测群历史和工具卷。** 让一个 Bot 独答“晨光终核，V1。15 盒纸鹤，每盒 17 只，送出 42 只，还剩多少只？”，应答 213。另两位已经入群但尚未回答。全选三位，问“只以 V1 送出后剩余的只数为基数，再补进 16 只”，应各答 229。选择两位并回到 V1 扣 25，只应收到两条 188。选择其中一条做联合复核，核对先后顺序和原文。清晰标出组内唯一编号，避免题意含糊。

给已授权的本人私聊派发 Node.js 任务，指定复用已装 `is-number@7.0.0`，筛选 `[21,"x","35",null,47]` 并用 `Number` 累加，写文件再读回。预期 `7.0.0|3|103`。从 DSH 同一主会话选择原私聊，只要求总和加 13，再从飞书要求扣 19。预期 116 和 97。检查三次对话只增加一个电脑任务、没有安装记录，文件与 stdout 一致。没有该工具时先在有权限的私聊用另一组样本验证首次安装。

**本地检查。** 下面的命令在独立工作树根目录执行，不另开 DSH。请先按[历史归档要求](../../testing.md#historical-release-suite)备齐三份原始压缩包，使用本轮候选包的真实文件。macOS 验收选用 Node 24.18.0、26.13.1 和 pnpm 11.28.5。请用与安装包匹配的源码，并等此工作树内的其他构建结束后再运行。

最后的电脑与通道集成用例需要已启动的 Docker。该组使用合成消息与本地模型替身，真实飞书结果另见[桌面升级与侧栏实测](desktop-rc2.md)。仅本机安装了指定版本 agy 的 Apple 芯片 Mac 可以启用额外的离线发现测试，其他环境会跳过该组。

```bash
set -e
export DSH_HOME="$PWD/.dsh-dev"
export VITEST_MAX_WORKERS=1 DSH_BOT_TEST_LOCAL_AGY=1
export DSH_BOT_ARTIFACT="$PWD/dist/release-candidates/v0.10.0-c89519c3bdfa/dsh-botgroup-0.10.0.tgz"
export DSH_BOT_E2E_PACKAGE="$DSH_BOT_ARTIFACT"
export DSH_BOT_PROACTIVE_RUNTIME=desktop040 DSH_BOT_INSTALL_OFFLINE=1
mkdir -p "$DSH_HOME"
checkRoot="$(mktemp -d "$DSH_HOME/pkg-check-XXXXXX")"
(cd "$(dirname "$DSH_BOT_ARTIFACT")" && shasum -a 256 -c SHA256SUMS && shasum -a 256 -c dsh-bot.tgz.sha256)
tar -xzf "$DSH_BOT_ARTIFACT" -C "$checkRoot"
export DSH_BOT_FIXTURE_PACKAGE="$checkRoot/package"
scripts/pnpm install --frozen-lockfile
node packages/dsh-bot/tests/deepening/release-fixtures.mjs
scripts/pnpm check
diff -qr packages/dsh-bot/lib "$DSH_BOT_FIXTURE_PACKAGE/lib"
scripts/pnpm check:lint-budget
scripts/pnpm check:tooling
scripts/pnpm check:format
scripts/pnpm check:docs
scripts/pnpm test:release
node scripts/verify-package.mjs "$DSH_BOT_ARTIFACT"
scripts/pnpm --dir packages/dsh-bot exec vitest run --config ../../vitest.computer.config.ts
git diff --check
```

**本机 Codex 连接。** 已安装 Codex CLI 的 macOS 还可在同一 shell 内执行以下命令。它临时使用空的 Codex 目录、只读权限和本地模拟响应，校验未登录时的拒绝行为和两轮会话复用。实际登录后的回答和群派发另见[原窗口复测](in-place-2026-12-30.md)。

```bash
node packages/dsh-bot/tests/codex-cli-loopback.mjs --mock-only "$(command -v codex)" "$DSH_BOT_ARTIFACT"
```

**电脑服务的额外复测。** 以下命令接在上一段之后。先提供历史电脑插件的原始归档 `OLD_COMPUTER_TGZ`。此段包含正常运行、故障、升级和慢速重建四项，不会启动 DSH。服务本身需要创建独立的临时电脑、构建镜像并运行容器。

```bash
oldTgz="${OLD_COMPUTER_TGZ:?Select the historical computer package}"
printf '%s  %s\n' 1c200156302457ed7fab10ecea230e27dd64c7a2a8a3760110f1874022061113 "$oldTgz" | shasum -a 256 -c -
priorRoot="$(mktemp -d "$DSH_HOME/pkg-prev-XXXXXX")"
tar -xzf "$oldTgz" -C "$priorRoot"
ln -s "$PWD/packages/dsh-bot/node_modules" "$priorRoot/node_modules"
ln -s "$PWD/packages/dsh-bot/node_modules" "$checkRoot/node_modules"
testRoot="packages/dsh-bot/tests"
node "$testRoot/computer-runtime.mjs"
node "$testRoot/computer-faults.mjs"
node "$testRoot/computer-upgrade.mjs" "$priorRoot/package" "$DSH_BOT_FIXTURE_PACKAGE"
node "$testRoot/computer-upgrade.mjs" "$priorRoot/package" "$DSH_BOT_FIXTURE_PACKAGE" --slow-rebuild
```

### 从新建 Bot 复测到两位飞书成员同群

以下桌面复测步骤对应第一阶段 `fc3e1c4b9a81` 和更早的构建，部分会启动独立的 DSH。只验证已打开的客户端时，请使用上节步骤。

先在独立工作树根目录完成 `scripts/pnpm install --frozen-lockfile` 和 `scripts/pnpm build`。使用下文的[独立 IM 插件安装步骤](#复现独立-host-与签名桌面)准备 `.dsh-dev/im/fixture` 下的 5.16.1。需要 macOS、`sandbox-exec`、Chrome 和 DSH。切勿把已有工作区当作联测目录。若刚跑过会清空 `lib` 的构建命令，等它全部结束再启动界面。

以下命令在同一个 shell 中执行。只向本机回环平台注入虚构事件。桌面模式使用应用包中的签名程序、独立的用户目录和测试 profile。[第一阶段日常客户端](live-2026-12-30.md)使用已授权的飞书应用与本机模型，早期实测见 [T13](feishu-t13.md) 与 [T14、T15](feishu-tools.md)。

```bash
set -e
export DSH_HOME="$PWD/.dsh-dev"
export DSH_BOT_DSH_BIN="/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"
export DSH_TELEMETRY_DISABLED=1
export CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
export DSH_BOT_CHROMIUM="$CHROME_BIN"
export DSH_BOT_ARTIFACT="$PWD/dist/release-candidates/v0.10.0-fc3e1c4b9a81/dsh-botgroup-0.10.0.tgz"
test "$(scripts/dsh --version)" = 0.4.0-rc.1
mkdir -p "$DSH_HOME"
runRoot="$(mktemp -d "$DSH_HOME/journey-check-XXXXXX")"
(cd "$(dirname "$DSH_BOT_ARTIFACT")" && shasum -a 256 -c SHA256SUMS && shasum -a 256 -c dsh-bot.tgz.sha256)
tar -xzf "$DSH_BOT_ARTIFACT" -C "$runRoot"
export DSH_BOT_FIXTURE_PACKAGE="$runRoot/package"
testRoot="packages/dsh-bot/tests"
diff -qr packages/dsh-bot/lib "$DSH_BOT_FIXTURE_PACKAGE/lib"

function verify_dsh_member_journey() {
  local label="$1" mode="$2"
  shift 2
  local stage="$runRoot/$label" profileDir
  local -a flags=()
  mkdir "$stage"
  if [ "$mode" = two ]; then flags=(--linked-members); fi
  node "$testRoot/feishu-runtime.mjs" --journey "$@" > "$stage/first.log"
  profileDir="$(head -1 "$stage/first.log")"
  test -f "$profileDir/report.json"
  diff -qr "$DSH_BOT_FIXTURE_PACKAGE/lib" "$profileDir/profile/node_modules/dsh-botgroup/lib"
  DSH_BOT_JOURNEY_RESTORE="$profileDir" node "$testRoot/feishu-runtime.mjs" \
    --journey --capacity "${flags[@]}" "$@" > "$stage/second.log"
  test -f "$profileDir/restored.json"
  diff -qr "$DSH_BOT_FIXTURE_PACKAGE/lib" "$profileDir/second-profile/node_modules/dsh-botgroup/lib"
  tail -1 "$stage/second.log"
}

for mode in one two; do
  verify_dsh_member_journey "desktop-$mode" "$mode" --desktop
  verify_dsh_member_journey "zh-$mode" "$mode"
  verify_dsh_member_journey "en-$mode" "$mode" --english
  DSH_BOT_DSH_BIN="$DSH_HOME/rc2/node_modules/@deepseek-ai/dsh/lib/bin.js" \
    verify_dsh_member_journey "rc2-$mode" "$mode" --english
done
```

最后一条组合依赖下文的隔离版 `0.2.1-rc.2`。先确认 `scripts/dsh --version` 返回相应版本。一次复测需要使用全新目录，第二次启动必须使用第一阶段首行打印的目录。重启阶段会保留上次的原生会话和群聊数据，给 SDK 连接制造一次断线，然后验证重连、增删绑定、重新授权及 16 人群派发。每个组合的累计数只看 `restored.json`。单绑定成员预期为 28 份派发和 5 条通道记录。双绑定成员预期为 32 份和 9 条。两种模式均有 2 份主动取消。

每阶段需核对 `success` 为真、`hostExit.code` 为 0、`hostExit.signal` 为空，并记录 `shutdownMs`。脚本会拒绝把非正常退出的留档用于重启、升级或回退。主动断开桌面版的 `--exit` 只验证中断恢复，不能用作普通重启证明。

补充的 IM 兼容检查使用单独安装在 `$DSH_HOME/im-new/fixture` 中的 `@xmanrui/dsh-im@5.16.2`。保持默认 `$DSH_HOME/im/fixture` 为 `5.16.1`。在上面的同一个 shell 中执行以下两项，不会切换日常客户端的插件。

```bash
DSH_BOT_TEST_IM_VERSION=5.16.2 verify_dsh_member_journey im2-two two
DSH_BOT_TEST_IM_VERSION=5.16.2 node "$testRoot/feishu-runtime.mjs" --compare-reactions
```

### 单独验证本机 Codex CLI 与群聊恢复

```bash
node "$testRoot/codex-cli-loopback.mjs" --mock-only "$(command -v codex)" "$DSH_BOT_ARTIFACT"
export DSH_BOT_E2E_PACKAGE="$DSH_BOT_ARTIFACT"
export DSH_BOT_INSTALL_OFFLINE=1
export DSH_BOT_PROACTIVE_RUNTIME=desktop040
node scripts/desktop-compat-runtime.mjs --mock-only supergroup-promotion
node scripts/group-concurrent-runtime.mjs --mock-only --long
node scripts/group-concurrent-runtime.mjs --mock-only --crash-recovery
node scripts/groups-concurrent-runtime.mjs --mock-only
node scripts/groups-model-runtime.mjs --mock-only
node scripts/groups-natural-runtime.mjs --mock-only
node scripts/groups-workspace-runtime.mjs --mock-only
```

离线安装需先准备对应的包缓存。长任务用例持续超过五分钟，崩溃恢复用例会有意中断一次性测试 Host。Codex 探针隔离 HOME 和凭据，只允许回环测试端点。第一个进程验证未登录时插件拒绝绑定。第二个进程直接用包内的 JSON-RPC 通信代码验证 CLI，与真实账号执行分开计。

### 分别复测消息通道和电脑

在本仓库独立工作树中完成打包并核对哈希后，设置同一个 `DSH_HOME`。在 `.dsh-dev` 下解开候选包供隔离配置安装。每次使用新的临时目录。重复使用已有的解压目录会混入上一版的文件。

```sh
export DSH_HOME="$PWD/.dsh-dev"
artifact="$PWD/dist/release-candidates/v0.10.0-fc3e1c4b9a81/dsh-botgroup-0.10.0.tgz"
(cd "$(dirname "$artifact")" && shasum -a 256 -c SHA256SUMS && shasum -a 256 -c dsh-bot.tgz.sha256)
mkdir -p "$DSH_HOME"
checkRoot="$(mktemp -d "$DSH_HOME/rc-check-XXXXXX")"
tar -xzf "$artifact" -C "$checkRoot"
export DSH_BOT_FIXTURE_PACKAGE="$checkRoot/package"

# 旧版使用与候选包分开的解压目录。只给测试程序提供仓库锁定的依赖。
oldTgz="${OLD_COMPUTER_TGZ:?Select the historical computer package}"
printf '%s  %s\n' 1c200156302457ed7fab10ecea230e27dd64c7a2a8a3760110f1874022061113 "$oldTgz" | shasum -a 256 -c -
priorRoot="$(mktemp -d "$DSH_HOME/rc-previous-XXXXXX")"
tar -xzf "$oldTgz" -C "$priorRoot"
priorComputer="$priorRoot/package"
ln -s "$PWD/packages/dsh-bot/node_modules" "$priorRoot/node_modules"
ln -s "$PWD/packages/dsh-bot/node_modules" "$checkRoot/node_modules"
testRoot="packages/dsh-bot/tests"
diff -qr packages/dsh-bot/lib "$DSH_BOT_FIXTURE_PACKAGE/lib"
node "$testRoot/computer-runtime.mjs"
node "$testRoot/computer-faults.mjs"
node "$testRoot/computer-upgrade.mjs" "$priorComputer" "$DSH_BOT_FIXTURE_PACKAGE"
node "$testRoot/computer-upgrade.mjs" "$priorComputer" "$DSH_BOT_FIXTURE_PACKAGE" --slow-rebuild
node "$testRoot/feishu-runtime.mjs" --multi
node "$testRoot/feishu-runtime.mjs" --multi --english
node "$testRoot/feishu-runtime.mjs" --compare-reactions
node "$testRoot/feishu-runtime.mjs" --local-turn
node "$testRoot/feishu-runtime.mjs" --desktop --computer
node "$testRoot/feishu-runtime.mjs" --desktop --computer --relay --multi
node "$testRoot/feishu-runtime.mjs" --desktop --computer --relay --local-turn
node "$testRoot/feishu-runtime.mjs" --desktop --exit
```

- 运行前按本页对应历史用例准备签名桌面程序、浏览器、测试 IM 包、DSH 运行时和旧版目录。`OLD_COMPUTER_TGZ` 指向 `1c200156302457ed` 对应的旧插件归档。直接加载旧、新两个版本的服务时，Node 需要解析各包依赖。测试目录中的链接与解开的 `package/` 同级。测试使用虚构账号和独立的 Docker 数据卷。
- 每个飞书场景用独立的 `home/` 保存记忆和工作区。仅更换 profile 不能隔离记忆写入权。保留每轮命令的退出码，出错即停。签名桌面回退时，用不带 `--multi` 或 `--local-turn` 的 `--desktop --computer --relay` 生成测试目录。使用 `node "$testRoot/feishu-rollback.mjs" "$desktopDir" "$published091"` 重开，其中 `desktopDir` 为该命令打印的首行，`published091` 是在隔离目录中核对并解开的原版 0.9.1 的 `package/`。
- 对同一份 CSV，独立端点收到两次生成请求，第二次携带第一次的失败结果。桌面转接额外模拟一次输出截断，计 3 次，丢弃的草稿不能执行。两种模式都要核对首个脚本输出 3、退出码 1，第二个输出 2、退出码 0。任务 T3 若含通道分类分别计 3 和 4 次。中止 T4 后两种模式均结算 2 次。
- 慢启动实验额外延迟替换服务启动 31 秒。验证规则、登录状态、真实软件源和引擎测试程序的边界见[候选包验收](release-candidate.md)。建议逐组复测并保持每次只启动一个隔离桌面客户端。全库检查、重启与 Docker 压测分开执行更便于分析超时。
- 指定旧版本单独建立只读会话后，分别使用新包重启相同的原始记录两次。运行 `feishu-runtime.mjs` 时先把 `DSH_BOT_FIXTURE_PACKAGE` 临时指向 T9 并带 `--legacy`，记下首行路径。恢复新包变量并为后两次运行分别传入 `DSH_BOT_REOPEN_FIXTURE`，值取上述路径。核对原主会话只有四轮交流，没有重新向平台发送消息。


## 0.9.1 开发包的分阶段记录

日常客户端升级和旧电脑兼容性见[对话交办验收](computer.md)。之后在同一客户端完成了[日常电脑换用新镜像、按原权限重存及飞书 T13 实测](feishu-t13.md)。随后通过[飞书任务 T14 和 T15](feishu-tools.md)对照指定版本与省略版本的 pytest 请求，校验自动恢复和复用。历史记录按阶段列出，不能把不同包的检查数相加。

### 复现当时的构建

在工作树根目录执行。实测 macOS ARM64、Node 26.13.1、pnpm 11.25.0，容器使用 Node 24 和 Debian Bookworm。测试安装与正式安装的作用域分开。

```sh
export DSH_HOME="$PWD/.dsh-dev"
scripts/pnpm install --frozen-lockfile
scripts/pnpm check
scripts/pnpm check:lint-budget
scripts/pnpm check:docs
scripts/pnpm check:format
git diff --check

mkdir -p "$DSH_HOME/package"
(cd packages/dsh-bot && ../../scripts/pnpm pack --pack-destination "$DSH_HOME/package")
node scripts/verify-package.mjs "$DSH_HOME/package/dsh-botgroup-0.9.1.tgz"
```

`scripts/pnpm check` 包括打包构建、Vitest、TypeScript 和 lint。新增电脑进程另由 `computer/tsconfig.json` 严格检查。`build/computer.mjs` 从 TypeScript 生成 4 个程序、运行时元数据、配方和 SHA-256 文件表。打包内容不含预制镜像、飞书密钥或测试工具。

| 检查 | 结果 | 说明 |
| --- | --- | --- |
| 冻结依赖安装 | PASS | 使用项目包装脚本。新增的 DSH 开发包沿用精确锁定版本。 |
| 会话相关测试 | PASS | 8 个文件 69 项通过，含原生会话的权限、回填、分组、接单和结果显示、就绪重试与取消订阅。 |
| 版本复用回归 | PASS | 新增 4 项用例。先在旧逻辑下复现 4 项失败。修复后覆盖 Python 名称归一、npm 作用域、版本不符、间接依赖、歧义和截断数据，4 项通过。 |
| 桌面输出与额度 | PASS | 10 项验证空结果、截断、异常中断、被拒内容和重试配额。与会话、复用用例合跑，共 11 个文件 83 项通过。 |
| 首阶段 T9 对应源码 | PASS | [首阶段检查记录](evidence/checks.json)显示 399 个文件、4,680 项通过、1 项条件跳过、0 项失败。Vitest 耗时 393.99 秒。构建、主包与电脑类型检查、lint 通过。1,429 个文件有 41 条信息提示，警告为 0。 |
| 中间版本全库检查 | PASS | 冷启动自动恢复版 396 个测试文件、4,666 项通过。工具复用版 397 个测试文件、4,670 项通过。两版均有 1 项条件跳过。 |
| 中途复跑 | PASS | 持续 Agent、群工作区、外部派工等既有测试在若干轮次超时。定向复跑持续 Agent 10 项、派工与工作区 5 项通过，首阶段的第一次全量测试中，`workspace-binding-regression.spec.ts` 的 6 个 Bot 工作区检查超过 5 秒，另有 4,679 项通过。该文件单跑 5 项全部通过，随后全库复跑通过。没有放宽既有时限或删除测试。 |
| 本机 Antigravity | FAIL | 测试按原有条件跳过。未启用该外部引擎的真实账号联调。 |
| 首阶段发布包检查 | PASS | `scripts/verify-package.mjs` 检查包内容、元数据、Client 和 482 个 Host 模块摘要。另用仓库安装审计核对全包 1,492 个文件和实际安装引用。 |
| 桌面依赖准备 | PASS | 只在隔离目录准备插件依赖。pnpm 报同级依赖及弃用提示。官方加载器切换前后均跳过相同的两个旧版子代理包 `dsh-subagent-codex` 和 `dsh-subagent-claude-code`。没有升级这两个已有组件。 |

需要单跑会话、版本复用、输出检查和工作区测试时，可在同一终端执行以下命令。

```sh
scripts/pnpm --dir packages/dsh-bot exec vitest run --config ../../vitest.config.ts \
  tests/feishu.spec.ts tests/feishu-transcript.spec.ts tests/client/feishu-transcript.spec.ts \
  tests/client/bot-services.spec.tsx tests/client/native-directory.spec.tsx tests/bundle.spec.ts \
  tests/integration-im.spec.ts tests/client/collaboration.spec.tsx
scripts/pnpm --dir packages/dsh-bot exec vitest run --config ../../vitest.config.ts \
  tests/computer-packages.spec.ts tests/computer-output.spec.ts tests/scoped-output.spec.ts
scripts/pnpm --filter './packages/dsh-bot' exec vitest run --config ../../vitest.config.ts tests/workspace-binding-regression.spec.ts
```

## 复现 Docker

启动本机 Docker。使用本机默认 Unix socket，不设置远端 `DOCKER_HOST` 或自定义 `DOCKER_CONTEXT`。测试只使用新建的临时 Bot。所有示例命令沿用上面的隔离 `DSH_HOME`。

```sh
node packages/dsh-bot/tests/computer-runtime.mjs
node packages/dsh-bot/tests/computer-faults.mjs
```

- [双 Bot 场景](../../../packages/dsh-bot/tests/computer-runtime.mjs)使用运行中的 Docker、实际软件源和可控模型响应。创建两个 Bot，启动独立提交进程后让它退出，核对失败反馈、复验、重建、复用和停止。真实请求 PyPI 和 npm，不需要真实模型 API Key。新增 `unpinnedToExact` 验证关掉安装后精确匹配已装版本。测试出现过下载或界面等待超时，按原流程重新运行并记录结果。
- [故障场景](../../../packages/dsh-bot/tests/computer-faults.mjs)只在测试进程替换下载响应和模型响应。校验器、安装器和执行器均为真实容器，CLI 内容是本地生成的无害测试脚本。只在隔离副本中改变程序摘要以模拟升级，测试兼容复用、锁不一致和重建。使用生产校验逻辑，不把本机文件路径作为安装源。
- 每次运行输出独立目录，保留 `report.json` 供核验。退出时按实例标记和所有权校验清理测试卷。不要做全局 Docker 清理。不同隔离目录各有自己的镜像登记表。各次独立构建可能得到不同镜像 ID，判断复用应比较同一次验收的两只 Bot 与各容器。

### 逐步升级电脑服务

[主会话交办与旧服务兼容](../../../packages/dsh-bot/tests/computer-upgrade.mjs)在隔离目录使用合成 Bot、原生 ToolRuntime、回环模型和真实 Docker，依次测试旧电脑工作中升级插件、换新服务、旧插件回读。不会连接日常的电脑。准备经过核验的旧包和本轮打包产物。示例从本轮独立工作树读取旧包，每次自动创建新的临时目录。

```sh
export DSH_HOME="$PWD/.dsh-dev"
prev_tgz="$PWD/../../output/desktop-packages/bot-computer-feishu/1c200156302457ed/dsh-botgroup-0.9.1.tgz"
next_tgz="$DSH_HOME/package/dsh-botgroup-0.9.1.tgz"
(
  set -eu
  prev_dir="$(mktemp -d "$DSH_HOME/previous-XXXXXX")"
  next_dir="$(mktemp -d "$DSH_HOME/current-XXXXXX")"
  printf '%s  %s\n' '1c200156302457ed7fab10ecea230e27dd64c7a2a8a3760110f1874022061113' "$prev_tgz" | shasum -a 256 --check
  node scripts/verify-package.mjs "$next_tgz"
  tar -xzf "$prev_tgz" -C "$prev_dir"
  tar -xzf "$next_tgz" -C "$next_dir"
  ln -s "$PWD/packages/dsh-bot/node_modules" "$prev_dir/package/node_modules"
  ln -s "$PWD/packages/dsh-bot/node_modules" "$next_dir/package/node_modules"
  node packages/dsh-bot/tests/computer-upgrade.mjs "$prev_dir/package" "$next_dir/package"
)
```

链接使用项目锁定的开发依赖。这项测试覆盖两个包的服务与工具调用，不代替桌面安装验证。旧、新服务上各对同一消息发起两次调用，预期各保留一份输出为 42 的任务和一个相同摘要的 `result.txt`。检查两次提交都未携带旧聊天或其他任务的文件。若没有本机留存的旧包，只能单独做当前版的 Docker 实测。

[离线工具脚本](../../../packages/dsh-bot/tests/fixtures/computer-baseline.sh)由 `computer-runtime.mjs` 放在关闭自动安装的普通执行任务里运行两次。用 `command -v` 对照 47 项声明，另实跑常用命令、带类型的 Node 测试、Python 虚拟环境、C 和 C++ 的本地编译与执行，检查上一轮临时文件已消失。

## 复现独立 Host 与签名桌面

在隔离目录单独安装测试所需的 IM 插件。下面的摘要固定本次核验的 npm 包。没有要求终端用户在项目中安装该插件。

```sh
mkdir -p "$DSH_HOME/im/fixture"
curl --fail --location --output "$DSH_HOME/im/plugin.tgz" \
  https://registry.npmjs.org/@xmanrui/dsh-im/-/dsh-im-5.16.1.tgz
node -e 'const b = require("node:fs").readFileSync(process.argv[1])
require("node:assert").equal(require("node:crypto").createHash("sha512").update(b).digest("base64"),
"i4EufAmdtcb0Rj6nsnWvflGLDC2Em6PqYQ0Nq9rfr3uk276OAWIo69ii72ODnx+ISzCVmW7WmPCmZ1Jztkl5hg==")' "$DSH_HOME/im/plugin.tgz"
printf '%s\n' '{"name":"dsh-bot-test-optional","private":true,"dependencies":{"@xmanrui/dsh-im":"file:../plugin.tgz"}}' \
  > "$DSH_HOME/im/fixture/package.json"
scripts/pnpm --dir "$DSH_HOME/im/fixture" install --ignore-workspace --ignore-scripts \
  --store-dir "$DSH_HOME/pnpm-store" --cache-dir "$DSH_HOME/pnpm-cache"

scripts/dsh --version
node packages/dsh-bot/tests/feishu-runtime.mjs --multi
node packages/dsh-bot/tests/feishu-runtime.mjs --desktop --exit
node packages/dsh-bot/tests/feishu-runtime.mjs --desktop --computer --relay --multi
```

使用本机 DSH 和 Chrome，串行运行。桌面脚本需要隔离目录下的 `profiles/desktop` 尚不存在。每次新建独立用户目录、存储和模拟凭据，结束后保留目录供核对。关闭的只有脚本自身启动的临时客户端。模拟器只收发本机回环流量，保留实际 IM 插件、飞书 SDK、事件解码和原路回信逻辑。桌面关闭后管理服务仍可按配置下载测试工具。

- 直接运行默认从当前构建复制文件。本轮给 `DSH_BOT_FIXTURE_PACKAGE` 指定 `.dsh-dev` 中已安装的 `dsh-botgroup` 目录，复测安装文件的真实内容和权限。报告 `testedInstalledBundle` 为 `true`。
- 不传参数测试本机 Web Host。另在 `.dsh-dev/rc2` 安装 `@deepseek-ai/dsh@0.2.1-rc.2`，同目录限定 Cordis 4.0.5 和 Schemastery 3.18.5，设置 `DSH_BOT_DSH_BIN="$DSH_HOME/rc2/node_modules/@deepseek-ai/dsh/lib/bin.js"` 后仍经 `scripts/dsh` 启动。两个版本各验证英文亮色 1260 和中文暗色 980。先前并发启动两个 Host 时触发存储写入者保护，改为串行后通过，未删除锁。
- `--desktop --exit` 不加载 IM。使用独立模型接口。提交后先确认任务已保存、没有执行容器、模型调用次数为零。再退出临时桌面并核对 Host PID 消失。将首个模型请求时间和进程退出时间比较。
- `--desktop --computer --relay` 走 Bot 的 DSH 模型转接。用受控模型先返回标为截断的可解析内容，再给完整程序、实际失败反馈和修正。首阶段检查 17 项通过。测试迭代期间曾有一轮签名客户端在任务后回到新会话，未读到目标内容。用当时同一个包重跑成功，没有延长断言时限。读取实际工具版本、两份报告、退出码和取消后的容器状态，解压原生会话归档检查脱敏。
- [回退测试](../../../packages/dsh-bot/tests/feishu-rollback.mjs)在完成上一项后执行。传入该项输出的临时目录与已校验的旧版解包目录。两者都必须位于 `.dsh-dev`。脚本只接受已停止电脑任务且已解绑的合成数据。

```sh
node packages/dsh-bot/tests/feishu-rollback.mjs "$TEST_CLIENT_DIR" "$PREVIOUS_PACKAGE_DIR"
```

## 统一主会话、双向发送和多应用

本轮只使用独立工作树内的隔离数据。以本机已有的同版本 IM 安装目录复现实验，实测包用 `scripts/pnpm` 离线冻结依赖安装并通过构建产物审计。真实飞书只用本人测试应用。第二个同名应用由回环服务提供，走两个真实 SDK 连接。[通道测试](../../../packages/dsh-bot/tests/feishu-sync.spec.ts)另注册了第二种测试平台，故意让它和飞书共享应用标识、指纹、消息标识。

```sh
scripts/pnpm --dir packages/dsh-bot exec vitest run --config ../../vitest.config.ts \
  tests/channel-main-presence.spec.ts tests/feishu.spec.ts tests/feishu-sync.spec.ts \
  tests/feishu-transcript.spec.ts tests/client/bot-services.spec.tsx \
  tests/client/feishu-transcript.spec.ts tests/client/feishu-draft.spec.ts tests/bundle.spec.ts
scripts/pnpm --dir packages/dsh-bot exec vitest run --config ../../vitest.config.ts tests/computer-socket.spec.ts

DSH_BOT_DSH_BIN="$DSH_HOME/rc2/node_modules/@deepseek-ai/dsh/lib/bin.js" \
  node packages/dsh-bot/tests/feishu-runtime.mjs --multi
DSH_BOT_FIXTURE_PACKAGE="$OLD_READONLY_PACKAGE" node packages/dsh-bot/tests/feishu-runtime.mjs --legacy
DSH_BOT_REOPEN_FIXTURE="$LEGACY_FIXTURE_DIR" DSH_BOT_FIXTURE_PACKAGE="$NEW_PACKAGE" \
  node packages/dsh-bot/tests/feishu-runtime.mjs
```

- `OLD_READONLY_PACKAGE` 指向阶段一 T9 包的已安装目录，`NEW_PACKAGE` 指向待测包的已安装目录。`LEGACY_FIXTURE_DIR` 取上一条命令输出的首行。这三个目录都须位于隔离目录。保持相同数据再运行最后一条，检查重开幂等性。把 `--multi` 和 `--legacy` 分开执行。
- 两版 Host 和签名桌面检查主会话键、标题、从工作区重开、消息去重、切换目标及草稿、同名应用备注与独立短码、撤权和解绑。升级场景对比原四条往返、两个归档索引、一个主会话。迁移前后的模型调用序列一致，重开没有外发。首次额外并行启动第二个 Host 被记忆所有权锁拦截，按正常流程串行复测通过。
- 签名客户端还会检查独立进程的工作目录。搬移原配置目录的独立演练使用宿主自带的 Electron，先建立合成 Unix 套接字，再把启动目录改名并重建同路径目录。旧客户端解析相对路径返回 `ENOENT`，修复版连接成功。深目录下的过长地址改用稳定目录下的短路径，仍受字节上限约束。缺失的桌面模型连接不会执行任意脚本。

## 「发送到」菜单复测

本轮命令与截图见[菜单验收](destination.md)。在本机 Web 测试中增加 `--multi --english`，会用英文亮色完整走一遍发送和切换。两种语言下的 `--multi` 都会把窗口缩到 480 × 640，核验菜单边界，再恢复原尺寸。签名客户端按系统语言和主题运行。

单独使用 `--local-turn` 检查「仅 DSH」。用原生输入框输入一条合成备忘，切换私聊再切回，发送备忘后主动模拟一条新私聊。核对原生会话归档、模型请求与模拟平台发件清单，确认备忘和本地回复未转发，新私聊正常接收。这个场景与 `--multi`、迁移、重开和电脑测试分开执行。

锁定版使用独立目录，首次生成临时锁文件时应启用同级依赖自动安装。首次关闭该选项时，CLI 因找不到 `@deepseek-ai/cordis-plugin-group` 不能启动。启用后锁定 Cordis 与 Schemastery，以及 `cordis-plugin-group` 1.0.5、`cordis-plugin-include` 1.0.10、`cordis-plugin-loader` 1.0.6，再按冻结的临时锁文件安装，`scripts/dsh --version` 返回 `0.2.1-rc.2`。工作树的锁文件未因该验证修改。

## 工作区直接会话及工具状态复测

[最新实测](tools-and-workspaces.md) · [工作区与安装记录](evidence/workspace-direct.json) · [飞书回环测试](evidence/feishu-reactions.json)

在独立工作树中使用隔离的 DSH 根目录。下面的 Web 场景依赖 macOS、Chrome 和[独立 Host 一节](#复现独立-host-与签名桌面)准备的 IM 5.16.1，统一用本机回环平台和合成模型。解开已校验的包时用新的空目录。以下命令不更改日常客户端。

```sh
export DSH_HOME="$PWD/.dsh-dev"
VITEST_MAX_WORKERS=1 scripts/pnpm check
scripts/pnpm check:lint-budget
scripts/pnpm --filter './packages/dsh-bot' exec vitest run --config ../../vitest.config.ts \
  --maxWorkers=1 tests/bot-workspace-placement.spec.ts tests/workspace-binding-regression.spec.ts \
  tests/workspace-binding-security.spec.ts tests/client/bot-workspace-blank.spec.tsx
mkdir -p "$DSH_HOME/flat-pack"
(cd packages/dsh-bot && ../../scripts/pnpm pack --pack-destination "$DSH_HOME/flat-pack")
node scripts/verify-package.mjs "$DSH_HOME/flat-pack/dsh-botgroup-0.9.1.tgz"
tar -xzf "$DSH_HOME/flat-pack/dsh-botgroup-0.9.1.tgz" -C "$DSH_HOME/flat-pack"
export DSH_BOT_FIXTURE_PACKAGE="$DSH_HOME/flat-pack/package"
node packages/dsh-bot/tests/feishu-runtime.mjs --multi
node packages/dsh-bot/tests/feishu-runtime.mjs --multi --english
node packages/dsh-bot/tests/feishu-runtime.mjs --compare-reactions
node packages/dsh-bot/tests/feishu-runtime.mjs --local-turn
scripts/pnpm check:docs
scripts/pnpm check:format
git diff --check
```

| 验收项 | 结果 | 实测范围 |
| --- | --- | --- |
| `scripts/pnpm check` | PASS | 405 个文件，4,775 项通过、1 项按条件跳过，构建和类型检查通过。lint 零警告，41 条提示。 |
| 本机补测 | PASS | 默认跳过的 Antigravity 离线校验另设 `DSH_BOT_TEST_LOCAL_AGY=1`、`TMPDIR="$DSH_HOME/tmp/"` 单跑 `tests/antigravity-engine.spec.ts`，12 项通过。使用与项目校验表一致的 1.6.1 和离线测试配置。 |
| 打包与部署 | PASS | `verify-package` 对照 492 个 Host 模块、包元数据与客户端产物。客户端冷切换后验证 1,522 个插件文件，另核对安装目录、签名和原包。 |
| 分组和中断 | PASS | 新增 31 项回归，含缺少写入租约、目录歧义、用户同时改动、写失败、注销失败、转移中断后恢复。实际宿主分别运行新建、旧包升级、重启三种场景。 |
| 历史与群组 | PASS | `node scripts/bot-work-review-ui.mjs` 使用临时公开 SDK 和离线模拟执行器，覆盖切换、草稿、任务历史和审批队列。随后将该次输出的目录传给 `node scripts/bot-work-review-restart.mjs`，冷启动及热重载仍有 7 条回执和 2 条待审批，未调用模型。两次测试都只操作隔离数据。 |

首次飞书回到侧栏的脚本仍按 Bot 名找文件夹，折叠时超时。把含任务历史的测试数据复制到独立目录重启时，还出现了两个物理路径不同、标题相同的 Bots 工作区。最终用夹具中的主会话 ID 反查唯一的原生工作区 ID，再展开对应行。没有为通过测试延长超时或放宽消息、标题、回执断言。两个同名工作区仅出现在复制测试数据的场景，日常原目录实测只有一个 Bots 工作区。

在工具状态阶段的早一次全量测试中，两个群组测试文件共 3 项失败。未调整这两处实现或测试时限。定向单进程复跑 5 项通过，随后工具提示版本全量 4,744 项通过，加入工作区测试的最终版全量 4,775 项通过。

## 日常安装与回退

### 在 0.4.0-rc.2 上核对 Bot

使用与候选包对应的源码和构建。更新桌面版前先检查是否有活跃任务，保存原应用、插件、工作区、原生会话、Bot 和电脑数据的备份。仅使用可核实签名、团队、平台、版本及摘要的桌面包。若应用无法正常退出，先保留原安装和数据。不要在宿主仍写入时替换文件。

从插件页查看运行状态，并核对日常配置、锁文件和安装文件。升级后在侧栏打开一个旧群，确认群历史和成员，检查 Bots 下的唯一归属、旧项目和原执行目录。新建 Bot 与群时再核对一次工作区计数。若需要回退，先保留升级后产生的会话和文件，再使用配套的原应用、原包与原数据副本。详细结果见[桌面升级与侧栏实测](desktop-rc2.md)。

更新插件后，在首次发消息前核对群会话。确认每个群在 Bots 中只有一个入口。比较更新前的历史前缀、会话标题与原生回合数。原先已归类并且就绪的群不应重复写标题或启动初始化回合。遇到守卫缺失、自动标题、尚未完成创建的旧群，需要保留原生初始化检查。

在主会话内先发送一个虚构算式，再核对引擎，选择需要带入的上一轮。若插件刚重新加载，留意主会话与 Bot 是否已连接。记录原生会话标识的摘要、Bot 创建时间和引擎派发数。核对失效时，三项都应保持不变。重新连接后需要再次选择共享内容，确认前不能发送给模型。

### 0.4.0-rc.1 上的 0.10.0 历史安装

当时安装的插件为 `dsh-botgroup@0.10.0`，SHA-256 为 `15b7c1d89838b6db9384b2f036aaa7f0f81bb812dabadd4a2c6b78cb33d0ffb4`。核对安装时，同时确认桌面配置、锁文件和实际安装目录。最近两次换包时 DSH 均保持运行。安装前分别备份桌面插件目录、存储与会话并逐文件核对。备份留在本机，不打入验收附件。

本次在原窗口内从 `8accf2e7374c` 更换为 `15b7c1d89838`。第一阶段的末次构建 `fc3e1c4b9a81` 从 `8aa368922885` 升级，首轮从 `b815f0aed2e0` 升级。各次升级结果见[原窗口换包](in-place-2026-12-30.md)和[第一阶段实机记录](live-2026-12-30.md)。回退前先正常退出 DSH，确认没有运行中的群任务和电脑任务，并单独保存最新数据与 Docker 资料卷。按[仓库回退说明](../../testing.md)在隔离目录中试开对应版本与同一时间的备份，核对工作区、会话和权限，再决定是否切换日常配置。不要拿旧插件直接覆盖当前目录，也不要用旧快照覆盖这段时间的新消息。

### 0.9.1 开发包的历史记录

前次的多通道安装、后续「发送到」菜单的[隔离测试](destination.md)、[日常桌面验收](computer.md)和[工作区归组及工具提示](tools-and-workspaces.md)各自记录所用包。不同包的 npm 版本号相同，以下用 SHA-256 区分。

前次仅更新客户端引用的插件配置目录。保留官方安装程序、其他现有插件和桌面工作区。切换前检查原配置摘要和进程状态，用仓库已有的目录交换和配置锁进行冷切换，原配置保存在 `output/desktop-backups`，当前安装包单独归档在 `output/desktop-packages/bot-computer-feishu`。原始主工作树下的并行数据不纳入本轮清理。

| 归档 | SHA-256 |
| --- | --- |
| 升级前的 0.9.1 | `972dde00166e0e94682c05db1de5951840a27e8d394ba29ea3c70af144c1dbae` |
| 首次日常联调包 | `d0136c7c95f7a6de52f8a2b8411d52f4c126e5d46ef5eae37ef9ad1dfb170357` |
| 修复模型转接与读取权限提示 | `f38e7c23b2aef20fed32a7604d37b1e782f77c0409eefe07ffe9fd546c1b17a4` |
| 首个原生会话回填包 | `b571d3d00970556f5365e1448250f5ffcdc7d344eb09cfcbed9b10240f06ce62` |
| 回执阶段与镜像标签修复 | `b4faa31c18489bbfd65eed18cdf41b469940af5a625c37efced38f9a8dbf9fe1` |
| 冷启动自动读取与 T5 联调 | `b2db64ed12fcf07ec46e979497435634df27b0541616860eb1f34a2e08d90ee3` |
| 工具复用修复包 | `acaf137509cd840e5e159433c60a07c755738ae14c9420da0a96c1aa877b3041` |
| 输出检查与 T9 复测 | `e0cdba101832bd5908fdb81a2bd3788bec5d14a60008db95a5ca0c55080c823c` |
| 单一主会话与多通道 | `f7133119f3e0507a8164fd053082aa675715894ae76b70e0fbe88a9ec194d897` |
| 侧栏可见性修复 | `ec7e09f0198466be1920705403f7366c3b17307cf7df51fe2bf852df9efc2e83` |
| 电脑服务工作目录与模型连接修复 | `1c200156302457ed7fab10ecea230e27dd64c7a2a8a3760110f1874022061113` |
| 日常主会话感知与交办、通用镜像和发送菜单 | `f32cb9c70fb59cd5611d4e38687c1f4b1abd06c4a15e7b47cf61fcdb6843ee31` |
| 区分安装与校验已有工具 | `c31e6d50478ea85fe587f03bdb77cdfd93db3707df1f17f02efa671ec4d9d5a3` |
| Bots 直接显示会话，当时的日常客户端 | `3df6dc13c453dae303cd32b35d15efe7f0c3ff517649cf7302fa1ff830a2853f` |

当时在前两轮交办与工具提示版本之后，只替换日常客户端的 Bot 插件和对应安装元数据。最终包共 5,605,369 字节，逐个校验 1,522 个插件文件。和工具提示版相比，13 个文件有变化（其中新增 6 个），4 个安装登记文件更新。冷切换后复核 12,865 个安装路径，差异为 0。用户授权的额外一次重启用于整理已有及新增默认 Bot。桌面原会话、工作区登记和原安装包均已在仓库的输出目录中备份，未将这些私有数据放进文档。具体范围见[日常客户端验收](tools-and-workspaces.md)。

工具提示版本安装后核对 1,516 个文件。日常客户端使用默认配置。运行隔离测试时限定 `DSH_HOME`，本次重新打开日常窗口前另行核实启动命令不携带测试路径。若启动命令继承了它，会出现空白欢迎页。必须先确认实际加载的是哪套存储，避免把测试窗口误当作日常客户端。详见[更新和实测](computer.md)。

前次日常联调使用 `1c200156302457ed`，共 **5,575,232 字节**。从安装位置再次读取 1,507 个文件并逐个比对包内 SHA-256。构建树中 1,506 个文件内容相同，`package.json` 仅键顺序变化。其他 221 个依赖及比对的 8,946 个文件无差异，6 份安装元数据只更新本插件路径和完整性值，IM 仍为 5.16.1。没有修改官方签名应用。

| 前次多通道检查 | 结果 | 观察 |
| --- | --- | --- |
| `scripts/pnpm check` | PASS | 487 个 Host 模块，403 个测试文件，4,699 项通过、1 项条件跳过，Vitest 400.47 秒。主包、协调器、电脑类型检查通过，lint 检查 1,443 个文件，42 条信息、0 警告。 |
| 定向检查 | PASS | 主会话初始化和其他通道用例共 8 个文件 59 项。连接地址与不可达诊断 3 项。初始路径用例在旧代码下失败，修复后全部通过。 |
| 签名桌面与隔离宿主 | PASS | [最终检查明细](evidence/channels-final.json)共 87 项，含 `--desktop --computer --relay --multi`、`--desktop --exit`、两版 `--multi`、只读版直接升级、重开及原始包回读。不含真实应用联调。 |
| 本机 Antigravity | FAIL | 该外部引擎未启用本机实测，按已有选项跳过。 |

日常客户端第一阶段使用 **5,528,355 字节**的输出检查包。逐项比对实际插件目录中的 1,492 个文件，大小和 SHA-256 都与打包清单一致。再次从本工作树构建时，1,491 个文件逐字节相同，打包时重排过的 `package.json` 解析后所有字段一致。完整摘要可用于区分多个 0.9.1 联调包。

首次升级之前的插件目录和安装包保留在主工作树的 `output/desktop-backups/computer-feishu-20261228-221002-NUxEeb`。每次切换都保留 `desktop-before`、切换前后依赖摘要和安装校验结果。没有把备份、真实配置或打包文件放进文档。第一阶段清理了 5 个未安装的准备目录及对应的无引用包。本轮另清理 1 个未使用的候选包和准备目录，已核对当前安装和回退均未引用。

下列目录相对于主工作树的 `output/desktop-backups/`，按用户私有权限保存。飞书对话联调限于「DSH 小测」，工作区整理覆盖核验通过的 14 个默认 Bot。

- `computer-bots-20261229-xekg1nqk/desktop-before/` 存放工作区版本安装前的配置和插件。`workspaces-before/` 存放两份原生登记、15 份原始会话日志和逐文件校验摘要。关停日常客户端、切换插件前已二次复核。只用于人工恢复核对，不能直接覆盖之后产生的新消息。只切回旧插件不会自动恢复已注销的同名工作区。
- `computer-feishu-20261229-143132-27zsigoz/desktop-before/` 存放工具提示版本安装前的插件配置。两个版本都未重新安装飞书插件。

- `computer-feishu-20261229-015401-KCQxf1/before-migration/` 保留合并前的消息记录及主会话、旧索引快照。
- 代码用原生归档保护历史。此电脑原有「显示已归档」筛选仍可见两条旧索引。因此在完整备份、正常退出后，逐条校验原始归属、内容、已归档状态、标记覆盖与文件摘要，将仅含旧标记的两个目录原位移至 `computer-feishu-20261229-021654-OAja5z/archived-indices/`。可按原相对路径取回。未销毁原始文件，未搬移其他会话，也未改全局筛选。
- `computer-feishu-20261229-023208-p2wknp/` 保留前次多通道更新前的配置、消息快照与安装收据。旧电脑服务空闲后通过管理协议正常退出。核实旧套接字属于本人、服务已离线、连接被拒绝且文件未被替换后清理残留节点。使用同一配置从稳定的电脑目录重新启动，在新任务前比对全部历史任务、工具记录、卷及授权版本。运行中的独立服务持有的空标准错误日志随该部署保存在私有备份目录。未修改电脑身份、模型或飞书权限。

如需恢复，先停接外部消息和新任务，核实在途操作与回信，撤销规则并断开 IM 账号，确认电脑已关机。正常退出桌面后，核对原安装包和旧配置，再以相同的配置锁和目录交换方式恢复。若先前的 `file:` 路径已被清理，先用保留的相同摘要安装包恢复该引用。不要覆盖 `~/.dsh` 下的 Bot 数据、真实消息记录和独立卷。只在隔离环境实际做过旧包回读。

## 直接会话版本验收后清理

本轮仅清理独立工作树中的 `.dsh-dev/`。已停止隔离的测试服务，清理前后都从桌面配置和锁文件读取完整的 `file:` 引用并核对摘要。日常安装和私有备份独立存放，其他工作树不在本次清理范围内。[清理与安装核验](evidence/workspace-direct.json)

## 前次多通道版本验收后清理

- **PASS**　先将验收结论写入[脱敏核验记录](evidence/channel-run.json)，停止隔离客户端并核对服务、进程、打开文件、目录归属和挂载边界。独立工作树的 `.dsh-dev/` 由 4,975,420 KiB（约 4.74 GiB）降至 0 KiB，含隐藏条目的剩余文件数为 0。未改动其他工作树。
- **PASS**　清理前后只读解析桌面 `package.json` 和 `pnpm-lock.yaml` 的全部 `file:` 引用，两个清单解析结果一致。保留主工作树 `output/desktop-packages/bot-computer-feishu/` 下的 `1c200156302457ed/dsh-botgroup-0.9.1.tgz` 及 `xmanrui-dsh-im-5.16.1.tgz`，两包 SHA-256 复核相同。没有桌面引用位于本次清理范围内。
- **PASS**　按隔离电脑数据目录、回归报告、镜像 ID、配方标签及容器引用逐项核对，清理 8 个测试标签。保留日常电脑的当前与上版镜像、1 个在线服务、3 个数据卷。未清理全局缓存。
- **PASS**　`scripts/pnpm check:docs` 检查 479 篇公开文档、初检 2,399 个本地链接，补充清理记录后使用同一脚本复核 2,400 个链接，`scripts/pnpm check:format` 检查 2,513 个文本文件。`git diff --check`、脱敏记录 JSON 解析、文档常见凭据及个人路径扫描均通过。

## 第一阶段验收后清理

- **PASS**　停止本轮隔离客户端和服务，核对进程、打开的文件、真实目录、挂载边界及符号链接。独立工作树 `.dsh-dev/` 由 9,341,064 KiB（约 8.91 GiB）降至 0 KiB，剩余文件 0 个。没有清理其他工作树。
- **PASS**　清理前后逐条解析日常客户端 `package.json` 和 `pnpm-lock.yaml` 的 `file:` 引用，两个文件指向相同的两个安装包。主工作树下 `output/desktop-packages/bot-computer-feishu/` 中原位保留 `e0cdba101832bd59/dsh-botgroup-0.9.1.tgz` 与 `xmanrui-dsh-im-5.16.1.tgz`。前者摘要见上表，后者 SHA-256 为 `36696e7cce19e9c3d0e4a6e6061cdd4f6933c5169028fcbacfe79b431d66028f`。复核两包摘要均未变化。
- **PASS**　按测试目录和镜像 ID 匹配并清理 35 个本轮测试标签，未清理全局镜像缓存。本人日常客户端、小测电脑服务、镜像、资料卷和两份已安装的工具卷继续保留。没有运行中的样本任务。
- **PASS**　`scripts/pnpm check:docs` 检查 479 篇公开 Markdown 的 2,342 个本地链接。`scripts/pnpm check:format` 检查 2,495 个文本文件。`git diff --check`、验收记录 JSON 解析与新增文档中的常见凭据、帐号标识和个人路径检查通过。
