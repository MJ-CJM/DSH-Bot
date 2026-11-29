import { builtinCard } from '../builtin-cards.js';
import { useState } from 'react';
import { builtinRoles, type BuiltinRole } from '../../shared/builtin-team.js';
import type { BotRecord, InstallBuiltin } from '../../shared/schema.js';
import type { BotsPageProps } from './bots-page-types.js';

export function BuiltinPicker({ bots, install, t }: {
  bots: BotRecord[]; install(input: InstallBuiltin): Promise<void>; t: BotsPageProps['t'];
}) {
  const available = builtinRoles.filter(role => !bots.some(bot => bot.builtinRole === role));
  const [chosen, setChosen] = useState<BuiltinRole>();
  const [target, setTarget] = useState('');
  const [customId, setCustomId] = useState('');
  const [usePersona, setUsePersona] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preferred, setPreferred] = useState<'zh' | 'en'>();
  const [error, setError] = useState(false);
  const role = chosen && available.includes(chosen) ? chosen : available[0];
  if (!role) return null;
  const existing = bots.find(bot => bot.id === target);
  const language = preferred ?? (t('activity.locale').startsWith('zh') ? 'zh' : 'en');
  const card = builtinCard(role, language);
  const suggested = role === 'chief' ? 'assistant' : role;
  const id = existing?.id ?? (customId || (bots.some(bot => bot.id === suggested) ? role + '-team' : suggested));
  return <details><summary>{t('builtin.add')}</summary>
    <label>{t('builtin.role')} <select value={role} onChange={e => { setChosen(e.target.value as BuiltinRole); setError(false); setCustomId(''); }}>
      {available.map(item => <option key={item} value={item}>{t(`builtin.${item}.name`)}</option>)}</select></label>
    <label>{t('builtin.language')} <select value={language} onChange={e => setPreferred(e.target.value as 'zh' | 'en')}><option value="zh">中文</option><option value="en">English</option></select></label>
    <p>{card.description}</p>
    <details><summary>{t('builtin.persona')}</summary><p style={{ whiteSpace: 'pre-line' }}>{card.persona}</p></details>
    <label>{t('builtin.existing')} <select value={target} onChange={e => { setTarget(e.target.value); setUsePersona(false); }}>
      <option value="">{t('builtin.new')}</option>
      {bots.filter(bot => !bot.builtinRole).map(bot => <option key={bot.id} value={bot.id}>{bot.name} ({bot.id})</option>)}</select></label>
    {existing ? <label><input type="checkbox" checked={usePersona} onChange={e => setUsePersona(e.target.checked)} />{t('builtin.persona')}</label>
      : <label>ID <input value={id} onChange={e => setCustomId(e.target.value)} /></label>}
    <button type="button" disabled={busy} onClick={async () => {
      setBusy(true); setError(false);
      try {
        await install({ role, id, language, ...(existing ? { existing: { createdAt: existing.createdAt, updatedAt: existing.updatedAt, usePersona } } : {}) });
        setTarget(''); setChosen(undefined); setCustomId('');
      } catch { setError(true); } finally { setBusy(false); }
    }}>{t('builtin.save')}</button>
    {error && <p role="alert">{t('builtin.error')}</p>}
  </details>;
}
