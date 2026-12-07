/**
 * The DSH Host withdrew this plugin's strict Remote definitions. It happens
 * when the plugin is replaced while DSH keeps running (for example an in-app
 * upgrade): the old definitions are withdrawn, and the Host refuses the same
 * endpoints until DSH restarts. Refreshing or retrying cannot recover, so the
 * page asks the user to quit DSH completely and reopen it.
 */
export const RESTART_REQUIRED_CODE = 'gateway/definition-unavailable';

export const requiresRestart = (error: { readonly code?: string } | undefined): boolean =>
  error?.code === RESTART_REQUIRED_CODE;

/** Locale key for a failed read: the restart hint when only a restart recovers, else the caller's fallback. */
export const loadErrorKey = <Key extends string>(
  error: { readonly code?: string } | undefined,
  fallback: Key,
): Key | 'errors.restartRequired' => (requiresRestart(error) ? 'errors.restartRequired' : fallback);
