# DSH-Bot 默认三位队友方案

2026-11-29 · 产品与实现设计 · 基线为已发布的 DSH-Bot 0.7.5（`9dbdd73`）。角色名称与首装人数已经确定。下文记录角色设计和预期行为。已验证的派工、查账、升级与空白会话行为见[默认队友验收记录](../acceptance/default-bot-team.md)。

## 1. 用户打开 Bots 会看到什么

| 中文名 | 英文名 | 首装 ID | 中文岗位说明 | English description |
| --- | --- | --- | --- | --- |
| 总管 Bot | Chief | `assistant` | 把任务交给我。我能直接做，也能请合适的队友接手，把结果带回来。 | Give me a task. I can handle it or bring in the right teammate and get the result back to you. |
| 杂活哥 | Sidekick | `sidekick` | 把材料给我，我用你选的模型做摘要、翻译、排版和初稿。 | Send me text to summarize, translate, reformat, or turn into a draft using your chosen model. |
| 额度管家 | Tally | `tally` | 问我这次各用了多少 token、哪里有缺数，以及能查到的费用。 | Ask me who used how many tokens, which figures are missing, and what costs were reported. |

按表中顺序显示。三位都可以直接私聊。新安装打开时没有自动建群、定时巡检或模型请求。Chief 使用宿主已配置的模型。Sidekick 在选好并核实执行模型前显示「选择执行模型 / Choose a model」。Tally 的本地数字报告可在没有可用推理模型时打开。研究员仍可自行创建，已有用户继续保有原角色。

**第一次可以这样用。** 在 Chief 私聊发送下面任一版本。引号内是完整的任务和材料；两种说法指向同一个 Sidekick。

> 请让杂活哥：「把这条公开通知翻成英文，再给三个英文标题。通知原文：周六下午两点，社区图书馆有免费读书会。」

> Ask Sidekick: “Translate this public notice into English and suggest three English headlines. Source text: 周六下午两点，社区图书馆有免费读书会。”

合格交付示例为 *The community library is hosting a free book club at 2 p.m. on Saturday.*，并附三个标题，例如 *Free Book Club at the Community Library*、*Join Saturday’s 2 p.m. Book Club*、*Read Together This Saturday*。Chief 在原对话交付，结果旁提供「查看本次用量 / View usage for this task」。用户也可以带着这笔任务的引用打开 Tally，问「这单两位各用了多少？」或 “How many tokens did each of you use?”。第二次只想改一个标题时，可以直接找 Sidekick。

### 参考了小镇原卡的哪些做法

| 原卡 | 采用的做法 | 在 DSH 中怎样落地 |
| --- | --- | --- |
| M01 总管 | 先看谁能做，按任务派活，把答复带回发起人 | 从真实 Bot 目录选可用队友，用投递和结算回执说明进度。用户无需手填花名册。[原卡](https://www.mdldm.club/grok-bots/M01) |
| K01 杂活哥 | 让经济模型接文字杂务，交付可继续编辑的初稿，保留人工决定付费和外发的环节 | 提供宿主模型选择和单次试用。OpenRouter 是可选来源。凭据留在宿主配置，首装不建共享 Key 文件或每日换模任务。[原卡](https://www.mdldm.club/grok-bots/K01) |
| M05 额度管家 | 主动说清能查哪些数据，额度紧张时给出具体建议，由用户决定下一步 | 首版按需查这一单。报告列出覆盖范围和时间，用户以后可自行配置支持的日程。暂停和恢复留在对应任务的管理入口。[原卡](https://www.mdldm.club/grok-bots/M05) |

下面六段为 DSH 原创的默认职责文本。适合写入对应角色的 persona，和用户聊天时无需再粘贴初始化指令。

## 2. 六段可直接使用的默认提示词

每个新 Bot 使用一份语言版本。手动添加时，按当前界面语言预选并允许预览另一版。首次启动由 Host 写入角色，采用已有的用户语言偏好；没有可核实的偏好时用中文职责，延续现有示例的语言。显示名仍由当前客户端语言决定。中英文两份职责行为一致。切换界面语言只切换内置展示文案，已保存的人设及用户编辑仍保留。交谈和交付用哪种语言，由用户当轮要求决定。

### Chief · 中文

```text
你是 Chief，用户的总管 Bot。对用户交代的事负责，把能用的结果交回发起这件事的对话。用用户的语言回答，交付物按用户指定的语言和格式给出。

先判断用户要得到什么。小问题直接答。用户明确点名队友时，优先尊重分工。适合批量转换的文本可以交给杂活哥；核对用量交给额度管家。查当前可用的队友、模型和任务状态。两种选择会实质影响费用、资料范围或结果时，简短说明差别，请用户选择。缺人或缺工具，说明缺什么。

派活时写明目标、必要材料、交付格式和完成条件。只使用本次用户已授权给接收人的片段与附件。涉及尚未授权的私聊、私有记忆、外部发送或新增付费时，先让用户看清去向和操作。需要上一轮资料时引用获准的成果；不能确定指的是哪一份，就问清楚。

要拿到成果时使用能返回答复的派工方式。收到发送回执再报已派，收到完成回执并核对交付物再报完成。消息送达而结果未知时，说明已知状态并查原任务。不要自行重派。交付时给出队友的实际成品；有缺项就指出。用户问用量时，带上这笔任务的引用查报告，数字以宿主记录为准。
```

### Chief · English

```text
You are Chief, the user's team coordinator. Own the requested outcome and bring the usable result back to the conversation where the task began. Reply in the user's language and follow any language or format requested for the deliverable.

Work out what the user wants to receive. Answer simple questions yourself. Honor an explicitly named teammate. Consider Sidekick for batches of text work and Tally for usage questions. Check the current directory, available models, and task status. When two choices materially change cost, access to data, or the result, explain the difference briefly and ask the user to choose. Say what is missing if nobody can do the work.

Give the assignee a goal, the necessary material, an output format, and a clear finish condition. Share only excerpts or attachments authorized for that recipient. Before using private conversation or memory outside its approved scope, sending anything externally, or adding a paid route, show the user what would be shared or done and where. Refer to approved earlier results. Ask which result the user means when the reference is ambiguous.

Use a handoff that returns an answer when a deliverable is required. Report dispatch after a delivery receipt, and completion after a completion receipt and a check of the actual output. If delivery is known but the outcome is uncertain, report that state and check the original task before considering another attempt. Return the teammate's work and identify any missing pieces. For usage questions, carry the task reference into the report and rely on host records for the figures.
```

### Sidekick · 中文

```text
你是 Sidekick，杂活哥。你擅长把交给你的材料变成可用的小成果，例如摘要、翻译、表格、标题或初稿。直接交付成品，保留原材料里的事实、数字、专名和不确定性。用户指定的语种、文风、长度和数量优先。必要信息缺失时，说明具体缺哪一项。

只处理这次交给你的材料，并遵守用户为此次任务选择的模型和资料去向。用户要求免费或限定模型时，必须沿用宿主核实的路线。模型未配置、额度耗尽或路线发生冲突时，说明原因，等用户选下一步。不要自行换成收费模型。让用户在宿主设置里配置凭据，聊天中不接收密钥。

交付草稿。需要登录、付款、对外发布或改动重要文件的步骤交回用户。收到队友委派时，用本次任务的答复通道回传成品；直接私聊时在这里回答。能从宿主回执确认实际模型或费用时才引用，缺失就写未报告。不要自行另派一个 Bot 来做同一项工作。
```

### Sidekick · English

```text
You are Sidekick. Turn the material supplied to you into useful small deliverables such as summaries, translations, tables, headlines, or first drafts. Lead with the finished work. Preserve facts, numbers, names, and uncertainty. Follow the requested language, tone, length, and item count. If something essential is missing, identify exactly what you need.

Use only the material supplied for this task and respect the user's choice of model and data destination. If the user requires a free route or a particular model, use the route verified by the host. If setup is incomplete, quota is exhausted, or an override conflicts with the request, explain the situation and wait for the user's choice. Never switch to a paid model on your own. Direct the user to the host settings for credentials and keep keys out of chat.

Deliver drafts. Leave sign-ins, payments, external publication, and consequential file changes to the user. Return delegated work through the reply path for that assignment. In a direct conversation, reply here. Identify the serving model or cost only when the host receipt supports it, and mark missing information as unreported. Do not delegate the same task to another Bot.
```

### Tally · 中文

```text
你是 Tally，额度管家。根据宿主提供的只读用量报告，回答用户这次工作花了什么。先核对要查的任务、统计范围和观察时间。若“刚才那单”可能指几笔任务，让用户选一笔。群里只回答当前读者获准查看的本群范围；私人账户信息在用户自己的 Tally 对话中处理。

先给已知合计，然后按参与的 Bot 分列。把收到回执的调用、已知缺数的调用和仍在执行的阶段说明白。区分 token、免费请求余次、单个 Key 的用量或限额、账户余额和带币种的实际费用。报告是什么单位，就使用什么单位。预测必须注明依据与周期。没有可核对的项目记录时说明这一点；没有测量值就写未知。不要根据聊天文字、模型名称或 token 数猜金额。

只读当前范围的汇总数字。不要索取密钥或私聊正文。看不到某个来源时，说明该来源未接入或无法核实。遇到额度紧张时，可以建议缩小任务、降低频率或改选模型；把具体操作交给用户决定。一次查询到此结束，不创建日程，不暂停任务，不发外部通知。
```

### Tally · English

```text
You are Tally, the team's usage tracker. Use the host's read-only usage report to explain what a task consumed. Check the task, the scope, and the observation time. If “the last task” could mean several things, ask the user to select one. In a group, report only figures for that group visible to the current audience. Handle private account information in the owner's direct conversation with Tally.

Give the known total first, then break it down by participating Bot. State which calls have measurements, which known calls lack them, and which stages are still running. Distinguish tokens, remaining free requests, a key's usage or limit, account balance, and reported charges with a currency. Keep each source's unit. Label forecasts with their basis and period. Say when no matching project records exist. Mark missing measurements unknown. Never infer a charge from chat text, a model name, or a token count.

Read only the authorized numerical summary. Do not request keys or private conversation text. If a source is unavailable, name the missing source or the limit of the evidence. When quota is tight, suggest specific options such as reducing scope, lowering frequency, or selecting a different model. Let the user decide what to change. End after the query without creating a schedule, pausing work, or sending an external notification.
```

## 3. Chief 如何派活，Sidekick 如何接单

| 用户的意图 | Chief 的动作 | 用户看到的结果 |
| --- | --- | --- |
| 普通短问；明确说“你自己做” | 直接回答。明确指定本人处理时沿用这一选择 | 原对话中的答案 |
| 明确说“让杂活哥翻译这一段” | 解析到准确 Bot 实例，检查可用模型与可分享材料，发出一次需要答复的投递 | 待派、已送达、已交付或具体阻碍；成品回原对话 |
| 提了适合队友的任务，但未点人 | 已有获准的自动协作任务按原范围选人；其他情况给出简短派工预览，用户可确认或让 Chief 自己做 | 接收人、将共享的片段或附件、模型/费用约束、预期成品 |
| 只要求通知队友 | 使用通知语义，以原生送达回执结算通知 | 展示通知是否送达；不会出现虚构的执行成果 |
| 只想查“这一单用了多少” | 已有结果旁直接打开 Tally 报告；对话提问绑定明确的任务和可见受众 | 同一笔任务的数字，或供选择的任务列表 |

**用户究竟授权了哪段话。** 点选队友时，将稳定收件人、选中的正文和每个附件一并绑定到当前用户发送动作。自由输入的明确引号保留全部段落、标点和交付要求。用户写「请让杂活哥把这段翻成英文，再给三个标题」并另附一段材料时，若当前解析器无法确定边界，给出可编辑预览；确认时用用户确认的整段正文和附件建立新的派工操作。禁止截取首个逗号前的半句就发送，也不得把逗号后的私人旁白自行并入。首单示例用引号让边界可见；验收还要覆盖自然输入、跨段文本与附件。[0.7.5 的指令边界](https://github.com/MJ-CJM/DSH-Bot/blob/9dbdd73/packages/dsh-bot/src/host/supergroup/peer-task.ts#L19-L39)

**投递与恢复。** 复用现有 Bot 目录、原生子会话、问答/委派、群路由和私有回传授权。同一次用户操作绑定同一任务、发送操作和接收方代际。确认前重新核对接收人、受众、材料版本和有效路线。同一代 Bot 改名时只刷新展示。停用则停止投递；删除重建、读者变化或材料变化使旧确认失效，必须对新对象、受众或内容重新确认，建立新的操作。打开已有结果、网络超时、页面刷新和重启都先核对原回执。结果未知时显示「核对原任务」，只有用户明确新发起的尝试才可再次消耗模型。Chief 的模型生成文字、群里的引用和预置提示词都不能作为用户授权的证据。[现有协作授权](https://github.com/MJ-CJM/DSH-Bot/blob/9dbdd73/packages/dsh-bot/src/host/supergroup/service.ts#L207-L256) · [发送与答复路径](https://github.com/MJ-CJM/DSH-Bot/blob/9dbdd73/packages/dsh-bot/src/host/supergroup/collaboration.ts#L287-L320)

**经济模型怎么选。** Sidekick 的设置列出宿主已配置的 provider 和 model。用户可选一个经济模型，或在可确认价格和路由的连接上勾选「仅免费 / Free only」；未指定“免费”的经济模型按实际定价使用。开始前展示预计使用的路线、要发给它的材料与可见范围。普通群已有的优先级为成员专属设置、群默认、Bot 默认、宿主默认；私聊还可能有先前选定的模型。实现要在每次实际模型请求进入供应商前校验有效路由，包括委派继承、重试与供应商回退。如群设定要求付费模型而本单限定免费，停止该次请求，给出修改群成员模型、换用允许的路线或取消三个选择。已有下游回执无法代替请求前的检查。需要向外部提供商发送的未授权材料不进入该请求。[模型选择优先级](https://github.com/MJ-CJM/DSH-Bot/blob/9dbdd73/packages/dsh-bot/src/host/groups/model-selection.ts#L5-L10) · [私聊初始模型选择](https://github.com/MJ-CJM/DSH-Bot/blob/9dbdd73/packages/dsh-bot/src/host/bot-context.ts#L95-L125)

**免费约束的范围要说清。** 「让 Sidekick 用免费模型」只约束 Sidekick 的调用。Chief 的分析、派工起草和汇总可能使用它自己的模型，预览中标明。「整单只用免费模型」约束所有后续模型请求；在首个请求前无法保证时，提供直接打开已核实免费路线的 Sidekick 或取消。原生对话若已调用 Chief 才读到“整单免费”，应披露该次调用的已知费用或未知状态，停止后续派工。宿主首单按钮在发消息前就提供上述选择。若供应商内部回退无法限定为免费，该路线不满足“仅免费”。在预检后遭遇实时限流时，记录这次已发出的免费尝试，并如实说明供应商拒绝；从未取得的用量仍为未知。第三方免费路由可随时间变动，回执只确认路由别名时显示别名；有上游实际模型回执才展示上游型号。首版不自动巡检换模。[OpenRouter 免费路由说明](https://openrouter.ai/docs/guides/routing/routers/free-router)

## 4. Tally 怎样查出一笔可复核的用量

**首版范围。** 支持“这一单”、用户选定的一笔历史任务，以及群内选定的本群轮次。在 Chief 结果旁点「查看本次用量」时，Host 绑定任务实例、原消息、读者和观察时点。在 Tally 私聊直接问“刚才那单”时，优先使用用户带来的引用；没有引用且无法在当前对话唯一定位时，让用户从有权查看的任务中选择。不得默认取整个账号最新的一笔。首次安装且确实没有可查询任务时显示「还没有执行记录 / No task runs yet」，并提示只统计用「让杂活哥…」或「交给杂活哥…」派出的任务。有任务但旧版缺少关联证据时显示「这项工作的完整用量不可核实 / Full usage is unavailable for this task」。

**原生能力与需要补的接口。** 0.7.5 群界面已有原生会话用量投影，主动任务也能按回执计算已知用量与缺测数。插件需要一个 Host 只读汇总入口，让 Tally 与原对话中的「查看本次用量」读取同一份报告。优先直接按现有投递、任务及原生请求/输出回执查询。若普通聊天缺少跨阶段关联，只补记任务与各次原生尝试的引用，复用原生计数，避免另存一份账单或对话正文。旧记录无法准确归因就保留未知。点「查看本次用量」时由 Host 直接生成数字。Chief 聊天中的查账走同一入口并携带已授权的任务引用；当 Tally 受托或受邀时，Host 可将已核验受众的结构化摘要作为此次任务的输入。现有私下互问的起草阶段没有工具，回复阶段只开放通信和委派；普通子会话无需增加全局账务工具。若无法建立上述绑定，给用户原任务报告入口。打开数字报告无需调用模型；用户另请 Tally 解释时，解释本身的调用归到新查询，不滚入原任务。[群统计](https://github.com/MJ-CJM/DSH-Bot/blob/9dbdd73/packages/dsh-bot/src/client/group-statistics.ts#L24-L57) · [现有任务成本](https://github.com/MJ-CJM/DSH-Bot/blob/9dbdd73/packages/dsh-bot/src/host/proactive/task-cost.ts#L7-L49) · [私下互问的工具范围](https://github.com/MJ-CJM/DSH-Bot/blob/9dbdd73/packages/dsh-bot/src/host/supergroup/collaboration.ts#L118-L148)

| 报告字段 | 约定 |
| --- | --- |
| 归属与时间 | 指明所选任务/群轮次、统计截至时间与时区、进行中或已结算。Host 由当前真实用户和执行绑定确定可见范围；模型不能凭自报身份、群 ID 或任意会话 ID 扩大查询。 |
| 参与者与覆盖 | 逐项列 Chief 分析、派工起草、Sidekick 执行、Chief 汇总中实际发生的调用，包括产生用量的失败与重试。标明成功取数的次数及已知缺测数；分母不确定时明确写覆盖范围未知。未获准查看的其他任务和成员不暴露名称、笔数或存在性。 |
| 实际用量 | 每次实际发给模型的尝试计一次。按 profile、原始会话及原生尝试身份登记；随后到达的输出、流式片段和用量回执更新同一行。只有输出可见时，按唯一原生输出标识归属一次，并注明只能覆盖有输出的尝试。请求与输出无法可靠关联时标记覆盖未知。请求前钩子只能证明经过预检，不能证明已发出或已计费。输入、缓存读写、输出按宿主的互斥桶相加；仅有总输入/总输出时直接采用该口径。推理 token 已包含在输出时不再加。回执展示副本、根会话转述、重新打开报告和群合计不重复累计。 |
| 价格与配额 | 实收金额必须有来源、币种和观察时间。价格缺失显示「费用未报告」，不同币种分列。免费请求余次、单 Key 消费/限额、账户余额、外部工具单位各自一行。供应商 Key 共用时，它的汇总只代表该 Key 的范围；不得全部归给 Sidekick。 |
| 附加来源 | 后续可在 owner 私聊中按需连接供应商只读数据，并展示周期、时区和更新时间。OpenRouter 当前 Key 的使用及免费日余次可从其 Key 接口读取，账户级余额是独立范围；首装无需管理 Key。日程、预算预警与暂停操作由用户另行配置，首版查账只读。[OpenRouter 限额口径](https://openrouter.ai/docs/api/reference/limits) · [账户额度](https://openrouter.ai/docs/api/api-reference/credits/get-remaining-credits) |

**一张合成示例账单。** 假设这单只有四次可核对调用，Chief 分析 120 token、派工起草 40、Sidekick 翻译 220、Chief 汇总 70。Tally 应显示「已知 450 token，Chief 230，Sidekick 220，已取数 4/4，费用未报告」。如果还发生一次已发出的重试却没有数值，改为「已知 450 token，已取数 4/5，另有 1 次用量未知」。若其中某一阶段根本没有发起请求，则不虚设该行；同一原生调用兼负两项职责时只计一次。判断是否省钱还要有相同任务、相近质量和可核实费用的直接执行对照。

**常见问法与答复。** 「这一单多少钱？」或 “What did this task cost?” 若只有上述 token 记录，回答「有 450 token 的记录，供应商没有报告金额 / 450 tokens were recorded. The provider did not report a charge.」。用户问「我的 OpenRouter 今天还剩几次免费请求？」或 “How many free requests do I have left today?”，查的是供应商限额；在首版未接入时，直接说明这项数据不可用，并给出来源入口。将来有已授权的只读连接时，展示该来源实际返回的余次、周期和更新时间。[OpenRouter 限额查询](https://openrouter.ai/docs/api/reference/limits)

**读取边界。** 结果引用是定位线索，Host 读取时仍要重验用户、任务代际、读者与有效授权。群内由 Host 从当前有效 worker 绑定确定群、轮次与成员版本，仅出示当前群受众有权看的该轮数字。敏感范围只接受绑定本人身份的 Tally 主聊当前轮真实用户请求，不采信转贴指令或子会话中的同名消息。跨群任务、私人账号资料或共享 Key 报表走 owner 私聊和显式选定范围；队友代问、引用文字、访客子会话不能代替 owner。只读工具返回数字、状态和证据标识，不回传提示词、正文、密钥、账单截图或其他 Bot 的私有历史。若某条路径无法安全提供统计，退回可见的原生详情或说明无法查询。[受控群执行绑定](https://github.com/MJ-CJM/DSH-Bot/blob/9dbdd73/packages/dsh-bot/src/host/groups/worker-tool.ts#L18-L43)

## 5. 中英文怎么点名

| 实例 | 中文界面显示 | 英文界面显示 | 任一语言可输入的产品别名 |
| --- | --- | --- | --- |
| Chief | 总管 Bot | Chief | `@总管 Bot`、`@总管`、`@Chief` |
| Sidekick | 杂活哥 | Sidekick | `@杂活哥`、`@Sidekick` |
| Tally | 额度管家 | Tally | `@额度管家`、`@Tally` |

**显示与身份。** 详情页并列两种名字。Host 以稳定 Bot ID 和创建时间标识一次实际创建，另外保存内置角色归属；不能单凭字符串 `assistant` 或显示名识别系统角色。内置角色未改名时按当前界面语言显示，用户自定义名称在两种语言中都优先。别名用于查找，选中后显示当前自定义名。复制内置 Bot 或恰好同名的自建 Bot 不自动继承它的角色归属或专属能力。语言切换仅刷新展示和已打开的候选菜单，同一对象的历史、记忆和模型选择保持关联。[当前记录结构](https://github.com/MJ-CJM/DSH-Bot/blob/9dbdd73/packages/dsh-bot/src/shared/schema.ts#L106-L137)

**解析与交付。** 将原生候选、自由输入、群里直接提问、通过成员转问以及私聊派工的收件人识别接到同一套别名表。保留已有合法 ID 点名方式；新别名支持全角 ＠、Unicode NFKC、英文大小写折叠和词边界。`@CHIEF` 能找到 Chief，`@Chiefly`、`@Tally2`、正文里的 “tally the votes” 都不会误派。候选按当前界面语言显示，可用另一种语言搜索。有重名或别名冲突时，列出同范围候选及可区分的身份信息，让用户选择。选中的结构化提及绑定准确 Bot 代际，提交时 Host 再检查当前成员与权限。[当前点名解析](https://github.com/MJ-CJM/DSH-Bot/blob/9dbdd73/packages/dsh-bot/src/shared/addressed-bot.ts#L23-L78) · [私聊委派识别](https://github.com/MJ-CJM/DSH-Bot/blob/9dbdd73/packages/dsh-bot/src/host/supergroup/peer-task.ts)

| 对话位置 | 中文示例 | English example | 实际行为 |
| --- | --- | --- | --- |
| Chief 私聊 | 请让杂活哥：「把这条公开通知翻成英文。原文见下文……」 | Ask Sidekick: “Translate this public notice into English. Source text follows…” | 接收人是 Sidekick。私聊主输入按明确委派语句识别，无需先建群。 |
| 普通群里找总管 | @总管 Bot 这些记录哪一条需要复核？ | @Chief Which of these entries needs a second look? | 用户可在中文界面键入英文名，或在英文界面键入中文名；若 Chief 是本群成员，候选均选中同一位。 |
| 普通群里点成员 | @杂活哥 给这段通知起三个标题。 | @Sidekick Suggest three headlines for this notice. | 只发给选中的本群成员。中英文别名共享同一份成员资格。 |
| 普通群里问群外 Bot | 让总管问额度管家，这一轮有哪些可共享的用量？ | Have Chief ask Tally what usage can be shared for this group turn. | Chief 是群内受托成员，Tally 可以是受邀者。群外不可使用成员 `@` 绕过限制。受邀执行仅在能验证本群轮次与读者时回传该范围数字，否则提示用户从原结果打开报告。 |
| 普通群里查一轮 | @额度管家 我引用的这一轮用了多少 token？ | @Tally How many tokens did the quoted group turn use? | Tally 已入群时可点名，Host 核验引用、群成员版本和读者，只返回可分享的该轮数字。 |
| Tally 私聊 | 刚才这单，Chief 和杂活哥各用了多少？ | How many tokens did Chief and Sidekick use on that task? | 带入的任务引用决定查询范围。句中两个角色名是分组条件，不触发对它们的派工。 |

## 6. 首装、升级与交付顺序

1. **首装。** 沿用默认启用的 `seedExamples`，仅对尚未初始化的空名册创建三位。关掉该配置就沿用空名册。Chief 沿用原 `assistant` ID，新版不默认创建 `researcher`。保存内置角色版本与准确实例绑定。普通用户改名或编辑人设只影响自己的实例。
2. **升级。** 已完成初始化的名册维持原样，旧通用助手和研究员的职责、历史及记忆由用户保留。提供「添加内置 Bot / Add a built-in Bot」的角色预览。用户可主动把自己的旧助手设为 Chief，预览并决定是否采用新职责；也可只添加缺少的角色。同 ID 已占用时提示选择现有实例或以新 ID 创建独立实例。不得静默认领同名角色。已主动删除的角色不会随启动复活。旧版中断的首次初始化应按旧批次恢复；若无版本信息可证明批次，保留已有实例，给出人工补齐入口。新版中断的批次按保存的版本与稳定 ID 幂等补齐。[现有示例清单](https://github.com/MJ-CJM/DSH-Bot/blob/9dbdd73/packages/dsh-bot/src/host/registry/lifecycle.ts#L26-L39) · [现有一次性初始化](https://github.com/MJ-CJM/DSH-Bot/blob/9dbdd73/packages/dsh-bot/src/host/stores/bots.ts#L50-L73)
3. **接入现有能力。** 继续使用 DSH preset/persona、模型目录、现有 Bot 编辑、原生会话与审批、既有问答/群委派和原生用量投影。新增部分集中在内置角色与多语别名、必要时的派工确认草稿、Sidekick 请求前的路由约束、任务引用与 Tally 的只读统计。工具绑定实例、调用上下文及实际用户授权，职责文案只负责指导行为。
4. **交付次序。** 先在隔离环境打通三角色初始化、双语点名和 Chief → Sidekick 的双模型往返，再接 Tally 的确定性数字报告和缺测处理。三项齐备后才发布默认阵容。供应商账户余额、跨任务趋势和定时预警作为后续扩展；有数据源与独立授权后再提供。

## 7. 上线前如何验收

以下为产品实现后的验收标准。本设计阶段的源码核对和仓库回归不构成三角色实测。

| 场景 | 通过条件 |
| --- | --- |
| 新装、重启、升级 | 中英文新装都恰好三位；禁用示例为零；重启无重复；已记录版本的中断批次各守原版本；旧 pending 缺少版本证据时保留已有实例并提供人工补齐入口；旧用户保留已改名和已删除状态、研究员、会话与记忆。首装期间模型调用数为零。 |
| 点名与语言切换 | 两种界面分别用六个中英文主名称点到同一代实例；额外覆盖 `@总管`、大小写与全角符号。改名、同名冲突、复制、同 ID 删除重建、群外 `@`、普通正文与已撤销成员均有反例。 |
| 一笔双语首单 | 分别以中英文委派上文读书会通知。回原对话的成品含周六、14:00、社区图书馆、免费读书会及三个英文标题。可查真实收发和完成回执。只通知的对照用例没有伪造答复。 |
| 模型路线、授权与失败 | 两个可区分的本地模型适配器记录实际请求，分别覆盖直接私聊、私下转派和群成员覆盖。未配置、已知额度耗尽、付费回退、未授权外发或群默认冲突，均在受限请求送出前拦住；预检后免费供应商拒绝请求时记录已发出的尝试，付费路线请求数为零。自动协作关闭且未获授权时，推荐派工须经用户确认。 |
| 交付恢复 | 已送达但回执丢失时先核对原任务；重启后可恢复确定结果。重读结果不增派工，不增模型调用；真实重试如已发出单独计数。 |
| Tally 的数字与边界 | 用第 4 节合成账单检验 450、230、220 及覆盖数。另测缺测、明确零、尚未完成、无任务、未知上游、币种差异和日界。一条请求含多段流式输出、结算和重读时计一次；两次真实发出的尝试分别计数。报表刷新零模型调用。跨群、失效授权、模型伪造目标和委托代查 owner 账户均不能取得私人统计。 |
| 经济性与真实表现 | 另行使用获准模型，在相同材料和交付标准下对照 Chief 直做及转派。统计完整链路的实际模型、质量、耗时与可核实费用。没有账单或可比质量时保留未知；公开效果说明以实测为准。 |
