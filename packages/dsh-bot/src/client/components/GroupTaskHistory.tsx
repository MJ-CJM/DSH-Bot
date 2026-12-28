import { planLabel } from './PlanProgress.js';
import { TaskRecord, taskState } from './TaskRecord.js';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { GROUP_TIMELINE_LIMIT, type GroupView, type GroupMessage } from '../../shared/groups.js';
import { readGroupPage } from '../group-history.js';
import { useTaskDirectory } from '../use-task-directory.js';
import type { GroupActions } from '../groups-state.js';
import { groupMessagePreview } from '../group-reply-preview.js';
import styles from '../styles/task-history.module.css';
import css from '../styles/task-history.module.css?inline';
import { useStyleSheet } from '../use-style-sheet.js';

type Props = { name?:(id:string)=>string|undefined; view: GroupView; actions: GroupActions } & PropsLocale<'dsh-bot'>;
type Preview = Pick<GroupMessage, 'id' | 'turnId' | 'seq' | 'at' | 'text'>;

// Only a published human input can supply a title. No child sessions or pending replies.
export function taskPreviews(messages: readonly GroupMessage[]): Preview[] {
  return messages.filter(m => m.authorKind === 'user' && !m.speaker).map(({ id, turnId, seq, at, text, attachments }) =>
    ({ id, turnId, seq, at, text: groupMessagePreview(text, 512) || attachments?.[0]?.attachment.name || '' }));
}

export function groupTasks(view: GroupView, previous: readonly Preview[]) {
  return taskStarts(view, [...previous, ...taskPreviews(view.messages)]);
}

function taskStarts(view: GroupView, inputs: readonly Preview[]) {
  const previews = new Map(inputs.map(m => [m.id, m]));
  return view.turns.flatMap(turn => {
    if (turn.proactive || turn.ownerFollowUp || turn.group.groupId !== view.group.id ||
        turn.group.groupCreatedAt !== view.group.createdAt) return [];
    const input = previews.get(turn.inputMessageId);
    if (input && (input.turnId !== turn.id || (turn.inputSeq !== undefined && turn.inputSeq !== input.seq))) return [];
    if (!input && (!view.hasEarlier || turn.inputSeq === undefined || turn.inputSeq >= (view.messages[0]?.seq ?? 0))) return [];
    return [{ id: turn.inputMessageId, turnId: turn.id, seq: input?.seq ?? turn.inputSeq ?? 0,
      at: input?.at ?? turn.createdAt, text: input?.text }];
  }).sort((a, b) => a.seq - b.seq).map((task, index) => ({ ...task, number: index + 1 }));
}

type Task = ReturnType<typeof groupTasks>[number];
// The rail follows each published owner message, even if the task directory
// groups several prompts together. In-flight supplements can share a turn ID.
function promptMarks(starts: Task[], inputs: readonly Preview[]) {
  const byId = new Map(starts.map(task => [task.id, task]));
  const turns = new Set(starts.map(task => task.turnId));
  for (const input of inputs) {
    if (turns.has(input.turnId) && !byId.has(input.id)) byId.set(input.id, { ...input, number: 0 });
  }
  return [...byId.values()].sort((a, b) => a.seq - b.seq).map((task, index) => ({ ...task, number: index + 1 }));
}

const frames = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));

export function GroupTaskHistory(props: Props) {
  useStyleSheet('task-history', css);
  const marker = useRef<HTMLSpanElement>(null);
  const [surface, setSurface] = useState<HTMLElement>();
  const session = props.view.group.rootSessionId;
  useLayoutEffect(() => {
    const root = marker.current?.closest<HTMLElement>('[data-conversation-content]');
    setSurface(root?.dataset.conversationSession === session ? root : undefined);
  }, [session]);
  return <><span hidden ref={marker} />{surface && createPortal(
    <HistoryPanel key={JSON.stringify([session, props.view.group.createdAt, props.view.group.membershipRevision])} {...props} surface={surface} />, surface)}</>;
}

function HistoryPanel({ view: recent, actions, surface, t, name }: Props & { surface: HTMLElement }) {
  const [open, setOpen] = useState(false), [native, setNative] = useState(false);
  const [active, setActive] = useState(''), [query, setQuery] = useState('');
  const [selected,setSelected]=useState(''),[includeChat,setIncludeChat]=useState(false);
  const directory = useTaskDirectory(recent, actions, open, !!query.trim() && !selected);
  const { view, numbers } = directory;
  const [past, setPast] = useState<Preview[]>([]);
  const [readBefore, setReadBefore] = useState<number>();
  const [historyError, setHistoryError] = useState(false);
  const [jumpError, setJumpError] = useState(false), [compact, setCompact] = useState(false);
  const panel = useRef<HTMLDivElement>(null), toggle = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null);
  const pendingJump = useRef<AbortController | undefined>(undefined);
  const marks = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const { id: groupId, createdAt: groupCreatedAt } = view.group;
  const key = useMemo(() => ({ groupId, groupCreatedAt }), [groupId, groupCreatedAt]);
  const group = `${groupId}:${groupCreatedAt}`;
  const inputs = useMemo(() => [...(numbers ? [] : past), ...taskPreviews(view.messages)], [view.messages, past, numbers]);
  const all = useMemo(() => taskStarts(view, inputs), [view, inputs]);
  const {taskIndex}=view;
  const byTurn=new Map(taskIndex?.rows.map(r=>[r.turnId,r]));
  const starts=new Map(all.map(x=>[x.turnId,x]));
  // Paging the directory must not re-number the visible conversation rail.
  const prompts = useMemo(() => {
    if (!numbers) return promptMarks(all, inputs);
    const visible = taskPreviews(recent.messages);
    return promptMarks(taskStarts(recent, visible), visible);
  }, [all, inputs, recent, numbers]);
  const reading = prompts.find(prompt => prompt.id === active);
  const activeRoot = reading && (byTurn.get(reading.turnId)?.root ?? reading.turnId);
  // Near the end several jumps can clamp to the same physical scroll offset.
  const jumpAtEnd = useRef<{ id: string; top: number; last: string } | undefined>(undefined);
  const tasks = !numbers && (directory.loading || directory.failed) ? [] : all.flatMap(x=>{
    const row=byTurn.get(x.turnId);
    return !row ? [{ ...x, number: numbers?.get(x.turnId) ?? x.number }] :
      row.root===x.turnId && (includeChat||row.kind!=='chat') ? [{...x,number:row.number}] : [];
  }).reverse();
  const current=selected && byTurn.get(selected)?.root===selected && starts.has(selected) ? selected : '';
  const groups=new Map<string,typeof view.turns>(), deliveries=new Map<string,typeof view.deliveries>();
  for (const turn of view.turns) {
    const root=byTurn.get(turn.id)?.root ?? turn.id;
    const bucket=groups.get(root) ?? []; bucket.push(turn); groups.set(root,bucket);
  }
  for (const d of view.deliveries) {
    const root=byTurn.get(d.turnId)?.root ?? d.turnId;
    const bucket=deliveries.get(root) ?? []; bucket.push(d); deliveries.set(root,bucket);
  }
  const plans=new Map<string,import('../../shared/task-plan.js').StepRecord[]>();
  for (const r of taskIndex?.rows??[]) if (r.plan) {
    const bucket=plans.get(r.root)??[];bucket.push(...r.plan);plans.set(r.root,bucket);
  }
  const cursor = view.messages[0]?.seq;
  // Pre-sequence turns have no inputSeq. Discover their published starts
  // from earlier pages too, even when the visible page contains only replies.
  const missing = directory.legacy && view.hasEarlier && cursor !== readBefore;
  const throughSeq = view.latest?.seq;
  const locale = t('activity.locale');
  const stamp = useMemo(() => new Intl.DateTimeFormat(locale, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }), [locale]);

  // Fetch titles only for an open directory. Do not retain published bot text.
  useEffect(() => {
    if (!open || directory.loading || directory.failed || !missing || cursor === undefined || historyError) return;
    const controller = new AbortController();
    let cancelled = false;
    void (async () => {
      let beforeSeq = cursor;
      const earlier: Preview[] = [];
      while (!cancelled) {
        const page = await readGroupPage(actions.remote(), key, {
          scope: 'messages', beforeSeq, throughSeq, limit: GROUP_TIMELINE_LIMIT,
        }, controller.signal);
        if (cancelled) return;
        if (page.group.rootSessionId !== view.group.rootSessionId || page.group.membershipRevision !== view.group.membershipRevision)
          throw new Error('Group membership changed');
        earlier.push(...taskPreviews(page.messages));
        if (!page.hasEarlier) break;
        const next = page.messages[0]?.seq;
        if (next === undefined || next >= beforeSeq) throw new Error('Invalid group page');
        beforeSeq = next;
      }
      if (!cancelled) {
        setPast(earlier);
        setReadBefore(cursor);
        setHistoryError(false);
      }
    })().catch(() => { if (!cancelled) setHistoryError(true); });
    return () => { cancelled = true; controller.abort(); };
  }, [actions, cursor, key, open, missing, historyError, directory.loading, directory.failed, throughSeq, view.group.rootSessionId, view.group.membershipRevision]);

  useLayoutEffect(() => {
    const scroll = surface.querySelector<HTMLElement>('[data-conversation-scroll]');
    const seat = surface.querySelector<HTMLElement>('[data-composer-seat]');
    const flow = surface.querySelector<HTMLElement>('[data-chat-flow]');
    const last = prompts.at(-1);
    if (!scroll || !last) return;
    const owners = new Map(prompts.map(prompt => [prompt.id, prompt.turnId]));
    let frame = 0;
    const measure = () => {
      frame = 0;
      const height = Math.max(0, surface.clientHeight - (seat?.offsetHeight ?? 0));
      panel.current?.style.setProperty('--task-space', `${height}px`);
      panel.current?.style.setProperty('--task-width', `${surface.clientWidth}px`);
      const gutter = flow ? (surface.clientWidth - flow.offsetWidth) / 2 : 0;
      setCompact(gutter < 105 || height < 220);
      if (!scroll.clientHeight) return;
      const end = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 2;
      const jump = jumpAtEnd.current;
      if (jump && end && jump.last === last.id && jump.top === scroll.scrollTop && owners.has(jump.id)) {
        setActive(jump.id);
        return;
      }
      jumpAtEnd.current = undefined;
      if (end) {
        setActive(last.id);
        return;
      }
      // Measure the user bubble itself. Replies, execution panels and later
      // reports from earlier turns must never become navigation anchors.
      const threshold = scroll.getBoundingClientRect().top + Math.min(height, scroll.clientHeight) * 0.35;
      const rows = [...scroll.querySelectorAll<HTMLElement>('[data-group-author="user"][data-group-message]')].filter(row => {
        const wrapper = row.closest<HTMLElement>('[data-workspace-group-message]');
        const id = row.dataset.groupMessage;
        return id && wrapper?.dataset.workspaceGroup === group && wrapper.dataset.workspaceGroupMessage === id &&
          owners.has(id) && owners.get(id) === wrapper.dataset.workspaceGroupTurn;
      });
      let lo = 0, hi = rows.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const row = rows[mid];
        if (row && row.getBoundingClientRect().top <= threshold) lo = mid + 1;
        else hi = mid;
      }
      setActive(rows[scroll.scrollTop <= 1 ? 0 : Math.max(0, lo - 1)]?.dataset.groupMessage ?? '');
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(schedule);
    for (const node of [surface, scroll, seat, flow]) if (node) observer?.observe(node);
    const onWheel = (event: WheelEvent) => {
      // At the scroll limit a downward wheel gesture produces no scroll event.
      if (event.deltaY > 0 && jumpAtEnd.current) {
        jumpAtEnd.current = undefined;
        schedule();
      }
    };
    scroll.addEventListener('scroll', schedule, { passive: true });
    scroll.addEventListener('wheel', onWheel, { passive: true });
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
      scroll.removeEventListener('scroll', schedule);
      scroll.removeEventListener('wheel', onWheel);
    };
  }, [surface, group, prompts]);

  useEffect(() => () => pendingJump.current?.abort(), []);
  useLayoutEffect(() => {
    if (!active || compact || native || !prompts.length) return;
    const rail = marks.current;
    const selected = rail?.querySelector<HTMLElement>('[aria-current]');
    if (!rail || !selected) return;
    const reveal = () => {
      const delta = selected.getBoundingClientRect().top - rail.getBoundingClientRect().top;
      if (delta < 0 || delta + selected.offsetHeight > rail.clientHeight) rail.scrollTop += delta - rail.clientHeight / 2;
    };
    reveal();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(reveal);
    observer?.observe(rail);
    return () => observer?.disconnect();
  }, [active, compact, native, prompts.length]);
  useEffect(() => {
    if (!open) return;
    search.current?.focus({ preventScroll: true });
    list.current?.querySelector<HTMLElement>('[aria-current]')?.scrollIntoView({ block: 'nearest' });
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !panel.current?.contains(e.target)) {
        pendingJump.current?.abort();
        setOpen(false);
      }
    };
    const element = panel.current;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.stopPropagation();
      event.preventDefault();
      pendingJump.current?.abort();
      setOpen(false);
      toggle.current?.focus({ preventScroll: true });
    };
    element?.addEventListener('keydown', onEscape);
    document.addEventListener('pointerdown', outside, true);
    return () => {
      element?.removeEventListener('keydown', onEscape);
      document.removeEventListener('pointerdown', outside, true);
    };
  }, [open]);
  const close = () => { pendingJump.current?.abort(); setOpen(false); toggle.current?.focus({ preventScroll: true }); };
  const jump = async (task: Task) => {
    pendingJump.current?.abort();
    const controller = new AbortController();
    pendingJump.current = controller;
    setJumpError(false);
    const find = () => [...surface.querySelectorAll<HTMLElement>('[data-workspace-group-message]')].find(row =>
      row.dataset.workspaceGroup === group && row.dataset.workspaceGroupMessage === task.id && row.dataset.workspaceGroupTurn === task.turnId);
    try {
      if (!find()) await actions.loadThrough(key, task.seq);
      for (let i = 0; i < 24 && !controller.signal.aborted && !find(); i++) await frames();
      if (controller.signal.aborted) return;
      const target = find();
      if (!target) throw new Error('Group task not loaded');
      const collapsed = target.querySelector<HTMLButtonElement>('[data-group-author="user"] [data-group-reply-toggle][aria-expanded="false"]');
      if (collapsed) { collapsed.click(); await frames(); }
      if (controller.signal.aborted || !target.isConnected) return;
      setOpen(false);
      target.scrollIntoView({ block: 'start', behavior: 'instant' });
      target.focus({ preventScroll: true });
      const scroll = surface.querySelector<HTMLElement>('[data-conversation-scroll]');
      const last = prompts.at(-1);
      jumpAtEnd.current = scroll && last && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 2
        ? { id: task.id, top: scroll.scrollTop, last: last.id } : undefined;
      setActive(task.id);
    } catch {
      if (!controller.signal.aborted) { setJumpError(true); setOpen(true); }
    }
  };
  if (!open && !all.length && !recent.hasEarlier) return null;
  const filter = query.trim().toLocaleLowerCase();
  const hits=new Set(all.filter(task=>task.text?.toLocaleLowerCase().includes(filter)).map(task=>byTurn.get(task.turnId)?.root ?? task.turnId));
  const shown = tasks.filter(task => !filter || hits.has(task.turnId) || (`#${task.number}`).includes(filter));
  const title = t('groups.tasks.title');
  const label = (task: Task) => task.text ?? (historyError ? t('groups.tasks.unavailable') : t('groups.loading'));
  const openMenu = () => { setSelected(''); setQuery(''); setJumpError(false); setOpen(true); };
  return <div ref={panel} className={styles.taskDock} data-group-task-nav={native ? 'native' : 'tasks'} data-compact={compact || undefined}>
    <button type="button" ref={toggle} className={styles.taskTrigger} aria-label={title} title={title}
      aria-expanded={open} aria-controls={panelId} onClick={() => open ? close() : openMenu()}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
        <path d="M5.5 3.5H14M5.5 8H14M5.5 12.5H14M2 3.5h.25M2 8h.25M2 12.5h.25"/>
      </svg>
      {!compact && <span>{t('groups.tasks.short')}</span>}
    </button>
    {!native && !compact && <nav ref={marks} className={styles.taskMarks} aria-label={t('groups.tasks.prompts')}>
      {prompts.map(task => <button key={task.id} type="button" tabIndex={open ? -1 : 0} data-task-mark={task.number}
        aria-label={t('groups.tasks.jump', { number: task.number })} aria-current={active === task.id || undefined}
        title={task.text || stamp.format(task.at)} onClick={() => void jump(task)}><span>{task.number}</span></button>)}
    </nav>}
    {open && <section id={panelId} role="dialog" aria-label={title} className={styles.taskPanel} data-detail={current ? 'true':undefined}>
      {current ? <TaskRecord key={current} root={current} view={view} actions={actions} t={t} name={name}
        earlier={directory.earlier ? { loading: directory.loading, failed: directory.failed, load: directory.failed ? directory.retry : directory.more } : undefined}
        title={id=>{const item=starts.get(id);return item?label(item):t('groups.tasks.missing');}}
        close={close} back={() => { setSelected(''); directory.retry(); }} jump={id=>{const start=starts.get(id);if(start)void jump(start);}}/> : <>
      <header><strong>{title}</strong><span>{tasks.length}</span>
        <button type="button" onClick={close} aria-label={t('groups.close')}>×</button>
      </header>
      <input type="search" ref={search} value={query} placeholder={t('groups.tasks.search')} aria-label={t('groups.tasks.search')}
        onChange={e => setQuery(e.currentTarget.value)} onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && shown[0]) { e.preventDefault(); void jump(shown[0]); }
        }}/>
      {taskIndex && <div className={styles.taskFilters}><button type="button" aria-pressed={includeChat} onClick={()=>setIncludeChat(!includeChat)}>
        {includeChat?t('groups.tasks.hideChat'):t('groups.tasks.showChat')}</button>
        <small>{t('groups.tasks.pending')} · {taskIndex.rows.filter(r=>r.kind==='pending').length}</small></div>}
      {jumpError && <p role="status">{t('groups.tasks.unavailable')}</p>}
      {directory.loading && <p role="status">{t('groups.loading')}</p>}
      {directory.failed && <button type="button" onClick={directory.retry}>{t('groups.tasks.retry')}</button>}
      {directory.legacy && historyError && <button type="button" onClick={() => setHistoryError(false)}>{t('groups.tasks.retry')}</button>}
      <div className={styles.taskList} ref={list}>
        {shown.map(task => <button type="button" key={task.id} data-task-start={task.number}
          aria-current={activeRoot === task.turnId || undefined} onClick={() => byTurn.has(task.turnId)?setSelected(task.turnId):void jump(task)}>
          <span className={styles.taskNumber}>{String(task.number).padStart(2, '0')}</span>
          <span className={styles.taskText}>{label(task) || t('groups.attachments')}</span>
          <time dateTime={new Date(task.at).toISOString()}>{stamp.format(task.at)}
            {byTurn.has(task.turnId) && <> · {byTurn.get(task.turnId)?.kind==='new'
              ? planLabel(plans.get(task.turnId)??[],t)??taskState(view.group,groups.get(task.turnId)??[],deliveries.get(task.turnId)??[],t)
              : byTurn.get(task.turnId)?.kind==='chat'?t('groups.tasks.chat'):t('groups.tasks.pending')} · {groups.get(task.turnId)?.length} {t('groups.tasks.rounds')}</>}
          </time>
        </button>)}
        {directory.earlier && !directory.loading && !directory.failed &&
          <button type="button" data-group-earlier-tasks="" onClick={directory.more}>{t('groups.tasks.earlier')}</button>}
        {!shown.length && !directory.earlier && !directory.loading && !directory.failed && <p role="status">{t(missing && !historyError ? 'groups.loading' : 'groups.tasks.empty')}</p>}
      </div>
      <footer>
        <button type="button" onClick={() => { setNative(!native); close(); }}>
          {t(native ? 'groups.tasks.restore' : 'groups.tasks.native')}
        </button>
        {reading && <button type="button" onClick={() => void jump(reading)}>{t('groups.tasks.current')}</button>}
        <button type="button" onClick={() => {
          close();
          const scroll = surface.querySelector('[data-conversation-scroll]');
          jumpAtEnd.current = undefined;
          setActive(prompts.at(-1)?.id ?? '');
          scroll?.scrollTo({ top: scroll.scrollHeight, behavior: 'instant' });
        }}>{t('groups.tasks.latest')} ↓</button>
      </footer></>}
    </section>}
  </div>;
}
