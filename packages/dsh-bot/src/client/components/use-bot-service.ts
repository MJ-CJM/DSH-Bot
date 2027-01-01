import { useCallback, useEffect, useRef, useState } from 'react';
import type { BotRecord } from '../../shared/schema.js';
import type { BotKey } from '../../shared/identity.js';
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol';

/** The panel is keyed by BotKey. A late background read can never win over
 * an explicit action, even if the selected Bot changes while it is pending. */
export function useBotService<A extends { kind: string }, V extends { revision: number }>(
  bot: BotRecord,
  request: (input: { bot: BotKey; revision: number; action: A }) => Promise<RemoteResult<V>>,
  status: A,
  interval: number | ((view: V | undefined) => number),
  active = true
) {
  const [view, setView] = useState<V>();
  const pollMs = typeof interval === 'number' ? interval : interval(view);
  const [busy, setBusy] = useState(false);
  const [failedAction, setFailedAction] = useState<string>();
  const generation = useRef(0),
    saving = useRef(false),
    polling = useRef(false),
    rev = useRef(0);
  const reading = useRef(status),
    mutationError = useRef(false);
  const send = useCallback(
    async (action: A, expected?: number) => {
      const read = action.kind === 'status';
      if (saving.current || (read && polling.current)) return;
      if (read) polling.current = true;
      else {
        saving.current = true;
        setBusy(true);
        setFailedAction(undefined);
      }
      const gen = ++generation.current;
      const manual = action !== reading.current;
      try {
        const result = await request({
          bot: { botId: bot.id, botCreatedAt: bot.createdAt },
          revision: expected ?? rev.current,
          action,
        });
        if (gen !== generation.current) return;
        if (!result.ok) throw result.error;
        rev.current = result.value.revision;
        setView(result.value);
        if (!read || manual) mutationError.current = false;
        if (!mutationError.current) setFailedAction(undefined);
        return result.value;
      } catch {
        if (gen === generation.current) {
          mutationError.current = !read;
          setFailedAction(action.kind);
        }
      } finally {
        if (read) polling.current = false;
        else {
          saving.current = false;
          if (gen === generation.current) setBusy(false);
        }
      }
    },
    [bot.id, bot.createdAt, request]
  );
  useEffect(() => {
    if (active) void send(reading.current);
  }, [send, active]);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      if (!document.hidden) void send(reading.current);
    }, pollMs);
    return () => clearInterval(timer);
  }, [send, pollMs, active]);
  useEffect(
    () => () => {
      generation.current++;
      polling.current = false;
    },
    []
  );
  return { view, send, busy, failed: failedAction !== undefined, failedAction };
}
