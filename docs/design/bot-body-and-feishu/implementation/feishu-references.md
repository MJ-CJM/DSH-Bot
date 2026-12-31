# 飞书接入调研与取舍

[审批总览](README.md) · [F1 使用与权限](feishu.md) · [权限执行与验收](feishu-runtime.md)

**Hermes Agent 和 OpenClaw 都能在飞书里直接对话。** 飞书开放平台也提供通用 Channel SDK。对 DSH-Bot 来说，最值得借鉴的是用户如何把飞书账号交给某个 Bot、限制谁能联系它，以及确保消息留在原会话里。

**建议沿用可选的 `dsh-im`，由 DSH-Bot 管理绑定和授权。** 用户无需安装 Hermes 或 OpenClaw，也不需要先给 Bot 创建电脑。F1 一起交付自动对话、派活和原路回信。参考这些产品的日常用法，主人一次配置，已授权的操作直接执行。

调研日期为 2026-12-28，基线为 DSH-Bot 0.9.1。下列外部能力来自公开文档和固定版本源码。调研阶段标为 F0 的结果来自本机回环测试。实施阶段随后完成了[本人专用应用的真实飞书联调](../../../acceptance/bot-computer-feishu-2026-12-28/README.md)。

## 哪些实现值得参考

| 参考实现 | 已有做法 | 对 DSH-Bot 的建议 |
| --- | --- | --- |
| [飞书开放平台](https://open.feishu.cn/document/mcp_open_tools/overview-of-lark-agent-integration-capabilities) · [Node.js Channel SDK](https://github.com/larksuite/channel-sdk-node/blob/ecdec28389a96b2cf668766b6d110fb24c8610f5/README.zh.md#L44-L76) | 扫码创建应用、收发会话消息、通过 CLI 操作文档与日历可分别接入。SDK 能处理连接、消息归一化、白名单和去重 | 先开消息渠道。扫码只解决应用配置。读写飞书文档、日历等工具另行授权 |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent/blob/3e511c78bff1d7fb57e7a6ec913c061a6d8e14c1/apps/docs/content/en/user-guide/messaging/feishu.md#L9-L19) · [官方 Feishu 插件](https://github.com/NousResearch/hermes-official-plugins/blob/849a6bbe67b4321431098c2b69a9fa4a4f013f01/feishu/README.md#L50-L64) | 飞书已从核心移至官方插件，按 Agent 安装，缺少凭据时不启动。[推荐长连接](https://github.com/NousResearch/hermes-official-plugins/blob/849a6bbe67b4321431098c2b69a9fa4a4f013f01/feishu/README.md#L127-L139)，群内默认按人隔离历史。[适配器按应用加本机锁](https://github.com/NousResearch/hermes-official-plugins/blob/849a6bbe67b4321431098c2b69a9fa4a4f013f01/feishu/adapter.py#L1914-L1928) | 从具体 Bot 进入设置。切换 Bot 不继承名单。群内按人和话题延续对话与任务，避免串用上下文 |
| [OpenClaw 的 `@openclaw/feishu`](https://github.com/openclaw/openclaw/blob/0866a234d3b1a6b6cf4bbf6cd2ec551193f80e21/extensions/feishu/package.json#L2-L4) | OpenClaw 仓库收录，包说明标注社区维护。支持[扫码和手动配置](https://docs.openclaw.ai/channels/feishu/setup)、[私聊配对与群权限](https://docs.openclaw.ai/channels/feishu/access-control)、[按群、发言人、话题划分会话和路由到不同 Agent](https://docs.openclaw.ai/channels/feishu/advanced-configuration) | 允许哪个群、允许谁提问、是否直接 @ 本应用分别检查。首版每个应用只绑定一个 Bot，暂不按内容自动选 Bot |
| [飞书团队的 `@larksuite/openclaw-lark`](https://github.com/larksuite/openclaw-lark/blob/dde0be3680d6fd5443cab426c8f4b3216266346a/README.zh.md#L9-L33) | 飞书开放平台团队维护的另一套 OpenClaw 插件。支持话题回复、流式卡片、按群配置和办公工具。[按账号管理长连接](https://github.com/larksuite/openclaw-lark/blob/dde0be3680d6fd5443cab426c8f4b3216266346a/src/channel/monitor.ts#L54-L78) | 首版在原会话用文字自动回传进度和结果。后续可增加流式卡片，接入消息不会自动获得办公工具权限 |
| [Fei-Craft 的 DS Bot](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/README.zh.md#L149-L151) | 同样基于 DSH。可把 Bot 或群聊绑定到 IM，在手机上交谈、回答问题或处理审批 | 按 Bot 配置很适合本项目。首版只绑定单个 Bot，外部联系人不取得群监督或主人审批权 |
| [DSH 社区插件 `@xmanrui/dsh-im` 5.16.1](https://github.com/xmanrui/dsh-im/blob/v5.16.1/PROACTIVE_DELIVERY.md#L455-L475) | 已支持账号配置、长连接和同一 Host 内的独占文本收件，支持按账号核验身份和保留原话题路由 | 首选复用这个接口。凭据留在插件，DSH-Bot 管理经核验的账号标识、对话、派活、回传权限和执行记录 |

## 推荐的用户流程

以「测试 Bot」为例，选「消息渠道 → 飞书 → 选择应用」。主人可以把本人私聊设为「可派活」，为同事配置「仅对话」或自定义范围，保存前预览他们能使用哪些资源、谁会收到结果。

| 操作 | 预期结果 |
| --- | --- |
| 选择已配置的专用应用 | 先检查连接和接管状态。无人获准时只接受配对请求，业务收件保持关闭 |
| 在桌面确认小林的私聊配对，选「可派活」 | 小林可以直接交办任务并收到回复，不必逐次等待主人确认。配对不授权群聊 |
| 允许小林在「测试群」里提问 | 同时满足指定群、获准的真人账号和直接 @ 本应用才收件。仅有群成员身份、手打名字、引用旧的 @ 或只 @ 全员都不算 |
| 小林和小周都获准，在同一话题分别提问 | 各自延续自己的上下文。即便只有小周可以派活，回复仍然对群成员可见，须按全群可见的授权范围筛选结果 |
| 主人解绑后把应用交给另一个 Bot | 旧名单、配对码和回复授权全部失效。旧任务、对话和重投消息不转给新 Bot |

**扫码建应用与配对联系人分开。** 创建应用取得连接所需的凭据，配对决定谁可以联系这个 Bot。[dsh-im 的扫码默认设置](https://github.com/xmanrui/dsh-im/blob/v5.16.1/README.md#L129-L135)允许较广的会话和内置命令访问。F1 优先选已配置必要收发权限的专用应用。将来加入扫码时，要先验证从创建到接管期间不会启动独立回复或命令处理，不能直接沿用插件的默认白名单。

## 接口选择与风险

**复用现有接口。** [0.9.1 的 IM 服务](../../../../packages/dsh-bot/src/host/im/service.ts)只做诊断，[小镇的「飞书 Bot」](../../../../packages/dsh-bot/src/shared/town-catalog.ts#L962)是使用 CLI 的角色模板。两者都没有把飞书来信绑定到用户所选的 Bot。新方案用 [`describeBot`、`consumeInbound` 与 `replyChecked`](https://github.com/xmanrui/dsh-im/blob/v5.16.1/plugin-src/host/index.mjs#L149-L164) 接入，继续由插件管理账号。需要设置时先引导主人打开 IM 管理页。[可选的 `dshImClient` 面板](https://github.com/xmanrui/dsh-im/blob/v5.16.1/docs/client-integration.md#L32-L40)覆盖整个插件，不能把全局面板当成只管理一个 Bot 的页面。

**DS Bot 与本仓库的接口不同。** `dsh-im` 的 [DS Bot 适配代码](https://github.com/xmanrui/dsh-im/blob/v5.16.1/plugin-src/host/ds-bot-client.mjs#L22-L47)调用 `/api/bot` 并查找 `ds-bot`，本仓库使用 [`dshBot` Typert 契约](../../../../packages/dsh-bot/src/shared/remote-contract.ts#L105)。沿用[已有接口评估](../../../P3-P4-design.md#51-公开合同核实)，无需仿造另一套服务。若公开收件接口无法满足隔离要求，优先评估上游能否补齐。仍有缺口时再评估飞书官方 SDK，避免给同一应用再开一条长连接。

| 影响设计的事实 | 必须验证的行为 |
| --- | --- |
| [飞书长连接](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/server-side-sdk/nodejs-sdk/handling-events)对同一应用的多个客户端随机选择一个投递，处理超时会重试。[插件内的独占注册](https://github.com/xmanrui/dsh-im/blob/v5.16.1/src/channels/feishu/external-consumer.mjs#L57-L75)只检查本实例中的账号 | 阻止同一 Host 的重复接管。跨设备、其他进程和 Hermes、OpenClaw 等外部实例可能分走消息，建议使用专用应用。没有跨机证据时不显示「全局独占」 |
| [外部事件 v1](https://github.com/xmanrui/dsh-im/blob/v5.16.1/src/channels/feishu/external-consumer.mjs#L11-L54)提供应用指纹、真人 ID、会话和点名信息，未直接提供租户标识，断线后可能漏收 | 不把应用指纹当成租户证明。首版仅面向组织内部专用应用，核实可见范围，无法核实时保留未验证状态。用同名用户、跨群、跨话题、重连重投分别验证 |
| OpenClaw 把[持久收件](https://github.com/openclaw/openclaw/blob/0866a234d3b1a6b6cf4bbf6cd2ec551193f80e21/extensions/feishu/src/feishu-ingress.ts#L432-L448)与[处理去重](https://github.com/openclaw/openclaw/blob/0866a234d3b1a6b6cf4bbf6cd2ec551193f80e21/extensions/feishu/src/dedup.ts#L22-L59)分开。Hermes 也会[保存已见消息 ID](https://github.com/NousResearch/hermes-official-plugins/blob/849a6bbe67b4321431098c2b69a9fa4a4f013f01/feishu/adapter.py#L4247-L4276) | 用同一消息 ID 配不同事件 ID 重投。落盘前失败允许重投，落盘后崩溃可找回原记录，不能重复派活或回复。收件回调不等待模型 |
| [飞书 Channel SDK 0.7.1](https://github.com/larksuite/channel-sdk-node/blob/ecdec28389a96b2cf668766b6d110fb24c8610f5/package.json#L2-L4) 的[发送实现](https://github.com/larksuite/channel-sdk-node/blob/ecdec28389a96b2cf668766b6d110fb24c8610f5/src/outbound/sender.ts#L313-L365)在回复目标失效时可能去掉 `replyTo` 改发新消息 | 这是通用 SDK 的行为，不能据此推断 `dsh-im` 也会降级。对任何候选发送接口都要模拟原消息撤回、话题失效和响应丢失。不得转发到群主线，也不能自动再发一次 |

## 接入后的产品目标

- **先配好，再直接对话。** 本人私聊、指定同事和群内 @ 可以有不同规则。权限允许时，Bot 在原会话自动回复，使用者不需要切回桌面。
- **对话里直接派活。** 获准的人可以交代工作、查看进度、停止自己的任务和收到结果。启用电脑后，还可以另授工具和资料权限，让 Bot 在自己的电脑上验证。
- **把风险控制放进发送流程。** [F0 本机复测](evidence/desktop-local-evidence.json)中，5.16.1 释放接收方后旧路由仍能发。[首次验证](evidence/evidence.json)也重现了最后一次读取后原文变化仍能发出。采用[自动回信与撤权规则](feishu-runtime.md#四自动回信与撤权)，持续授权只在匹配范围内生效，原始请求、每次调用和回信分别留凭据。

本轮未安装上述产品，未申请权限、接管真实账号或对外发信。外部文档和源码能支持选型，不能代替真实租户的收发验收。
