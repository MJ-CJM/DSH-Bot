import { VERSION } from '../shared/version.js';
import { PUBLIC_ERROR_CODES } from '../shared/public-error-codes.js';

/**
 * Prefilled GitHub issue drafts for this repository (issue #88). The native
 * `feedbackUi.openSession(sessionId)` form records feedback in the DSH Session
 * log and cannot target this repository or prefill fields, so it is not reused.
 *
 * Privacy holds by construction: a report carries only the fields below, never
 * message text, raw exceptions, request IDs, session IDs, names or paths.
 */
export const ISSUE_URL = 'https://github.com/MJ-CJM/DSH-Bot/issues/new';
const ADVISORY_URL = 'https://github.com/MJ-CJM/DSH-Bot/security/advisories';
const UNKNOWN = '未知 / unknown';

export type ReportFeature = 'bots' | 'groups';
const FEATURES: Record<ReportFeature, string> = { bots: 'Bots 页 / Bots page', groups: '群聊 / Group chat' };

export interface ReportInput {
  feature?: ReportFeature;
  /** A machine error code such as `QUOTA` or `gateway/definition-unavailable`. */
  code?: string;
  /** HTTP status that came with the code. */
  status?: number;
  /** Coarse platform name such as `macOS` or `MacIntel`. */
  platform?: string;
}

export interface IssueReport {
  readonly title: string;
  /** The same draft as text, for submitting later when the browser cannot open it. */
  readonly text: string;
  readonly url: string;
}

const PLATFORM = /^[A-Za-z][A-Za-z0-9 _.-]{0,31}$/;

// Only codes known to be public identifiers pass. A code-shaped value from an adapter (for example a
// relative path such as `notes/draft.txt`) would otherwise reach GitHub as soon as the draft opens.
const safeCode = (code: string | undefined) => code !== undefined && PUBLIC_ERROR_CODES.has(code) ? code : undefined;
const safeStatus = (status: number | undefined) => status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;

export function issueReport({ feature, code, status, platform }: ReportInput): IssueReport {
  const error = [safeCode(code), safeStatus(status)].filter(part => part !== undefined).join(' · ');
  const title = error ? `Bug: ${error}` : 'Bug: ';
  const body = [
    '## Problem / 问题',
    '',
    'What I just did / 刚做了什么：',
    '',
    'What I expected / 期望发生什么：',
    '',
    '## Environment / 环境',
    '',
    `- DSH-Bot version (loaded client): ${VERSION}`,
    `- Actual DeepSeek Harness version: ${UNKNOWN}`,
    `- Platform: ${platform && PLATFORM.test(platform) ? platform : UNKNOWN}`,
    `- Affected feature: ${feature ? FEATURES[feature] : UNKNOWN}`,
    '',
    '## Evidence / 证据',
    '',
    `- Error code: ${error || UNKNOWN}`,
    '',
    `<!-- Do not post secrets, private conversations or full logs. 不要公开密钥、私有会话或完整日志。Security issues / 安全问题: ${ADVISORY_URL} -->`,
  ].join('\n');
  const url = `${ISSUE_URL}?${new URLSearchParams({ title, body })}`;
  return { title, text: `${title}\n\n${body}\n\n${ISSUE_URL}\n`, url };
}

/** Platform reported by the browser, without the rest of the user agent. */
export function currentPlatform(): string | undefined {
  if (typeof navigator === 'undefined') return undefined;
  const data = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  return data?.platform || navigator.platform || undefined;
}
