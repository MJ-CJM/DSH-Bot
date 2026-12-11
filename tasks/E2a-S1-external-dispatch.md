# E2a-S1：外部编码 Agent 单次派工 · 第一批（所有者手动派工）

设计依据：[Bot 配置与资料工作台、编码 Agent 统一接入方案](../docs/design/bot-external-agents-roadmap.md) §3、§5、§6。本任务只实现其中 2a 的第一批纵向切片：所有者在界面把一项任务交给外部执行器，结果以只读卡片回到原聊天。
建议分支：`feat/external-dispatch-2a`

## 公共规则

- 先读根 `AGENTS.md`、`docs/dsh-api-notes.md`、`docs/PLAN.md` 和上面的设计文档。DSH 原生能力优先复用；只用公开包入口的 service、Remote、slot，不从内部路径导入。
- DSH 参考 checkout 不在本机，以仓库已安装的 rc.2 包类型和 README 为准，必要时分别在 rc.2、rc.5 隔离宿主实测。
- 只用 `scripts/pnpm`、`scripts/dsh`，`DSH_HOME="$PWD/.dsh-dev"`。不碰 `~/.dsh` 和桌面版；不全局安装；不 `git commit` / `git push`；不读密钥。
- **不启动需要账号或模型 API key 的真实会话**，包括真实 Claude Code、Codex 任务。运行验证用模拟模型和测试用 provider。
- 不新增运行时依赖。`@deepseek-ai/dsh-subagent` 维持现有的仅类型 dev 依赖。
- 遇到阻断时选推荐方案继续，在报告中以「决策：… 理由：…」列出。中文输出。

## 本批做什么

1. **执行器发现与身份核对（Host）。** 新建 `host/external-dispatch/`。rc.2 用 `ctx.subagents.list()` 读注册名，rc.5 对已知名称逐个 `getProvider(name)`。本批的静态产品元数据只收录两个官方扩展：`claude-code`、`codex`。核对结果绑定到 provider 对象本身和可核实的配置代际；对象被替换、注销后，旧核对结果失效。**先调研**：公开接口能否确认某个 provider 确实来自官方扩展（包名、版本或其他公开事实）。确认不了时，界面显示「已登记 · 来源待核实」并关闭派工入口；把这一点列为阻断项上报，不要绕过。
2. **Bot 设置：允许委派的执行器。** 在 [Bot 字段](../packages/dsh-bot/src/shared/schema.ts) 增加可选字段（旧记录缺省为空，读写兼容），保存允许委派的执行器 ID。写入走现有 Bot 更新路径，带代际与版本校验。
3. **隐藏原始全局工具。** 在 [bot-context.ts](../packages/dsh-bot/src/host/bot-context.ts) 组装 Bot 工具时过滤 `subagent_claude_code`、`subagent_codex`，不改写用户已有的 `tools.deny`。
4. **所有者手动派工（Host + Remote）。**
   - 在 [出口用途枚举](../packages/dsh-bot/src/shared/managed-flow.ts) 增加 `external-dispatch`，接收方沿用 `{ kind: 'external', destination }`。既有记录照原类型读取。
   - 新增仅所有者可调用的 Remote（参照 [群交付复核](../packages/dsh-bot/src/host/groups/remote.ts) 的 `owner()` 检查）：
     - `prepare`：入参为 Bot 键、执行器 ID、目录、正文。Host 校验 Bot 代际、精确主会话、执行器是否在允许列表且已核实、目录（取 realpath，必须存在且为目录）、正文长度，然后生成预览快照，经 `flow.draft` + `holdForReview` 生成待审记录，返回记录 ID、预览和摘要。
     - `confirm`：入参为记录 ID 和摘要。通过 `approveReview` 一次性消费授权，再复核整份快照（Bot 代际、主会话、provider 对象与代际、目录 realpath、完整正文）。任何一项变了就拒绝，外部调用零次。
     - `cancel`、`list`：取消一项派工；按 Bot 列出派工记录供卡片展示。
   - 模型工具、嵌套调用、普通 prompt 和非所有者都不能调用或消费这些入口。
5. **执行与停止。**
   - **启动顺序。** 先持久化操作记录（操作号、Bot 键、主会话 ID、执行器快照、目录、正文摘要、授权 ID），再在准确绑定的主会话 Agent 上调用 `ctx.subagents.startActivation`，参数用 [兼容层](../packages/dsh-bot/src/host/common/subagent-activation.ts)：`provider`、`cwd`、独立文本、`delivery: 'caller'` 和取消信号。拿到 child ID 后再绑定到记录。
   - **父 Agent。** 先验证在没有开放轮次时，能否通过公开接口、零模型调用拿到或加载准确的主会话 Agent。做不到时，`prepare` 保留草稿，提示用户打开该 Bot 主聊；Host 核实父级可用后才允许 `confirm`。
   - **停止。** `cancel` 调 `dispose()`，状态先显示「正在停止」，原生终态到达后再显示「已停止」。停止失败或失联时记为「结果未知」。
   - **重启与重复。** 宿主重启后，无法核实的记录显示「结果未知」，**不自动重派**。同一操作重复确认只执行一次。
   - **同目录。** 同一 realpath 已有运行中的派工时，拒绝新的派工并说明原因（排队留到下一批）。
6. **只读结果卡片（Client）。** 原聊天里显示一张卡：执行器、目录、受理、运行、终态、结果全文（可展开），按来源标明「外部结果」。**结果正文不得进入之后的 DSH 模型请求**。实现方式自选，但必须是公开机制（例如插件自有存储驱动的界面卡片，或不投影进模型历史的会话事件）。若采用会写入会话的方式，须证明它不进入模型上下文。
7. **界面入口。** 第一期资料工作台尚未实现。本批把「交给外部执行器」放在现有 Bot 右栏面板（[BotRightPanel](../packages/dsh-bot/src/client/components/BotRightPanel.tsx)），「允许委派的执行器」放在现有 Bot 详情设置。组件保持可复用，第一期上线后再迁移。流程为：选执行器 → 选目录 → 写正文 → 预览（显示确切正文、目标、目录和「外部程序会在该目录工作，可使用其自身权限」）→ 确认。
8. **配置。** 在导出的 `Config` / Schemastery 增加 `externalDispatch`：`enabled`（默认 `false`）、`maxTaskChars`、`resultPreviewChars`，均有合理默认值和校验。关闭后入口隐藏，已有记录仍可查看。
9. **文案与样式。** 新文案同时写入 `locale/en.json`、`locale/zh.json`，两边键一致；只用 `--dsw-alias-*` 主题 token；检查亮色、暗色和窄屏。

## 本批不做

模型自主派工工具；「无工具解读」轮次；把结果引用进主聊；OpenCode、DevEco Code 等 ACP 执行器；扩展批四款；47 项兼容目录；同目录排队；K03/K04 模板改动；第一期资料工作台；2b 持续主聊的任何代码。

## 决策（已预设，编排方可改）

- 第一批只做所有者手动派工。理由：「完全权限」下模型派工是否放开、外部结果是否进入 DSH 上下文，用户尚未拍板；手动路径不受这两项影响。
- 结果只读、不进模型上下文。理由：设计文档的默认做法，也是最保守的选择；放宽留给后续批次。
- 同目录直接拒绝，不排队。理由：缩小第一批的状态机，排队放到下一批。
- `externalDispatch.enabled` 默认关闭。理由：真实产品没有在获准环境验证之前，不对用户开放。

## 验收

- [ ] 调研结论：rc.2 `list()`、rc.5 的发现方式，以及官方扩展来源能否通过公开接口核实，结论写入 `docs/dsh-api-notes.md`。
- [ ] 在 rc.2、rc.5 隔离 Profile 中安装两个官方扩展（安装不了写 FAIL 和原因），核对注册、注销、同名替换后核实状态的变化。不启动真实任务。
- [ ] 单元测试覆盖：预览与确认的快照一致性；授权只能消费一次；确认前改正文、换目录、换执行器、撤销允许、删除后重建同名 Bot、provider 被同名替换时，外部调用均为零；非所有者、模型工具调用均被拒绝；重复确认只启动一次；取消；重启后显示「结果未知」且不重派；同目录拒绝。
- [ ] 隔离宿主运行检查（rc.2 与 rc.5 各一遍，测试用 provider 加模拟模型）：一次确认恰好启动一次；取消、过期和被拒的确认均为零次；打开设置和面板的模型请求数为零、产品子进程数为零；结果卡片可见，下一次 DSH 模型请求的载荷里不含结果正文。
- [ ] Bot preset 中看不到 `subagent_claude_code`、`subagent_codex`；用户原有的 `tools.deny` 不变。
- [ ] 浏览器检查：设置、派工预览、卡片各状态，中英、亮暗、窄屏、键盘焦点。
- [ ] `scripts/pnpm check`、`scripts/pnpm check:docs` 通过；需要复现依赖时运行 `scripts/pnpm install --frozen-lockfile`。
- [ ] 验收记录写入 `docs/verification/external-dispatch-slice1.md`，把模拟验证与真实产品验证分开列出；真实产品一项标「未执行：需获准账号环境」。

## 结束输出

①改动文件列表 ②执行过的命令与结果摘要 ③上述验收项逐条 `PASS` / `FAIL`（未执行或受阻的写 `FAIL` 并说明原因）④决策列表 ⑤遗留问题与对下一批的建议。
