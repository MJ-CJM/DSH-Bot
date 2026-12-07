import { createContext } from 'react';

/**
 * The DSH Host withdrew this plugin's strict Remote definitions. An in-process
 * plugin reload (for example after a configuration change) withdraws and
 * re-registers them, so one failure can pass on its own. When the plugin was
 * replaced while DSH kept running (an in-app upgrade), the Host refuses the
 * same endpoints until DSH restarts, and only quitting and reopening recovers.
 */
export const RESTART_REQUIRED_CODE = 'gateway/definition-unavailable';
/** Consecutive failed reads with that code before a view suggests a restart; one failure keeps auto-recovery. */
export const RESTART_CONFIRMATIONS = 2;

interface Fault { readonly code?: string; readonly failures?: number }
type Faults<F extends Fault = Fault> = F | undefined | readonly (F | undefined)[];

/** The first of a view's read failures that has lasted long enough to suggest a restart. */
export function restartFault<F extends Fault>(faults: Faults<F>): F | undefined {
  const all: readonly (F | undefined)[] = Array.isArray(faults) ? faults : [faults as F | undefined];
  return all.find((fault) => fault?.code === RESTART_REQUIRED_CODE && (fault.failures ?? 1) >= RESTART_CONFIRMATIONS);
}

/** Whether any of the errors a view subscribes to suggests a restart. */
export const requiresRestart = (faults: Faults): boolean => restartFault(faults) !== undefined;

/** Locale key for a view's failed reads: the restart hint when they suggest one, else the caller's fallback. */
export const loadErrorKey = <Key extends string>(faults: Faults, fallback: Key): Key | 'errors.restartRequired' =>
  requiresRestart(faults) ? 'errors.restartRequired' : fallback;

/**
 * What a page knows about withdrawn services. `notice` is true while the page
 * shows the restart hint: nested sections then replace their own "refresh"
 * notices and buttons and keep drafts readable. Each service flag pauses only
 * the writes that go through it, because the Host registers the Bot service
 * (`dsh-bot`: Bots, activity, memory) and the group service (`dsh-bot/groups`)
 * separately, so one can stay withdrawn while the other still saves.
 */
export interface PageRestart {
  readonly notice: boolean;
  readonly bots: boolean;
  readonly groups: boolean;
}
export const NO_PAGE_RESTART: PageRestart = Object.freeze({ notice: false, bots: false, groups: false });
export const PageRestartContext = createContext<PageRestart>(NO_PAGE_RESTART);
