// Only the channel view and Bot settings can request a route change. No
// message text, access token or raw address is passed through this signal.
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
