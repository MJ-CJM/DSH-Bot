import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { localized, channelTitle } from '../channel-label.js';
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives';
import { refreshChannelRoutes } from '../channel-refresh.js';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { BotRecord } from '../../shared/schema.js';
import {
  channelAlias,
  defaultPolicy,
  policy,
  type ChannelInput,
  type ChannelView,
  type PlatformInfo,
  type Modes,
  type Policy,
  type Subject,
} from '../../shared/channels.js';
import type { ChannelMethods } from '../../shared/channel-contract.js';
import { useStyleSheet } from '../use-style-sheet.js';
import { useBotService } from './use-bot-service.js';
import { useSettingsDraft, useSettingsLeave } from './SettingsNavigation.js';
import css from '../styles/bot-services.module.css?inline';
import styles from '../styles/bot-services.module.css';

type Locale = PropsLocale<'dsh-bot'>;
type Action = ChannelInput['action'];
type Send = (action: Action, revision?: number) => Promise<ChannelView | undefined>;
type Navigation = { onOpenSession?: (id: string) => Promise<void> };
type Panel = Locale & Navigation & { view: ChannelView; bot: BotRecord; send: Send };
function Connect(props: Panel) {
  const { view, t } = props;
  const [chosen, choose] = useState<string>();
  const all = view.platforms ?? [];
  const platform = all.find((p) => p.id === chosen) ?? all.find((p) => p.availability === 'ready') ?? all[0];
  if (!platform) return <p>{t('channels.noAdapter')}</p>;
  return (
    <>
      {all.length > 1 && (
        <label>
          {t('channels.platform')}
          <select data-channel-platform="" value={platform.id} onChange={(e) => choose(e.currentTarget.value)}>
            {all.map((p) => (
              <option key={p.id} value={p.id}>
                {localized(t, p.name)}
              </option>
            ))}
          </select>
        </label>
      )}
      <AddAccount key={platform.id} {...props} platform={platform} />
    </>
  );
}
function AddAccount({ platform, view, bot, send, t }: Panel & { platform: PlatformInfo }) {
  const [list, show] = useState<ChannelView['choices']>();
  const [selected, select] = useState('');
  const [trusted, trust] = useState(false);
  const app = list?.find((a) => a.botId === selected);
  const fingerprint = app?.fingerprint;
  return (
    <section className={styles.card}>
      <h3>
        {localized(t, platform.name)} · {t('channels.connect')}
      </h3>
      <p>{t('channels.intro', { name: bot.name })}</p>
      <details open={platform.availability !== 'ready' || list?.length === 0}>
        <summary>{t('channels.setup')}</summary>
        <p>{localized(t, platform.setup)}</p>
      </details>
      {platform.availability === 'ready' && (
        <>
          <div className={styles.actions}>
            <button
              type="button"
              onClick={async () => {
                const choices = (await send({ kind: 'discover', platform: platform.id }))?.choices;
                const ready = choices?.filter((a) => a.ready && a.fingerprint && a.connected);
                select(ready?.length === 1 ? (ready[0]?.botId ?? '') : '');
                trust(false);
                show(choices);
              }}
            >
              {t('channels.discover')}
            </button>
          </div>
          {list &&
            (!list.length ? (
              <p role="status">{t('channels.empty')}</p>
            ) : (
              <>
                <label>
                  {t('channels.account')}
                  <select
                    value={selected}
                    onChange={(e) => {
                      select(e.currentTarget.value);
                      trust(false);
                    }}
                  >
                    <option value="">{t('channels.pick')}</option>
                    {list.map((a) => (
                      <option value={a.botId} key={a.botId} disabled={!a.ready || !a.fingerprint || !a.connected}>
                        {a.name ?? a.botId} · {a.botId} ·{' '}
                        {t(
                          !a.ready
                            ? 'channels.incompatible'
                            : a.connected
                              ? 'channels.connected'
                              : 'channels.disconnected'
                        )}
                      </option>
                    ))}
                  </select>
                </label>
                {app && fingerprint && (
                  <>
                    <small>
                      {t('channels.fingerprint')} · <code>{app.fingerprint}</code>
                    </small>
                    <p>{localized(t, platform.takeover)}</p>
                    <label>
                      <input type="checkbox" checked={trusted} onChange={(e) => trust(e.currentTarget.checked)} />
                      {localized(t, platform.trust)}
                    </label>
                    <div className={styles.actions}>
                      <button
                        type="button"
                        className={styles.primary}
                        disabled={!trusted}
                        onClick={() =>
                          void send(
                            {
                              kind: 'bind',
                              platform: platform.id,
                              account: app.botId,
                              fingerprint,
                              internalOnly: true,
                            },
                            view.revision
                          )
                        }
                      >
                        {t('channels.bind', { name: bot.name })}
                      </button>
                    </div>
                  </>
                )}
              </>
            ))}
        </>
      )}
    </section>
  );
}
const dateValue = (n?: number) =>
  n ? new Date(n - new Date(n).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
function Who({ person, t }: Locale & { person: Subject }) {
  return (
    <div>
      <strong>{person.name ?? person.actor}</strong> · {t(`channels.${person.kind}`)}
      <p>
        {person.actor} · {person.conversation}
      </p>
    </div>
  );
}
function Editor({ view, bot, person, prior, send, t }: Panel & { person: Subject; prior?: Policy }) {
  const [start] = useState(prior ?? defaultPolicy(false));
  const [form, update] = useState<Policy>(start);
  const [sample, setSample] = useState('');
  const [preview, show] = useState<ChannelView['preview']>();
  const [revoking, confirm] = useState(false);
  const dirty = JSON.stringify(start) !== JSON.stringify(form);
  useSettingsDraft(dirty);
  function change(value: Partial<Policy>) {
    show(undefined);
    update({ ...form, ...value });
  }
  const presets = (['chatOnly', 'delegate', 'withComputer'] as const).map((key) => {
    const value = defaultPolicy(key !== 'chatOnly');
    if (key !== 'chatOnly' && person.kind === 'group') value.reply = 'summary';
    if (key === 'withComputer') value.modes.computer = 'allow';
    return { key, value };
  });
  const chosen = presets.find((p) => JSON.stringify(form) === JSON.stringify(p.value))?.key;
  const permitted = (mode: 'allow' | 'ask') =>
    (Object.keys(form.modes) as (keyof Modes)[])
      .filter((k) => form.modes[k] === mode)
      .map((k) => t(`channels.mode.${k}`))
      .join(' · ');
  const project = ['read', 'create', 'write'].some((k) => form.modes[k as keyof Modes] !== 'deny');
  const effective = { ...form, project: project ? form.project : undefined };
  const valid =
    policy.safeParse(effective).success &&
    (!project || Boolean(form.project?.alias.trim() && bot.defaultCwd)) &&
    (form.modes.write === 'deny' || form.modes.read !== 'deny') &&
    (!form.expires || form.expires > Date.now());
  const subjectId = person.id;
  return (
    <div className={styles.stack}>
      <Who t={t} person={person} />
      <p>{t('channels.verify', { name: bot.name })}</p>
      {person.kind === 'group' && <p>{t('channels.public')}</p>}
      <div className={styles.actions}>
        {presets.map(({ key, value }) => (
          <button
            type="button"
            key={key}
            aria-pressed={chosen === key}
            onClick={() => {
              show(undefined);
              update(value);
            }}
          >
            {t(`channels.${key}`)}
          </button>
        ))}
      </div>
      <div className={styles.summary}>
        {permitted('allow') && (
          <p>
            {t('channels.allow')} · {permitted('allow')}
          </p>
        )}
        {permitted('ask') && (
          <p>
            {t('channels.ask')} · {permitted('ask')}
          </p>
        )}
        {form.modes.computer !== 'deny' && (
          <p>
            {t('channels.computerHint')} {t(form.install ? 'pc.auto' : 'pc.local')}
          </p>
        )}
        {form.modes.task !== 'deny' && (
          <p>
            {t('channels.reply')} · {t(`channels.reply.${form.reply}`)}
          </p>
        )}
        <p>{t('channels.audience')}</p>
      </div>
      <details data-channel-advanced="">
        <summary>{t('channels.advanced')}</summary>
        <div className={styles.stack}>
          <div className={styles.grid}>
            {(Object.keys(form.modes) as (keyof Modes)[]).map((k) => (
              <label key={k}>
                {t(`channels.mode.${k}`)}
                <select
                  value={form.modes[k]}
                  onChange={(e) => change({ modes: { ...form.modes, [k]: e.currentTarget.value } })}
                >
                  {(['allow', 'ask', 'deny'] as const).map((m) => (
                    <option key={m} value={m}>
                      {t(`channels.${m}`)}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          {form.modes.computer !== 'deny' && (
            <label>
              <input
                type="checkbox"
                checked={form.install}
                onChange={(e) => change({ install: e.currentTarget.checked })}
              />
              {t('channels.install')}
            </label>
          )}
          {project && (
            <>
              <p>
                {t('channels.project')} · {bot.defaultCwd ?? t('channels.noCwd')}
              </p>
              <div className={styles.grid}>
                {(['alias', 'directory'] as const).map((k) => (
                  <label key={k}>
                    {t(`channels.${k}`)}
                    <input
                      value={form.project?.[k] ?? ''}
                      onChange={(e) =>
                        change({ project: { alias: '', directory: '', ...form.project, [k]: e.currentTarget.value } })
                      }
                    />
                  </label>
                ))}
              </div>
            </>
          )}
          <label>
            {t('channels.reply')}
            <select value={form.reply} onChange={(e) => change({ reply: e.currentTarget.value as Policy['reply'] })}>
              {(['status', 'summary', 'text'] as const).map((k) => (
                <option key={k} value={k}>
                  {t(`channels.reply.${k}`)}
                </option>
              ))}
            </select>
          </label>
          {form.reply === 'summary' && <p>{t('channels.summaryScope')}</p>}
          <details>
            <summary>
              {t('channels.limits')} · {form.daily} / {t('channels.day')} · {form.ttlMinutes} {t('pc.min')}
            </summary>
            <div className={styles.stack}>
              <label>
                {t('channels.role')}
                <textarea
                  value={form.role}
                  maxLength={3000}
                  onChange={(e) => change({ role: e.currentTarget.value })}
                />
              </label>
              <div className={styles.grid}>
                {(['daily', 'modelCalls', 'ttlMinutes'] as const).map((k) => (
                  <label key={k}>
                    {t(`channels.${k}`)}
                    <input
                      type="number"
                      value={form[k]}
                      onChange={(e) => change({ [k]: Number(e.currentTarget.value) })}
                    />
                  </label>
                ))}
                <label>
                  {t('channels.expires')}
                  <input
                    type="datetime-local"
                    value={dateValue(form.expires)}
                    onChange={(e) =>
                      change({ expires: e.currentTarget.value ? Date.parse(e.currentTarget.value) : undefined })
                    }
                  />
                </label>
              </div>
            </div>
          </details>
          <div className={styles.stack}>
            <label>
              {t('channels.previewHint')}
              <input
                placeholder={t('channels.example')}
                value={sample}
                onChange={(e) => {
                  setSample(e.currentTarget.value);
                  show(undefined);
                }}
              />
            </label>
            <div className={styles.actions}>
              <button
                type="button"
                disabled={!valid || !sample.trim()}
                onClick={async () =>
                  show(
                    (await send({ kind: 'preview', subjectId, text: sample, policy: effective }, view.revision))
                      ?.preview
                  )
                }
              >
                {t('channels.preview')}
              </button>
              {preview && (
                <span role="status">
                  {t(`channels.mode.${preview.action}`)} · {t(`channels.${preview.mode}`)}
                </span>
              )}
            </div>
          </div>
        </div>
      </details>
      <p>
        {t('channels.modelHint')} · {bot.model ? `${bot.model.provider}/${bot.model.model}` : t('channels.default')}
      </p>
      {!valid && <p role="alert">{t('channels.invalid')}</p>}
      {prior && dirty && <p>{t('channels.rotate')}</p>}
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.primary}
          disabled={!valid}
          onClick={() => void send({ kind: 'save', subjectId, policy: effective }, view.revision)}
        >
          {t('channels.enable')}
        </button>
        {dirty && (
          <button
            type="button"
            onClick={() => {
              update(start);
              show(undefined);
            }}
          >
            {t('opt.cancel')}
          </button>
        )}
        {prior && (
          <button type="button" onClick={() => confirm(true)}>
            {t('channels.revoke')}
          </button>
        )}
      </div>
      {revoking && (
        <div className={styles.stack}>
          <p>{t('channels.revokeHint')}</p>
          <div className={styles.actions}>
            <button type="button" onClick={() => void send({ kind: 'revoke', subjectId }, view.revision)}>
              {t('channels.revoke')}
            </button>
            <button type="button" onClick={() => confirm(false)}>
              {t('opt.cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
function Inbox({ view, send, t, onOpenSession }: Panel) {
  const [error, setError] = useState(false);
  const main = view.records.find((r) => r.nativeSessionId)?.nativeSessionId;
  const review = view.records.some((r) => r.state === 'waiting');
  return (
    <section className={styles.card}>
      {main && onOpenSession && (
        <div className={styles.actions}>
          <button
            type="button"
            onClick={() => {
              setError(false);
              void onOpenSession(main).catch(() => setError(true));
            }}
          >
            {t('channels.openTranscript')}
          </button>
          {error && <p role="alert">{t('channels.disabledTranscript')}</p>}
        </div>
      )}
      <details open={review} data-channel-inbox="">
        <summary>
          {t('channels.inbox')} · {view.records.length}
        </summary>
        {!view.records.length && <p>{t('channels.noMessages')}</p>}
        {view.records.map((r) => (
          <div key={r.key} className={styles.entry}>
            <div className={styles.title}>
              <strong>
                {r.ticket} {r.fromDesktop ? t('channels.fromDesktop') : (r.person.name ?? r.person.actor)} ·{' '}
                {t(`channels.state.${r.state}`)}
              </strong>
              <small>{t(`channels.delivery.${r.delivery}`)}</small>
            </div>
            <small>
              {new Date(r.at).toLocaleString()} · {r.person.conversation} ·{' '}
              {r.reserved
                ? t('channels.callBudget').replace('{n}', String(r.calls)).replace('{reserved}', String(r.reserved))
                : `${r.calls} ${t('pc.calls')}`}{' '}
              {r.action && ` · ${t(`channels.mode.${r.action}`)}`}
            </small>
            <details open={r.state === 'waiting'}>
              <summary>{r.text.slice(0, 120)}</summary>
              <pre>{r.text}</pre>
              {r.detail && <small>{r.detail}</small>}
              {r.output && <pre>{r.output}</pre>}
            </details>
            {r.delivery === 'unknown' && <p>{t('channels.unknownHint')}</p>}
            {r.issue && <p>{t(`channels.issue.${r.issue}`)}</p>}
            {r.state === 'waiting' ? (
              <>
                <p>{r.pending?.map((k) => t(`channels.mode.${k}`)).join(' · ')}</p>
                <div className={styles.actions}>
                  {[true, false].map((allow) => (
                    <button
                      type="button"
                      key={String(allow)}
                      onClick={() => void send({ kind: 'review', key: r.key, allow })}
                    >
                      {t(allow ? 'channels.once' : 'channels.deny')}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              ['running', 'received', 'queued', 'planning'].includes(r.state) && (
                <button type="button" onClick={() => void send({ kind: 'stop', key: r.key })}>
                  {t('opt.stop')}
                </button>
              )
            )}
          </div>
        ))}
      </details>
    </section>
  );
}
function ChannelNote({ alias = '', view, t, send }: Pick<Panel, 'view' | 't' | 'send'> & { alias?: string }) {
  const [draft, set] = useState<{ value: string; revision: number }>();
  const text = draft?.value ?? alias;
  const value = text.trim();
  const dirty = value !== alias;
  const valid = !value || channelAlias.safeParse(value).success;
  useSettingsDraft(dirty);
  return (
    <div className={styles.stack}>
      <label>
        {t('channels.nickname')}
        <input
          data-channel-alias=""
          value={text}
          maxLength={40}
          onChange={(e) => set({ value: e.currentTarget.value, revision: draft?.revision ?? view.revision })}
        />
      </label>
      <small>{t('channels.aliasHint')}</small>
      {!valid && <p role="alert">{t('channels.aliasInvalid')}</p>}
      {draft && (
        <div className={styles.actions}>
          <button
            type="button"
            disabled={!dirty || !valid}
            onClick={async () => {
              if (await send({ kind: 'rename', alias: value || null }, draft.revision)) set(undefined);
            }}
          >
            {t('channels.saveAlias')}
          </button>
          <button type="button" onClick={() => set(undefined)}>
            {t('opt.cancel')}
          </button>
        </div>
      )}
    </div>
  );
}

function Linked(props: Panel) {
  const { view, send, t, bot } = props;
  const [pair, setPair] = useState<{ code: string; until: number }>();
  const [unlink, confirm] = useState(false);
  const [copied, setCopied] = useState<boolean>();
  const direct = view.rules.filter(
    (r) =>
      r.person.kind === 'dm' &&
      (r.policy.expires ?? Infinity) > Date.now() &&
      (r.policy.modes.chat !== 'deny' || r.policy.modes.task !== 'deny')
  );
  const app = view.account;
  const selected = view.channels?.find((c) => c.id === view.channelId);
  const adapter = view.platforms?.find((p) => p.id === selected?.platform);
  const other =
    view.primary && view.primary.channelId !== view.channelId
      ? view.channels?.find((c) => c.id === view.primary?.channelId)
      : undefined;
  if (!app) return null;
  return (
    <>
      <section className={styles.card}>
        <div className={styles.title}>
          <strong>{channelTitle(t, selected) || app.name || app.botId}</strong>
          <details>
            <summary>{t('channels.accountDetails')}</summary>
            <small>
              {selected?.account ?? app.name} · {app.botId} · {app.fingerprint}
            </small>
            <ChannelNote alias={selected?.alias} t={t} view={view} send={send} />
            <div className={styles.actions}>
              <button type="button" onClick={() => confirm(true)}>
                {t('channels.unbind')}
              </button>
            </div>
          </details>
        </div>
        {unlink && (
          <>
            <p>{t('channels.unbindHint')}</p>
            <div className={styles.actions}>
              <button type="button" onClick={() => void send({ kind: 'unbind' }, view.revision)}>
                {t('channels.unbind')}
              </button>
              <button type="button" onClick={() => confirm(false)}>
                {t('opt.cancel')}
              </button>
            </div>
          </>
        )}
        {(direct.length > 0 || view.syncSubject) && (
          <div className={styles.stack}>
            <label>
              {t('channels.syncDefault')}
              <select
                data-channel-sync=""
                value={view.syncSubject ?? ''}
                onChange={(e) => {
                  void send({ kind: 'sync', subjectId: e.currentTarget.value || null }, view.revision);
                }}
              >
                <option value="">{t(other ? 'channels.unchanged' : 'channels.localOnly')}</option>
                {direct.map(({ person }) => (
                  <option key={person.id} value={person.id}>
                    {t('channels.channel.dm')} · {person.name || t('channels.speaker')} · {person.actor.slice(-6)}
                  </option>
                ))}
              </select>
            </label>
            <p>{other ? t('channels.otherDefault', { name: channelTitle(t, other) }) : t('channels.syncHint')}</p>
            {view.syncSubject &&
              !view.records.some((r) => !r.fromDesktop && r.person.id === view.syncSubject && r.nativeSessionId) && (
                <p role="status">{t('channels.firstMessage')}</p>
              )}
          </div>
        )}
        <details data-channel-pair="" open={!view.rules.length || Boolean(view.until || view.candidate)}>
          <summary>
            {t(
              view.candidate ? 'channels.verifyPair' : view.rules.length ? 'channels.addPerson' : 'channels.firstPerson'
            )}
          </summary>
          <div className={styles.stack}>
            <p>
              {t(
                adapter && !adapter.scopes.includes('group')
                  ? 'channels.noGroup'
                  : adapter && !adapter.scopes.includes('dm')
                    ? 'channels.noDm'
                    : 'channels.pairHint',
                { name: bot.name }
              )}
            </p>
            {view.until && !view.candidate && (
              <>
                {pair?.until === view.until ? (
                  <div className={styles.actions}>
                    <code className={styles.pair}>{pair.code}</code>
                    <button type="button" onClick={async () => setCopied(await writeClipboard(pair.code))}>
                      {t(copied ? 'timeline.copied' : 'channels.copyCode')}
                    </button>
                    {copied === false && <span role="status">{t('timeline.copyFailed')}</span>}
                  </div>
                ) : (
                  <p>{t('channels.hidden')}</p>
                )}
                <small>
                  {t('channels.until')} · {new Date(view.until).toLocaleString()}
                </small>
              </>
            )}
            <div className={styles.actions}>
              {!view.candidate && (
                <button
                  type="button"
                  className={styles.primary}
                  disabled={view.state !== 'connected'}
                  onClick={async () => {
                    setCopied(undefined);
                    const v = await send({ kind: 'pair' }, view.revision);
                    if (v?.code && v.until) setPair({ code: v.code, until: v.until });
                  }}
                >
                  {t(view.until ? 'channels.again' : 'channels.pair')}
                </button>
              )}
              {view.until && (
                <button type="button" onClick={() => void send({ kind: 'cancelPair' }, view.revision)}>
                  {t('opt.cancel')}
                </button>
              )}
            </div>
            {view.candidate && (
              <Editor
                key={view.candidate.id}
                {...props}
                person={view.candidate}
                prior={view.rules.find((r) => r.person.id === view.candidate?.id)?.policy}
              />
            )}
          </div>
        </details>
      </section>
      <section className={styles.card}>
        <h3>
          {t('channels.rules')} · {view.rules.length}
        </h3>
        {!view.rules.length && <p>{t('channels.none')}</p>}
        {view.rules
          .filter((r) => r.person.id !== view.candidate?.id)
          .map((r) => (
            <details key={r.version} className={styles.entry}>
              <summary>
                {r.person.name ?? r.person.actor} · {t(`channels.${r.person.kind}`)} ·{' '}
                {(r.person.kind === 'dm' ? r.person.actor : r.person.conversation).slice(-6)} ·{' '}
                {t(
                  r.policy.expires && r.policy.expires <= Date.now()
                    ? 'channels.expired'
                    : r.policy.modes.computer === 'allow'
                      ? 'channels.withComputer'
                      : r.policy.modes.task === 'allow'
                        ? 'channels.delegate'
                        : JSON.stringify(r.policy) === JSON.stringify(defaultPolicy(false))
                          ? 'channels.chatOnly'
                          : 'channels.custom'
                )}
              </summary>
              <Editor {...props} person={r.person} prior={r.policy} />
            </details>
          ))}
      </section>
      <Inbox {...props} />
    </>
  );
}
type Options = Locale & Navigation & { bot: BotRecord; request: ChannelMethods['request']; active?: boolean };
export function ChannelsPanel({ initialChannel, ...props }: Options & { initialChannel?: string }) {
  const [choice, set] = useState<{ id?: string; epoch: number }>({ id: initialChannel, epoch: 0 });
  const leave = useSettingsLeave();
  return (
    <ActiveChannel
      key={JSON.stringify([props.bot.id, props.bot.createdAt, choice.epoch])}
      {...props}
      initial={choice.id}
      change={(id) => leave(() => set((c) => ({ id, epoch: c.epoch + 1 })))}
    />
  );
}

function ActiveChannel({
  bot,
  initial,
  change,
  request,
  t,
  active = true,
  onOpenSession,
}: Options & { initial?: string; change(id: string): void }) {
  useStyleSheet('bot-services', css);
  const [addingFor, add] = useState<string>();
  const leave = useSettingsLeave();
  const scope = useRef<Pick<ChannelInput, 'channelId' | 'defaultVersion'>>(initial ? { channelId: initial } : {});
  const scoped = useCallback((input: ChannelInput) => request({ ...input, ...scope.current }), [request]);
  const { view, send, busy, failed } = useBotService<Action, ChannelView>(
    bot,
    scoped,
    { kind: 'status' },
    3000,
    active
  );
  const revision = view?.revision,
    selected = view?.channelId,
    defaults = view?.defaultVersion;
  useLayoutEffect(() => {
    if (revision !== undefined)
      scope.current = {
        ...(selected ? { channelId: selected } : {}),
        ...(defaults !== undefined ? { defaultVersion: defaults } : {}),
      };
    if (revision !== undefined) refreshChannelRoutes();
  }, [selected, defaults, revision]);
  const adding = addingFor !== undefined && addingFor === selected;
  return (
    <section className={styles.panel} aria-busy={busy} data-bot-channels={bot.id}>
      <header className={styles.title}>
        <h2>{t('channels.title', { name: bot.name })}</h2>
        <span role="status" className={styles.status}>
          {view ? t(`channels.${view.state}`) : t('opt.loading')}
        </span>
      </header>
      {failed && (
        <div role="alert">
          {t('channels.errorHint')}{' '}
          <button type="button" onClick={() => void send({ kind: 'status' })}>
            {t('opt.refresh')}
          </button>
        </div>
      )}
      {view && (
        <fieldset disabled={busy} className={styles.stack}>
          {view.account && (
            <div className={styles.title}>
              {view.channels && view.channels.length > 1 ? (
                <label className={styles.channelSelect}>
                  {t('channels.choose')}
                  <select
                    data-channel-chooser=""
                    value={view.channelId}
                    onChange={(e) => change(e.currentTarget.value)}
                  >
                    {view.channels.map((c) => (
                      <option key={c.id} value={c.id}>
                        {channelTitle(t, c)} · {t(`channels.${c.state}`)}
                        {c.id === view.primary?.channelId ? ` · ${t('channels.primary')}` : ''}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p>{t('channels.direction')}</p>
              )}
              <button type="button" data-channel-add="" onClick={() => leave(() => add(adding ? undefined : selected))}>
                {t(adding ? 'opt.cancel' : 'channels.add')}
              </button>
            </div>
          )}
          {view.account && !adding ? (
            <Linked onOpenSession={onOpenSession} key={view.channelId} bot={bot} t={t} view={view} send={send} />
          ) : (
            <Connect bot={bot} t={t} view={view} send={send} />
          )}
        </fieldset>
      )}
    </section>
  );
}
