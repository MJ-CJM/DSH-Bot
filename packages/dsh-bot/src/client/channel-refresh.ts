// Omitted route refreshes the catalog. An empty route reveals the local DSH
// draft after an explicit quote. Never pass text, tokens or raw addresses.
type Listener = (sessionId?: string, route?: string) => void;
const listeners = new Set<Listener>();

export function refreshChannelRoutes(sessionId?: string, route?: string) {
  for (const update of listeners) update(sessionId, route);
}

export function watchChannelRoutes(update: Listener) {
  listeners.add(update);
  return () => {
    listeners.delete(update);
  };
}
