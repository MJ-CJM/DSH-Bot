import { Button, Checkbox, Input } from '@deepseek-ai/dsh-client-ui-primitives';
import { useEffect, useState } from 'react';
import type { BotFileLocations } from '../../shared/capabilities-contract.js';
import { botIdSchema } from '../../shared/ids.js';
import { BotEditor } from '../components/BotEditor.js';
import { Modal } from '../components/Modal.js';
import { RESTART_REQUIRED_CODE } from '../restart-required.js';
import styles from '../styles/bots.module.css';

import type { BotsPageProps } from './bots-page-types.js';
import type { BotsPageModel } from './use-bots-page.js';
import { MemoryTab } from './BotMemoryTab.js';
function DeleteLocations({ id, createdAt, read, t }: {
  id: string; createdAt: number; read: NonNullable<BotsPageProps['onReadFileLocations']>; t: BotsPageProps['t'];
}) {
  const [paths, setPaths] = useState<BotFileLocations>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry reads the verified paths again for the same Bot generation.
  useEffect(() => {
    let live = true;
    setFailed(false);
    void read({ botId: id, botCreatedAt: createdAt }).then(result => { if (live) setPaths(result); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [id, createdAt, read, attempt]);
  if (failed) return <p role="alert">{t('delete.locationsUnavailable')} <Button type="button" onClick={() => setAttempt(i => i + 1)}>{t('actions.retry')}</Button></p>;
  if (!paths) return <p role="status">{t('bots.loading')}</p>;
  return <dl>{(['home', 'files'] as const).map(kind => <div key={kind}>
    <dt>{t(kind === 'home' ? 'delete.workLocation' : 'delete.filesLocation')}</dt>
    <dd style={{ overflowWrap: 'anywhere', userSelect: 'all' }}>{paths[kind] ?? t('delete.noDirectory')}</dd>
  </div>)}</dl>;
}

export function BotDialogs({ page, model }: { page: BotsPageProps; model: BotsPageModel }) {
  const { createMemoryPanel, onEnsureHome, onEnsureBotsWorkspace, onPickDirectory, onDelete, onDuplicate, t } = page;
  const {
    dialog,
    snapshot,
    busy,
    save,
    setDialog,
    memoryCount,
    toast,
    sessions,
    setCountAttempt,
    deleteSession,
    setDeleteSession,
    deleteMemories,
    setDeleteMemories,
    deleteHome,
    setDeleteHome,
    perform,
    copyId,
    setCopyInvalid,
    copyInput,
    copyInvalid,
    setCopyId,
  } = model;
  const deletionText = (key: 'delete.changed' | 'delete.running' | 'delete.tasks' | 'delete.workspaceRetained') => t(key as Parameters<typeof t>[0]);
  const deleting = dialog?.kind === 'delete' ? dialog.bot : undefined;
  const latest = deleting ? snapshot.entries.find(entry => entry.bot.id === deleting.id) : undefined;
  const deleteChanged = !!deleting && (!latest || latest.bot.createdAt !== deleting.createdAt || latest.bot.updatedAt !== deleting.updatedAt);
  const mainId = latest?.status?.mainSessionId;
  const deletingRunning = !!mainId && sessions.byId[mainId as keyof typeof sessions.byId]?.running === true;
  const deleteDisabled = busy || model.pageRestart.bots || memoryCount.count === undefined || deleteChanged || deletingRunning || Boolean(snapshot.error) || snapshot.loading;
  const homeReview = dialog?.kind === 'delete' && deleteHome ? dialog.homeReview : undefined;
  function confirmDelete(removeHome: boolean, reviewedHome?: string) {
    if (!deleting || deleteDisabled) return;
    void perform(
      () => onDelete(deleting.id, {
        deleteSession, deleteMemories, deleteHome: removeHome,
        expectedCreatedAt: deleting.createdAt, expectedUpdatedAt: deleting.updatedAt,
        ...(deleteMemories && memoryCount.token && { reviewedMemories: memoryCount.token }),
        ...(reviewedHome && { reviewedHome }),
      }),
      'errors.delete',
      deleteMemories ? 'delete.success' : 'delete.keptSuccess',
    ).catch(() => {});
  }
  return (
    <>
      {(dialog?.kind === 'create' || dialog?.kind === 'edit') && (
        <BotEditor
          creationSaved={Boolean(model.createdId)}
          creationUnknown={model.creationUnknown}
          onCreateOnly={dialog.kind === 'create' ? input => save(input, false) : undefined}
          onOpenTown={page.town && (() => model.settings.leave(() => {
            setDialog(undefined);
            model.setShowDetail(false);
            model.setTab('town');
          }))}
          models={page.models}
          avatarWarning={
            dialog.kind === 'edit' &&
            snapshot.entries.find(({ bot }) => bot.id === dialog.bot.id)?.status?.warnings?.includes('avatar/invalid')
          }
          key={dialog.kind === 'edit' ? dialog.bot.id : 'new'}
          memoryPanel={
            dialog.kind === 'edit' ? (
              <MemoryTab
                bot={snapshot.entries.find(({ bot }) => bot.id === dialog.bot.id)?.bot ?? dialog.bot}
                create={createMemoryPanel}
                t={t}
              />
            ) : undefined
          }
          bot={dialog.kind === 'edit' ? snapshot.entries.find(({ bot }) => bot.id === dialog.bot.id && bot.createdAt === dialog.bot.createdAt)?.bot ?? dialog.bot : undefined}
          onEnsureHome={onEnsureHome}
          onEnsureBotsWorkspace={onEnsureBotsWorkspace}
          onPickDirectory={onPickDirectory}
          busy={busy}
          onSave={save}
          onCancel={() => model.settings.leave(() => setDialog(undefined))}
          t={t}
        />
      )}
      {dialog?.kind === 'memory' && (
        <Modal title={t('memory.title')} busy={busy} onClose={() => setDialog(undefined)} t={t}>
          <MemoryTab
            bot={snapshot.entries.find(({ bot }) => bot.id === dialog.bot.id)?.bot ?? dialog.bot}
            create={createMemoryPanel}
            t={t}
          />
        </Modal>
      )}
      {dialog?.kind === 'delete' && (
        <Modal title={t('delete.title')} busy={busy} onClose={() => setDialog(undefined)} t={t}>
          <div className={styles.editorBody}>
            <p>{t('delete.description', { name: dialog.bot.name })}</p>
            {toast?.error && <p role="alert" className={styles.error}>{toast.text}</p>}
            {deleteChanged && <p role="alert" className={styles.error}>{deletionText('delete.changed')}</p>}
            {deletingRunning && <p role="alert" className={styles.warning}>{deletionText('delete.running')}</p>}
            {model.pageRestart.bots && <p role="alert" className={styles.error} data-restart-required="">{t('errors.restartRequired')}</p>}
            <p>{deletionText('delete.tasks')}</p>
            <p className={styles.warning}>{t('manage.deleteImpact')}</p>
            <Checkbox checked={deleteSession} disabled={busy} onChange={checked => {
              setDeleteSession(checked);
              if (dialog.sessionBlocked) setDialog({ ...dialog, sessionBlocked: false });
            }} label={t('delete.session')} />
            {dialog.sessionBlocked && <p role="alert" className={styles.error}>{t('delete.sessionRemovalBlocked')}</p>}
            <p className={styles.warning}>{t(deleteSession ? 'delete.sessionWarning' : 'delete.history')}</p>
            {memoryCount.count !== undefined ? (
              <p>{t('delete.memoryCount', { count: memoryCount.count })}</p>
            ) : memoryCount.failed ? (
              <div role="alert" className={styles.error}>
                <p>{t('delete.countError')}</p>
                {/* A confirmed withdrawal is explained once by the restart hint above; other failures keep their retry. */}
                {!(model.pageRestart.bots && memoryCount.code === RESTART_REQUIRED_CODE) && (
                  <Button type="button" className={styles.button} onClick={() => setCountAttempt((value) => value + 1)}>
                    {t('actions.retry')}
                  </Button>
                )}
              </div>
            ) : (
              <p role="status">{t('delete.countLoading')}</p>
            )}
            <Checkbox checked={deleteMemories} disabled={busy} onChange={setDeleteMemories} label={t('delete.memories')} />
            <p className={styles.warning}>{t(deleteMemories ? 'delete.memoriesWarning' : 'delete.keepMemories')}</p>
            <Checkbox checked={deleteHome} disabled={busy} onChange={checked => {
              setDeleteHome(checked);
              if (dialog.homeReview) setDialog({ ...dialog, homeReview: undefined });
            }} label={t('delete.home')} />
            {homeReview
              ? <div className={styles.warning} role="alert">{homeReview === 'blocked' ? t('delete.homeRemovalBlocked') : <>
                  <p>{t('delete.reviewHome')}</p>
                  <p><code>{homeReview.path}</code></p>
                  <p>{t('delete.reviewHomeWarning')}</p>
                </>}</div>
              : <p className={styles.warning}>{t(deleteHome ? 'delete.homeWarning' : 'delete.keepHome')}</p>}
            {!model.pageRestart.bots && page.onReadFileLocations && <DeleteLocations key={JSON.stringify([dialog.bot.id, dialog.bot.createdAt])}
              id={dialog.bot.id} createdAt={dialog.bot.createdAt} read={page.onReadFileLocations} t={t} />}
            <details><summary>{t('settings.diagnostics')}</summary><p>{deletionText('delete.workspaceRetained')}</p></details>
          </div>
          <footer className={styles.dialogFooter}>
            <Button type="button" className={styles.button} disabled={busy} onClick={() => setDialog(undefined)}>
              {t('actions.cancel')}
            </Button>
            {homeReview && (
              <Button type="button" className={styles.button} disabled={deleteDisabled} onClick={() => confirmDelete(false)}>
                {t('delete.keepHomeAndDelete')}
              </Button>
            )}
            {homeReview !== 'blocked' && (
              <Button type="button" className={styles.dangerButton} disabled={deleteDisabled}
                onClick={() => confirmDelete(deleteHome, homeReview?.token)}>
                {t(homeReview ? 'delete.confirmHomeAndDelete' : 'actions.delete')}
              </Button>
            )}
          </footer>
        </Modal>
      )}
      {dialog?.kind === 'duplicate' && (
        <Modal title={t('duplicate.title')} busy={busy} onClose={() => setDialog(undefined)} t={t}>
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (busy || model.pageRestart.bots) return;
              const result = botIdSchema.safeParse(copyId);
              setCopyInvalid(!result.success);
              if (result.success)
                void perform(
                  () => onDuplicate(dialog.bot.id, result.data),
                  'errors.duplicate',
                  'duplicate.success',
                ).catch(() => {});
            }}
          >
            <div className={styles.editorBody}>
              <p>{t('duplicate.description', { name: dialog.bot.name })}</p>
              {toast?.error && <p role="alert" className={styles.error}>{toast.text}</p>}
              {model.pageRestart.bots && <p role="alert" className={styles.error} data-restart-required="">{t('errors.restartRequired')}</p>}
              <label className={styles.field} htmlFor={copyInput}>
                {t('duplicate.id')}
                <Input
                  id={copyInput}
                  value={copyId}
                  disabled={busy}
                  aria-invalid={copyInvalid}
                  aria-describedby={copyInvalid ? `${copyInput}-error` : undefined}
                  onChange={(event) => {
                    setCopyId(event.target.value);
                    setCopyInvalid(false);
                    if (toast?.error) model.setToast(undefined);
                  }}
                />
              </label>
              {copyInvalid && (
                <p id={`${copyInput}-error`} role="alert" className={styles.error}>
                  {t('validation.id')}
                </p>
              )}
            </div>
            <footer className={styles.dialogFooter}>
              <Button type="button" className={styles.button} disabled={busy} onClick={() => setDialog(undefined)}>
                {t('actions.cancel')}
              </Button>
              <Button type="submit" className={styles.primaryButton} disabled={busy || model.pageRestart.bots}>
                {t('duplicate.action')}
              </Button>
            </footer>
          </form>
        </Modal>
      )}
    </>
  );
}
