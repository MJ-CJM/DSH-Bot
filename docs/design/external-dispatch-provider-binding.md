# 2a 单次派工如何绑定真实执行器

建议让 DSH-Bot 的 Host 连接器在加载官方扩展时取得执行器对象，再由 DSH 原生 activation 管理这一次任务。目标限于所有者手动派给 Claude Code 或 Codex。日常客户端保留已审批的一期。本文是实施提案，产品开放仍需通过后文的验收。

## 从 Orca 借哪一部分

在 Orca 提交 `a3129cf48e0` 中，Bot 的 `agent` 与 `launch` 决定会话启动选项。Bot 的派工说明让它把具体工作区、执行器和任务交给 `orchestration worker-start`。宿主记录 dispatch、工作区和实际启动方式，可以定位到对应 worker。终端和结构化会话是两种启动方式。下面比较结构化接入，因为 DSH 2a 需要结构化终态和回执。

| 执行器 | Orca 如何启动 | DSH 已经提供什么 |
| --- | --- | --- |
| Claude Code | 主进程调用 Agent SDK 的 `query`，传入实际 CLI 路径、cwd、子进程启动函数和权限回调，等待子进程建立。 | 官方 `dsh-subagent-claude-code` 用同类 SDK，子进程交由 `ctx.subprocess` 管理，单次请求设置 `persistSession: false`。 |
| Codex | 解析启动命令、参数和运行环境，连接 `codex app-server`，用线程与轮次事件关联执行。 | 官方 `dsh-subagent-codex` 使用包内固定版本的 Codex，通过 stdio 握手、创建临时线程并提交一次任务。 |

借鉴 Orca 的地方是由宿主选定具体产品、掌握启动句柄，把回执归到原派工。DSH 的工作目录、审批、子任务生命周期和卡片已有实现。固定版本依据见 [Orca Bot 派工](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-preamble.ts#L109)、[Claude 启动](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/claude/claude-stream-json-connection.ts#L101)、[Codex 启动](https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/codex/structured/launch/codex-structured-launch-resolution.ts#L231)，以及 [DSH Claude 扩展](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.5/packages/subagent/subagent-claude-code)和 [DSH Codex 扩展](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.5/packages/subagent/subagent-codex)。

## 已在本机核实的边界

在仓库内为两个已安装官方扩展的版本各建独立 Web Profile，通过 `scripts/dsh --profile web --no-open --host 127.0.0.1 --port 0` 启动。锁定源码目录在本机缺失，核实 DSH 时使用了本机对应版本的已发布包。

| 实验 | 0.2.1-rc.2 | 0.2.2-rc.5 |
| --- | --- | --- |
| 全局有同名官方 provider，再在独立 Cordis 子插件作用域加载同一官方包，直接接收它注册的对象 | 两款均 PASS | 两款均 PASS |
| 比较两个对象，卸载子插件，再核对全局对象身份 | 两款均独立，全局对象不变 | 两款均独立，全局对象不变 |
| 包内 Codex 按官方扩展参数启动，仅发送 `initialize` | PASS | PASS |
| SDK 随附 Claude 二进制运行 `--version` | PASS，2.1.263 | PASS，2.1.263 |
| 真实账号提交任务并取得结果 | 未执行 | 未执行 |

探针的关键顺序是 `ctx.isolate('subagents')` → 在该 scope 挂载子插件 → 在子插件自己的 `apply(inner)` 中提供仅接收注册的服务 → 用 `inner.plugin(官方包公开入口, 显式配置)` 加载 → 等待完成并检查恰好注册一个对象。直接在外层裸调 `scope.provide` 的写法在 rc.2 实测失败。生产实现还要把捕获、失效和清理纳入 effect 生命周期。隔离注册仅用于确认来源，原生子进程服务从宿主继承。

现有 [执行器发现](../../packages/dsh-bot/src/host/external-dispatch/providers.ts) 查的是全局名字。[启动处](../../packages/dsh-bot/src/host/external-dispatch/service.ts) 也把产品名传给 `startActivation`。rc.2 实现先检查这个名字，异步解析工作目录后，在执行处再次按名查找。因此仅在确认按钮前比较一次对象或检查包已安装，仍然留有替换窗口。

## 实施顺序

1. **绑定产品。** 按宿主版本提供可选 Host 连接器，从受发布锁文件和完整性校验约束的依赖加载两项官方包的公开入口。解析起点固定在受管安装内。隔离注册沿用上面的实测顺序，只接受预期类型和一个对象。Bot 设置仍保存稳定产品 ID。Host 持有具体对象、包版本、明确配置和本次加载代际。重新加载、更换配置或凭据绑定都生成新代际，旧预览须重新确认。账号由产品支持的认证方式提供，Bot 文件和回执只保存适用的非敏感标识。若使用产品本机登录态，界面须准确告知绑定的是该身份来源，不能把执行器对象验证展示为已经验证账号。
2. **绑定一次调用。** 在原生子代理注册表由 Host 独占一个受管转发 provider，原生 `startActivation` 使用这个注册名。其 `start` 只能消费 Host 为本次已批准操作创建的一次性内存授权，校验精确父 Agent、操作、代际、确认时的任务与目录，随后直接调用所持官方对象的公开 `start(request)`，将返回的 run 原样交还原生 manager。建议先验证 Node 异步调用上下文能在两版 Host 精确传到转发入口；缺失时拒绝。先占用注册、核实冲突；关闭或重载时先停止受理、撤销未消费授权、等待已进入启动阶段的调用退出，再释放注册。此顺序须经交错测试证明，单靠随机别名不足以成立。全程沿用一个原生 manager，保留父级核验、容量、取消、终态和 `delivery: 'caller'`。
3. **接回原有界面。** 允许列表和预览继续使用 Claude Code、Codex 产品名。预览补充实际扩展版本、权限模式和身份来源。区分「来源已核实」「登录或配置需要处理」「本次已完成」。Claude 初始配置用官方默认 `dontAsk`，Codex 用 `never`。后者控制审批，实际文件访问范围还取决于 Codex 的沙箱配置。工作目录不构成文件访问边界。只发送预览中的正文和明确勾选的工作指令。继续使用现有同目录互斥、操作记录与所有者结果卡片。

## 放行依据

| 顺序 | 验收 | 失败时的处理 |
| --- | --- | --- |
| 1. 两版隔离 Host，模拟进程 | 覆盖全局产品同名、转发注册名冲突、确认后且实际启动前替换或卸载、重复确认、并发和缺少该次授权。替代接收方收到的正文与启动次数均为零，正确调用恰好一次。新进程和热重载不会复用旧授权。 | 该宿主继续禁用。若无法保证启动阶段持有注册，向 DSH 提议公开支持按已绑定对象或注册句柄启动，在最终 `start` 处原子校验身份，复用相同验收。 |
| 2. 真实产品，指定隔离账号环境 | 按宿主和产品分别验收。用无敏感数据的临时工程，让产品读取文件中的随机值并回报；值不出现在提示词。验收登录失败、任务取消、权限不足、真实终态、原主聊正确卡片、下一轮模型输入排除回执；可写能力另用一个明确授权的临时文件验收。 | 逐产品记录支持范围。需要交互授权或缺少凭据时显示产品原因，已受理而无法核实终态时维持「结果未知」。 |
| 3. 提交日常部署审批 | 给出目标版本、已通过的执行器、Computer Use 派工与回传记录。 | 维持一期。 |

本提案仅涉及 [2a 首批任务](../../tasks/E2a-S1-external-dispatch.md)中的真实接收方绑定。已通过的模拟回传和卡片验收见[首批验收记录](../verification/external-dispatch-slice1.md)。
