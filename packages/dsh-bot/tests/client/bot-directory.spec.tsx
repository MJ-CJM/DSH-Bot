// @vitest-environment jsdom
import assert from 'node:assert/strict';
import { act } from 'react';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { BotConversationWorkspace, type BotWorkspaceInjected, type BotWorkspaceProps } from '../../src/client/components/BotConversationWorkspace.js';
import { ConversationDirectoryPicker } from '../../src/client/components/ConversationDirectoryPicker.js';
import { bot, mountClient } from './helpers.js';
import en from '../../locale/en.json';

const disposers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const dispose of disposers.splice(0).reverse()) await dispose(); });
const id = 'session-main' as BotWorkspaceProps['sessionId'];
const owner = { botId: 'alpha-bot', botCreatedAt: 1 };
const original = '/projects/original', previous = '/projects/active', target = '/projects/next';

it('displays the effective directory and the distinct original workspace, and preserves the displayed path on error', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  disposers.push(async () => { await act(async () => root.unmount()); container.remove(); });
  const change = vi.fn<BotWorkspaceInjected['setDirectory']>().mockRejectedValue(new Error('stale'));
  const props: BotWorkspaceProps = {
    sessionId: id, canPickDirectory: true, getDirectoryAccess: vi.fn().mockResolvedValue('needsGrant'), setDirectory: change, t: key => (en.ui as Record<string,string>)[key] ?? key,
    useCatalog: select => select({ entries: [{ bot: bot({ id: owner.botId, name: 'Alpha Bot', defaultCwd: '/unrelated-default' }),
      status: { id: owner.botId, presetId: 'bot-alpha-bot', mainSessionId: id, preset: { state: 'ok' } } }] } as never),
    useSessions: select => select({ byId: { [id]: { cwd: original, projectionValues: { workingDirectory: previous } } } } as never),
    useWorkspaceCatalog: select => select({ items: [{ workspaceId: 'next', path: target }] } as never),
  };
  await act(async () => root.render(<BotConversationWorkspace {...props} />));
  const anchor = container.querySelector('button');
  assert.ok(anchor, 'directory switcher button is present');
  expect(anchor.textContent).toBe('active');
  expect(anchor.title).toBe(previous);
  expect(anchor.getAttribute('aria-label')).toContain(en.ui['chat.currentDirectory']);
  expect(anchor.getAttribute('aria-label')).toContain(previous);
  expect(anchor.type).toBe('button');
  expect(container.textContent).toContain(en.ui['chat.grantDirectoryWrite']);
  await act(async () => anchor.click());
  const menu = document.querySelector('[role="menu"]');
  assert.ok(menu, 'directory menu is open');
  expect(menu.textContent).toContain(previous);
  expect(menu.textContent).toContain(original);
  expect(menu.textContent).toContain(en.ui['chat.botDirectoryScope']);
  expect(menu.textContent).not.toContain('/unrelated-default');
  const item = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(el => el.textContent === target);
  assert.ok(item, 'target directory is listed');
  await act(async () => item.click());
  expect(change).toHaveBeenCalledExactlyOnceWith(owner, id, previous, target, expect.any(AbortSignal));
  expect(document.querySelector('[role="menu"] [role="alert"]')?.textContent).toBe(en.ui['chat.directoryFailed']);
  expect(anchor.title).toContain(previous);
});

it.each([
  ['/work/Project A/', 'Project A'],
  [String.raw`/work/back\slash`, String.raw`back\slash`],
  [`${String.raw`C:\work\Project B`}\\`, 'Project B'],
  [String.raw`\\server\share\project`, 'project'],
  ['/Users/tester/.dsh/dsh-bot/bots/architect/home', 'architect/home'],
  ['/Users/tester/.DSH/DSH-Bot/Bots/architect/Home', 'architect/Home'],
  ['/Users/tester/.dsh/dsh-bot/bots/bot-1234abcd5678ef901234/home', 'bot-1234abcd5678ef901234/home'],
  [String.raw`C:\Users\tester\.dsh\dsh-bot\bots\coder\home`, 'coder/home'],
  [String.raw`C:\Users\tester\.DSH\DSH-Bot\Bots\coder\Home`, 'coder/Home'],
  ['/Users/tester/work/my-app/home', 'home'],
  ['/Users/tester/.dsh/dsh-bot/groups/team-alpha-1234567890ab', 'team-alpha-1234567890ab'],
  ['/Users/tester/.dsh/dsh-bot/bots', 'bots'],
  ['/', '/'],
  ['C:\\', 'C:\\'],
])('keeps the full path %s accessible while displaying %s in the toolbar', async (cwd, label) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div');
  const root = createRoot(container);
  disposers.push(async () => { await act(async () => root.unmount()); });
  await act(async () => root.render(<ConversationDirectoryPicker cwd={cwd} original={cwd} workspaces={[]} canPickDirectory={false}
    onChoose={vi.fn()} t={key => (en.ui as Record<string, string>)[key] ?? key} />));
  const anchor = container.querySelector('button');
  assert.ok(anchor);
  expect(anchor.textContent).toBe(label);
  expect(anchor.title).toContain(cwd);
  expect(anchor.getAttribute('aria-label')).toContain(cwd);
  await act(async () => anchor.click());
  const menu = container.querySelector('[role="menu"]');
  assert.ok(menu);
  expect(menu.textContent).toContain(cwd);
  expect(menu.textContent).not.toContain(en.ui['chat.originalWorkspace']);
});

it('filters managed internal workspaces of other Bots and groups from the directory switcher while keeping own original workspace', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const cwd = '/user/project';
  const ownOriginal = '/Users/me/.dsh/dsh-bot/bots/alpha-bot/home';
  const otherBotHome = '/Users/me/.dsh/dsh-bot/bots/beta-bot/home';
  const otherBotDeep = '/Users/me/.dsh/dsh-bot/bots/beta-bot/home/nested/deep';
  const otherGroupDir = '/Users/me/.dsh/dsh-bot/groups/team-1234567890ab';
  const otherGroupDeep = '/tmp/custom-home/dsh-bot/groups/team-1234567890ab/nested/deep';
  const internalStoragesDeep = '/Users/me/.dsh/storages/nested/deep';
  const internalUpperDeep = '/Users/me/.DSH/credentials/sub';
  const botFilesDeep = '/tmp/custom-home/dsh-bot/bot-files/alpha/sub/dir';
  const sharedBots = '/Users/me/.dsh/dsh-bot/bots';
  const userProject = '/Users/me/work/app';
  const userRepoNamedDshBot = '/Users/me/work/DSH-Bot/packages/dsh-bot';
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposers.push(async () => { await act(async () => root.unmount()); container.remove(); });
  await act(async () => root.render(<ConversationDirectoryPicker
    cwd={cwd}
    original={ownOriginal}
    ownerWorkspace
    workspaces={[
      { workspaceId: 'own', path: ownOriginal },
      { workspaceId: 'other-bot', path: otherBotHome },
      { workspaceId: 'other-bot-deep', path: otherBotDeep },
      { workspaceId: 'other-group', path: otherGroupDir },
      { workspaceId: 'other-group-deep', path: otherGroupDeep },
      { workspaceId: 'storages-deep', path: internalStoragesDeep },
      { workspaceId: 'upper-dsh', path: internalUpperDeep },
      { workspaceId: 'bot-files-deep', path: botFilesDeep },
      { workspaceId: 'shared', path: sharedBots },
      { workspaceId: 'user', path: userProject },
      { workspaceId: 'user-dsh-bot-repo', path: userRepoNamedDshBot },
    ]}
    canPickDirectory={false}
    onChoose={vi.fn()}
    t={key => (en.ui as Record<string, string>)[key] ?? key}
  />));
  const trigger = container.querySelector('button');
  assert.ok(trigger);
  await act(async () => { trigger.click(); });
  const menu = document.querySelector('[role="menu"]');
  assert.ok(menu);
  const items = [...menu.querySelectorAll('[role="menuitem"]')].map(el => el.textContent);
  expect(items).toEqual([en.ui['chat.useCurrentDirectory'], ownOriginal, userProject, userRepoNamedDshBot]);
});

it('changes only the selected session and ignores a cancelled or superseded directory picker', async () => {
  const app = await mountClient(); disposers.push(app.dispose);
  const dock = app.core.entries('conversation.input.dock').map(row => row.options.id);
  expect(dock).toContain('dsh-bot-empty-identity');
  expect(dock).not.toContain('dsh-bot-conversation-workspace');
  const entry = app.core.entries('conversation.input.left').find(row => row.options.id === 'dsh-bot-conversation-workspace');
  assert.ok(entry?.inject, 'directory slot has an injection factory');
  const actions = entry.inject() as unknown as BotWorkspaceInjected;
  const remote = app.ctx.get('remote.dshBot.capabilities');
  assert.ok(remote, 'capabilities remote is mounted');
  const request = vi.spyOn(remote, 'request').mockResolvedValue({ ok: true, value: { kind: 'workingDirectory', sessionId: id, cwd: target } });
  // The mounted work overview may poll its independent, read-only summary.
  const operations = () => request.mock.calls.map(([input]) => input).filter(input =>
    !input || typeof input !== 'object' || !('action' in input) || input.action !== 'dispatchSummary');
  const signal = new AbortController().signal;
  await actions.setDirectory(owner, id, previous, null, signal);
  expect(operations()).toEqual([]);
  let resolve!: (path: string) => void;
  app.pickDirectory.mockImplementationOnce(() => new Promise<string>(r => { resolve = r; }));
  const waiting = actions.setDirectory(owner, id, previous, null, signal);
  app.ctx.layout.beginNavigation(); resolve(target); await waiting;
  expect(operations()).toEqual([]);
  await actions.setDirectory(owner, id, previous, target, signal);
  expect(operations()).toEqual([{ action: 'setWorkingDirectory', bot: owner, sessionId: id, expectedCwd: previous, path: target, allowWorkspaceWrite: true }]);
  expect((app.ctx.sessions as unknown as ISessions).refreshProjections).toHaveBeenCalledExactlyOnceWith(id);
  expect(app.createWorkspace).not.toHaveBeenCalled();
  expect(app.createSession).not.toHaveBeenCalled();
  expect(app.openSession).not.toHaveBeenCalled();
});
