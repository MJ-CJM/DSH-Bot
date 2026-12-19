# 普通群执行引擎验收

本轮定稿采用 Bot 级执行引擎，替代此前按消息手动指定执行器的主流程。

| 阶段 | 行为 | 验收方式 |
| --- | --- | --- |
| M1 | 普通群默认跟随 Bot，群或成员指定 DSH 模型优先 | 设置研究员为 Codex，在群中直接点名。设置群模型后确认使用 DSH |
| M2 | 私聊和每个群成员各自独立，原群消息链路收发 | 私聊设置标记，在两个新群分别追问，核对不同 thread ID |
| M3 | 原生输入框首次授权，回复署成员名，移除独立派工面板 | 只输入成员与问题，观察普通消息和执行详情。历史派工从群动态查看 |
| M4 | 指定单个成员可单轮写入，普通 DSH 成员支持只读单次委托 | 对临时目录的分页函数执行修改，复核测试与文件摘要。重复相同 operationId 只发一次 |
| M5 | 归档、切回 DSH、权限变化和空闲超时回收线程 | 检查进程、投递记录、成员与群隔离，拒绝失效授权 |

## 隔离验证

DSH 0.3.0-rc.1 隔离 Host，Codex 与 GLM。私聊使用 DAHLIA982，群 A 只答出本群 MAPLE672 与角色 GREEN6，私聊标记返回 UNKNOWN。连续追问共用线程，原生 DSH 成员正确接续群内标记。对原生成员显式单次委托返回 THISTURN17，群 B 返回 NONE。6 次发送各重复同一操作号，得到 6 个投递、6 条成员回复。缺少授权与伪造 scope 均拒绝。群 A 改成可写后换线程并正确修改 check.py，独立 Python 断言通过。线程复用、换权限、归档、超时、未获准发布的结果清理另有自动化测试。

## 日常 DSH 客户端回归（Computer Use）

使用既有 Codex 登录和 DSH 原生模型。安装在 desktop profile 中的 dsh-botgroup 0.7.10 本地包 SHA-256 为 `f17fe4d71ead59ce9addadbdb579fa7c2954a8a060df896c93c0074d08556a05`。已保留部署前备份。系统目录选择器在此次自动化中未返回路径，新增「选择工作区 → 手动输入路径」后完成验收。

- PASS 单聊。研究员只带入角色，在 Codex 私聊回复「研究员 NOVA726」。群里只知道 PINE613，对私聊代号答 UNKNOWN。回到私聊追问，得到 NOVA726 UNKNOWN。
- PASS 普通群「引擎验收 1214 · 分页」。7 轮各有一条成员投递。6 次完成并回传，1 次主动取消且无输出。研究员用 Codex 回答，通用助手用 DSH 正确接续。写权限变化前后使用三个独立的 Codex 群线程。
- PASS 临时项目。4 个用例修复前 1 个失败。单轮授权后只修改 pagination.py，测试与回执摘要不变。研究员给出 4 通过、0 失败及正确回执 DSH-GROUP-b7fe1ee2。独立运行 `/usr/bin/python3 -B -m unittest -v` 4/4 通过。下一轮恢复只读且正确回答测试数与群标记。
- PASS 切回 DSH。私聊和群聊对应的 desktop Codex 子进程均退出，绑定清空。原生研究员接着回答 4 和 PINE613。再显式单次委托，点击「停止整轮讨论」后显示已取消，后续原生回答正常。再次检查 desktop 的 Codex 子进程为 0。
- 限制。Codex 外部线程并非 DSH 原生子会话，原生用量统计可能显示「统计记录不可用」。未实测多小时常驻的内存走势。超时、归档释放与模型覆盖优先级为单元测试覆盖。
- 检查。首轮 `scripts/pnpm check` 333 文件通过，3189 项通过，3 项预期失败。最后增加手动输入目录后，重新构建、类型检查、lint 及 37 个相关文件的 426 项测试通过。lint 有警告。文档链接和 git 空白检查通过。

## 本轮改动范围

- 群交付和线程管理涉及 src/host/groups 下的 engines、turns、turn-runner、concurrent、messages、state、roots，另有 host/external-dispatch 的 service、status-query 以及 registry-config。
- 协议涉及 src/shared 下的 group-engine、groups、codex-chat-task、external-dispatch。
- 界面涉及 src/client/components 下的 GroupsPanel、GroupCodingTask、GroupOverview、GroupTimeline、GroupTurnExecution、MainChatEngine，另有 groups.module.css 和中英文 locale。
- 自动化测试涉及 tests/group-engines.spec.ts 和 tests/client/group-create.spec.tsx。文档涉及本验收记录、dsh-api-notes.md 和旧方案 group-codex-inline.md。
