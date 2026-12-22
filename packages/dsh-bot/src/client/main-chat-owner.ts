import { useEffect, useState, useSyncExternalStore } from 'react';
import type { BotKey } from '../shared/identity.js';
import type { DispatchActions } from './components/ExternalDispatch.js';
import type { BotCatalog } from './state.js';

// A former main is readable only through an existing anchor in the owner ledger.
// Never infer the historical Bot from a name, a preset or a reused Bot ID.
export function useTurnOwner(catalog: BotCatalog, actions: DispatchActions, sessionId: string | undefined,
  commandId?: string, messageId?: string) {
  const { entries, loaded } = useSyncExternalStore(catalog.observe, catalog.getSnapshot);
  const current = entries.find(row => sessionId && row.status?.mainSessionId === sessionId)?.bot;
  const [owner, setOwner] = useState<{ key: string; bot: BotKey }>();
  const key = JSON.stringify([sessionId, commandId, messageId]);
  useEffect(() => {
    if (!loaded || current || !sessionId || !actions.owner) return;
    let live = true;
    void actions.owner(sessionId, { commandId, messageId }).then(bot => {
      if (live) setOwner({ key, bot });
    }).catch(() => { if (live) setOwner(undefined); });
    return () => { live = false; };
  }, [current, loaded, actions, key, sessionId, commandId, messageId]);
  const previous = owner?.key === key && entries.find(row =>
    row.bot.id === owner.bot.botId && row.bot.createdAt === owner.bot.botCreatedAt);
  return { bot: current ?? (previous ? previous.bot : undefined), historical: !current };
}
