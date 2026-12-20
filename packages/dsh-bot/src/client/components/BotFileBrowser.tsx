import type { ReactNode } from 'react';
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { FileTypeIcon, IconChevronRightOutlineRegular, IconChevronDownOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { indexNotes, rootFiles, topicFolders, topicPath, type FilePage, type FileOperation } from '../../shared/bot-files.js';
import { builtinCard } from '../builtin-cards.js';
import { parseMemoryReference } from '../../shared/bot-files.js';
import { MEMORY_MAX_BYTES, WORK_INSTRUCTIONS_MAX_BYTES, utf8Bytes } from '../../shared/schema.js';
import type { BotKey } from '../../shared/identity.js';
import type { BotCatalogEntry } from '../state.js';
import { useStyleSheet } from '../use-style-sheet.js';
import { formatDateTime } from '../format.js';
import styles from '../styles/bot-files.module.css';
import css from '../styles/bot-files.module.css?inline';

type Doc = NonNullable<FilePage['file']>;
interface Draft { base: Doc; text: string; seenProposal?: number }
interface Props extends PropsLocale<'dsh-bot'> {
  entry: BotCatalogEntry;
  request(owner: BotKey, op: FileOperation): Promise<FilePage>;
  watch?(refresh: () => Promise<void>): () => void;
  onMemory?(): void;
  onSettings?(): void;
  engineReview?(path: string, revision: number, editing: boolean, save?: () => Promise<boolean>): ReactNode;
}
// Only edits survive navigation. Managed fact payloads are resolved on every open.
const hostDrafts = new WeakMap<Props['request'], Map<string, Draft>>();
export function BotFileBrowser({ entry, request, watch, onMemory, onSettings, engineReview, t }: Props) {
  useStyleSheet('bot-files', css);
  let cache = hostDrafts.get(request);
  if (!cache) { cache = new Map<string, Draft>(); hostDrafts.set(request, cache); }
  const edits = cache;
  const { id, createdAt, name, updatedAt } = entry.bot;
  const key = (path: string) => JSON.stringify([id, createdAt, path]);
  const [page, setPage] = useState<FilePage>();
  const [doc, setDoc] = useState<Doc>();
  const [selected, setSelected] = useState<string>();
  const [tabs, setTabs] = useState<string[]>([]);
  const [draft, setDraft] = useState<Draft>();
  const [openFolders, setOpenFolders] = useState<ReadonlySet<string>>(() => new Set());
  const expandAll = () => setOpenFolders(new Set(Object.values(topicFolders)));
  const [search, setSearch] = useState<string>();
  const [hits, setHits] = useState<string[]>();
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'error' | 'conflict'>();
  const [closing, setClosing] = useState(false);
  const [command, setCommand] = useState<'create' | 'rename' | 'delete' | 'promote' | 'fact' | 'revise'>();
  const [input, setInput] = useState('');
  const factId = useRef('');
  const factRevision = useRef<number>(undefined);
  const tree = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLElement>(null);
  const docPath = doc?.path;
  const fieldId = useId();
  const nameField = useRef<HTMLInputElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const searching = search !== undefined;
  useEffect(() => { if (searching) searchField.current?.focus(); }, [searching]);
  useEffect(() => { if (command) nameField.current?.focus(); }, [command]);
  useEffect(() => { if (docPath) editor.current?.focus({ preventScroll: true }); }, [docPath]);
  const [position, setPosition] = useState<{ left: number; width: number; top: number; bottom: number }>();
  const ticket = useRef(0);
  const openPath = useRef<string>(undefined);
  const writing = useRef(false);
  const activeRead = useRef<() => void>(() => {});
  const load = async (op: FileOperation, options: { closeAfter?: boolean; replace?: string } = {}) => {
    const mutation = !['read', 'list', 'reveal', 'search'].includes(op.op);
    if (writing.current) return false;
    writing.current = mutation;
    const savedDraft = op.op === 'write' ? edits.get(key(op.path)) : undefined;
    const attempt = ++ticket.current;
    setBusy(true); setError(undefined);
    try {
      const next = await request({ botId: id, botCreatedAt: createdAt }, op);
      if (op.op === 'write' && edits.get(key(op.path)) === savedDraft) edits.delete(key(op.path));
      if (ticket.current !== attempt) return false;
      if (op.op === 'search') {
        setHits(next.paths);
        setPage(prev => prev && { ...prev, unavailable: next.unavailable, migration: next.migration });
        expandAll();
        return true;
      }
      if (op.op === 'reveal') return true;
      setPage(next);
      if (op.op === 'list') return true;
      if (options.replace) {
        edits.delete(key(options.replace));
        setTabs(prev => prev.filter(path => path !== options.replace));
      }
      if (op.op === 'restore' && op.path !== 'AGENTS.md') edits.delete(key(op.path));
      if (next.file && !options.closeAfter) {
        const file = next.file;
        if (file.path !== docPath && file.path.startsWith(topicFolders.legacy + '/')) {
          const parent = file.path.slice(0, file.path.lastIndexOf('/'));
          setOpenFolders(current => new Set([...current, topicFolders.legacy, parent]));
        }
        openPath.current = file.path;
        setSelected(file.path); setDoc(file); setDraft(edits.get(key(file.path)));
        setTabs(prev => prev.includes(file.path) ? prev : [...prev, file.path]);
      } else {
        openPath.current = undefined;
        setDoc(undefined); setDraft(undefined);
        if (op.op === 'read' && next.unavailable?.some(item => `${item.folder}/${item.name}` === op.path)) {
          const folder = op.path.slice(0, op.path.lastIndexOf('/'));
          setOpenFolders(current => new Set([...current, topicFolders.legacy, folder]));
        }
      }
      setClosing(false); setCommand(undefined);
      if (op.op === 'create' || op.op === 'move' || op.op === 'delete') { setSearch(undefined); setHits(undefined); }
      return true;
    } catch (e) {
      if (ticket.current === attempt) setError(typeof e === 'object' && e !== null && 'code' in e &&
        String(e.code).endsWith('/conflict') ? 'conflict' : 'error');
      return false;
    } finally { if (mutation) writing.current = false; if (ticket.current === attempt) setBusy(false); }
  };
  activeRead.current = () => { void load(openPath.current ? { op: 'read', path: openPath.current } : { op: 'list' }); };
  useEffect(() => {
    activeRead.current();
    const refresh = () => activeRead.current();
    window.addEventListener('focus', refresh);
    return () => { ticket.current++; window.removeEventListener('focus', refresh); };
  }, []);
  const version = useRef(updatedAt);
  useEffect(() => { if (version.current !== updatedAt) { version.current = updatedAt; activeRead.current(); } }, [updatedAt]);
  const reference = doc && topicPath.safeParse(doc.path).success ? parseMemoryReference(doc.content) : undefined;
  const managedPath = doc?.path === 'MEMORY.md' || reference ? doc?.path : undefined;
  useEffect(() => {
    if (!managedPath || !watch) return;
    let live = true;
    let attempt = 0;
    const off = watch(async () => {
      if (writing.current || openPath.current !== managedPath) return;
      const epoch = ticket.current, n = ++attempt;
      const current = () => live && n === attempt && ticket.current === epoch && openPath.current === managedPath;
      try {
        const next = await request({ botId: id, botCreatedAt: createdAt }, { op: 'read', path: managedPath });
        if (!current()) return;
        setPage(next);
        if (next.file) setDoc(next.file);
        if (factId.current && !next.facts?.some(row => row.id === factId.current)) {
          setCommand(cmd => cmd === 'revise' ? undefined : cmd);
          factId.current = ''; setInput('');
        }
      } catch {
        if (!current()) return;
        setPage(prev => prev && { ...prev, facts: [], memoryRevision: undefined });
        setCommand(undefined); setInput(''); setError('error');
      }
    });
    return () => { live = false; off(); };
  }, [id, createdAt, managedPath, watch, request]);
  // Dock beside a wide conversation pane. A narrow pane uses its full width for one file.
  useLayoutEffect(() => {
    const anchor = tree.current?.closest<HTMLElement>('[data-bot-panel]');
    if (!docPath || !anchor || anchor.closest('[role="dialog"]')) { setPosition(undefined); return; }
    const badge = Array.from(document.querySelectorAll<HTMLElement>('[data-bot-conversation-badge]'))
      .find(el => el.dataset.botConversationBadge === id && el.getBoundingClientRect().width > 0);
    // Measure the actual column containing our conversation badge. The left navigation
    // and right pane can each be resized or collapsed without resizing the window.
    let column: HTMLElement | undefined;
    const boundary = anchor.getBoundingClientRect().left;
    for (let el = badge?.parentElement; el && !el.contains(anchor); el = el.parentElement) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 300 && rect.right <= boundary + 2) column = el;
    }
    const measure = () => {
      const rect = anchor.getBoundingClientRect();
      const center = column?.getBoundingClientRect();
      setPosition(window.innerWidth >= 900 && center && center.width >= 300 && rect.width > 0 ? {
        left: center.left, width: Math.min(center.width, rect.left - center.left), top: Math.max(0, rect.top), bottom: Math.max(0, window.innerHeight - rect.bottom),
      } : undefined);
    };
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : undefined;
    observer?.observe(anchor);
    if (column) observer?.observe(column);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [docPath, id]);
  const workInstructions = doc?.path === 'AGENTS.md' ? doc.workInstructions : undefined;
  const originalText = workInstructions ?? (doc?.path === 'MEMORY.md' ? indexNotes(doc.content) : doc?.content);
  const instructionDrift = workInstructions !== undefined && doc?.canonical !== undefined;
  const instructionsTooLong = workInstructions !== undefined && !!draft && utf8Bytes(draft.text) > WORK_INSTRUCTIONS_MAX_BYTES;
  const unsavedRole = entry.status?.unsavedRole;
  const conflict = doc && draft && (draft.base.hash !== doc.hash ||
    ((doc.path === 'SOUL.md' || workInstructions !== undefined) && draft.base.revision !== doc.revision));
  const editable = doc && (workInstructions !== undefined || (!doc.generated && !reference));
  const saveDisabled = !editable || !!conflict || instructionDrift || instructionsTooLong || (!draft && doc?.canonical === undefined);
  const edit = (text: string, seenProposal = draft?.seenProposal) => {
    if (!doc) return;
    const next = { base: draft?.base ?? doc, text, seenProposal };
    if (text === originalText && doc.canonical === undefined) { edits.delete(key(doc.path)); setDraft(undefined); }
    else { edits.set(key(doc.path), next); setDraft(next); }
  };
  const openFile = (path: string) => {
    if (writing.current) return;
    openPath.current = path;
    void load({ op: 'read', path });
  };
  const returnToTree = (remove: boolean) => {
    const path = doc?.path;
    if (remove) setTabs(prev => prev.filter(p => p !== path));
    openPath.current = undefined;
    setDoc(undefined); setDraft(undefined); setCommand(undefined); setClosing(false);
    requestAnimationFrame(() => Array.from(tree.current?.querySelectorAll<HTMLElement>('[data-path]') ?? [])
      .find(el => el.dataset.path === path)?.focus());
  };
  const save = async (closeAfter = false) => {
    if (!doc || saveDisabled) return false;
    const base = draft?.base ?? doc;
    const saved = await load({ op: 'write', path: doc.path, content: draft?.text ?? originalText ?? '',
      ...(workInstructions !== undefined ? { section: 'workInstructions' as const } : {}),
      seenProposal: draft?.seenProposal, hash: base.hash, revision: base.revision }, { closeAfter });
    if (saved && closeAfter) setTabs(prev => prev.filter(p => p !== doc.path));
    return saved;
  };
  const refresh = () => { setHits(undefined); activeRead.current(); };
  const ask = (cmd: typeof command, value = '') => { factRevision.current = page?.memoryRevision; setCommand(cmd); setInput(value); setClosing(false); setError(undefined); };
  const submit = async () => {
    if (command === 'create' || command === 'rename') {
      const folder = command === 'rename' && doc ? doc.path.slice(0, doc.path.lastIndexOf('/')) : topicFolders.notes;
      const filename = input.trim().replace(/\.md$/iu, '');
      const path = folder + '/' + filename + '.md';
      if (filename.includes('/') || !topicPath.safeParse(path).success) { setError('error'); return; }
      if (command === 'create') await load({ op: 'create', path });
      else if (doc) await load({ op: 'move', path: doc.path, to: path, hash: doc.hash, revision: doc.revision }, { replace: doc.path });
    } else if (doc && command === 'delete') await load({ op: 'delete', path: doc.path, hash: doc.hash, revision: doc.revision }, { replace: doc.path });
    else if (doc && command === 'promote') await load({ op: 'promote', path: doc.path, hash: doc.hash, revision: doc.revision });
    else if (factRevision.current !== undefined && (command === 'fact' || command === 'revise')) {
      const fields = { content: input, expectedRevision: factRevision.current };
      await load(command === 'fact' ? { op: 'remember', ...fields } : { op: 'revise', id: factId.current, ...fields });
    }
  };
  const paths = page?.paths ?? [];
  const match = (p: string) => hits ? hits.includes(p) : p.toLowerCase().includes(search?.toLowerCase() ?? '');
  const unavailable = page?.unavailable ?? [];
  const unavailablePaths = new Set(unavailable.map(item => item.folder ? `${item.folder}/${item.name}` : item.name));
  const topics = paths.filter(p => topicPath.safeParse(p).success && !unavailablePaths.has(p));
  const migration = page?.migration;
  const folderBlocked = (folder: string) => unavailablePaths.has(folder);
  const finderRows = (folder: string, level: number) => unavailable.filter(item => item.folder === folder &&
    item.name.toLocaleLowerCase().includes(search?.toLocaleLowerCase() ?? '')).map(item => (
    <div className={styles.finderItem} key={item.name} data-unavailable={item.name}
      style={{ paddingInlineStart: 10 + (level - 1) * 16 }}>
      <span><bdi>{item.name}</bdi><small>{t(`files.finder.${item.reason}`)}</small></span>
      <button type="button" disabled={busy} onClick={() => { void load({ op: 'reveal', folder: item.folder || undefined }); }}>
        {t('files.finder.reveal')}
      </button>
    </div>));
  const button = (label: string, action: () => void, disabled = false) => <button type="button" disabled={disabled || busy} onClick={action}>{label}</button>;
  const row = (p: string, level: number) => <button type="button" key={p} role="treeitem" aria-level={level} aria-selected={selected === p}
    data-path={p} aria-label={p.split('/').at(-1)} onClick={() => openFile(p)} style={{ paddingInlineStart: 10 + (level - 1) * 16 }}>
    <FileTypeIcon path={p} size={16} /><span>{p.split('/').at(-1)}</span>{edits.has(key(p)) && ' *'}</button>;
  const folderRow = (path: string, level: number) => <button type="button" role="treeitem" aria-level={level}
    data-path={path} style={{ paddingInlineStart: 10 + (level - 1) * 16 }} aria-expanded={openFolders.has(path)}
    onClick={() => setOpenFolders(current => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path); else next.add(path);
      return next;
    })}>{openFolders.has(path) ? <IconChevronDownOutlineRegular size={12} /> : <IconChevronRightOutlineRegular size={12} />}
    <FileTypeIcon kind="folder" size={16} />{path.split('/').at(-1)}</button>;
  const topicRows = (folder: string, level: number) => topics
    .filter(p => p.slice(0, p.lastIndexOf('/')) === folder && match(p)).map(p => row(p, level));
  const form = command && <form className={styles.form} onSubmit={e => { e.preventDefault(); void submit(); }}>
    {command === 'delete' || command === 'promote' ? <p>{t(`files.${command}`)} · <strong>{doc?.path}</strong></p> :
      <><label htmlFor={fieldId}>{t(`files.${command}`)}</label><input id={fieldId} ref={nameField} value={input} required onChange={e => setInput(e.target.value)} /></>}
    {command === 'promote' && <p>{t('files.promotionHelp')}</p>}
    <div>{button(t('files.cancel'), () => setCommand(undefined))} <button type="submit" disabled={busy}>{t('files.confirm')}</button></div>
  </form>;
  const warning = error && <p role="alert">{t(`files.${error}`)} {button(t('bots.refresh'), refresh)}</p>;
  const topic = doc?.path.startsWith(topicFolders.legacy + '/');
  const archived = doc?.path.startsWith(topicFolders.archive + '/');
  const builtinRole = entry.bot.builtinRole;
  const roleLanguage = doc?.path === 'SOUL.md' && builtinRole
    ? (['zh', 'en'] as const).find(lang => builtinCard(builtinRole, lang).persona === entry.bot.persona.prefix) : undefined;
  const noteTooLarge = topic && doc && utf8Bytes(doc.content) > MEMORY_MAX_BYTES;
  return <div className={styles.browser} data-bot-materials={id} ref={tree}>
    <header><strong>{name}</strong><div className={styles.tools}>
      <button type="button" aria-label={t('files.search')} onClick={() => { setSearch(search === undefined ? '' : undefined); setHits(undefined); }}><IconSearchOutlineRegular size={16} /></button>
      <button type="button" aria-label={t('files.collapse')} onClick={() => setOpenFolders(new Set())}>⊟</button>
      <button type="button" aria-label={t('bots.refresh')} disabled={busy} onClick={refresh}><IconRefreshOutlineRegular size={16} /></button>
      <button type="button" aria-expanded={more} aria-label={t('card.more')} onClick={() => setMore(v => !v)}>···</button>
    </div></header>
    {more && <div className={styles.form}><span>{t('files.createdOn', { date: formatDateTime(createdAt, t('activity.locale')) })}</span>
      <code>{page?.root}</code>{button(t('files.reveal'), () => { void load({ op: 'reveal' }); })}</div>}
    {search !== undefined && <form className={styles.tools} onSubmit={e => { e.preventDefault(); if (search.trim()) void load({ op: 'search', query: search }); }}>
      <input ref={searchField} aria-label={t('files.search')} value={search} onChange={e => { setSearch(e.target.value); setHits(undefined); expandAll(); }} />
      <button type="submit" disabled={!search.trim() || busy}>{t('files.searchContent')}</button></form>}
    {!doc && warning}{!page && error && onSettings && button(t('botPanel.settings'), onSettings)}
    {migration?.status === 'blocked' && <p role="status">{t(`files.finder.${migration.reason ?? 'moveConflict'}`)} {button(t('bots.refresh'), refresh)}</p>}
    {!!migration?.moved.length && <details><summary>{t('files.finder.migrated')}</summary><ul>
      {migration.moved.map(item => <li key={item.from}><bdi>{item.from}</bdi> → <bdi>{item.to}</bdi></li>)}
    </ul></details>}
    {!page && !error && <p role="status">{t('bots.loading')}</p>}
    {page && <div className={styles.tree} role="tree" aria-label={name} onKeyDown={e => {
      const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="treeitem"]'));
      const current = e.target as HTMLButtonElement, i = rows.indexOf(current);
      if (i < 0) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus(); }
      if ((e.key === 'ArrowRight' && current.getAttribute('aria-expanded') === 'false') || (e.key === 'ArrowLeft' && current.getAttribute('aria-expanded') === 'true')) { e.preventDefault(); current.click(); }
    }}>
      {!folderBlocked(topicFolders.legacy) && folderRow(topicFolders.legacy, 1)}
      {!folderBlocked(topicFolders.legacy) && openFolders.has(topicFolders.legacy) && <fieldset aria-label={topicFolders.legacy}>
        {[topicFolders.notes, topicFolders.archive].filter(folder => !folderBlocked(folder)).map(folder => <Fragment key={folder}>
          {folderRow(folder, 2)}
          {openFolders.has(folder) && topicRows(folder, 3)}
          {openFolders.has(folder) && finderRows(folder, 3)}
        </Fragment>)}
        {finderRows(topicFolders.legacy, 2)}
        {button(t('files.create'), () => { returnToTree(false); ask('create'); }, folderBlocked(topicFolders.notes))}
        {onMemory && button(t('profile.memory'), onMemory)}
      </fieldset>}
      {rootFiles.filter(match).map(p => row(p, 1))}
      {finderRows('', 1)}
    </div>}
    {!doc && form}
    {!doc && tabs.length > 0 && <div className={styles.tools}>{tabs.map(p => <button type="button" key={p} onClick={() => openFile(p)}>{p}</button>)}</div>}
    {doc && <section ref={editor} tabIndex={-1} className={position ? styles.docked : styles.editor} style={position} data-bot-file={doc.path}
      aria-label={doc.path} aria-busy={busy} onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (!busy && draft) void save(); } }}>
      <nav aria-label={t('files.openTabs')}>{button(t(position ? 'files.chat' : 'files.back'), () => returnToTree(false))}
        {tabs.map(p => <button type="button" key={p} title={p} aria-current={doc.path === p ? 'page' : undefined} onClick={() => openFile(p)}>{p.split('/').at(-1)}{edits.has(key(p)) && ' *'}</button>)}
        <button type="button" aria-label={t('files.close')} disabled={busy} onClick={() => draft ? setClosing(true) : returnToTree(true)}>×</button></nav>
      <h3>{doc.path}{doc.path === 'MEMORY.md' && ` · ${t('files.noteIndex')}`}</h3>
      {doc.path === 'MEMORY.md' && <p>{t('files.indexGuide')}</p>}
      {roleLanguage && <p>{t(roleLanguage === 'zh' ? 'files.builtinZh' : 'files.builtinEn')}</p>}
      {noteTooLarge && <p>{t('files.factLimit')}</p>}
      {warning}
      {(doc.canonical !== undefined || conflict) && <div className={styles.form}>
        <strong>{t(instructionDrift ? 'files.instructionsDiskChanged' : 'files.changed')}</strong>
        <pre>{instructionDrift ? doc.content : (workInstructions ?? doc.canonical ?? doc.content)}</pre>
        {draft && conflict && !instructionDrift && button(t('files.rebase'), () => { const next = { ...draft, base: doc }; edits.set(key(doc.path), next); setDraft(next); })}
        {doc.canonical !== undefined && button(t('files.restore'), () => { void load({ op: 'restore', path: doc.path, hash: doc.hash, revision: doc.revision }); }, !!draft && !instructionDrift)}
      </div>}
      {workInstructions !== undefined ? <>
        <label htmlFor={fieldId + '-instructions'}>{t('files.workInstructions')}</label>
        <p id={fieldId + '-instructions-help'}>{t('files.workInstructionsHelp')}</p>
        <textarea id={fieldId + '-instructions'} aria-describedby={fieldId + '-instructions-help'} aria-invalid={instructionsTooLong}
          value={draft?.text ?? workInstructions} disabled={busy} onChange={e => edit(e.target.value)} />
        {instructionsTooLong && <p role="alert">{t('files.workInstructionsTooLong')}</p>}
      </> : doc.generated ? <><p>{t('files.generated')}</p><pre>{doc.content}</pre></> :
        reference ? <p>{page?.facts?.[0]?.content ?? t('files.forgotten')}</p> :
        <textarea aria-label={doc.path} value={draft?.text ?? originalText} disabled={busy} onChange={e => edit(e.target.value)} />}
      {(doc.path === 'SOUL.md' || workInstructions !== undefined) && <>
        {draft && <details><summary>{t('materials.previous')}</summary><pre>{originalText}</pre></details>}
        {engineReview?.(doc.path, doc.revision, !!draft, busy || saveDisabled ? undefined : () => save())}
      </>}
      <div className={styles.tools}>
        {editable && button(t('files.save'), () => { void save(); }, saveDisabled)}
        {doc.path === 'SOUL.md' && unsavedRole && button(t('botPanel.roleUnsavedEdit'), () => edit(unsavedRole.prefix, unsavedRole.at))}
        {doc.path === 'CLAUDE.md' && button('AGENTS.md', () => openFile('AGENTS.md'))}
        {doc.path === 'bot.json' && onSettings && button(t('botPanel.settings'), onSettings)}
        {topic && <>
          {button(t('files.rename'), () => ask('rename', doc.path.slice(doc.path.lastIndexOf('/') + 1, -3)), !!draft)}
          {button(t(archived ? 'files.unarchive' : 'files.archive'), () => { void load({ op: 'move', path: doc.path,
            to: (archived ? topicFolders.notes : topicFolders.archive) + '/' + doc.path.split('/').at(-1), hash: doc.hash, revision: doc.revision }, { replace: doc.path }); }, !!draft)}
          {button(t('files.delete'), () => ask('delete'), !!draft)}
          {!reference && button(t('files.promote'), () => ask('promote'), !!draft || !doc.content.trim() || !!noteTooLarge || !entry.bot.memory.enabled)}
        </>}
        {(doc.path === 'MEMORY.md' || reference) && onMemory && button(t('files.manageFacts'), onMemory)}
      </div>
      {workInstructions !== undefined && <><p>{t('files.instructionsOverview')}</p><pre>{doc.instructionsOverview}</pre></>}
      {doc.path === 'MEMORY.md' && <>
        {topics.map(p => <button type="button" className={styles.link} key={p} onClick={() => openFile(p)}>{p}</button>)}
        <h3>{t('files.facts')}</h3>{page?.facts?.map(f => <div key={f.id}>{f.content} {button(t('files.revise'), () => { factId.current = f.id; ask('revise', f.content); }, !!draft)}</div>)}
        {button(t('files.fact'), () => ask('fact'), !!draft || page?.memoryRevision === undefined || !entry.bot.memory.enabled)}
      </>}
      {closing && <div className={styles.form}>{t('files.unsaved')}<div>{button(t('files.save'), () => { void save(true); }, saveDisabled)}
        {button(t('files.discard'), () => { edits.delete(key(doc.path)); returnToTree(true); })}{button(t('files.cancel'), () => setClosing(false))}</div></div>}
      {form}
    </section>}
  </div>;
}
