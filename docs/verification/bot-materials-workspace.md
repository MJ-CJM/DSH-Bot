# 第一期审批 · Bot 资料工作台

在 Bot 主聊的右栏打开「资料」，或在「Bots → 选择 Bot → 资料」打开同一工作台。可以在右栏编辑角色，切到详情核对保存值，再按「打开聊天」回到该 Bot 的主聊。第二期的外部编码 Agent 接入留待单独审批。

## 审批时可核对的行为

| 操作 | 预期结果 |
| --- | --- |
| 编辑角色并保存，再从另一入口打开 | 两处显示相同角色。另一个编辑器已改过角色时提示冲突并保留草稿。 |
| 查看执行配置 | 分开显示 DSH 主聊执行器、宿主默认模型、Bot 默认模型，以及主聊下次已选或上次实际使用的模型。会话事实缺失时显示未知，可以刷新。 |
| 查看工作目录 | 区分共享根、Bot 个人目录位置和可核实的主聊工作目录。根指令列表只检查共享根，状态分为存在、不存在、未知。 |
| 打开记忆或技能 | 记忆使用现有私有、共享和遗忘面板，打开资料时不读取记忆正文。技能进入该 Bot 的能力设置，可查看来源、自有技能并按版本编辑。 |
| 切换 Bot、任务或从群成员入口打开资料 | 只展示当前 Bot 代际和对应主聊的任务材料。群入口先单独读取 Bot 档案，读取失败时留在群。 |

## 实现文件

下表列出相对仓库根或所示目录的文件，方便分块审查。

| 目录 | 文件 |
| --- | --- |
| `packages/dsh-bot/src/client/components/` | `BotMaterialsWorkspace.tsx`、`RoleSection.tsx`、`BotRightPanel.tsx`、`GroupOverview.tsx` |
| `packages/dsh-bot/src/client/pages/` | `BotsTab.tsx`、`bots-page-types.ts` |
| `packages/dsh-bot/src/client/` | `index.tsx`、`bot-panel.tsx`、`detail-state.ts`、`groups-state.ts`、`model-catalog-state.ts`、`work-materials.tsx` |
| `packages/dsh-bot/src/host/` | `capabilities/service.ts`、`memory/root-instructions.ts`、`memory/forget-service.ts` |
| `packages/dsh-bot/src/shared/` | `capabilities-contract.ts` |
| `packages/dsh-bot/locale/` | `en.json`、`zh.json` |
| `packages/dsh-bot/tests/` | `capabilities.spec.ts`、`client/bot-panel.spec.tsx`、`client/group-members-list.spec.tsx` |
| 脚本与文档 | `scripts/role-description-browser.mjs`、`docs/dsh-api-notes.md`、本审批记录 |

## 验证方式

所有命令在仓库根使用 `DSH_HOME="$PWD/.dsh-dev"`。浏览器脚本通过 `scripts/dsh` 启动仓库内的隔离 Web Host，使用脚本化模拟模型并拦截外部应用流量。

- 全量检查使用 `scripts/pnpm check`，包含构建、单元及集成测试、类型检查和 lint。
- 定向回归使用 `scripts/pnpm --filter ./packages/dsh-bot exec vitest run --config ../../vitest.config.ts`。覆盖能力读取、双窗口角色冲突、晚到的配置及材料、群入口拒绝访问、记忆延迟读取、私有与共享、撤权、遗忘。10 个测试文件共 100 项通过。
- 浏览器验收使用 `node scripts/role-description-browser.mjs --mock-only`，覆盖两个入口、真实保存回读、下一轮模拟请求、技能导航、键盘返回、中文与英文、亮暗主题以及 390 和 1280 像素宽度。运行时版本由 `scripts/dsh --version` 确认，构建与类型检查使用仓库锁定的依赖。

## 本次结果

| 验收项 | 结果 | 运行证据 |
| --- | --- | --- |
| 两个入口、角色保存与主聊生效 | PASS | 隔离 Web Host 验证了资料页保存、详情回读及下一轮模拟模型请求。角色冲突与草稿保留另有组件回归。 |
| 模型来源与根指令 | PASS | Host 测试检查下次选择、上次使用、无对应会话及代际变化。浏览器展示配置来源和共享根指令。 |
| 资料可见范围与迟到回包 | PASS | 定向回归验证打开资料不预读记忆正文、拒绝访问的群成员停在原处、过期会话模型和切换任务后的旧材料不会展示。共享、撤权与遗忘通过受管记忆回归。 |
| 技能管理、键盘返回与主题布局 | PASS | 在资料页打开同一 Bot 的技能管理。键盘返回聊天，以及中英、亮暗、两种宽度的 8 种组合通过。 |
| 全仓检查 | PASS | 282 个测试文件，2,566 项通过，3 项按预期失败。构建、类型检查和 lint 退出码均为 0。lint 保留仓库基线的 377 条警告。 |
| 文档链接及差异空白检查 | PASS | `scripts/pnpm check:docs` 和 `git diff --check` 通过。 |

浏览器验收实际运行在 DSH `0.2.2-rc.5`，共 64 项浏览器检查、6 项 Host 检查通过。锁定依赖 `0.2.1-rc.2` 用于构建与自动测试。本次收据位于仓库内 `.dsh-dev/role-description/1796889802814-49475/summary.json`，同目录的 `screens/bot-profile.png` 可用于界面审批。全仓日志为 `.dsh-dev/phase1-checked.log`。
