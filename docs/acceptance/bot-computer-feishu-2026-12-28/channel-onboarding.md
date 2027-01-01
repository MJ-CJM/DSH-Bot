# 从新 Bot 接入飞书，到带回 Codex 问答

2026-12-31 · 开发版界面验收 · [完整使用说明](guide.md) · [引擎配置](engine-switch.md) · [公开 API 核对](../../dsh-api-notes.md)

界面截图来自基于 0.10.0 的开发分支，使用隔离的 Web 测试数据。本页保留首次实测结果。候选包数据和桌面验证单独记录在 [0.10.1 验收报告](release-0.10.1.md)。

## 飞书页该点哪里

**如果只想找一个已经授权的 Bot，直接在飞书私聊它即可。** 要让另一个 Bot 接收飞书消息，每个应用只能绑定一个 Bot。已有应用都在使用时，不用解绑，也不用反复查找。

| 在「设置 → 消息通道」看到的状态 | 接下来做什么 |
| --- | --- |
| 未安装或版本不兼容 | 去 DSH「插件」安装或更新并启用 `@xmanrui/dsh-im`。 |
| 没有机器人，或现有应用都已绑定 | 点 **打开飞书配置**，扫码新建或手动接入一个独立的应用。核对权限和应用可用范围。 |
| 已配置但离线 | 在飞书配置里检查原应用的连接。在线后点 **返回并检查**。 |
| 找到可用应用 | 核对名称。重名时展开核对 IM 机器人 ID 和应用指纹。勾选仅限组织内部使用的确认，再点 **绑定**。 |
| 已绑定，尚未授权 | 点 **生成配对码**。用自己的飞书账号私聊对应机器人发送配对码，再回到 DSH 核对身份。选择「仅对话」或「可派活」，点 **保存并启用**。 |
| 已经授权 | 在飞书私聊发「你好」。群聊另行配对，在指定群用真实 @ 选中机器人再发送新的码。 |

![已有应用都被占用时的配置入口](evidence/onboarding/setup-occupied.png)

[内嵌的 IM 机器人面板](evidence/onboarding/setup-im.png) · [核对应用](evidence/onboarding/setup-bind.png) · [手动配置](evidence/onboarding/setup-steps.png) · [首次配对](evidence/onboarding/setup-pair.png) · [授权后](evidence/onboarding/setup-authorized.png) · [英文窄屏](evidence/onboarding/setup-narrow-en.png)

- 面板由 [dsh-im](https://github.com/xmanrui/dsh-im/blob/v5.16.1/docs/client-integration.md) 提供。扫码可能申请读取未 @ 机器人的群消息。只需私聊或群内 @ 时，建议按[手动配置清单](guide.md#手动接入或核对已有应用)申请权限，先把可用范围限于本人。凭据只填入 IM 机器人面板。
- **仍在用 0.10.0 时**，从「DSH 设置 → IM 机器人 → 飞书」进入同一配置面板，完成后回 Bot 设置点「查找已配置的应用」。如仍未显示，先看应用是否在线、是否已绑定。

**授权后看到「仅 DSH」怎么办？** 保留它，在 DSH 发出的消息默认不转发，你仍能从飞书联系 Bot。想让从 DSH 发起的新消息也同步到飞书，在「主会话默认发送到」选择已配对的私聊。群聊和话题仍需单独选择。

## 从 Codex 切回 DSH

**默认不带历史。** 切换时直接勾选要带回的问答，按需点「查看原文」。选择多轮会按原对话顺序合成一条引用。切换完成后直接写下一句话，发送时才把所选内容交给 DSH。

![勾选第二轮，第一轮保持未选](evidence/onboarding/return-choose.png)

**在 DSH 0.4.0-rc.2 的原生输入框中**，悬停可以预览原文，点左侧 × 可移除。若仅需部分回复，可从历史回答下方选「引用到当前对话」。不支持原生引用的旧宿主仍提供带引用符的文字草稿。

![原生单行引用、预览和移除](evidence/onboarding/return-preview.png)

## 验收范围

使用同一份开发包、DSH Web Host `0.4.0-rc.2`、正式 IM 插件 `5.16.1` 和无头 Chromium。通过客户端界面在 IM 插件里手动接入，飞书请求在本机模拟服务内处理。Codex 使用本地 app-server 测试程序，DSH 使用记录输入的测试模型。没有访问真实租户、扫码创建应用、发送真实消息或替换日常客户端。

| 验收项 | 结果及核对方法 |
| --- | --- |
| 首次使用、同一主会话切换引擎 | PASS。新建 3 个 Bot，主会话直接列在 Bots 下。先用 DSH 对话，再用 Codex 进行两轮问答。 |
| 选择和发送 | PASS。打开原文不会勾选。只选第二轮，确认切换时没有新增模型调用。追加消息后，测试模型核对收到第二轮问答，未收到第一轮问题。 |
| 飞书入口、手动接入、绑定 | PASS。空状态直接打开 IM 机器人的飞书面板。手动接入后返回，自动发现应用，未确认时绑定按钮禁用。另一个 Bot 显示已有应用均被占用。 |
| 配对、授权、派活 | PASS。通过私聊配对后设置可派活。模拟飞书发出请求，状态和结果均回复原消息。 |
| 两个草稿独立 | PASS。飞书输入框留有草稿时，将 Codex 回复引用到 DSH，确认本地引用可见，点 × 移除，再切回飞书，草稿逐字一致，未增加发信或模型调用。 |
| 明暗主题及窄窗口 | PASS。中文暗色和英文亮色各通过 12 项界面检查。480 像素宽度下检查配置入口可点击且设置卡片没有横向溢出。 |

### 安装包回归

使用开发分支打出的本地包，清单仍为 0.10.0，未发布。此次包的 SHA-256 为 `de2f01b8d0aee0cab70154d27ae80d54b0526b8dc72da1c1bcfd31fd171a5347`。各 Web Host 均加载该包的已编译插件。共执行 [**139 项流程检查**](evidence/onboarding/checks.json)，其中包含中英文复测。每次退出码均为 0，无异常信号。

| 验收项 | 结果 |
| --- | --- |
| 群聊及重启恢复 | PASS · 19 + 16 项。三名 Bot 的点名、多人回复和单独停止均正常。重开后未重放任务。16 名成员分别回复，第 17 名无法加入。 |
| 多飞书应用 | PASS · 中文 29 项、英文 28 项。同名应用可区分，切换默认私聊或解绑不会串发。 |
| 仅 DSH | PASS · 23 项。切换默认目标不会发消息。仅 DSH 的备忘及回复没有被转发到私聊，后续私聊仍能送达。 |
| 本机 Codex CLI | PASS · 独立运行 `codex-cli 0.172.0`，空账号下拒绝未登录绑定。在只读沙箱用本机模拟响应完成同一临时线程的两轮问答，未使用 API Key。 |
| 组件和协议 | PASS · 8 个针对性测试文件共 161 项，已包括在整套检查里。覆盖不可用的通道插件、同名应用、选择上限、旧宿主文字回退和授权时电脑的安装选项。 |
| 构建和回归 | PASS · `scripts/pnpm check` 的 409 个测试文件共 5,051 项，类型和 lint 均通过。另有历史包 6 项、工具链 91 项，均无跳过。打包检查核对了浏览器依赖及 496 个 Host 模块摘要。 |

### 复现

在 macOS 上先完成[隔离环境与 IM 插件准备](reproduce.md#复现独立-host-与签名桌面)。从工作树根目录执行，使用已解包的当前开发包时可指定 `DSH_BOT_FIXTURE_PACKAGE`，其路径需位于 `.dsh-dev` 内。测试不会打开新的 DSH 桌面窗口。

```sh
export DSH_HOME="$PWD/.dsh-dev"
export DSH_TELEMETRY_DISABLED=1
scripts/pnpm install --frozen-lockfile
scripts/pnpm build
scripts/dsh --version
node packages/dsh-bot/tests/feishu-runtime.mjs --journey --onboarding
node packages/dsh-bot/tests/feishu-runtime.mjs --journey --onboarding --english
node packages/dsh-bot/tests/feishu-runtime.mjs --multi
node packages/dsh-bot/tests/feishu-runtime.mjs --multi --english
node packages/dsh-bot/tests/feishu-runtime.mjs --local-turn
```
