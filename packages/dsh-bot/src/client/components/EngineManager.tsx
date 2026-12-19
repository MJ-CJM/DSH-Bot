import { useEffect, useRef, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { acpOperation, type AcpOperation, type AcpSpec, type EngineDirectory } from '../../shared/acp.js';
import { acpCatalog, catalogArgs, catalogName } from '../../shared/acp-catalog.js';
import { EngineCatalog } from './EngineCatalog.js';
import { executorNames } from '../../shared/external-dispatch.js';
import { useSettingsDraft } from './SettingsNavigation.js';
import { useStyleSheet } from '../use-style-sheet.js';
import css from '../styles/engines.module.css?inline';
import styles from '../styles/engines.module.css';
import type { DispatchActions } from './ExternalDispatch.js';

type Connection = EngineDirectory['connections'][number];
type Target = 'dsh' | EngineDirectory['builtins'][number]['engine'] | Connection;
type Picker = {
  bot: string;
  current?: string;
  disabled: boolean;
  onUse(target: Target): void;
};
type Row = { key: string; name: string; status: string; target?: Target; verify?: boolean };
type Props = PropsLocale<'dsh-bot'> & {
  request: NonNullable<DispatchActions['engines']>;
  picker?: Picker;
  initial?: string;
  onBusy?(value: boolean): void;
};

/** Only the conversation has a Bot to switch. Global settings keep the directory and inspector. */
function BotEngineList({ picker, rows, selected, busy, details, t }: PropsLocale<'dsh-bot'> & {
  picker: Picker;
  rows: Row[];
  selected?: string;
  busy: boolean;
  details(key: string): void;
}) {
  if (!rows.length) return <p role="status">{t('acp.noResults')}</p>;
  return (
    <div className={styles.choices}>
      {rows.map(({ key, name, status, target, verify }) => {
        const current = key === picker.current;
        const separateDetails = !!target && target !== 'dsh';
        const alreadyDsh = current && target === 'dsh';
        return (
          <div key={key} className={styles.row}>
            <button
              type="button"
              className={styles.choice}
              aria-current={current || undefined}
              data-return-focus={selected === key && !separateDetails ? true : undefined}
              disabled={busy || alreadyDsh || (!!target && picker.disabled)}
              onClick={() => target ? picker.onUse(target) : details(key)}
            >
              <span className={styles.description}>
                <span>{name} {current && <span className={styles.current}>{t('acp.current')}</span>}</span>
                <small>{status}</small>
              </span>
              {!alreadyDsh && (
                <span className={target ? styles.action : styles.info}>
                  {t(!target ? 'acp.details' : verify ? 'acp.verify' : current ? 'acp.configure' : 'acp.choose')}
                </span>
              )}
            </button>
            {separateDetails && (
              <button
                type="button"
                className={styles.info}
                data-return-focus={selected === key || undefined}
                aria-label={t('acp.detailsFor', { name })}
                disabled={busy}
                onClick={() => details(key)}
              >
                {t('acp.details')}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function EngineManager({ request, picker, initial, t, onBusy }: Props) {
  useStyleSheet('bot-engines', css);
  const [data, setData] = useState<EngineDirectory>();
  const [selected, select] = useState(initial);
  const [detail, setDetail] = useState(!!initial);
  const [search, filter] = useState('');
  const [form, edit] = useState<AcpSpec>();
  const [autoFilled, setAutoFilled] = useState(false);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [detected, setDetected] = useState<EngineDirectory['detected']>();
  const [trust, approve] = useState(false);
  const [replace, setReplace] = useState<Connection>();
  const [confirm, ask] = useState<'disable' | 'remove'>();
  const [error, fail] = useState<string>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const mounted = useRef(false);
  const panel = useRef<HTMLElement>(null);
  const env = data?.environment;
  function builtinStatus(item: EngineDirectory['builtins'][number]) {
    if (item.login === 'signedOut') return t('engine.login.signedOut');
    if (item.status !== 'ready') return t(('engine.product.' + item.status) as 'engine.product.missing');
    if (item.engine !== 'codex' || !env) return t('acp.ready');
    return item.login ? t(`engine.login.${item.login}`) : t('engines.detected');
  }
  const off = env?.enabled === false;
  const connection = data?.connections.find((c) => c.id === selected);
  const chosen = data?.builtins.find((c) => c.engine === selected);
  const builtin = chosen ?? (!connection ? data?.builtins[0] : undefined);
  const showingDetail = detail && !!(connection || chosen);
  const step = form ? 'form' : adding ? 'add' : showingDetail ? 'detail' : 'directory';
  const previous = useRef(step);
  useEffect(() => {
    if (busy || previous.current === step) return;
    previous.current = step;
    const root = panel.current;
    if (!root) return;
    if (step === 'directory') {
      (root.querySelector<HTMLElement>('[data-return-focus], button[aria-pressed="true"]') ??
        root.querySelector<HTMLElement>('button:not(:disabled)'))?.focus();
    } else if (step === 'detail') {
      root.querySelector<HTMLElement>('h3')?.focus();
    } else root.querySelector<HTMLElement>('input')?.focus();
  }, [busy, step]);
  useSettingsDraft(!!form);
  function change(value: AcpSpec | undefined, automatic = false) {
    setAutoFilled(automatic);
    edit(value);
    approve(false);
    fail(undefined);
  }
  async function run(op: AcpOperation) {
    if (lock.current) return;
    const input = acpOperation.safeParse(op);
    if (!input.success) {
      fail(t('acp.badInput'));
      return;
    }
    lock.current = true;
    setBusy(true);
    onBusy?.(true);
    fail(undefined);
    try {
      const next = await request(input.data);
      if (!mounted.current) return;
      setData(next);
      if (op.op === 'configure' || next.environment?.enabled === false) {
        select(undefined);
        setDetail(false);
        filter('');
        setDetected(undefined);
        setAdding(false);
        cancel();
      }
      if (next.problem) {
        fail(t(('acp.problem.' + next.problem) as 'acp.problem.program'));
        return;
      }
      if (op.op === 'catalog') {
        setDetected(next.detected);
        if (form && form.template !== 'custom') {
          const path = next.detected?.[form.template];
          if (path) change({ ...form, path }, true);
          else fail(t('acp.problem.missing'));
        }
      }
      if (op.op === 'probe') {
        select(next.connections.find((c) => c.name === op.spec.name.trim())?.id);
        change(undefined);
        setAdding(false);
        setReplace(undefined);
        setDetail(true);
        filter('');
      }
      if (op.op === 'remove') {
        select(undefined);
        filter('');
        setDetail(false);
      }
      ask(undefined);
    } catch {
      if (mounted.current) fail(t(op.op === 'configure' ? 'acp.problem.apply' : 'acp.error'));
    } finally {
      lock.current = false;
      if (mounted.current) {
        setBusy(false);
        onBusy?.(false);
      }
    }
  }
  // A passive list once per mount. Edits and draft callbacks must not restart discovery.
  const initialRequest = useRef(run);
  useEffect(() => {
    mounted.current = true;
    void initialRequest.current({ op: 'list' });
    return () => {
      mounted.current = false;
    };
  }, []);
  const users = connection?.users ?? builtin?.users ?? [];
  const name = connection?.name ?? (builtin ? executorNames[builtin.engine] : '');
  const rows: Row[] = [
    ...(picker ? [{ key: 'dsh', name: 'DSH', status: t('profile.botModel'), target: 'dsh' as const }] : []),
    ...(off ? [] : data?.builtins ?? []).map((item): Row => ({
      key: item.engine,
      name: executorNames[item.engine],
      target:
        item.login !== 'signedOut' &&
        (item.status === 'ready' ||
          (item.status === 'identity' && (item.engine !== 'antigravity' || item.login === 'api')))
          ? item.engine
          : undefined,
      verify: item.status === 'identity',
      status: builtinStatus(item),
    })),
    ...(off ? [] : data?.connections ?? []).map((item) => ({
      key: item.id,
      name: item.name,
      status: t(('acp.' + item.state) as 'acp.ready'),
      target: data?.available && item.state === 'ready' ? item : undefined,
    })),
  ].filter((r) => r.name.toLowerCase().includes(search.trim().toLowerCase()));
  const review =
    connection && data?.review?.id === connection.id && data.review.revision === connection.revision
      ? data.review
      : undefined;
  const target = connection && { id: connection.id, revision: connection.revision };
  const cancel = () => {
    change(undefined);
    setReplace(undefined);
    ask(undefined);
  };
  function showDetails(key: string) {
    select(key);
    setDetail(true);
    cancel();
  }
  function scan() {
    setDetected(undefined);
    approve(false);
    void run({ op: 'catalog' });
  }
  function add(template: AcpSpec['template'], existing?: string) {
    cancel();
    if (existing) {
      select(existing);
      setDetail(true);
      filter('');
      setAdding(false);
      return;
    }
    const duplicate =
      template !== 'custom' &&
      data?.connections.some((c) => c.name.toLowerCase() === catalogName(template).toLowerCase());
    change(
      template === 'custom'
        ? { template, name: '', path: '', args: [] }
        : {
            template,
            name: catalogName(template) + (duplicate ? ' (2)' : ''),
            path: detected?.[template] ?? '',
            args: catalogArgs(template),
          },
      template !== 'custom' && !!detected?.[template],
    );
  }
  const recipe = form && form.template !== 'custom' ? acpCatalog[form.template] : undefined;
  return (
    <section ref={panel} className={styles.manager} aria-busy={busy}>
      {!form && !adding && (!env || (picker && data?.available)) && (
        <p>{picker && !showingDetail ? t('acp.pickFor', { name: picker.bot }) : t('acp.scope')}</p>
      )}
      {env && !form && !adding && (!picker || off || !data?.available) && (
        <div className={styles.setup}>
          <div className={styles.setupHeading}>
            <strong>{t('engines.title')}</strong>
            <span role="status">{t(off ? 'engines.disabled' : 'engines.enabled')}</span>
            <Button size="sm" variant={off ? 'primary' : 'outline'} disabled={busy || !env.editable}
              onClick={() => void run({ op: 'configure', expectedEnabled: env.enabled, enabled: !env.enabled })}>
              {t(off ? 'engines.on' : 'engines.off')}
            </Button>
          </div>
          <p>{t('acp.scope')}</p>
          <p>{t(off ? 'engines.before' : 'engines.after')}</p>
          <small>{env.platform === 'darwin' ? 'macOS' : env.platform} {env.arch} · {t('engines.version')} {env.host ?? t('engines.unknown')}</small>
          {!env.editable && <p>{t('acp.problem.editor')}</p>}
          {!env.supported && <p>{t('engines.platform')}</p>}
          {!env.compatible && <p>{t('engines.host')}</p>}
          {!env.subprocess && <p>{t('engines.subprocess')}</p>}
          <details>
            <summary>{t('engines.help')}</summary>
            <p>{t('engines.guide')}</p>
            <small>{t('engines.versions')}</small>
            <code>codex --version · {env.versions.codex.join(' / ')}</code>
            <code>claude --version · {env.versions.claude.join(' / ')}</code>
            <code>opencode --version · {env.versions.opencode.join(' / ')}</code>
            {env.versions.antigravity?.length ? <code>agy --version · {env.versions.antigravity.join(' / ')}</code> : null}
          </details>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {!form && !adding && (
        <div className={styles.actions}>
          {picker && showingDetail ? (
            <Button variant="outline" disabled={busy} onClick={() => { cancel(); setDetail(false); }}>
              {t('acp.back')}
            </Button>
          ) : data?.available && (
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                cancel();
                setQuery('');
                setAdding(true);
                scan();
              }}
            >
              {t('acp.add')}
            </Button>
          )}
          <Button variant="ghost" disabled={busy} onClick={() => void run({ op: 'refresh' })}>
            {t(env ? 'engines.scan' : 'acp.refresh')}
          </Button>
        </div>
      )}
      {busy && <p role="status">{t('engine.product.checking')}</p>}
      {data && !env && !data.available && <p role="status">{t('acp.unavailable')}</p>}
      {form ? (
        <>
          <h3>{autoFilled ? form.name : (recipe?.name ?? t(replace ? 'acp.recheck' : 'acp.custom'))}</h3>
          {recipe && autoFilled ? (
            <div className={styles.review}>
              <code dir="ltr">{form.path}</code>
              <code dir="ltr">{recipe.args.join(' ')}</code>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => change(form)}>
                {t('acp.editProgram')}
              </Button>
            </div>
          ) : (
            <>
              {recipe && (
                <>
                  <code dir="ltr">{[recipe.commands[0], ...recipe.args].join(' ')}</code>
                  {!form.path && <p>{t('acp.pathHelp')}</p>}
                </>
              )}
              <label>
                {t('acp.name')}
                <input
                  type="text"
                  value={form.name}
                  maxLength={48}
                  disabled={busy}
                  onChange={(e) => change({ ...form, name: e.target.value })}
                />
              </label>
              <label>
                {t('acp.path')}
                <input
                  type="text"
                  value={form.path}
                  spellCheck={false}
                  disabled={busy}
                  onChange={(e) => change({ ...form, path: e.target.value })}
                />
              </label>
              {recipe ? (
                <div className={styles.actions}>
                  <Button variant="outline" disabled={busy} onClick={scan}>
                    {t('acp.find')}
                  </Button>
                </div>
              ) : (
                <label>
                  {t('acp.args')}
                  <textarea
                    rows={2}
                    disabled={busy}
                    value={form.args.join('\n')}
                    onChange={(e) => change({ ...form, args: e.target.value.split('\n') })}
                  />
                </label>
              )}
            </>
          )}
          <p>
            {t(
              form.template === 'qwen'
                ? 'acp.qwenHelp'
                : form.template === 'goose'
                  ? 'acp.gooseHelp'
                  : 'acp.isolation',
            )}
          </p>
          {recipe && form.template !== 'qwen' && form.template !== 'goose' && <p>{t('acp.offlineProduct')}</p>}
          {replace && <p>{t('acp.closeHint')}</p>}
          <label className={styles.check}>
            <input type="checkbox" checked={trust} disabled={busy} onChange={(e) => approve(e.target.checked)} />
            {t('acp.trust')}
          </label>
          <div className={styles.actions}>
            <Button variant="ghost" onClick={cancel} disabled={busy}>
              {t(adding ? 'acp.back' : 'actions.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={busy || !trust || !form.name.trim() || !form.path.trim()}
              onClick={() =>
                void run({
                  op: 'probe',
                  consent: true,
                  spec: { ...form, path: form.path.trim(), args: form.args.map((a) => a.trim()).filter(Boolean) },
                  replace: replace && { id: replace.id, revision: replace.revision },
                })
              }
            >
              {t('acp.probe')}
            </Button>
          </div>
        </>
      ) : adding ? (
        <EngineCatalog
          t={t}
          busy={busy}
          detected={detected}
          connections={data?.connections ?? []}
          query={query}
          filter={setQuery}
          open={add}
          refresh={scan}
          back={() => {
            cancel();
            setAdding(false);
          }}
        />
      ) : (
        data && (!off || !!picker) && (!!picker || data.builtins.length + data.connections.length > 0) && (
          <>
            {data.connections.length > 0 && !(picker && showingDetail) && (
              <input
                type="text"
                aria-label={t('acp.search')}
                placeholder={t('acp.search')}
                value={search}
                onChange={(e) => filter(e.target.value)}
              />
            )}
            <div className={picker ? styles.picker : styles.layout}>
              {picker && !showingDetail && (
                <BotEngineList picker={picker} rows={rows} selected={selected} busy={busy} details={showDetails} t={t} />
              )}
              {!picker && (
                <div className={styles.list + ' ' + (!showingDetail ? '' : styles.hidden)}>
                  {rows.map((r) => (
                    <button
                      type="button"
                      disabled={busy}
                      aria-pressed={r.key === (connection?.id ?? builtin?.engine)}
                      key={r.key}
                      onClick={() => showDetails(r.key)}
                    >
                      {r.name}
                      <small>{r.status}</small>
                    </button>
                  ))}
                </div>
              )}
              <div hidden={!!picker && !showingDetail} className={styles.detail + ' ' + (showingDetail ? '' : styles.hidden)}>
                {!picker && <div className={styles.back}>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      cancel();
                      setDetail(false);
                    }}
                  >
                    {t('acp.back')}
                  </Button>
                </div>}
                <h3 tabIndex={-1}>{name}</h3>
                {connection && target ? (
                  <>
                    <p>{t(('acp.' + connection.state) as 'acp.ready')}</p>
                    {confirm ? (
                      <>
                        <p>{t('acp.closeHint')}</p>
                        <div className={styles.actions}>
                          <Button disabled={busy} variant="ghost" onClick={cancel}>
                            {t('actions.cancel')}
                          </Button>
                          <Button disabled={busy} onClick={() => void run({ op: confirm, ...target })}>
                            {t(confirm === 'disable' ? 'acp.disable' : 'acp.remove')}
                          </Button>
                        </div>
                      </>
                    ) : (
                      <>
                        {connection.state === 'pending' && <p>{t('acp.trialHint')}</p>}
                        {connection.state === 'auth' && !review && (
                          <p>{t(connection.product === 'goose' ? 'acp.gooseHelp' : 'acp.qwenHelp')}</p>
                        )}
                        {connection.live && (
                          <p>
                            {t('acp.localActive')} · {connection.live.endpoint}
                          </p>
                        )}
                        {review && (
                          <div className={styles.review}>
                            <strong>{review.provider}</strong>
                            <code dir="ltr">{review.endpoint}</code>
                            <span>
                              {t('acp.source')} · {review.variable}
                            </span>
                            <span>
                              {t('engine.product.default')} · {review.models[0]?.id}
                            </span>
                            <p>{t('acp.onlineConsent')}</p>
                            <div className={styles.actions}>
                              <Button disabled={busy} variant="ghost" onClick={() => void run({ op: 'list' })}>
                                {t('actions.cancel')}
                              </Button>
                              <Button
                                disabled={busy}
                                variant="primary"
                                onClick={() =>
                                  void run({
                                    op: 'connectProfile',
                                    ...target,
                                    ticket: review.ticket,
                                    consent: true,
                                  })
                                }
                              >
                                {t('acp.onlineTrial')}
                              </Button>
                            </div>
                          </div>
                        )}
                        <div className={styles.actions}>
                          {connection.state === 'ready' && picker && (
                            <Button
                              variant="primary"
                              disabled={busy || picker.disabled || !data.available}
                              onClick={() => picker.onUse(connection)}
                            >
                              {t('acp.use', { name: picker.bot })}
                            </Button>
                          )}
                          {!review && (connection.state === 'auth' || connection.live) && (
                            <Button
                              variant="outline"
                              disabled={busy || !data.available}
                              onClick={() => void run({ op: 'inspectProfile', ...target })}
                            >
                              {t('acp.inspectProfile')}
                            </Button>
                          )}
                          {connection.state === 'ready' && !connection.live && !connection.profileOnly && (
                            <div>
                              <p>{t('acp.testProfileHint')}</p>
                              <Button variant="outline" disabled={busy || !data.available}
                                onClick={() => void run({ op: 'testProfile', ...target, consent: true })}>
                                {t('acp.testProfile')}
                              </Button>
                            </div>
                          )}
                          {connection.state === 'pending' && (
                            <Button
                              variant="primary"
                              disabled={busy || !data.available}
                              onClick={() => void run({ op: 'trial', ...target, consent: true })}
                            >
                              {t('acp.trial')}
                            </Button>
                          )}
                          <Button
                            variant="outline"
                            disabled={busy || !data.available}
                            onClick={() => {
                              setReplace(connection);
                              change({
                                name,
                                path: connection.path,
                                args: connection.args,
                                template: connection.product ?? connection.template,
                              });
                            }}
                          >
                            {t('acp.recheck')}
                          </Button>
                          {connection.state !== 'disabled' && (
                            <Button disabled={busy} variant="ghost" onClick={() => ask('disable')}>
                              {t('acp.disable')}
                            </Button>
                          )}
                          <Button disabled={busy} variant="ghost" onClick={() => ask('remove')}>
                            {t('acp.remove')}
                          </Button>
                        </div>
                      </>
                    )}
                    <p>{t(connection.live ? 'acp.singleOnly' : connection.profileOnly ? 'acp.profileOnly' : 'acp.limit')}</p>
                    <code dir="ltr">
                      {[
                        connection.path,
                        ...(connection.template === 'custom'
                          ? connection.args
                          : acpCatalog[connection.template].args),
                      ].join(' ')}
                    </code>
                  </>
                ) : (
                  builtin && (
                    <>
                      <p role="status">{builtinStatus(builtin)}</p>
                      {builtin.checkedAt !== undefined && (
                        <small>{t('engines.lastCheck')} · {new Date(builtin.checkedAt).toLocaleString()}</small>
                      )}
                      {builtin.engine !== 'codex' && builtin.login && builtin.login !== 'signedOut' &&
                        (builtin.login !== 'signedIn' || builtin.engine === 'antigravity') &&
                        <p>{t(builtin.engine === 'antigravity' && builtin.login === 'api' ? 'engine.antigravityKeys' : `engine.login.${builtin.login}`)}</p>}
                      {builtin.login === 'signedOut' && builtin.engine === 'codex' && <p>{t('engines.loginHelp')}</p>}
                      {builtin.probeIssue && <p role="alert">{t(`engine.probeIssue.${builtin.probeIssue}`)}</p>}
                      {builtin.status === 'identity' && (
                        <p>
                          {builtin.engine === 'antigravity' ? (
                            <>{t('engine.product.antigravityHelp')} {t('engine.product.cli')} · <code>GEMINI_API_KEY</code> / {t('engine.product.api')} · <code>DSH_BOT_ANTIGRAVITY_API_KEY</code></>
                          ) : (
                            t(builtin.engine === 'claude-code' ? 'engine.product.claudeHelp' : 'engine.product.opencodeHelp')
                          )}
                        </p>
                      )}
                      {env && data.available && (builtin.status === 'ready' || builtin.status === 'identity') && (
                        <div className={styles.actions}>
                          <Button size="sm" variant="outline" disabled={busy}
                            onClick={() => void run({ op: 'checkLogin', engine: builtin.engine })}>
                            {t(builtin.engine === 'codex' ? 'engines.checkCodex' : builtin.engine === 'antigravity' ? 'engine.antigravityDetect' : 'engines.check')}
                          </Button>
                          <small>{t(builtin.engine === 'antigravity' ? 'engine.antigravityPinned' : 'engines.checkHint')}</small>
                        </div>
                      )}
                      {picker && builtin.login !== 'signedOut' &&
                        (builtin.status === 'ready' ||
                          (builtin.status === 'identity' && (builtin.engine !== 'antigravity' || builtin.login === 'api'))) && (
                        <div className={styles.actions}>
                          <Button variant="primary" disabled={busy || picker.disabled} onClick={() => picker.onUse(builtin.engine)}>
                            {t(builtin.status === 'ready' ? 'acp.use' : 'acp.recheck', { name: picker.bot })}
                          </Button>
                        </div>
                      )}
                    </>
                  )
                )}
                <dl>
                  <dt>{t('acp.impact')}</dt>
                  <dd>{users.join(', ') || t('acp.none')}</dd>
                  <dt>{t('acp.model')}</dt>
                  <dd>{connection?.model ?? builtin?.model ?? t('acp.unknown')}</dd>
                  <dt>{t('acp.version')}</dt>
                  <dd>{connection?.version ?? builtin?.version ?? '—'}</dd>
                </dl>
              </div>
            </div>
          </>
        )
      )}
    </section>
  );
}
