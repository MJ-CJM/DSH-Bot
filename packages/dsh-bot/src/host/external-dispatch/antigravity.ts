import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { agyVariant } from '../../shared/external-dispatch.js';

export function agyEnvironment(home: string, googleLogin: boolean) {
  // macOS security resolves the active keychain using HOME. agy itself has
  // no read grant to the real home and uses a private --gemini-dir instead.
  return {
    ...(googleLogin ? { HOME: homedir(), USER: process.env.USER, PATH: '/usr/bin:/bin' } : {}),
    CFFIXED_USER_HOME: home, AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
  };
}

export function agySandbox(googleLogin: boolean, offline: boolean, literal: (path: string) => string) {
  const lookup = offline ? '' :
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo")(global-name "com.apple.mDNSResponder")' +
    '(global-name "com.apple.trustd.agent")(global-name "com.apple.trustd"))';
  // Only the OS helper launched by agy receives this grant. No shell, no
  // blanket read access to Library, no login file or token in plugin code.
  const account = googleLogin ?
    '(allow process-exec (literal "/usr/bin/security"))' +
    '(with-filter (process-path "/usr/bin/security")(allow file-read-data (literal ' +
    literal(join(homedir(), 'Library/Keychains/login.keychain-db')) +
    '))(allow mach-lookup (global-name-regex #"^com[.]apple[.]")))' : '';
  return `(deny mach-lookup)${lookup}${account}`;
}

// The stable ACP SDK drops the optional legacy models field. Observe just
// that extension at the transport boundary, keyed to the SDK-confirmed session.
const menuFrame = z.object({
  result: z.object({
    sessionId: z.string().min(1).max(512),
    models: z.object({ availableModels: z.array(z.object({ modelId: z.string().max(128) })).max(512) }),
  }),
});
export function agyModelMenu() {
  let menu: z.infer<typeof menuFrame>['result'] | undefined;
  return {
    observe(message: unknown) {
      if (menu || !message || typeof message !== 'object' || !('result' in message)) return;
      menu = menuFrame.safeParse(message).data?.result;
    },
    available(id: string) {
      return menu?.sessionId === id ? menu.models.availableModels : [];
    },
  };
}

// A model menu is authoritative. Do not synthesize a cross-product of levels
// and models. agy may, for instance, offer xhigh for just two models.
export function agyVariants(models: string[], available: readonly { modelId: string }[] = []) {
  const variants = new Map<string, { model: string; effort: string }>();
  const names = new Set(models);
  for (const { modelId } of available) {
    const pair = agyVariant(modelId, names);
    if (pair && !names.has(modelId)) variants.set(modelId, pair);
  }
  return variants;
}

// agy can send a terminal executor failure as a normal text chunk followed
// by end_turn. Never publish that text (it can include provider details).
export function agyFailure(text: string) {
  const line = text.trim();
  return line === 'API key not valid. Please pass a valid API key.' ||
    line.startsWith('Agent connection was lost and could not be re-established: Failed to rebuild agent:') ||
    /^(?:⚠ (?:agent executor error|failed to construct executor)|Agent execution error: failed to create Gemini client): [^\r\n]+$/u.test(line);
}
