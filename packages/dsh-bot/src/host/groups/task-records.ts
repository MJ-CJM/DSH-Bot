import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import type { GroupKey, GroupMessage, GroupRecord, GroupTurn } from '../../shared/groups.js';
import { taskBook, type TaskBook, type TaskChange, type TaskKind, type TaskRow } from '../../shared/task-records.js';
import type { GroupState } from './state.js';
import { OperationError } from '../common/operations.js';

// The ledger contains no message text, files, prompts, model reasoning or private knowledge.
// A single replacement per group makes corrections atomic without rewriting the original history.
export const taskDomain = defineDomain({
  name: 'dsh_bot_task_records', version: 1, tables: { books: domainTable(taskBook) },
});
const bookId = (g: GroupRecord) => JSON.stringify([g.id, g.createdAt]);
export function recordsEnabled(state: GroupState, g: GroupRecord) {
  return Boolean(state.taskRecords && !g.supergroup && g.leader);
}

const classify = (text: string): TaskKind => {
  const s = text.trim().replace(/[。，！？!?\s]+$/u, '');
  if (/^(?:你好|在吗|在么|在不在|谢谢你?|好的?|收到|辛苦了|早上好|晚安|hi|hello|thanks?|ok)$/iu.test(s)) return 'chat';
  if (/^(?:新任务|另一个任务|接下来|换个项目|另外一个|new task\b)/iu.test(s)) return 'new';
  if (/进度|到哪了|怎么样了|完成了吗|做好了吗|多久了|还要多久|\b(?:status|progress|update me)\b/iu.test(s)) return 'progress';
  if (/重测|复测|再.{0,5}(?:测试|验证|验收|跑一次)|\b(?:retest|verify again)\b/iu.test(s)) return 'verify';
  if (/不对|返工|修复|重做|重试|重发|重新|有问题|再改|改一下|\b(?:fix|retry|redo)\b/iu.test(s)) return 'repair';
  if (/(?:迁移|移植|migrate|port).*(?:[a-zA-Z]{3,}|项目|工程)|[a-zA-Z]{3,}.*(?:迁移|移植)/iu.test(s) &&
    !/^(?:继续|重新|修复|复测|要求|进度)/u.test(s)) return 'new';
  if (/^(?:再|还|继续|要求|补充|需要|注意|别忘|另外|这个|刚才|记得|就按|没问题|可以[，,]|请继续|also\b|continue\b|make sure\b)/iu.test(s)) return 'supplement';
  if (/迁移|工程|项目|开发|创建|实现|帮我|编译|构建|部署|\b(?:build|migrate|create|implement|port)\b/iu.test(s)) return 'new';
  return 'pending';
};
const projectWords = (s: string) => (s.toLowerCase().match(/[a-z][a-z0-9._-]{2,}/gu) ?? [])
  .filter(x => !/^(?:android|harmonyos|arkts|leader|a2h|app|the|project|from|build|please|migrate|test|fix|task|status|progress)$/u.test(x));
const standalone = (k: TaskKind) => k === 'chat' || k === 'pending' || k === 'new';
export function deriveBook(saved: TaskBook, turns: GroupTurn[], messages: GroupMessage[]): TaskBook {
  const input = new Map(messages.map(m => [m.id,m]));
  const prior = new Map(saved.rows.map(r => [r.turnId,r]));
  const rows: TaskRow[] = [], known = new Map<string,TaskRow>(), roots = new Map<string,TaskRow>();
  const words = new Map<string,Set<string>>();
  let number = saved.rows.reduce((n,r) => Math.max(n,r.number),0);

  const originals = new Set(turns.filter(t => !t.proactive && !t.ownerFollowUp && !t.guestQuestion && !t.memoryStatusOnly &&
    input.get(t.inputMessageId)?.authorKind === 'user' && input.get(t.inputMessageId)?.turnId === t.id).map(t=>t.id));
  for (const t of [...turns].sort((a,b)=>(a.inputSeq??Number.MAX_SAFE_INTEGER)-(b.inputSeq??Number.MAX_SAFE_INTEGER))) {
    const follow = t.ownerFollowUp?.predecessorTurnId ?? t.proactive?.followUp?.predecessorTurnId ?? t.proactive?.repair?.predecessorTurnId;
    const parent = follow && known.get(follow);
    if (parent) {
      const row: TaskRow = { number:parent.number, root:parent.root, turnId:t.id, source:'followup', kind:t.proactive?.repair ? 'repair' : 'supplement' };
      rows.push(row); known.set(t.id,row);
      continue;
    }
    if (!originals.has(t.id)) continue;
    const msg = input.get(t.inputMessageId);
    if (!msg) continue;
    let row = prior.get(t.id);
    if (!row && t.discussion) {
      row = { turnId:t.id, root:t.id, number:++number, kind:'new', source:'rule' };
    } else if (!row || !originals.has(row.root)) {
      const text = msg.text.trim();
      const reply = (t.replyTo || msg.replyTo) && input.get(t.replyTo ?? msg.replyTo ?? '');
      const via = reply && known.get(reply.turnId);
      const explicit = text.match(/(?:任务|task)\s*#\s*(\d+)\b/iu);
      const match = new Set(projectWords(text).flatMap(w=>[...(words.get(w) ?? [])]));
      let kind = classify(text);
      let root = via && roots.has(via.root) ? via.root : undefined;
      if (!root && explicit) root = [...roots.values()].find(r=>r.number===Number(explicit[1]))?.root;
      if (!root && !standalone(kind) && !explicit && !reply) {
        if (match.size === 1) root = [...match][0];
        else if (!match.size && roots.size === 1 && !projectWords(text).some(w=>/[A-Z]/u.test(text) && !words.has(w) && w.length>4)) root = [...roots.keys()][0];
      }
      if (!root && !standalone(kind)) kind = 'pending';
      if (root && standalone(kind)) kind = 'supplement';
      row = { turnId:t.id, root:root ?? t.id, number:++number, kind, source:via ? 'reply':'rule' };
    }
    known.set(t.id,row); rows.push(row);
    if (row.kind==='new' && row.root===t.id) {
      roots.set(t.id,row);
      for (const w of projectWords(msg.text)) {
        let ids=words.get(w);
        if (!ids) { ids=new Set(); words.set(w,ids); }
        ids.add(t.id);
      }
    }

  }
  return { revision:saved.revision, rows };
}

export function amend(book:TaskBook, edit:TaskChange):TaskBook {
  const row = book.rows.find(r=>r.turnId===edit.turnId);
  const target = book.rows.find(r=>r.turnId===edit.target && r.turnId===r.root && r.kind==='new');
  if (!row || row.source==='followup' || edit.revision!==book.revision) throw new OperationError('invalid');
  const merge = edit.action==='merge', move = edit.action==='move';
  if ((merge || move) && (!target || target.root===row.root)) throw new OperationError('invalid');
  if (merge && row.root!==row.turnId) throw new OperationError('invalid');
  if (!merge && row.root===row.turnId && book.rows.some(r=>r.root===row.root && r!==row)) throw new OperationError('invalid');
  const moving=book.rows.filter(r=>r.turnId===row.turnId || merge && r.root===row.root);
  const moved=new Set(moving.flatMap(r=>r.plan?.map(x=>x.key)??[]));
  const rest=book.rows.filter(r=>r.root===row.root && !moving.includes(r));
  if (moved.size && (moving.some(r=>r.plan?.some(x=>x.after.some(k=>!moved.has(k)) || ['waiting','queued','ready','running','review','unknown'].includes(x.state))) ||
    rest.some(r=>r.plan?.some(x=>moved.has(x.key) || x.after.some(k=>moved.has(k)))) ||
    target && book.rows.some(r=>r.root===target.root && r.plan?.some(x=>moved.has(x.key))))) throw new OperationError('conflict');
  return { revision:book.revision+1, rows:book.rows.map(r=>{
    if (r.turnId!==row.turnId && !(merge && r.root===row.root)) return r;
    if (r.turnId!==row.turnId) return {...r,root:target?.root ?? r.root};
    return {...r, root:merge || move ? target?.root ?? r.root : r.turnId, source:'owner',
      kind:merge || move ? 'supplement' : edit.action==='chat' ? 'chat' : edit.action==='pending' ? 'pending' : 'new'};
  }) };
}
export function currentBook(state:GroupState,g:GroupRecord):TaskBook {
  return state.taskRecords?.table('books').get(bookId(g)) ?? { revision:0,rows:[] };
}
export async function storeBook(state:GroupState,g:GroupRecord,book:TaskBook) {
  if (!state.taskRecords) throw new OperationError('invalid');
  await state.taskRecords.table('books').put(bookId(g),taskBook.parse(book));
  state.changed();
}
export async function captureTask(state:GroupState,g:GroupRecord,messages:()=>GroupMessage[]) {
  if (!recordsEnabled(state,g)) return;
  const saved=currentBook(state,g);
  const next=deriveBook(saved,state.turns(g),messages());
  const recorded=new Set(saved.rows.map(r=>r.turnId));
  if (next.rows.some(r=>!recorded.has(r.turnId))) await storeBook(state,g,{...next,revision:saved.revision+1});
}

// Only the owning Leader can refine the current question. No IDs, project titles or prior
// private context are supplied by a model. Explicit replies and owner edits take precedence.
export async function refineTask(state:GroupState,g:GroupRecord,id:string,kind:TaskKind,live:()=>boolean) {
  return state.queue.run(async()=>{
    const book=currentBook(state,g), row=book.rows.find(r=>r.turnId===id);
    if (!live() || !recordsEnabled(state,g) || !row || row.plan?.length || row.source!=='rule') throw new OperationError('invalid');
    if (row.source==='rule' && row.root!==id && row.kind==='progress' && kind==='new') throw new OperationError('invalid');
    const candidates=book.rows.filter(r=>r.kind==='new' && r.number<row.number && r.root===r.turnId);
    const root=standalone(kind) ? id : row.root!==id ? row.root : candidates.length===1 ? candidates[0]?.root : undefined;
    if (!root || (row.kind==='new' && root!==id) ||
        (book.rows.some(r=>r.root===id && r!==row) && (root!==id || kind==='chat' || kind==='pending')))
      throw new OperationError('invalid');
    await storeBook(state,g,{revision:book.revision+1,rows:book.rows.map(r=>r===row ? {...r,root,kind,source:'leader'}:r)});
    return {recorded:true};
  });
}

/** A review must not be retried just because local statistics are unavailable. */
export async function recordReview(state:GroupState,key:GroupKey,turnId:string,deliveryId:string,allowed:boolean) {
  if (!state.taskRecords) return;
  try {
    const g=state.record(key);
    if (!recordsEnabled(state,g)) return;
    const book=currentBook(state,g),row=book.rows.find(r=>r.turnId===turnId);
    if (!row || row.reviews?.some(r=>r.deliveryId===deliveryId)) return;
    const reviews=[...(row.reviews??[]),{deliveryId,at:Date.now(),allowed}];
    await storeBook(state,g,{revision:book.revision+1,rows:book.rows.map(r=>r===row?{...r,reviews}:r)});
  } catch { state.ctx.logger.warn('[dsh-bot] Could not record the task review'); }
}
