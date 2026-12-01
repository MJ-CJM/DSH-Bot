import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { townBotCardSchema, townGroupCardSchema } from '../../shared/town.js';

export const townDomain = defineDomain({
  name: 'dsh_bot_town',
  version: 1,
  tables: {
    custom_bots: domainTable(townBotCardSchema),
    custom_groups: domainTable(townGroupCardSchema),
  },
});
