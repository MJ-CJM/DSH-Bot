import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { ChannelLabel, PlatformInfo } from '../shared/channels.js';

type Text = PropsLocale<'dsh-bot'>['t'];
export const localized = (t: Text, value: PlatformInfo['name']) =>
  t('activity.locale').startsWith('zh') ? value.zh : value.en;
export const channelTitle = (t: Text, label?: ChannelLabel) =>
  label ? [localized(t, label.name), label.alias || label.account, label.shortId].filter(Boolean).join(' · ') : '';
