import type { Agent } from '@deepseek-ai/dsh-agent';
import { executorNames, type Executor, type DispatchRow } from '../../shared/external-dispatch.js';
import { sameBot, type BotKey } from '../../shared/identity.js';
import type { DshBotRegistry } from '../registry.js';
import en from '../../../locale/en.json' with { type: 'json' };
import zh from '../../../locale/zh.json' with { type: 'json' };

type Query = { engine?:Executor; language: 'en' | 'zh'; scope: 'any' | 'delegated' | 'chat'; latest: boolean };
type Message = { source: { kind: string }; content: readonly { type: string; text?: string }[] };

/** Match a complete human question only. No task parameters or trailing instructions. */
export function codexStatusQuery(message: Message): Query | undefined {
  const block = message.content[0];
  if (message.source.kind !== 'user' || message.content.length !== 1 || block?.type !== 'text' || !block.text) return;
  const text = block.text.trim().toLowerCase();
  if (text.length > 160 || /[\r\n\u2028\u2029]/u.test(text) || !text.includes('codex')) return;
  const question = text.replace(/[?？。.!！]+$/u, '').trim();
  if (/\p{Script=Han}/u.test(question)) {
    const compact = question.replace(/\s+/gu, '');
    const subject = compact.replace(/^(?:请问|(?:请)?(?:帮我)?(?:看下|看一下|查下|查一下|查询|查看|告诉我))/u, '');
    const questionPart = /(?:(?:进度|状态|执行情况|完成情况)(?:呢|如何|怎样|怎么样|怎么样了|是什么|到哪了|到哪里了)?|(?:完成|执行完|结束|做完|跑完|回传)(?:了吗|了么|了没|没有)|还在(?:执行|运行)吗)$/u;
    const head = subject.replace(questionPart, '');
    if (head === subject || !/^(?:最近一次|上一次|上一个|上一条|刚才|最新)?(?:派给|交给)?codex(?:的)?(?:2a|2b)?(?:单次派工|派工|主聊|对话)?(?:的)?(?:任务)?(?:的)?(?:现在|目前|当前)?$/u.test(head)) return;
    const chat = /主聊|对话|2b/u.test(head), delegated = /派工|派给|交给|2a/u.test(head);
    if (chat && delegated) return;
    return { language: 'zh', scope: chat ? 'chat' : delegated ? 'delegated' : 'any',
      latest: /最近一次|上一次|上一个|上一条|刚才|最新/u.test(head) };
  }
  const english = question.replace(/\s+/gu, ' ').replace(/’/gu, "'");
  const subject = /^(?:what(?:'s| is) (?:the )?)?(?:progress|status) (?:of|on) (.+)$/u.exec(english)?.[1]
    ?? /^(?:(?:what(?:'s| is)|check|show me) )?(.+) (?:progress|status)$/u.exec(english)?.[1]
    ?? /^is (.+) (?:done|complete|completed|finished|still running)$/u.exec(english)?.[1]
    ?? /^has (.+) (?:finished|completed)(?: the task)?$/u.exec(english)?.[1];
  if (!subject || !/^(?:(?:the|my) )?(?:(?:latest|last|most recent) )?codex(?:'s)?(?: (?:task|job|dispatch|delegated task|main chat|chat))?$/u.test(subject)) return;
  return { language: 'en', scope: /chat$/u.test(subject) ? 'chat' : /dispatch|delegated/u.test(subject) ? 'delegated' : 'any',
    latest: /latest|last|most recent/u.test(subject) };
}

export function engineStatusQuery(message:Message):Query|undefined {
  const text=message.content[0]?.text;
  if (!text || text.length>160 || message.content.length!==1) return;
  const named=/(?:claude[ -]?code|opencode|antigravity)/iu.exec(text);
  if (!named) return codexStatusQuery(message);
  const token = named[0].toLowerCase();
  const engine = token === 'opencode' ? 'opencode' : token === 'antigravity' ? 'antigravity' : 'claude-code';
  const query=codexStatusQuery({...message,content:[{...message.content[0],type:message.content[0]?.type??'',text:text.replace(named[0],'Codex')}]});
  if(query)return {...query,engine};
}

type Candidate = Pick<DispatchRow, 'createdAt' | 'state'> & { chat: boolean; resolved: boolean };

/** A receipt is evidence of the last persisted state only. Never probe a provider from a status question. */
export function codexStatusReply(query: Query, agent: Agent, registry: DshBotRegistry, bot: BotKey): string {
  const strings = query.language === 'zh' ? zh.ui : en.ui;
  const executor=query.engine??'codex';
  const name=(value:string)=>value.replaceAll('Codex',executorNames[executor]);
  const unavailable = name(strings['statusQuery.unavailable']);
  try {
    const record = registry.botSnapshot(bot.botId, bot.botCreatedAt), kernel = registry.memoryKernel;
    if (!registry.config.externalDispatch.enabled || record?.createdAt !== bot.botCreatedAt ||
        record.id !== bot.botId || !kernel ||
        !registry.mainSessions?.isBoundLiveMain(bot.botId, bot.botCreatedAt, agent)) return unavailable;
    kernel.assertOwnership();
    kernel.assertReadable();
    if (kernel.blocked) return unavailable;
    const delegated = record.allowedExecutors?.includes(executor);
    if (!delegated && query.scope === 'delegated') return unavailable;
    const recent: Candidate[] = [];
    for (const [, row] of kernel.domain.table('external_dispatches').entries()) {
      if ((!row.chatId && !delegated) || row.group || row.executor !== executor || !sameBot(row.bot, bot) || row.sessionId !== agent.session.id ||
          row.memoryEpoch !== kernel.epoch || (query.scope !== 'any' && (query.scope === 'chat') !== !!row.chatId)) continue;
      recent.push({ chat: !!row.chatId, state: row.state, createdAt: row.createdAt, resolved: row.resolvedAt !== undefined });
      recent.sort((a, b) => b.createdAt - a.createdAt);
      if (recent.length > 3) recent.pop();
    }
    const newest = recent[0];
    if (!newest) return !delegated && query.scope === 'any' ? unavailable : name(strings['statusQuery.empty']);
    const candidates = query.latest ? recent.filter(r => r.createdAt === newest.createdAt) : recent;
    const clock = new Intl.DateTimeFormat(query.language === 'zh' ? 'zh-CN' : 'en-US', { dateStyle: 'short', timeStyle: 'medium' });
    const lines = candidates.map(item => {
      const kind = strings[item.chat ? 'statusQuery.chat' : 'statusQuery.delegated'];
      const status = strings[`dispatch.${item.state}`];
      const label = item.resolved ? strings['statusQuery.resolved']
        : ['review', 'accepted', 'running', 'stopping'].includes(item.state)
          ? strings['statusQuery.provisional'].replace('{state}', status) : status;
      return '- ' + kind + ' · ' + clock.format(item.createdAt) + ' · ' + label;
    });
    return name([strings[candidates.length > 1 ? 'statusQuery.multiple' : 'statusQuery.single'], lines.join('\n'),
      strings['statusQuery.evidence']].join('\n\n'));
  } catch { return unavailable; }
}
