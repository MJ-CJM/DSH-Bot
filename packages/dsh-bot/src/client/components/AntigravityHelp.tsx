import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';

export function AntigravityHelp({ t }: PropsLocale<'dsh-bot'>) {
  return <>
    <p>{t('engine.product.antigravityHelp')}</p>
    <details>
      <summary>{t('engine.antigravityKeysHelp')}</summary>
      <p>{t('engine.product.cli')} · <code>GEMINI_API_KEY</code> / {t('engine.product.api')} · <code>DSH_BOT_ANTIGRAVITY_API_KEY</code></p>
    </details>
  </>;
}
