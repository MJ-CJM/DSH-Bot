import { join } from 'node:path';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import type { GenerateOptions, RequestMessage } from '@deepseek-ai/dsh-llm';
import { hasExplicitBotAddress, isGroupDelegation } from '../../shared/addressed-bot.js';
import { questionBeforeReplyFormat, requestedReplyFormat } from '../../shared/group-reply-format.js';
import { isNativeAmbientMessage } from '../common/native-ambient-source.js';
import { digest } from '../common/operations.js';
import type { WorkerBinding } from './worker-tool.js';

// A format request is not evidence that an operation needs no tools. Accept
// only a complete expression or a stated premise followed by a direct question.
// Normalize for recognition only. Never send the normalized text to the model.
export function isInlineProblem(text: string) {
  const original = questionBeforeReplyFormat(text);
  if (!original || hasExplicitBotAddress(text) || isGroupDelegation(text)) return false;
  const stem = original.normalize('NFKC').trim();
  if (!/^[^?\n\r]+\?$/u.test(stem)) return false;
  if (/^(?:(?:what is|calculate)\s+)?[+-]?\d+(?:\.\d+)?(?:\s*[-+×*÷/−]\s*[+-]?\d+(?:\.\d+)?)+\s*\?$/iu.test(stem)) return true;

  // Ambiguous references, operations, paths, links and roster questions
  // stay on the full conversation path, including the current tool catalog.
  if (/[A-Za-z/@\\#]|群|团队|成员|发给|[你我他她它]|那些|这个|该项|照旧|同样|[上下]文|前者|后者|[刚先]才|上次|文件|目录|代码|项目|工具|日历|日程|搜索|查|读|写入|运行|执行|记忆|资料|历史|附件|发送|创建|打开|访问|设置|删除|修改|保存|更新|链接|仓库|配置|网站|联网|最新|当前|现在|实时|今天|明天|昨天|提醒|任务|计划|安排|本地|系统|应用|工作区|数据库/u.test(stem)) return false;
  const parts = stem.slice(0, -1).split(/[。,;]/u);
  const first = parts[0], ask = parts.at(-1);
  if (parts.length < 2 || !first || !ask) return false;
  const number = /\d|[一二两三四五六七八九十百千万]/u;
  const count = number.test(first) && (parts.slice(0, -1).join('').match(/\d+(?:\.\d+)?|[一二两三四五六七八九十百千万]+/gu)?.length ?? 0) >= 2;
  if (count && /多少|几|多[长宽高重远]/u.test(ask)) return true;
  return /只(?:有|记录|写|给|知道|提供)|仅(?:有|记录|写|给|知道|提供)|已知/u.test(first) &&
    /(?:还|尚)?(?:缺|需要|少).*(?:什么|哪|谁)/u.test(ask);
}

// A positive, exclusive request at the start of the owner's message can
// narrow the offered read tools. A mention, example or quote cannot do so.
export function requestedReadTool(text: string) {
  const match = /^(?:(?:请)?(?:只|仅)(?:使用|用)\s*(glob|grep|read)\s*工具|(?:please\s+)?use\s+only\s+(?:the\s+)?(glob|grep|read)\s+tool\b)/iu.exec(text.trimStart());
  return (match?.[1] ?? match?.[2])?.toLowerCase();
}

// Fixed policy only. User content stays at user level, never in a system reminder.
export const questionBoundary = 'Use only authorized group and project materials. Never inspect local DSH storage, sessions, memory files or configuration. Do not delegate or reveal internal IDs. Answer self-contained questions directly without tools. Respect the exact output format requested by the user.';

/** The durable relay and its provenance remain intact. Only simplify a first,
 * already-admitted model request. Unsupported host shapes keep the full input. */
function admittedRelay(messages: RequestMessage[], binding: WorkerBinding) {
  const proof = binding.approvedInputs?.[0];
  if (!proof?.id || binding.approvedInputs?.length !== 1 || binding.followupInputs?.size ||
      binding.resumeAllowed || binding.guestQuestion || binding.restrictedInputId || binding.automaticSupergroup) return;
  let index = -1;
  for (const [i, message] of messages.entries()) {
    if (message.role === 'system') continue;
    if (message.role !== 'user' || !message.source) return;
    if (isNativeAmbientMessage(message)) continue;
    if (index !== -1 || message.id !== proof.id || message.source.kind !== 'agent-message' ||
        message.source.form !== 'relay' || message.source.senderSessionId !== binding.rootId ||
        message.content.length !== 2 || message.content[0]?.type !== 'text' ||
        digest(message.content) !== proof.digest) return;
    index = i;
  }
  const relay = messages[index];
  if (relay?.role !== 'user') return;
  const packet = relay.content[1];
  if (packet?.type !== 'text' || !packet.text.startsWith('Group: ')) return;
  return { relay, index, packet };
}

export function presentGroupQuestion(messages: RequestMessage[], binding: WorkerBinding): RequestMessage[] {
  const questionId = binding.standaloneQuestionId;
  if (!questionId || !messages.some(message => message.role === 'user' && String(message.source?.kind) === 'runtime-context' &&
      message.content.some(block => block.type === 'text' && block.text.includes(questionBoundary)))) return messages;
  const admitted = admittedRelay(messages,binding);
  if (!admitted) return messages;
  const { relay, index, packet } = admitted;
  try {
    const data = JSON.parse(packet.text.slice(packet.text.lastIndexOf('\n') + 1));
    if (data?.questionSource?.id !== questionId || data.questionSource.authorKind !== 'user' ||
        data.questionSource.speaker || data.questionSource.replyTo || data.earlierContentOmitted !== false ||
        !Array.isArray(data.history) || data.history.length || data.consultedBot || data.attachments?.length ||
        typeof data.question !== 'string' || !data.question.trim()) return messages;
    const projected = messages.slice();
    const content = [Object.freeze({ type: 'text' as const, text: data.question as string })];
    // A name is a value, not a labelled Markdown field. The reminder is
    // fixed and stays at the same user level as the untouched question.
    const format = requestedReplyFormat(data.question);
    if (requestedReadTool(data.question)) {
      const rule = /\p{Script=Han}/u.test(data.question)
        ? '\n先调用指定的只读工具，依据实际返回结果回答。若不可用或调用失败，如实说明，禁止猜测。'
        : '\nUse the requested read tool first. Answer from its actual result. If unavailable or unsuccessful, say so without guessing.';
      content.push(Object.freeze({ type: 'text' as const, text: rule }));
    } else if (format?.kind === 'han') {
      content.push(Object.freeze({ type: 'text' as const, text: `\n只给出准确、常用、无歧义的答案，恰好 ${format.length} 个汉字。` }));
    } else if (format?.kind === 'name')
      content.push(Object.freeze({ type: 'text' as const, text: '\n只写名称本身，不加标签、标点或 Markdown。' }));
    Object.freeze(content);
    // Native ambient notices can occupy thousands of characters after the
    // relay. Keep their relative order, then let the user's own words finish
    // this single-question request. No other conversation is reordered.
    projected.splice(index, 1);
    projected.push(Object.freeze({ ...relay, content }));
    return projected;
  } catch { return messages; }
}

// A developer hands the named entry back after one successful native write.
// Earlier deliveries, even in the same worker session, cannot advance it.
function entryTools(binding: WorkerBinding) {
  const file = binding.repairEntry ?? binding.firstBuildEntry;
  const proof = binding.approvedInputs?.[0];
  if (!file || !proof?.id || binding.approvedInputs?.length !== 1 || binding.followupInputs?.size ||
      binding.resumeAllowed || binding.guestQuestion || binding.restrictedInputId || binding.automaticSupergroup ||
      !binding.agent) return;
  const events: readonly SessionEvent[] = binding.agent.session.snapshotEvents();
  const start = events.findLastIndex(e => e.type === 'user/message' && e.data.id === proof.id);
  const input = events[start];
  if (input?.type !== 'user/message' || input.data.source.kind !== 'agent-message' ||
      input.data.source.form !== 'relay' || input.data.source.senderSessionId !== binding.rootId ||
      digest(input.data.content) !== proof.digest) return;
  const cwd = binding.agent.ctx.get('workingDirectory')?.get(binding.agent.session);
  if (!cwd || cwd !== binding.buildDirectory) return;
  const paths = [file,`./${file}`,join(cwd,file)];
  let names = binding.repairEntry ? ['read'] : ['write'];
  let pending: {id:string;name:string;outside:boolean} | undefined;
  let rejected = 0;
  for (const e of events.slice(start + 1)) {
    if (e.type === 'turn/end' || e.type === 'turn/start' ||
        e.type === 'user/message' && !isNativeAmbientMessage(e.data)) return;
    if (e.type === 'tool/call') {
      if (pending || !e.data.callId) return;
      try {
        const args = JSON.parse(e.data.arguments);
        pending = {id:e.data.callId,name:e.data.name,
          outside:!names.includes(e.data.name) || !paths.includes(args?.file_path)};
      } catch { return; }
    }
    if (e.type !== 'tool/result') continue;
    const { message,error } = e.data;
    if (!pending || message.toolCallId !== pending.id) return;
    // Keep the original stage after a hallucinated, rejected tool. A
    // refusal never advances the stage or authorizes a retry on its own.
    if (pending.outside) {
      if (!message.isError) return;
      if (++rejected >= 3) return [];
    } else if (!error && !message.isError && message.content.length)
      names = pending.name === 'read' ? ['write','edit'] : [];
    pending = undefined;
  }
  if (!pending) return names;
}

// Show the model the one authorized operand on existing native schemas.
// This is presentation only. Never rewrite a call or change the real tool.
function scopedOperand(tool: NonNullable<GenerateOptions['tools']>[number], file: string, command?: string) {
  const shell = tool.name === 'bash';
  const value = shell ? command : `./${file}`;
  const key = shell ? 'command' : 'file_path';
  const properties = tool.parameters.properties;
  if (!value || !properties || typeof properties !== 'object' || Array.isArray(properties)) return tool;
  const field = (properties as Record<string,unknown>)[key];
  if (!field || typeof field !== 'object' || !('type' in field) || field.type !== 'string' ||
      'enum' in field || 'const' in field || 'pattern' in field) return tool;
  const description = shell ? `Run exactly ${value} in the current directory.`
    : `Use exactly ${value} as file_path. Do not prefix the project directory.`;
  return { ...tool, parameters:{...tool.parameters, properties:{...properties,
    [key]:{...field, enum:[value], description} }} };
}

/** A request projection may narrow, never synthesize, host tool definitions. */
export function groupQuestionRequest(options: GenerateOptions, binding: WorkerBinding) {
  // A completed or declined blind decision has no follow-up action. Some
  // hosts still include plugins in the cached catalog after a native call.
  if (binding.repair?.review && (binding.planAccepted || binding.planRejected) && options.tools?.length)
    return { messages:options.messages.slice(), tools:[] };
  if (options.tools?.length && (binding.firstBuildEntry || binding.repairEntry) && !binding.coordination && !binding.verifyDevelopment) {
    const names = entryTools(binding);
    const file = binding.repairEntry ?? binding.firstBuildEntry;
    if (file && names) {
      const messages = options.messages.slice();
      const task = names.length && admittedRelay(messages,binding);
      if (task) { messages.splice(task.index,1); messages.push(task.relay); }
      return { messages, tools:options.tools.filter(tool=>names.includes(tool.name)).map(tool=>scopedOperand(tool,file)) };
    }
    return;
  }
  // Tool catalogs can be cached across steps. The completed check needs a
  // report only. Never offer a rewrite in response to a failed assertion.
  const suite = binding.verifyDevelopment && !binding.coordination ? binding.suite : undefined;
  if (suite && options.tools?.length && (suite.finished || suite.author && suite.version ||
      options.messages.some(m=>m.role==='assistant'))) {
    // After the initial read the test author can work from the contract,
    // even when the model guessed a different path. A shell is available
    // only after the native write was independently confirmed.
    const next = suite.author && !suite.version ? 'write' : 'bash';
    const tools = suite.finished ? [] : options.tools.filter(tool=>tool.name===next)
      .map(tool=>scopedOperand(tool,suite.file,suite.command));
    return { messages:options.messages.slice(), tools };
  }
  // During a single authorized planning decision, preserve the entire
  // approved relay, put it after ambient notices, and offer only the native
  // assignment tool. Never synthesize arguments or replay a prior call.
  if (binding.coordination === 'summary' && options.tools?.length && admittedRelay(options.messages,binding))
    return { messages:options.messages.slice(), tools:[] };
  // For an empty project, derive the new suite from the contract alone.
  // Inspect an existing project before authoring its companion.
  // Subsequent calls still pass the live tool and sandbox checks.
  const check = binding.verifyDevelopment && !binding.coordination;
  if ((check || binding.development && binding.coordination === 'dispatch' || binding.repair && binding.coordination === 'review') &&
      !binding.planAccepted && !binding.planRejected) {
    const admitted = admittedRelay(options.messages,binding);
    const blind = suite?.author && suite.startedEmpty;
    const next = !check ? 'group_message' : blind ? 'write' : suite?.author ? 'read' : 'bash';
    const tools = options.tools?.filter(tool=>tool.name === next);
    if (!admitted || tools?.length !== 1) return;
    const messages = options.messages.slice();
    messages.splice(admitted.index,1);
    messages.push(admitted.relay);
    return { messages, tools:suite ? tools.map(tool=>scopedOperand(tool,blind ? suite.file : suite.entry,suite.command)) : tools };
  }
  const messages = presentGroupQuestion(options.messages, binding);
  if (messages === options.messages) return;
  const first = messages.at(-1)?.content[0];
  if (first?.type !== 'text') return;
  const requested = requestedReadTool(first.text);
  if (!requested && !isInlineProblem(first.text)) return;
  const tools = requested ? options.tools?.filter(tool => tool.name === requested) : [];
  if (!tools || (requested && tools.length !== 1)) return;
  return { messages, tools };
}
