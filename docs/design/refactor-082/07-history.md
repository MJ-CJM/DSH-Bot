# 07　只打开一条群消息，为什么取回了一万轮记录

**先把发送回执从历史列表里分离，再给轮次和投递分页。** 否则一次已送达但丢了响应的请求，可能因为翻出了当前页而被误判为从未发送。

## 重构工作树的实现和复测

旧版 `view` 和严格解码器保留。新客户端使用独立的 `operationReceipt` 和 `historyPage`。表中是同一次 Vitest 运行里，对同一套简化数据分别调用两个接口的结果。新接口的字节数包含分页元数据。两个接口都取 1 条消息，投递数均为 0。

| 合成轮数 | 旧接口返回轮数 | 新接口返回轮数 | 旧 JSON 字节 | 新 JSON 字节 |
|---:|---:|---:|---:|---:|
| 100 | 100 | 1 | 8,936 | 499 |
| 2,000 | 2,000 | 1 | 181,044 | 516 |
| 10,000 | 10,000 | 1 | 917,048 | 521 |

**读取和重试如何工作**

- `host/groups/operation-receipt.ts` 在群队列中核对群代际、原请求摘要、持久轮次和补充记录，并与内存索引逐项比对。已受理返回轮次及必要的投递 ID。同号改正文返回冲突。恢复中、记录矛盾、补充仍在投递中或结果未知时保留原编号。只有确认没有记录才返回未受理。
- `client/group-operation.ts` 和 `client/components/GroupsPanel.tsx` 先核对未确认的原请求。已经确认受理的重试直接使用回执。用户修改了草稿或接收对象时提醒复核，避免把回执核对变成第二次发送。新宿主的回执查询失败、接口中途撤下或返回其他群的数据时，不换号、不重发。旧宿主保留原请求重试和完整 `view` 核验。自动组队继续使用自己的受理回执。
- `host/groups/history-page.ts` 和 `host/groups/messages.ts` 按群代际、消息序号上界和排他游标分页。每页最多 200 条消息或轮次，超过 200 条投递按 ID 续取。群摘要保持实时。查询可单独定位消息或轮次，也可读正在执行与待批事项、任务目录或发送路由。与原视图共用来宾和外部执行器脱敏，任务账本只按主人权限返回。
- `client/group-history.ts` 和 `client/groups-state.ts` 分别读取最近消息、运行中和待批事项，原生会话内相邻的旧消息合并读取。任务目录和整群统计按需获取，引用按消息 ID 查找。`GroupMaterials.tsx` 增加「读取更早消息」，未加载完不显示空资料，成员版本变化后丢弃已翻出的旧页。旧宿主没有新方法时回到原接口。读取失败或结果身份不符时不把错误解释成空页。

在新工作树根目录执行以下命令即可复测。

```sh
DSH_HOME="$PWD/.dsh-dev" pnpm_config_verify_deps_before_run=false scripts/pnpm --filter dsh-botgroup test \
  tests/group-history-page.spec.ts tests/group-operation-receipt.spec.ts \
  tests/client/group-history-page.spec.tsx --silent=false --reporter=verbose
```

三份专项文件 15 项通过。另一次包括这三份的群聊相关回归共 17 份文件、290 项通过。证据范围如下。

| 场景 | 本轮验证内容 |
|---|---|
| 丢响应和重启 | 隔离 JSON 存储写入旧格式的主消息和补充记录，再加入 204 轮并关闭重开。重试两类请求均复用原记录，没有新写入。模拟断线、接口缺失和结果未知，用户再点发送仍只有一次发送调用 |
| 跨页和权限 | 读页中插入新消息，旧页顺序稳定，摘要反映最新序号。205 轮和单轮 205 条投递能分批合并。逐项对比新旧接口的主人任务账本、普通访问者可见内容、来宾和引擎脱敏 |
| 引用和资料 | 旧引用按消息 ID 一次定位。打开附件复核群、消息、附件三项归属。jsdom 组件可翻出早期输入和已发布结果，成员变化后不再展示旧页。只有 Bot 回复可见时仍可搜索到早期缺少输入序号的任务 |
| 审批 | 新页保留页外运行中的任务和未发布项，检查计数时不读私有正文。成员版本变化后该条退出有效待批计数，保留失效记录供原有关闭流程使用 |

**仍有成本。** 当前限制了返回规模。Host 仍扫描原生事件快照，核对回执时遍历持久轮次。打开完整目录、查找旧标题或查看整群统计仍需多批读取。三组字节数来自简化对象直接序列化，不能用于推算真实网络流量、桌面渲染速度或模型成本。上述组件测试和隔离持久层测试没有覆盖正式桌面、真实模型或新旧版本之间的真实跨进程通信。

## 原始基线实验

在 `main@e9c7710` 的隔离副本运行临时 Vitest 用例，3 组断言通过。每轮构造一条用户消息，除首条外都引用上一条。直接调用 `GroupMessages.view(key, { limit: 1 })`，按 UTF-8 统计返回对象序列化成 JSON 后的字节数。

| 合成历史轮数 | 返回消息 | 返回轮次 | 返回投递 | JSON 字节 |
|---:|---:|---:|---:|---:|
| 100 | 1 | 100 | 0 | 8,936 |
| 2,000 | 1 | 2,000 | 0 | 181,044 |
| 10,000 | 1 | 10,000 | 0 | 917,048 |

这里测到的是**返回数据规模**。夹具只含简化轮次，没有真实投递、文件、任务索引或审批。实验没有经过 Remote 编码、网络、桌面渲染或模型调用，不能据此推算传输量、耗时或卡顿程度。三组通过只证明旧行为可复现。

## 为什么不能直接截断数组

以下行号固定在原始基线 `main@e9c7710`，源码路径相对 `packages/dsh-bot/src/`。

- `host/groups/messages.ts:28–95,173–214` 先取全群轮次，用它们关联原生事件、上传来源、访客和转问回执。只有 `messages` 最后按 `beforeSeq` 和 `limit` 截取，`turns` 与 `deliveries` 仍按全量投影。摘要还要给出全群最新消息、未读、运行中和待批数量。主人视图可能另带任务索引。
- `client/components/GroupsPanel.tsx:1354–1365,1404–1435` 在重试和冲突处理中查遍轮次及补充消息的操作编号。若换成单页，页内查不到旧编号不能证明从未受理。`client/groups-state.ts:300–311` 查引用时还会逐页请求整个视图。
- `host/groups/turns.ts:81–118,578–589` 已按群身份、操作编号和请求摘要去重。补充消息还要区分已接受与结果待核对。应当复用这份持久事实。

## 原设计的改造顺序与放行条件

1. **先增加只读查询 `operationReceipt`。** 在群队列内复核身份、群 ID 和创建时间，按原操作编号查主轮次和补充记录。返回最小状态、轮次及必要的目标标识。查询失败、恢复中或索引不全均返回待核对。只有权威记录确认缺失才显示未受理。已受理沿用原回执，同号不同正文拒绝，未知不得自动换号重发。原始提交仍执行完整幂等检查。自动组队继续使用自己的受理回执。
2. **再新增分页接口。** 保持旧 `view`、严格解码器及结果语义。新客户端先判断能力，旧宿主走旧路径。新页按群代际、固定快照上界及排他游标加载，轮次只取页内关联项，过多投递再分批。全群摘要、活跃执行、任务目录与待批事项独立获取。先限制返回量，再评估按序号维护可重建索引，单纯截断响应仍会扫描历史。
3. **最后验证跨页行为。** 下表全部满足后再切换默认读取路径。若需回退，恢复旧读取入口，保留受理记录。

| 场景 | 最低回归要求 |
|---|---|
| 重试、补充和重启 | 首次写入成功后丢响应，插入多页新消息再查。主消息、补充都只投递一次，同号变更内容冲突，未知状态不重放 |
| 已读、任务和页面大小 | 旧页仍显示全群最新序号。插入新消息不重不漏。旧任务可搜索。固定页大小时，增添无关历史不会增加返回的轮次与投递数 |
| 附件与群资料 | 旧附件核对群、消息、附件三项归属。资料能翻到早期输入与已发布结果，未加载不显示为空，未批准正文不进结果 |
| 引用 | 通过消息 ID 定位更早的原文，权限撤销或原文缺失时明确提示。返回阅读位置不丢失 |
| 待批 | 旧页的待批仍进全群计数，审批前重验读者和正文。成员变化后仅能关闭失效项，不能重复发布或泄露来宾私有信息 |

## 可复现的临时用例

下列代码来自本轮实际运行的临时用例，仅调整日志与断言排版。复现时在依赖已安装的同提交隔离副本保存为 `packages/dsh-bot/tests/ux-page.spec.ts`，从仓库根执行 `DSH_HOME="$PWD/.dsh-dev" scripts/pnpm --filter dsh-botgroup test tests/ux-page.spec.ts`。这是旧接口的基线断言，新分页接口应另测返回上界。

```ts
import { expect, it, vi } from 'vitest';
import { GROUP_ROOT_PRESET } from '../src/shared/groups.js';
import { Serial } from '../src/host/common/operations.js';
import { GroupMessages } from '../src/host/groups/messages.js';
import type { GroupRoots } from '../src/host/groups/roots.js';
import type { GroupState } from '../src/host/groups/state.js';

it.each([100, 2000, 10000])('one message page %s', async (total) => {
  const key = { groupId: 'group', groupCreatedAt: 1 };
  const group = { id: key.groupId, createdAt: key.groupCreatedAt, rootSessionId: 'root' };
  const turns = Array.from({ length: total }, (_, i) => ({
    id: `turn-${i}`, inputMessageId: `input-${i}`, replyTo: i > 0 ? `input-${i - 1}` : undefined, state: 'completed',
  }));
  const events = turns.map((turn, i) => ({
    type: 'user/message', seq: i + 1, time: i + 1,
    data: { id: turn.inputMessageId, source: { kind: 'user' }, content: [{ type: 'text', text: 'Example' }] },
  }));
  const snapshotEvents = vi.fn(() => [...events, { type: 'turn/end' }]);
  const agent = { session: { header: { agentPreset: GROUP_ROOT_PRESET }, snapshotEvents } };
  const readTurns = vi.fn(() => turns);
  const state = {
    queue: new Serial(), roots: new Map([[group.id, { agent }]]), registry: {}, reasons: new Map(),
    members: () => [], memberLimit: () => 6, turns: readTurns, deliveries: () => [], record: () => group,
    closedExportReviews: () => new Map(), table: () => new Map(),
  } as unknown as GroupState;
  const history = new GroupMessages(state, { restore: async () => {} } as unknown as GroupRoots);
  const page = await history.view(key, { limit: 1 });

  console.log('HISTORY_PAGE', JSON.stringify({
    total, messages: page.messages.length, turns: page.turns.length,
    deliveries: page.deliveries.length, bytes: Buffer.byteLength(JSON.stringify(page)),
  }));
  expect(page.messages).toHaveLength(1);
  expect(page.turns).toHaveLength(total);
});
```
