# 借鉴 Orca 的 Bot 工作台与群聊设计

2026-12-09 · 设计提案，待评审。对照 Orca 1.4.214（`a3129cf48e0`）与 DSH-Bot 0.7.8（`d8695ad9012b`）。本文把用户提供的两张桌面截图、源码所示行为和建议实施的功能分别标明。截图对应的 Orca 构建号未知。

**2026-12-10 排期更新。** 第一期是每个 Bot 的配置与资料工作台。第二期统一做外部编码 Agent 的单次派工和持续主聊。原群派工与工作树阶段暂缓；下文所述群交互和原 P0–P2 表保留作设计参考。本轮交付与验收以[两期实施方案](bot-external-agents-roadmap.md)为准。

## 工作台第一版的交互建议

让用户在同一条操作路径完成三件事：**找到正在一起工作的 Bot 或群；看清它此刻在用什么、有什么要我决定；带着正确的资料回到原对话。** 第一版选三个入口：

1. 在 Bots 页的「最近对话」中区分 Bot、普通群和自动协作，标出主聊天及需要用户处理的事项。
2. 在 Bot 会话右侧提供「主页」「连接与能力」「会话」「资料」，把能做什么、能用什么、是否已经生效说清楚。
3. 在普通群输入框旁显示本次消息预计由谁回答；回复后，允许用户查看实际路由原因。保留 DSH 已有的群岗位、并发、回传批准和原生审批。

以「PR 评审群」为例。用户可以从「最近对话」直接进群，看到「本轮点名：代码评审 Bot」；需要改这个 Bot 的角色时，通过成员头像进入个人资料；改完返回原群，原草稿仍在。另一种情形是 Bot 私下查了资料，回复在等回传确认。用户从首页的「PR 评审群 · 有一条回复等你确认」回到群里查看获准预览的内容。导航、编辑角色、批准回传是三个各自有清楚回执的动作。

## 一、从两张截图读到什么

| 位置 | 截图可见的现象 | 源码解释与设计启发 |
|---|---|---|
| 图 1 左栏 | `pr` 是叠头像；「PR 评审」与 `tt` 是单头像，各自下面都有「主聊天」。条目有时间和最近活动。 | 与源码对照，最上方符合**群**的样式，后两项符合**个人 Bot**，缩进项是各自的主聊天。群行打开群房间；Bot 行的打开、折叠各有控件。截图不能证明这两位就是完整群名册。DSH 的行需要给出文字身份，窄屏和读屏用户都能分辨。[群行][o-group-row] · [Bot 行][o-bot-row] · [会话树][o-chat-tree] |
| 图 1 中间和右栏 | 中间在聊天；右栏显示选中的 `tt`、暂无事项、巡视、整理记忆，顶部有主页、连接器、聊天、文件。 | 左边「主聊天」打开长期对话，右边「主页」展示事项和自动化。右栏「聊天」用于找会话，设置另有齿轮入口。DSH 可以给这三个对象分别命名，减少用户在“主页”和“主聊”间试点。[右栏入口][o-panel] · [事项分组][o-items] |
| 图 2 文件页 | `memory/`、`AGENTS.md`、`bot.json`、`CLAUDE.md`、`MEMORY.md`、`SOUL.md` 出现在同一棵树。 | 外观相同的文件，有的是用户可维护的内容，有的是应用生成物。把它们都做成可自由修改的配置入口，会出现保存后被覆盖的体验。DSH 应在界面上直接写明「可编辑」「由宿主管理」「仅用于本任务」。[文件生成与播种][o-home] |

截图里聊天说“已保存到 SOUL.md”，能证明用户看到了这句话。要证明一次编辑真正成功，还需要匹配该 Bot、该版本的写入回执。DSH 最近已增加未保存角色提案、保存冲突及多面板草稿处理，新工作台应复用同一编辑器。[角色保存链路][d-role]

## 二、Orca 的 Bot 如何配置、如何生效

| 配置面 | Orca 在这个版本的做法 | DSH-Bot 的取舍 |
|---|---|---|
| 创建与身份 | 从同一个加号创建 Bot 或群。Bot 可从空白或模板开始，填名称、外观和可选职责，明确执行机器及 Agent 后创建。模板可提供技能和日程，模板日程初始暂停。[创建界面][o-create] · [使用文档][o-doc] | 沿用现有轻量创建和小镇。普通用户首屏只需名称、可选角色和「创建后用哪个模型」摘要；高级设置留到创建后。创建回执与首次欢迎语分别显示。 |
| 模型与权限 | 应用持久化 Bot 记录，记录运行器、启动选项和权限覆盖。启动后台会话时先用 Bot 指定的模型，再查该运行器的显式默认值，再交给运行器选择。Who can ask、运行时审批、工具和账号授权分别设置。[记录][o-schema] · [持久化][o-store] · [模型选择][o-launch] | DSH 使用自己的 provider/model、原生会话模型和审批。设置页展示**配置默认值、选中会话当前值、数据来源**；只有已读取到实际值时写「当前使用」。既有 CLI 或其他会话的选择不能拿来补缺。 |
| SOUL 与运行说明 | `SOUL.md` 是可维护角色。Orca 初次补缺，后续保留用户内容。`AGENTS.md` 和仅引用它的 `CLAUDE.md` 由 Orca 管理。`bot.json` 镜像标识、外观、访问成员、技能项目等部分字段，完整配置在应用记录内。这里的 `Bot.members` 是可向 Bot 提出请求的人，与群记录的 Bot 名册分别存储。[文件][o-home] · [记录][o-schema] | 角色唯一写入口继续使用 `persona.prefix`，保存时保留 suffix/complete，带身份与版本校验。显示「角色说明」和生效范围。共享 Bots 工作区中的原生根指令对多个 Bot 有影响，避免把个人角色写在根目录。[主会话][d-main] · [原生根指令][d-root] |
| 记忆 | `MEMORY.md` 是简短索引，启动读取前 200 行，`memory/` 放可按需读取的主题。角色和记忆在启动时读入；后续通过内容指纹发现变更。提示里把记忆当作引用资料。直接删文件里的一行和通过受管的遗忘操作有不同后果。[首次注入][o-preamble] · [增量更新][o-turn-context] · [索引][o-memory] | DSH 已有结构化记忆、来源、共享范围和遗忘处理。第一版在资料页给「打开我的记忆」入口，用户打开时才加载受管面板。现有列表读取含正文；将来若要逐条展开时才取正文，需专门的无正文摘要和按权读取详情接口。[记忆读取合同][d-memory-list] |
| 工具、连接器、技能 | 以当前 Bot 展示连接到哪个工作区、允许谁请求、使用什么账号和工具、从哪些项目加载技能。模型、能力与授权可以独立变化；例如 Google 访问和继承主机 MCP 都有自己的开关。[连接器说明][o-connect] · [设置目录][o-settings] | 能力页展示「已分配」「当前可用」「需处理」及已知原因。区分连接定义、凭据引用、活动会话真正装载的工具。用现有受管技能编辑器和模型/工具目录，凭据只显示标识或状态。当前未验证收发的外部 IM 保持其原能力状态。 |
| 运行、通知与生命周期 | 齿轮里分运行器/机器/权限、活动开关、通知、巡视、记忆整理；主页把“需要我”和正在工作放在前面。暂停某项自动化、暂停 Bot、关闭一条聊天有各自影响。[设置][o-settings] · [主页][o-items] | 主页的每个动作写清对象，例如「暂停此日程」「停止该成员本次执行」「打开原生审批」。能力不可用时说明缺什么；不能从一盏绿灯推断有权限、会产生通知或能在退出后执行。 |
| 巡视和整理 | 巡视默认在工作日当地 8、12、16、20 点，以受限方式生成建议；源码把巡视运行器限于 Claude/Codex。记忆整理有开关、日程、变更历史，模型给出候选、Host 校验写入。当前整理执行器与官方文档对支持范围的描述有差异，源码可接受更广的 Bot 运行器，跨运行器端到端行为尚未复验。[巡视配置][o-look] · [整理执行器][o-tidy] · [写入校验][o-apply] | 先展示已有日程、条件跟进、手动整理、最近执行和下一步。复用现有的用户设置与预算。新的周期性模型工作单独提案，并验证宿主冷启动、去重、停止及费用；打开主页和安装模板均不启动巡视。[持续任务现有边界][d-continuous] |

## 三、Orca 的群到底是什么

**群是有身份的会话房间。** Orca 持久化群 ID、版本、群工作区、成员、话题和默认回复方式。新建至少两位，已建群编辑后可以保留一位。创建时，首位本机成员成为默认应答者。每个本机成员在每个房间有自己的后台会话，采用该 Bot 的运行器与选项；同一个 Bot 的群会话与它的主聊天分别记录。新开话题时，这组成员会获得新的房间会话。这里没有固定的“经理”“评审员”群角色。[群记录][o-group-schema] · [创建与成员变更][o-group-members] · [成员会话][o-member-session]

| 发生什么 | Orca 的处理 | 我们应借什么 |
|---|---|---|
| 用户发送 | 默认可设为指定 Bot、全员或仅点名。有效 `@成员` 或 `@everyone` 优先；重名或无效的开头点名可拒绝。输入时即可解释接收对象。「仅点名」下无点名可留下群消息且无人执行。[接收方计算][o-mentions] | 借发送前的可解释性。DSH 普通群已有按岗位选人、轮流、显式回复和点名。现有 DSH 的仅点名模式会拒绝无目标发送；文案应提示点名，不把 Orca 的静默落群语义偷偷带入。[DSH 路由][d-routing] |
| 成员接力 | 本机成员在最终答复中点名另一名本机成员可触发接力；引用、代码、自己、群发等不作为这种接力的对象。每次投递关联 operation 和成员会话；成员可并行，忙的会话可排队。[点名处理][o-mentions] · [投递][o-delivery] | DSH 已有受管接续、群外转问和次数限制。显示「由谁请谁、对应哪轮、排队中或已接收」即可；自由文本中的名字不额外触发第二次派工。 |
| 提供上下文 | 预留时从房间近期消息与已完成回复构建有作者标识的上下文，成员看到与自己相关的快照。源码取近期 40 条作为候选，再按预算裁剪。新加入成员可能接触到其入群前的历史，私聊转录和群历史仍是不同会话。[冻结上下文][o-reserve] · [历史处理][o-group-context] | DSH 给新成员提供的内容必须符合当前受众授权。保留按成员/资料版本核对和群回传审核；成员进入了一个群，不能据此在侧栏预览或资料页读取这个群的全部旧资料。[群权限][d-group-permissions] |
| 停止、远端与恢复 | 本机可按成员或房间截止后续投递、取消相关会话。跨机成员需明确寻址，远端不接收群帖图片，停止本地房间不能中断远端已经开始的工作。[停止实现][o-stop] · [官方跨机边界][o-doc] | 第一版继续限定当前 DSH 宿主。用真实回执区分排队、停止请求、已停止和结果未知。普通群、自动协作的停止分别调用已有入口，恢复后也不自动重放未知投递。 |

Orca 的独立群话题适合长期团队并排做几件事，但它伴随每房间成员会话、历史、未读、附件范围和取消传播等成本。DSH 普通群是原生群根日志加成员执行，Supergroup 另有原任务身份和读者。**先允许用户从群里跳回每个真实任务和相关轮次**。待有反复出现的独立讨论需求，再评估原生会话能否承载群话题，届时为旧群、新成员权限与归档单列验证。[现有分层][d-architecture] · [自动协作授权][d-super]

## 四、DSH-Bot 的界面方案

### 1. 对象目录与聊天导航

- **最近对话**已混排 Bot 与群。新增的是普通群与自动协作的区分、身份标签、主聊天的归属和待处理提示。Bot 行用个人头像，群用成员组合头像，名称旁提供文字类型及读屏名称。例：“PR 评审 · Bot”“pr · 普通群”。行尾优先呈现“等你确认”或未读，静止时显示可见的最近活动时间。隐藏、归档和私聊可见范围沿用原规则。
- **点击有固定含义。** 「最近对话」整行直达原会话；「我的 Bots」「群聊」目录整行看详情，行尾「对话」直达会话，保留已交付的习惯。展开箭头只展开，键盘可独立访问。Bot 仅在能证明归属时列「主聊天」及相关工作，群仅列本群任务/活动。历史为空与查询失败分别呈现。[现有目录][d-directory] · [已确认的信息架构][d-ia]
- **搜索和排序。** 搜名称、简介和已知成员信息。沿用置顶和最近排序，可切「需要我处理」。计数和列表来自相同的有权摘要，去重按 Bot/群代际及事项来源。有来源会话的条目回原会话；群回传摘要只有群身份和数量，点击直达该群审核队列，再按权限预览单条。过期待丢弃项可能只能关闭。主页无需读取私聊正文或拉起休眠 Agent。[现有待办][d-pending] · [群待审计数][d-group-pending]
- **宿主边界。** 锁定 rc.2 的公开 `sidebar.panellist` 是图标入口，`sidebar.workspaces` 是单槽。第一版把混排目录放在现有 Bots 页，聊天中用现有会话身份入口与右栏切换上下文。若未来宿主提供可追加的常驻列表槽，再把同一目录呈现在截图对应的左栏位置；不要求替换官方工作区。[已核实的扩展能力][d-slots]

### 2. Bot 右栏与设置

| 页签 | 打开首先看到什么 | 主要动作与来源 |
|---|---|---|
| **主页** | 名称、角色摘要、「等你处理」「正在做」「自动化」。没任务时提供「打开主聊天」；未开启自动化时按配置如实显示。 | 从原有待办、原生交互、后台工作与日程摘要取数。审批跳原请求，缺资料跳具体任务；正在做的条目显示负责 Bot 和最近一次有证据的状态。 |
| **连接与能力** | 分配给这个 Bot 的连接器、工具目录、技能，以及检查范围和时间。 | 连接器区分未配置、未就绪、已就绪和暂不可查。现有能力服务检查驻留主会话，应标「主聊天可见的工具」；从群或子任务打开也保留来源标签。目录可见性与某次调用获准执行分别显示。点「管理连接器」复用现有编辑入口。 |
| **会话** | 主聊天置顶，后面是已有会话、相关任务和队友收发。列表标注「主聊」「群参与」「后台任务」。 | 保留原生 Session 导航和对队友消息的按需授权读取。若只能打开来源群/原任务，就明确写「查看来源」；没有精确绑定时显示原因并走现有恢复流程。 |
| **资料** | 分为「角色说明」「我的记忆」「技能文件」「这项任务的材料」。每项都显示来源、可见范围、能做的动作。 | 角色进入同一编辑器；记忆走现有记忆面板；技能仅编辑 Bot 自有目录里的受管文件；任务材料按原工作和读者打开。在没有任务上下文时提供「选择任务」，不会列出共享工作区的整棵文件树。 |

右上齿轮进入完整配置。一级摘要用易判断的语言，例如“Bot 默认模型 A · 本会话选择 B”“GitHub 已分配 · 连接待恢复”“角色有一份待保存提案”。**以谁的身份执行**只在连接服务公开了可展示身份时给出；其余写“由此连接管理”或“未知”。设置按以下所有权落位。

| 配置 | 谁负责读写 | 界面承诺 |
|---|---|---|
| 名称、头像、一句话介绍、角色、Bot 默认模型 | 现有 Bot 注册表、`dshBot/update`、公开 preset/模型接口 | “一句话介绍”服务于识别，“角色说明”参与行为。记录成功后再显示已保存。角色按既有 live-persona 路径生效；模型分别显示 Bot 默认、会话选择和有回执的实际模型。 |
| 私有/共享记忆、技能 | 现有 memory 服务；原生技能目录与受管文件编辑 | 记忆详情显示归属及有权查看的来源；遗忘走已有预览与确认。技能区区分自有、来自外部目录和当前可见。自有文件写入携带原内容哈希。 |
| 工具限制、连接器、执行审批 | Bot 工具配置、Connector 服务、原生 DSH 审批 | 权限页分别说明“分配了什么”“本次能调用什么”“谁需要批准”。设置页不代替原生许可，也不以配置已经保存推断账号认证成功。 |
| 日程、持续工作、提醒 | 原生日程、现有主动跟进和应用内通知 | 区分已设置、上次实际运行、等待输入、未知。单独显示运行条件；尚无实证的离线唤醒或系统推送保持不可选。 |
| 群模型、岗位、并发与回传 | 群记录及群 owner Remote | 未来普通新轮的配置按“成员在本群的覆盖 → 群默认 → Bot 默认 → 宿主兜底”解释。已受理和排队轮次看该轮冻结配置，已批准跟进和主动任务看其获准的模型快照；只有执行回执能证明实际使用值。群内编辑保留个人默认。 |

兼容旧的右栏跳转：`overview` 指向主页，`tasks` 指向主页的工作区段，`messages` 指向会话中的队友收发，`materials` 指向资料中的原任务材料。旧入口仍可直达原动作。无右栏能力时用同一内容在 Bots 详情呈现，窄屏一次显示一个页面并保留返回位置。[现有右栏][d-panel] · [能力服务][d-capability] · [群模型优先级][d-model]

### 3. 普通群与自动协作

群继续共用既有「成员与分工、协作规则、活动、设置」四页签；群会话右栏保留「材料」。群标题下放**当前默认回答方式**和一个改变它的入口。输入框旁另放**仅针对本条消息的预计接收对象**。用户能分清一次点名与永久改群设置。

创建普通群时，先选已有 Bot、填群名，预览成员和默认回答方式；「成员岗位、群内直发、覆盖模型、并发数」在预览中给摘要，并链接到既有配置。以本群的假设配置为例，`tt` 的岗位是整理意见，「PR 评审」的岗位是找遗漏，默认按岗位选人，同时执行上限是 2。只有一个 Bot 接手时，上限仍显示 2；这说明的是容量，不能据此显示“两位正在回答”。「允许群内直发」旁写清适用成员、群和受众；它控制符合条件的回复发表，工具执行审批仍由 DSH 判断。修改岗位或模型时显示「仅此群」，让用户能区分群内覆盖和个人设置。

| 操作 | 发送前 | 受理后 |
|---|---|---|
| 普通群点名两位成员 | “本轮点名 · 总管、评审”。回复引用另列，避免混淆。 | 用 Host 已存的 `orderedMemberIds`、路由理由和成员执行状态显示实际对象。名单变化时保留草稿，重新核对。 |
| 按岗位自动选人 | 数据齐全且与 Host 使用同一规则时显示预计人选；否则显示“按本群岗位选人”。 | 可展开“按岗位匹配”或“无匹配，由首位成员接手”。不为这句解释再请求模型。 |
| 群外代问 | 显示受托的群内成员、要问的群外 Bot，以及这次准备发送的话题。 | 中转答复和最终回群消息各有回执；点具体一条查看对应已授权内容。不同接收方的正文授权分别处理。 |
| 打开自动协作群，或群类型暂时无法确认 | 自动协作显示任务负责人和原任务；类型未知时提供重试并保留草稿。 | 自动协作沿用原任务、预算与交付地址。类型确认后才开放对应的发送入口。 |

### 4. 文件页如何借，而不破坏记忆与权限

| Orca 文件或目录 | DSH-Bot 给用户的对应入口 | 写入和边界 |
|---|---|---|
| `SOUL.md` | 资料 → 角色说明 | 唯一真源是 Bot 记录。用已有角色草稿、版本冲突提示和保存回执。聊天拟稿与已保存版本分别显示。 |
| `MEMORY.md`、`memory/` | 资料 → 打开我的记忆 → 现有受管列表、来源与变更 | 资料页初次加载仅显示入口；用户进入记忆面板后才走现有含正文列表。群内显示已授权给当前受众的材料或已发布回复。 |
| `AGENTS.md`、`CLAUDE.md` | 高级设置 → 宿主工作区说明 | 沿用 DSH 已有的根指令检测，仅显示存在或未知。它们可能影响共享 Bots 工作区；首版不提供写入或删除功能。 |
| `bot.json` | 设置 → 配置摘要 | 按字段展示已保存的配置和来源。常规编辑走各自服务；复制标识等诊断操作放在高级区。不允许以编辑 JSON 改写身份、审批或记忆读者。 |
| 技能和交付物 | 资料 → 自有技能；资料 → 任务材料 | 技能走已有目录和版本检查。材料只列本任务、已授权的附件或成果引用；无权、已遗忘、已失效分别显示。链接失效时回到材料所有者，不遍历磁盘找同名文件。 |

这里有个结构性差异：DSH 新主聊天使用共享 Bots 工作区，Bot 另有受管 home 与技能目录，旧会话还可能保留原 cwd。一个“打开当前目录”的按钮不能代表“只看这位 Bot 的资料”。用户若确实需要任意项目文件，仍通过现有原生工作区文件入口；未来做独立的项目文件浏览时再验证路径、权限与可见范围。[目录和会话规则][d-architecture] · [原生根指令][d-root] · [任务材料][d-materials]

## 五、原工作台拆分与验收参考

| 阶段 | 可独立交付的改动 | 验收条件 |
|---|---|---|
| **P0 目录与主页** | 组合已有 Bots、Groups、Activity、PendingWork 与群回传计数；复用公开主面板、会话头和右栏。首版以现有只读数据为限。 | 同名 Bot/群、同 ID 删除重建、群归档都不会开错对象。用户一次点击可回含原生审批的会话或正确群的审核队列。目录打开无建会话、模型请求或预览私有正文；断线显示未知。 |
| **P1 配置与资料** | 将已有角色、模型摘要、能力检查、连接器、记忆、自有技能和任务材料接到同一套详情；保留旧页签路由与旧记录。 | 已保存/未保存/未知可区分；两窗口并发编辑保留正确草稿。Bot 默认、会话选择、群成员覆盖各有来源。用户能验证本次角色保存后的下一步请求；已撤权或遗忘的正文不可通过资料页再取。 |
| **P1 群发送解释** | 复用普通群选择器与已存的路由记录。若 Client 缺少准确的岗位/名册快照，先显示模式说明；只有精确预览确有价值时才评估 owner 只读接口。 | 显式点名、`@everyone`、回复、仅点名、轮流、按需兜底及群外转问逐项验证。用户在输入中停留期间发生换人或模型变更，发送按现有 Host 规则复核。群审核不会因看过摘要自动通过。 |
| **P2 独立评估** | 分开评估跨多个会话的任务分支、真正的群话题、周期巡视及跨机 Bot。各自用对应的原生能力做小验证。 | 群话题先证明历史隔离、取消与预算归属；巡视先证明到期回执、冷启动及去重；跨机先证明接收方身份、材料边界与停止回执。只有取得对应证据的功能才进入产品。 |

**兼容与回退。** P0 以既有目录投影与会话地址为准，无领域数据迁移。客户端筛选、页签和折叠属于本地偏好；新增偏好键要能接收缺省值，关闭新视图后原入口可继续使用。P1 的新字段只在必要时作为可选字段增加；旧 Host 缺字段时显示“未知”或回原界面。涉及写入的动作按 Bot 生日与版本、群生日与名册版本、或技能内容哈希复核。读取取消或切换对象后，迟到的回包不能刷新到新的 Bot 或群。

**实现分工。** 目录行由现有 `nativeDirectoryRows` 关联 Bot 主聊天、群摘要与会话活动；`PendingWork` 和 `DirectoryPending` 保持各自数据权限，界面层组合呈现。右栏复用 `registerBotPanel`、`BotRightPanel`、`GroupOverview`，用明确的 Bot/群身份和来源 Session 传递导航。配置仍写现有 Remote；禁止通用的任意路径读写端点。新页签和订阅纳入当前 `ctx.effect` 生命周期，沿用中英 locale 与 `--dsw-alias-*` 主题。需要补充的只是界面归并、状态来源说明和发送前解释；Host 侧只有现成投影无法提供可靠事实时才增量调整。

**实施验收环境。** 在隔离的 DSH rc.2 与日常目标 rc.5 各用同包、模拟模型验证导航、路由和保存后生效。测试重名、双窗口、宿主重启、旧 Host 缺字段、无右栏应用，以及群回传等待期间成员变化。浏览器另验中英、亮暗、桌面和 390px 窄屏；键盘可分开选行和展开，图标有动作名称，焦点返回来源，状态不能只靠颜色表达。记录首屏模型请求数和新建会话数（期望均为零）、从“待我处理”到来源会话或群审核队列的点击数（目标一次），以及错开对象和重复投递数（期望均为零）。

## 本轮证据

- 两张截图由用户提供。本轮只读分析给定 Orca checkout，逐段核对 renderer、群与配置类型、Host 投递、文件生成、运行时读取和项目文档。未启动 Orca 桌面、真实账号或模型。
- 用 Node 与仓库已有 esbuild 在内存直接加载 Orca 的 `botGroupMissing`、`botGroupAudience` 和 `loadedBotMemoryLines`。9 项断言通过：新建一人群被拦、编辑留一人可行、默认指定应答、显式点名覆盖、全员点名、引用中点名不派送、仅点名无目标、全员默认，以及第 201 行记忆不进入索引。其余关于 Orca 的判断来自源码和文档。
- DSH 宿主参考源码不在本机约定目录。本轮公开接口依据项目实际实现、锁定 npm 包公开合同及既有隔离验收记录。上表实施验收条件用于未来版本，本轮只交付方案。

[o-doc]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/docs/site/content/docs/bots/index.mdx
[o-group-row]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/renderer/src/components/bots/BotGroupRow.tsx#L32
[o-bot-row]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/renderer/src/components/bots/BotRow.tsx#L97
[o-chat-tree]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-sidebar-chat-groups.ts#L19
[o-panel]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/renderer/src/components/right-sidebar/activity-bar/right-sidebar-default-activity-items.ts#L52
[o-items]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-item-groups.ts#L40
[o-create]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/renderer/src/components/bots/NewBotDialog.tsx#L318
[o-schema]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-record-schemas.ts#L155
[o-store]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/persistence/loading-store/bot-state/bot-persistence.ts#L119
[o-launch]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-start-options.ts#L8
[o-home]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-home.ts#L155
[o-preamble]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-preamble.ts#L176
[o-turn-context]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-turn-context.ts#L175
[o-memory]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bot-memory-lines.ts#L8
[o-connect]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/docs/site/content/docs/bots/connectors.mdx
[o-settings]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/renderer/src/components/bots/settings-view/BotSettingsRoot.tsx#L101
[o-look]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-look-around.ts#L10
[o-tidy]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-memory-tidy-up-runner.ts#L77
[o-apply]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-memory-tidy-up-apply.ts#L120
[o-group-schema]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-group-record-schema.ts#L108
[o-group-members]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-group-membership.ts#L38
[o-member-session]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-chat-session.ts#L235
[o-mentions]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-group-mentions.ts#L138
[o-delivery]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-group-delivery.ts#L131
[o-reserve]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-group-turn-reservation.ts#L29
[o-group-context]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/shared/bots/bot-group.ts#L158
[o-stop]: https://github.com/stablyai/orca/blob/a3129cf48e04e2a6a65542fce46ad0e0d75b4fc8/src/main/bots/bot-group-stop.ts#L16
[d-role]: ../../packages/dsh-bot/src/client/components/BotRightPanel.tsx
[d-directory]: ../../packages/dsh-bot/src/client/pages/native-directory.ts
[d-ia]: bot-group-detail-ia.md
[d-pending]: ../../packages/dsh-bot/src/client/pending-work.tsx
[d-group-pending]: ../../packages/dsh-bot/src/client/pages/DirectoryPending.tsx
[d-slots]: ../dsh-api-notes.md
[d-panel]: ../../packages/dsh-bot/src/client/bot-panel.tsx
[d-capability]: ../../packages/dsh-bot/src/host/capabilities/service.ts
[d-memory-list]: ../../packages/dsh-bot/src/client/memory-state.ts
[d-model]: ../../packages/dsh-bot/src/host/groups/model-selection.ts
[d-root]: ../../packages/dsh-bot/src/host/memory/root-instructions.ts
[d-main]: ../../packages/dsh-bot/src/host/main-session.ts
[d-continuous]: ../reports/continuous-agent/implementation.md
[d-architecture]: ../architecture.md
[d-group-permissions]: ../verification/group-tool-permissions.md
[d-super]: ../verification/supergroup-collaboration-authorization.md
[d-routing]: ../../packages/dsh-bot/src/host/groups/routing.ts
[d-materials]: ../../packages/dsh-bot/src/client/work-materials.tsx
