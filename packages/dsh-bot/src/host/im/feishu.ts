import type { MessageAdapter } from './platforms.js';
import { asService } from './contract.js';
import zh from '../../../locale/zh.json' with { type: 'json' };
import en from '../../../locale/en.json' with { type: 'json' };

const localize = (key: keyof typeof zh.ui & keyof typeof en.ui) => ({ zh: zh.ui[key], en: en.ui[key] });

// This is the only adapter enabled for live delivery in this build. dsh-im
// retains credentials and checks the account fingerprint and reply target.
export const feishuAdapter: MessageAdapter = {
  info: {
    id: 'feishu',
    name: localize('providers.feishu.name'),
    setup: localize('providers.feishu.setup'),
    takeover: localize('providers.feishu.takeover'),
    trust: localize('providers.feishu.trust'),
    scopes: ['dm', 'group', 'topic'],
    maxText: 4000,
  },
  transport: (ctx) => asService(ctx.get('dshIm')),
  installed: (ctx) => Boolean(ctx.get('dshIm')),
};
