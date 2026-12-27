import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { BotDraft } from './BotEditor.js';
import styles from '../styles/bots.module.css';

// A model route and its reasoning setting must travel together. Role and memory
// subfields can merge independently even though their Host patches replace the object.
const draftGroups = [
  ['editor.name', 'name'],
  ['editor.description', 'description'],
  ['editor.avatar', 'avatar', 'avatarColor', 'avatarVariant'],
  ['editor.defaultCwd', 'defaultCwd'],
  ['editor.persona', 'persona'],
  ['manage.personaSuffix', 'suffix'],
  ['manage.personaComplete', 'complete'],
  ['editor.template', 'template'],
  ['manage.model', 'modelEnabled', 'provider', 'modelId', 'reasoning'],
  ['manage.skillDirs', 'extraDirs'],
  ['editor.memory', 'memory'],
  ['editor.injectLimit', 'injectLimit'],
  ['editor.hiddenTools', 'deny'],
] as const;

interface Conflict {
  label: (typeof draftGroups)[number][0];
  keys: (keyof BotDraft)[];
}

export function reconcileDraft(base: BotDraft, local: BotDraft, saved: BotDraft) {
  const mine = { ...saved }, theirs = { ...saved };
  const conflicts: Conflict[] = [];
  for (const [label, ...keys] of draftGroups) {
    if (keys.every(key => local[key] === base[key])) continue;
    const conflict = keys.some(key => saved[key] !== base[key]) && keys.some(key => local[key] !== saved[key]);
    if (conflict) conflicts.push({ label, keys });
    for (const key of keys) {
      Object.assign(mine, { [key]: local[key] });
      if (!conflict) Object.assign(theirs, { [key]: local[key] });
    }
  }
  return { conflicts, mine, theirs };
}

export function DraftReview({ review, resolve, t }: {
  review: ReturnType<typeof reconcileDraft>;
  resolve(merged: BotDraft): void;
} & PropsLocale<'dsh-bot'>) {
  function display(draft: BotDraft, keys: Conflict['keys']) {
    if (keys.includes('modelEnabled') && !draft.modelEnabled) return t('profile.inheritModel');
    return keys.map(key => {
      const value = draft[key];
      if (key === 'avatar' && typeof value === 'string' && value.startsWith('data:')) {
        return <img key={key} width="36" height="36" alt={t('editor.avatar')} src={value} />;
      }
      return <span key={key}>{typeof value === 'boolean' ? t(value ? 'editor.enabled' : 'editor.disabled') : value || t('capabilities.empty')} </span>;
    });
  }
  return <section className={styles.draftReview} data-bot-draft-conflict="">
    <p role="alert">{t('editor.reviewConflict')}</p>
    {review.conflicts.map(({ label, keys }) => <div key={label}>
      <strong>{t(label)}</strong>
      <dl>
        <dt>{t('editor.savedVersion')}</dt><dd>{display(review.theirs, keys)}</dd>
        <dt>{t('editor.myDraft')}</dt><dd>{display(review.mine, keys)}</dd>
      </dl>
    </div>)}
    <div className={styles.actions}>
      <button type="button" className={styles.button} onClick={() => resolve(review.theirs)}>{t('editor.useSaved')}</button>
      <button type="button" className={styles.button} onClick={() => resolve(review.mine)}>{t('editor.useDraft')}</button>
    </div>
  </section>;
}
