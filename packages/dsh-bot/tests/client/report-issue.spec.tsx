// @vitest-environment jsdom
import { act } from 'react';
import { PUBLIC_ERROR_CODES } from '../../src/shared/public-error-codes.js';
import { SIDEKICK_MODEL_CODE } from '../../src/host/messaging/peer-failure.js';
import { RESTART_REQUIRED_CODE } from '../../src/client/restart-required.js';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { ReportIssue } from '../../src/client/components/ReportIssue.js';
import { ISSUE_URL, issueReport } from '../../src/client/report-issue.js';
import { VERSION } from '../../src/shared/version.js';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';

type Key = keyof typeof en.ui;
const translate = (language: 'en' | 'zh') => ((key: Key) => (language === 'en' ? en : zh).ui[key]) as PropsLocale<'dsh-bot'>['t'];
const draft = (url: string) => {
  const parsed = new URL(url);
  return { target: `${parsed.origin}${parsed.pathname}`, title: parsed.searchParams.get('title') ?? '', body: parsed.searchParams.get('body') ?? '' };
};

// Synthetic secrets that must never reach the draft, the URL or the clipboard.
const TOKEN = 'sk-test-0123456789abcdef0123456789abcdef';
const PATH = '/Users/alice/.dsh/profiles/desktop/secret.json';
const PRIVATE = 'my private chat with Alpha about the merger';

describe('issue report', () => {
  it('targets this repository and fills the version, platform, feature and error code', () => {
    const report = issueReport({ feature: 'groups', code: 'QUOTA', status: 402, platform: 'macOS' });
    const { target, title, body } = draft(report.url);
    expect(target).toBe(ISSUE_URL);
    expect(title).toBe('Bug: QUOTA · 402');
    expect(body).toContain(`DSH-Bot version (loaded client): ${VERSION}`);
    expect(body).toContain('Platform: macOS');
    expect(body).toContain('Affected feature: 群聊 / Group chat');
    expect(body).toContain('Error code: QUOTA · 402');
    expect(body).toContain('## Problem / 问题');
    expect(report.text).toBe(`${title}\n\n${body}\n\n${ISSUE_URL}\n`);
  });

  it('marks what it cannot know as unknown instead of blocking', () => {
    const { title, body } = draft(issueReport({}).url);
    expect(title).toBe('Bug: ');
    expect(body).toContain('Actual DeepSeek Harness version: 未知 / unknown');
    expect(body).toContain('Platform: 未知 / unknown');
    expect(body).toContain('Affected feature: 未知 / unknown');
    expect(body).toContain('Error code: 未知 / unknown');
  });

  it('keeps word codes and drops codes that look like tokens, paths or prose', () => {
    expect(draft(issueReport({ code: 'gateway/definition-unavailable' }).url).title).toBe('Bug: gateway/definition-unavailable');
    for (const code of [TOKEN, PATH, PRIVATE, 'HTTP_500', 'a'.repeat(65)]) {
      const report = issueReport({ code, status: 99, platform: PATH }), { title, body } = draft(report.url);
      for (const text of [title, body, report.text]) {
        expect(text).not.toContain(code);
        expect(text).not.toContain(PATH);
      }
      expect(body).toContain('Error code: 未知 / unknown');
    }
  });

  it('passes only known public codes and keeps a valid status for anything else (#92 review)', () => {
    // A group member failure code comes from the adapter; a code-shaped relative path must not reach GitHub.
    for (const code of ['notes/draft.txt', 'customer/acme', 'secret_project', 'Internal']) {
      const report = issueReport({ feature: 'groups', code, status: 502 }), { title, body } = draft(report.url);
      for (const text of [title, body, report.text, report.url]) expect(text).not.toContain(code);
      expect(title).toBe('Bug: 502');
      expect(body).toContain('Error code: 502');
    }
    for (const code of ['QUOTA', 'RATE_LIMIT', 'dsh-bot/unavailable', 'bot/unavailable', 'automation/approval-off', 'DSH_BOT_SIDEKICK_MODEL'])
      expect(issueReport({ code }).title).toBe(`Bug: ${code}`);
    expect(PUBLIC_ERROR_CODES.has(SIDEKICK_MODEL_CODE)).toBe(true);
    expect(PUBLIC_ERROR_CODES.has(RESTART_REQUIRED_CODE)).toBe(true);
  });
});

describe('ReportIssue', () => {
  const mounted: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const close of mounted.splice(0)) await close();
    Reflect.deleteProperty(navigator, 'clipboard');
  });
  const clipboard = (writeText: (text: string) => Promise<void>) =>
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  async function mount(language: 'en' | 'zh', props: { code?: string; status?: number } = {}) {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const element = document.createElement('div'); document.body.append(element);
    const root = createRoot(element), t = translate(language);
    await act(async () => root.render(<ReportIssue feature="groups" {...props} t={t} />));
    mounted.push(async () => { await act(async () => root.unmount()); element.remove(); });
    const link = element.querySelector<HTMLAnchorElement>('[data-report-issue] a');
    const copy = element.querySelector<HTMLButtonElement>('[data-report-issue] button');
    if (!link || !copy) throw new Error('report entry missing');
    return { element, t, link, copy };
  }

  it.each(['en', 'zh'] as const)('%s opens the prefilled draft in a new window and copies the same text', async language => {
    const writeText = vi.fn(async (_text: string) => {});
    clipboard(writeText);
    const f = await mount(language, { code: 'QUOTA', status: 402 });
    expect(f.link.textContent).toBe(f.t('reportIssue.open'));
    expect(f.link.title).toBe(f.t('reportIssue.openHint'));
    expect([f.link.target, f.link.rel]).toEqual(['_blank', 'noopener noreferrer']);
    expect(draft(f.link.href)).toMatchObject({ target: ISSUE_URL, title: 'Bug: QUOTA · 402' });
    expect(f.copy.textContent).toBe(f.t('reportIssue.copy'));
    await act(async () => f.copy.click());
    expect(writeText).toHaveBeenCalledExactlyOnceWith(issueReport({ feature: 'groups', code: 'QUOTA', status: 402, platform: navigator.platform }).text);
    expect(f.element.querySelector('[role="status"]')?.textContent).toBe(f.t('reportIssue.copied'));
    expect(f.element.querySelector('textarea')).toBeNull();
  });

  it.each(['en', 'zh'] as const)('%s shows the text for manual copying when the clipboard is unavailable', async language => {
    clipboard(async () => { throw new Error('denied'); });
    const f = await mount(language, { code: 'gateway/definition-unavailable' });
    await act(async () => f.copy.click());
    expect(f.element.querySelector('[role="status"]')?.textContent).toBe(f.t('reportIssue.copyFailed'));
    const text = f.element.querySelector('textarea');
    expect(text?.readOnly).toBe(true);
    expect(text?.value).toContain('Error code: gateway/definition-unavailable');
    expect(text?.value).toContain(ISSUE_URL);
  });

  it('puts none of a synthetic secret error into the link or the clipboard', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    clipboard(writeText);
    const f = await mount('en', { code: TOKEN, status: 500 });
    await act(async () => f.copy.click());
    const copied = writeText.mock.calls[0]?.[0] ?? '';
    for (const secret of [TOKEN, PATH, PRIVATE]) {
      expect(decodeURIComponent(f.link.href)).not.toContain(secret);
      expect(copied).not.toContain(secret);
    }
    expect(copied).toContain('Error code: 500');
  });
});
