import { useState } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { BotRecord } from '../../shared/schema.js';
import {
  computerDefaults,
  computerSettings,
  activeStates,
  type ComputerSettings,
  type ComputerInput,
  type ComputerView,
  type Receipt,
} from '../../shared/computer.js';
import type { ComputerMethods } from '../../shared/channel-contract.js';
import { useStyleSheet } from '../use-style-sheet.js';
import { useBotService } from './use-bot-service.js';
import { useSettingsDraft } from './SettingsNavigation.js';
import css from '../styles/bot-services.module.css?inline';
import styles from '../styles/bot-services.module.css';

type Locale = PropsLocale<'dsh-bot'>;
type Action = ComputerInput['action'];
type Send = (action: Action, revision?: number) => Promise<ComputerView | undefined>;

// An unconfigured Bot's status does not probe Docker. Keep the result of the
// explicit check with this Bot's creation form, independently of status polls.
function DockerCheck({ send, t }: Locale & { send: Send }) {
  const [last, setLast] = useState<{ time: string; platform?: string }>();
  const check = async () => {
    setLast(undefined);
    const result = await send({ kind: 'check' });
    if (result?.state === 'absent' && (result.platform || result.issue === 'computer-docker')) {
      setLast({ time: new Date().toLocaleTimeString(), platform: result.issue ? undefined : result.platform });
    }
  };
  return (
    <>
      <button type="button" onClick={() => void check()}>{t('pc.check')}</button>
      {last && (
        <span role="status">
          {t('pc.lastCheck', { time: last.time })} ·{' '}
          {last.platform ? <>{t('pc.available')} · {last.platform}</> : t('pc.dockerUnavailable')}
        </span>
      )}
    </>
  );
}

function Settings({
  initial,
  rev,
  create,
  send,
  t,
}: Locale & { initial: ComputerSettings; rev: number; create: boolean; send: Send }) {
  const [form, set] = useState(initial);
  const dirty = JSON.stringify(initial) !== JSON.stringify(form);
  useSettingsDraft(dirty);
  const valid = computerSettings.safeParse(form).success;
  return (
    <section className={styles.stack}>
      {create && (
        <div className={styles.stack}>
          <strong>
            {t(form.useDesktop ? 'pc.desktop' : 'pc.independent')} ·{' '}
            {t(form.install ? 'pc.auto' : 'pc.local')}
          </strong>
          {form.useDesktop && <p>{t('pc.desktopHint')}</p>}
        </div>
      )}
      <details open={!create && !initial.model}>
        <summary>{t('pc.settings')}</summary>
        <div className={styles.stack}>
          <label>
            <input
              type="checkbox"
              checked={!!form.useDesktop}
              onChange={(e) =>
                set({ ...form, useDesktop: e.currentTarget.checked, model: '', provider: undefined })
              }
            />
            {t('pc.desktop')}
          </label>
          {form.useDesktop ? (
            <p>
              {t('pc.desktopHint')} {form.provider} {form.model}
            </p>
          ) : (
            <>
              <p>{t('pc.endpointHint')}</p>
              <label>
                {t('pc.endpoint')}
                <input
                  value={form.endpoint}
                  placeholder={computerDefaults.endpoint}
                  onChange={(e) => set({ ...form, endpoint: e.currentTarget.value })}
                />
              </label>
              <label>
                {t('pc.model')}
                <input value={form.model} onChange={(e) => set({ ...form, model: e.currentTarget.value })} />
              </label>
            </>
          )}
          <label>
            <input
              type="checkbox"
              checked={form.install}
              onChange={(e) => set({ ...form, install: e.currentTarget.checked })}
            />
            {t('pc.install')}
          </label>
          <p>{t('pc.downloadHint')}</p>
          <div className={styles.grid}>
            {(['steps', 'minutes', 'memoryMiB', 'downloadMiB', 'toolsMiB'] as const).map((key) => (
              <label key={key}>
                {t(`pc.${key}`)}
                <input
                  type="number"
                  value={form[key]}
                  onChange={(e) => set({ ...form, [key]: Number(e.currentTarget.value) })}
                />
              </label>
            ))}
          </div>
          {!valid && <p role="alert">{t('pc.invalid')}</p>}
          {!create && (
            <div className={styles.actions}>
              <button
                type="button"
                disabled={!valid || !dirty}
                onClick={() => void send({ kind: 'configure', settings: form }, rev)}
              >
                {t('opt.save')}
              </button>
              <button type="button" disabled={!dirty} onClick={() => set(initial)}>
                {t('opt.cancel')}
              </button>
            </div>
          )}
        </div>
      </details>
      {create && (
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.primary}
            disabled={!valid}
            onClick={() => void send({ kind: 'create', settings: form }, rev)}
          >
            {t('pc.create')}
          </button>
          <DockerCheck t={t} send={send} />
        </div>
      )}
    </section>
  );
}

function issueText(t: Locale['t'], code?: string) {
  switch (code) {
    case 'computer-relay':
      return t('pc.relayIssue');
    case 'computer-desktop':
      return t('pc.desktopIssue');
    case 'computer-output-limit':
      return t('pc.outputLimit');
    case 'computer-output-rejected':
      return t('pc.outputRejected');
    case 'computer-output-incomplete':
    case 'computer-output-empty':
      return t('pc.outputIncomplete');
    case 'computer-output-provider':
    case 'computer-model':
      return t('pc.modelIssue');
    case 'computer-budget':
      return t('pc.budgetIssue');
    case 'computer-source':
    case 'computer-integrity':
    case 'computer-install':
    case 'computer-download':
      return t('pc.installIssue');
    case 'computer-installation-denied':
      return t('pc.installDenied');
    case 'computer-verification':
      return t('pc.verifyIssue');
    case 'computer-interrupted':
    case 'computer-stop-unconfirmed':
      return t('pc.uncertainHint');
    default:
      return t('pc.problem');
  }
}
function Proof({ id, t, send }: Locale & { id: string; send: Send }) {
  const [data, set] = useState<ComputerView['evidence']>();
  if (!data)
    return (
      <button
        type="button"
        onClick={async () => {
          const result = (await send({ kind: 'evidence', id }))?.evidence;
          if (result?.id === id) set(result);
        }}
      >
        {t('pc.loadProof')}
      </button>
    );
  return (
    <>
      {data.expected !== undefined && (
        <p>
          {t('pc.expected')} · {data.expected}
        </p>
      )}
      {data.files.map((f) => (
        <details key={f.name}>
          <summary>{f.name}</summary>
          <pre>{f.text}</pre>
        </details>
      ))}
      {data.scripts.map((script, i) => (
        <details key={String(i) + id}>
          <summary>
            {t('pc.script')} · {i + 1}
          </summary>
          <pre>{script}</pre>
        </details>
      ))}
      <button type="button" onClick={() => set(undefined)}>
        {t('pc.hideProof')}
      </button>
    </>
  );
}
function Assignment({ view, send, t }: Locale & { view: ComputerView; send: Send }) {
  const [prompt, setPrompt] = useState(''),
    [text, setText] = useState(''),
    [file, setFile] = useState('sample.csv');
  const [expected, setTest] = useState(''),
    [reuse, setReuse] = useState('');
  const [requestId, setRequestId] = useState('');
  useSettingsDraft(Boolean(prompt.trim() || text));
  const available = view.jobs.filter((j) => j.state === 'completed' && j.source === 'owner');
  async function submit() {
    const id = requestId || crypto.randomUUID().replaceAll('-', '');
    setRequestId(id);
    const result = await send(
      {
        kind: 'submit',
        job: {
          id,
          prompt,
          files: text ? [{ name: file, text }] : [],
          ...(expected ? { expected } : {}),
          ...(reuse ? { reuse } : {}),
        },
      },
      view.revision
    );
    if (result?.jobs.some((j) => j.id === id)) {
      setPrompt('');
      setText('');
      setTest('');
      setRequestId('');
      setReuse('');
    }
  }
  return (
    <section className={styles.card}>
      <h3>{t('pc.assign')}</h3>
      <p>{t('pc.chatHint')}</p>
      <label>
        {t('pc.goal')}
        <textarea
          maxLength={16000}
          value={prompt}
          onChange={(e) => {
            setPrompt(e.currentTarget.value);
            setRequestId('');
          }}
          placeholder={t('pc.example')}
        />
      </label>
      <details>
        <summary>{t('pc.materials')}</summary>
        <div className={styles.stack} onChange={() => setRequestId('')}>
          {!!available.length && (
            <label>
              {t('pc.reuse')}
              <select value={reuse} onChange={(e) => setReuse(e.currentTarget.value)}>
                <option value="">{t('pc.new')}</option>
                {available.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.prompt.slice(0, 70)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            {t('pc.filename')}
            <input maxLength={120} value={file} onChange={(e) => setFile(e.currentTarget.value)} />
          </label>
          <label>
            {t('pc.contents')}
            <textarea value={text} maxLength={65536} onChange={(e) => setText(e.currentTarget.value)} />
          </label>
          <label>
            {t('pc.expected')}
            <input value={expected} maxLength={4096} onChange={(e) => setTest(e.currentTarget.value)} />
          </label>
        </div>
      </details>
      <p>
        {t('pc.onlyInput')} · {view.settings?.model} · {view.settings?.minutes} {t('pc.min')} ·{' '}
        {view.settings?.steps} {t('pc.calls')}
      </p>
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.primary}
          disabled={!prompt.trim() || (!!text && !file.trim())}
          onClick={() => void submit()}
        >
          {t('pc.submit')}
        </button>
      </div>
    </section>
  );
}
function taskStatus(t: Locale['t'], job: Receipt, progress: ComputerView['toolProgress']) {
  if (job.state !== 'installing') return t(`pc.${job.state}`);
  if (progress?.jobId !== job.id) return t('pc.preparingTools');
  return t(progress.kind === 'verify' ? 'pc.verifyingTools' : 'pc.installing');
}

// A local tool check can finish between two ordinary status polls.
function statusInterval(view: ComputerView | undefined) {
  return view?.jobs.some(j => j.state === 'planning' || j.state === 'installing' || j.state === 'queued')
    ? 350
    : 2500;
}

export function ComputerPanel({
  bot,
  request,
  t,
  active = true,
}: Locale & { bot: BotRecord; active?: boolean; request: ComputerMethods['request'] }) {
  useStyleSheet('bot-services', css);
  const { view, send, busy, failed } = useBotService<Action, ComputerView>(
    bot,
    request,
    { kind: 'status' },
    statusInterval,
    active
  );
  const [unlink, confirm] = useState(false);
  const online = view?.state === 'online',
    ready = online || view?.state === 'paused';
  const control = (op: Extract<Action, { kind: 'control' }>['op']) => () =>
    void send({ kind: 'control', op });
  return (
    <section className={styles.panel} aria-busy={busy} data-bot-computer={bot.id}>
      <header className={styles.title}>
        <h2>{t('pc.title', { name: bot.name })}</h2>
        <span role="status" className={styles.status}>
          {view ? t(`pc.${view.state}`) : t('opt.loading')}
        </span>
      </header>
      {(failed || (view?.issue && !(view.state === 'absent' && view.issue === 'computer-docker'))) && (
        <div role="alert">
          {failed ? t('opt.error') : issueText(t, view?.issue)}
          <button type="button" onClick={() => void send({ kind: 'status' })}>
            {t('opt.refresh')}
          </button>
        </div>
      )}
      {view && (
        <fieldset disabled={busy} className={styles.stack}>
          {view.state === 'absent' && (
            <section className={styles.card}>
              <h3>{t('pc.docker')}</h3>
              <p>{t('pc.intro')}</p>
              <p>{t('pc.first')}</p>
              <Settings
                initial={{ ...computerDefaults, useDesktop: true }}
                create
                rev={view.revision}
                send={send}
                t={t}
              />
            </section>
          )}
          {view.state === 'preparing' && <p>{t('pc.preparingHint')}</p>}
          {view.state === 'unlinked' && (
            <div className={styles.actions}>
              <p>{t('pc.kept')}</p>
              <button type="button" onClick={control('relink')}>
                {t('pc.relink')}
              </button>
            </div>
          )}
          {(view.state === 'offline' || view.state === 'error') && (
            <div className={styles.actions}>
              <button type="button" onClick={control('resume')}>
                {t('pc.restart')}
              </button>
            </div>
          )}
          {ready && view.settings && (
            <>
              <section className={styles.card}>
                <div className={styles.title}>
                  <strong>
                    {t('pc.docker')} · {view.platform}
                  </strong>
                  <small>
                    {view.settings.useDesktop ? t('pc.desktop') : t('pc.independent')} ·{' '}
                    {t(view.settings.install ? 'pc.auto' : 'pc.local')}
                  </small>
                </div>
                {!view.settings.model && <p role="status">{t('pc.noModel')}</p>}
                <Settings
                  key={view.revision}
                  initial={view.settings}
                  rev={view.revision}
                  create={false}
                  send={send}
                  t={t}
                />
                {view.baseTools?.length ? (
                  <details data-computer-base-tools="">
                    <summary>
                      {t('pc.baseTools')} · {view.baseTools.length}
                    </summary>
                    <p>{t('pc.baseToolsHint')}</p>
                    <ul className={styles.commands} dir="ltr">
                      {view.baseTools.map((name) => (
                        <li key={name}>
                          <code>{name}</code>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
                <details>
                  <summary>
                    {t('pc.tools')} · {view.tools.length}
                  </summary>
                  {!view.tools.length && <p>{t('pc.empty')}</p>}
                  {view.tools.map((tool) => (
                    <div key={tool.id} className={styles.entry}>
                      <strong>{tool.packages.map((p) => p.name).join(', ')}</strong> ·{' '}
                      {(tool.bytes / 1048576).toFixed(1)} MiB
                      <p>{tool.reason}</p>
                      <pre>{tool.versions}</pre>
                      <small>
                        {new Date(tool.installed).toLocaleString()} · {tool.lock.slice(0, 12)}
                        {tool.downloadBytes !== undefined && (
                          <>
                            {' '}
                            · {t('pc.downloaded')} {(tool.downloadBytes / 1048576).toFixed(2)} MiB
                          </>
                        )}
                      </small>
                    </div>
                  ))}
                </details>
              </section>
              {online && view.settings.model && <Assignment view={view} send={send} t={t} />}
              <section className={styles.card}>
                <h3>{t('pc.work')}</h3>
                {!view.jobs.length && <p>{t('pc.noJobs')}</p>}
                {view.jobs.map((j) => (
                  <div className={styles.entry} key={j.id}>
                    <div className={styles.title}>
                      <strong>{j.prompt.slice(0, 90)}</strong>
                      <span role="status">{taskStatus(t, j, view.toolProgress)}</span>
                    </div>
                    <small>
                      {t(`pc.${j.source}`)} · {new Date(j.created).toLocaleString()} · {j.id.slice(0, 10)}
                    </small>
                    {j.state === 'installing' && j.installing && <p>{j.installing.map((p) => p.name).join(', ')}</p>}
                    {j.issue && j.state !== 'stopped' && <p>{issueText(t, j.issue)}</p>}
                    {activeStates.has(j.state) && (
                      <button
                        type="button"
                        disabled={j.state === 'stopping'}
                        onClick={() => void send({ kind: 'stop', id: j.id })}
                      >
                        {t('opt.stop')}
                      </button>
                    )}
                    {j.result && <pre>{j.result}</pre>}
                    <details>
                      <summary>
                        {t('pc.evidence')} · {j.attempts.length}
                      </summary>
                      <p>{j.prompt}</p>
                      <small>
                        {j.image} · {j.inputHash}
                      </small>
                      <p>
                        {j.calls} {t('pc.calls')}
                      </p>
                      <Proof id={j.id} send={send} t={t} />
                      {j.attempts.map((a, i) => (
                        <div className={styles.entry} key={a.container}>
                          <strong>
                            {i + 1} · {t(a.passed ? 'pc.passed' : 'pc.notPassed')} · {t('pc.exit')} {a.code}
                          </strong>
                          <pre>
                            {a.stdout}
                            {a.stderr}
                          </pre>
                          <small>
                            {a.container.slice(0, 12)} · {a.scriptHash}
                            {a.tools && (
                              <>
                                {' '}
                                · {t('pc.toolSet')}{' '}
                                {view.tools.find((tool) => tool.id === a.tools)?.versions ?? a.tools}
                              </>
                            )}
                          </small>
                          <div className={styles.actions}>
                            {a.artifacts.map((f) => (
                              <button
                                type="button"
                                key={f.name}
                                onClick={async () => {
                                  const v = await send({
                                    kind: 'file',
                                    id: j.id,
                                    attempt: i + 1,
                                    name: f.name,
                                  });
                                  if (!v?.file || v.file.hash !== f.hash) return;
                                  const url = URL.createObjectURL(
                                    new Blob([Uint8Array.from(atob(v.file.base64), (c) => c.charCodeAt(0))])
                                  );
                                  const a = document.createElement('a');
                                  a.href = url;
                                  a.download = f.name;
                                  a.click();
                                  setTimeout(() => URL.revokeObjectURL(url), 1000);
                                }}
                              >
                                {f.name} · {f.bytes} B
                              </button>
                            ))}
                          </div>
                        </div>
                      ))}
                    </details>
                  </div>
                ))}
              </section>
              <details className={styles.card}>
                <summary>{t('pc.manage')}</summary>
                <p>{t('pc.lifecycle')}</p>
                <div className={styles.actions}>
                  <button type="button" onClick={control(online ? 'pause' : 'resume')}>
                    {t(online ? 'pc.pause' : 'pc.resume')}
                  </button>
                  <button
                    type="button"
                    disabled={view.jobs.some((r) => activeStates.has(r.state))}
                    onClick={control('rebuild')}
                  >
                    {t('pc.rebuild')}
                  </button>
                  <button type="button" onClick={control('shutdown')}>
                    {t('pc.shutdown')}
                  </button>
                  <button type="button" onClick={() => confirm(true)}>
                    {t('pc.unlink')}
                  </button>
                </div>
                {unlink && (
                  <div className={styles.stack}>
                    <p>{t('pc.confirm')}</p>
                    <div className={styles.actions}>
                      <button type="button" onClick={control('unlink')}>
                        {t('pc.unlink')}
                      </button>
                      <button type="button" onClick={() => confirm(false)}>
                        {t('opt.cancel')}
                      </button>
                    </div>
                  </div>
                )}
              </details>
            </>
          )}
        </fieldset>
      )}
    </section>
  );
}
