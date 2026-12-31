// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AcpSwitch, selectedAcp, type AcpChoice } from '../../src/client/components/AcpSwitch.js';
import { MainChatState, useMainChatState } from '../../src/client/main-chat-state.js';
import type { DispatchOperation, DispatchPage } from '../../src/shared/external-dispatch.js';
import { bot } from './helpers.js';

async function renderSwitch(
  source: 'menu' | 'review' | 'missing-directory',
  run: (mount: HTMLElement, requests: DispatchOperation[], store: MainChatState, withdraw: () => void) => Promise<void>,
  empty = false, model?: string,
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const record = bot({ id: 'audit', name: 'Audit', workInstructions: 'WORK82', persona: { prefix: 'ROLE47' } });
  const entry: AcpChoice = {
    id: 'acp:test', state: 'ready', name: 'Test engine', option: 'a',
    live: { provider: 'fixture', endpoint: 'loopback', variable: 'TEST', models: [{ id: 'one', option: 'a' }, { id: 'two', option: 'b' }] },
  };
  const requests: DispatchOperation[] = [];
  let available = true;
  const store = new MainChatState({
    watch: () => () => {}, allow: async () => {},
    request: async (_, op) => {
      requests.push(op);
      if (requests.length > 8) throw Error('Unexpected inspection loop');
      if (source === 'missing-directory' && op.op === 'inspectChat' && op.directory === '/remembered')
        throw Error('Directory no longer exists');
      return structuredClone({
        rows: [], sessionId: 'main', acp: available ? [entry] : [], chatDirectory: '/example', features: { dynamicMemory: true },
        preference: model ? undefined : { id: 'old', engine: 'acp', connectionId: entry.id, runtimeFingerprint: 'a' },
        engineDefaults: model ? { directory: '/remembered', choices: [
          { engine: 'acp', connectionId: 'acp:other', source: 'local', model: 'one' },
          { engine: 'acp', connectionId: entry.id, source: 'local', model },
        ] } : undefined,
        inspection: { inspectionId: 'test', runtime: { connectionId: entry.id }, model: 'one', account: 'fixture', directory: '/example',
          context: { memoryItems: 3, memoryChars: 800, memories: empty ? [] : [{ key: 'm', text: 'MEM96' }],
            history: [{ key: 'h', question: 'question', answer: 'answer' }] } },
      }) as unknown as DispatchPage;
    },
  }, { botId: 'audit', botCreatedAt: 1 }, 'main');
  function Harness() {
    const { page } = useMainChatState(store);
    // Reconnect and Bot files resolve the active entry again on every remote page.
    const current = source === 'review' ? selectedAcp(page) : entry;
    return page && current ? <AcpSwitch entry={current} bot={record} sessionId="main" store={store} page={page}
      onClose={() => {}} t={key => String(key)} /> : null;
  }
  const mount = document.body.appendChild(document.createElement('div'));
  const root = createRoot(mount);
  try {
    await act(async () => { root.render(<Harness />); });
    await run(mount, requests, store, () => { available = false; });
  } finally {
    await act(async () => root.unmount());
    mount.remove();
    vi.unstubAllGlobals();
  }
}

function field(mount: HTMLElement, label: string) {
  const field = [...mount.querySelectorAll('label')].find(el => el.textContent === label)?.querySelector('input');
  if (!field) throw Error(`Missing field ${label}`);
  return field;
}

it.each(['menu', 'review'] as const)('inspects once per model and preserves edits across cloned pages in %s', source =>
  renderSwitch(source, async (mount, requests, store) => {
    const inspections = () => requests.filter(r => r.op === 'inspectChat');
    expect(inspections()).toHaveLength(1);
    await act(async () => field(mount, 'MEM96').click());
    await act(async () => { await store.refresh(); });
    expect(field(mount, 'MEM96').checked).toBe(true);
    expect(inspections()).toHaveLength(1);
    const model = mount.querySelector('select');
    if (!model) throw Error('Missing model menu');
    await act(async () => {
      model.value = 'b';
      model.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(inspections()).toMatchObject([{ option: 'a' }, { option: 'b' }]);
    expect(field(mount, 'MEM96').checked).toBe(false);
  }));

it.each(['profile', 'history', 'cleared', 'no-candidates'])('retains one-turn consent with %s and no selected memories', mode =>
  renderSwitch('review', async (mount, requests) => {
    await act(async () => field(mount, 'materials.once').click());
    if (mode === 'history') await act(async () => field(mount, 'engine.includePair').click());
    if (mode === 'cleared') {
      await act(async () => field(mount, 'MEM96').click());
      await act(async () => field(mount, 'MEM96').click());
    }
    const confirm = [...mount.querySelectorAll('button')].find(el => el.textContent === 'engine.product.confirm');
    if (!confirm) throw Error('Missing confirm');
    await act(async () => confirm.click());
    expect(requests.filter(r => r.op === 'openChat')).toMatchObject([{
      includeRole: true, includeInstructions: true,
      choice: { dynamic: true, oneTurn: true, history: mode === 'history' ? ['h'] : [], memories: [] },
    }]);
  }, mode === 'no-candidates'));

it('lets the owner retry a missing ACP directory with the native session path, keeping the model', () =>
  renderSwitch('missing-directory', async (mount, requests) => {
    const retry = [...mount.querySelectorAll('button')].find(el => el.textContent === 'engine.useSessionDirectory');
    if (!retry) throw Error('Missing retry');
    await act(async () => retry.click());
    expect(requests.filter(r => r.op === 'inspectChat')).toMatchObject([
      { option: 'b', directory: '/remembered' }, { option: 'b', directory: '/example' },
    ]);
    expect(mount.textContent).not.toContain('acp.error');
    expect(requests.some(r => r.op === 'openChat')).toBe(false);
  }, false, 'two'));

it('uses the remembered ACP model on its own connection with fresh option IDs and no outgoing materials', () =>
  renderSwitch('menu', async (mount, requests, store, withdraw) => {
    expect(requests.filter(r => r.op === 'inspectChat')).toMatchObject([{ directory: '/remembered', option: 'b' }]);
    expect(mount.querySelector('select')?.value).toBe('b');
    expect(mount.textContent).toContain('engine.reused');
    expect([...mount.querySelectorAll('input[type=checkbox]:checked')]).toHaveLength(0);
    const confirm = [...mount.querySelectorAll('button')].find(el => el.textContent === 'engine.product.confirm');
    if (!confirm) throw Error('Missing confirm');
    expect(confirm.disabled).toBe(false);
    withdraw();
    await act(async () => { await store.refresh(); });
    expect(confirm.disabled).toBe(true);
    expect(mount.textContent).toContain('acp.error');
    expect(requests.filter(r => r.op === 'inspectChat')).toHaveLength(1);
    expect(requests.some(r => r.op === 'openChat')).toBe(false);
  }, false, 'two'));

it('does not inspect a substitute model after a saved ACP model was removed', () =>
  renderSwitch('menu', async (mount, requests) => {
    expect(requests.every(op => op.op === 'list')).toBe(true);
    expect(mount.textContent).toContain('engine.savedMissing');
    const model = mount.querySelector('select');
    if (!model) throw Error('Missing model menu');
    expect(model.value).toBe('');
    await act(async () => { model.value = 'a'; model.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(requests.filter(r => r.op === 'inspectChat')).toMatchObject([{ option: 'a' }]);
  }, false, 'removed'));
