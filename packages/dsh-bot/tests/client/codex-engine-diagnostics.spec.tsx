// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { EngineDialog } from '../../src/client/components/MainChatEngine.js';
import { MainChatState, useMainChatState } from '../../src/client/main-chat-state.js';
import type { DispatchOperation, DispatchPage } from '../../src/shared/external-dispatch.js';
import { bot } from './helpers.js';

async function renderDialog(
  initial: Partial<DispatchPage>,
  onRefresh: (op: DispatchOperation, current: DispatchPage) => DispatchPage,
  run: (mount: HTMLElement, calls: DispatchOperation[], store: MainChatState, closed: () => boolean) => Promise<void>,
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let page: DispatchPage = {
    kind: 'dispatch',
    enabled: true,
    sessionId: 'main',
    online: true,
    previewChars: 256,
    chatAvailable: false,
    runtimes: [],
    connections: [{ executor: 'codex', status: 'absent' }],
    rows: [],
    ...initial,
  };
  const calls: DispatchOperation[] = [];
  const actions = {
    watch: () => () => {},
    allow: async () => {},
    request: async (_owner: { botId: string; botCreatedAt: number }, op: DispatchOperation) => {
      calls.push(op);
      if (op.op === 'refreshConnections' || op.op === 'inspectChat' || op.op === 'openChat') page = onRefresh(op, page);
      return structuredClone(page);
    },
  };
  const record = bot({ id: 'codex-bot', name: 'Codex Bot', defaultCwd: '/project' });
  const store = new MainChatState(actions, { botId: record.id, botCreatedAt: record.createdAt }, 'main');
  const onClose = vi.fn();
  function Harness() {
    const state = useMainChatState(store);
    return state.page ? (
      <EngineDialog
        bot={record}
        sessionId="main"
        actions={actions}
        store={store}
        page={state.page}
        failed={state.failed}
        onClose={onClose}
        t={(key) => String(key)}
      />
    ) : null;
  }
  const mount = document.body.appendChild(document.createElement('div'));
  const root = createRoot(mount);
  try {
    await act(async () => { root.render(<Harness />); });
    await run(mount, calls, store, () => onClose.mock.calls.length > 0);
  } finally {
    await act(async () => root.unmount());
    mount.remove();
    vi.unstubAllGlobals();
  }
}

function findButton(mount: HTMLElement, label: string) {
  const buttons = [...mount.querySelectorAll('button')].filter(el => el.textContent?.trim() === label);
  return buttons;
}

describe('MainChatEngine Codex diagnostics', () => {
  it.each(['success', 'conflict'] as const)('waits for the switch result before reporting a changed binding (%s)', async outcome => {
    await renderDialog(
      { chatAvailable: true, runtimes: [{ source: 'local', version: '0.172.0', location: '…/bin/codex' }],
        products: [{ engine: 'antigravity', status: 'missing', project: false, write: false, group: false }] },
      (op, page) => {
        if (op.op === 'inspectChat') return { ...page, inspection: {
          account: 'client', model: 'test', directory: op.directory, sources: [], inspectionId: 'verified',
        } };
        if (op.op === 'openChat') return { ...page, preference: {
          id: 'new-chat', directory: op.directory, bot: { botId: 'codex-bot', botCreatedAt: 1 },
        } };
        return page;
      },
      async (mount, calls, store, closed) => {
        await act(async () => { findButton(mount, 'Codex')[0]?.click(); });
        await act(async () => { findButton(mount, 'engine.verify')[0]?.click(); });
        // The store publishes the new preference before the dialog receives its acknowledgement.
        const request = store.request;
        let finish!: () => void;
        const pending = new Promise<void>(resolve => { finish = resolve; });
        vi.spyOn(store, 'request').mockImplementation(async (op, background) => {
          const result = await request(op, background);
          if (op.op === 'openChat') {
            await pending;
            if (outcome === 'conflict') throw new Error('Binding changed');
          }
          return result;
        });
        await act(async () => { findButton(mount, 'engine.useCodex')[0]?.click(); });
        expect(calls.filter(op => op.op === 'openChat')).toHaveLength(1);
        expect(store.get().page?.preference?.id).toBe('new-chat');
        expect(findButton(mount, 'engine.useCodex')[0]?.disabled).toBe(true);
        expect(closed()).toBe(false);
        expect(mount.textContent).not.toContain('engine.bindError');
        await act(async () => { finish(); });
        expect(closed()).toBe(outcome === 'success');
        if (outcome === 'conflict') {
          expect(mount.textContent).toContain('engine.bindError');
          expect(findButton(mount, 'engine.verify')[0]?.disabled).toBe(true);
        }
      },
    );
  });

  it('surfaces runtime codexDiagnostic even when runtimes is an empty array', async () => {
    const diagnostic = { host: '0.3.0-rc.5', reason: 'unreviewed' as const };
    await renderDialog(
      {
        runtimes: [],
        engineIssue: 'unsupported',
        codexDiagnostic: diagnostic,
        connections: [{ executor: 'codex', status: 'absent' }],
      },
      (_op, current) => current,
      async (mount, calls) => {
        expect(mount.textContent).toContain('engine.versions');
        expect(mount.textContent).toContain('engine.issue.unreviewed');
        expect(mount.textContent).not.toContain('engine.codexUnsupported');
        const [probe] = findButton(mount, 'engine.probe');
        expect(probe).toBeDefined();
        await act(async () => { probe?.click(); });
        expect(calls.filter(c => c.op === 'refreshConnections')).toHaveLength(1);
        expect(mount.textContent).toContain('engine.issue.unreviewed');
        expect(mount.textContent).not.toContain('engine.codexUnsupported');
      },
    );
  });

  it('does not let stale official extension diagnostics in connections[] mask local failure, ambiguity, or change', async () => {
    const staleOfficial = { host: '0.3.0-rc.4', extension: '0.3.0-rc.4', reason: 'unreviewed' as const };
    for (const [engineIssue, expectedText] of [
      ['unsupported', 'engine.codexUnsupported'],
      ['ambiguous', 'engine.codexAmbiguous'],
      ['changed', 'engine.changed'],
    ] as const) {
      await renderDialog(
        {
          runtimes: [],
          engineIssue,
          connections: [{ executor: 'codex', status: 'unverified', diagnostic: staleOfficial }],
        },
        (_op, current) => current,
        async (mount) => {
          expect(mount.textContent).toContain(expectedText);
          expect(mount.textContent).not.toContain('engine.issue.unreviewed');
        },
      );
    }
  });

  it('shows Codex diagnostics inside the Codex tab when product tabs are present and uses fresh probe results', async () => {
    await renderDialog(
      {
        runtimes: [],
        engineIssue: 'missing',
        products: [{ engine: 'claude-code', status: 'missing', project: false, write: false, group: false }],
        connections: [{ executor: 'codex', status: 'absent' }],
      },
      (_op, current) => ({ ...current, engineIssue: 'unsupported' }),
      async (mount) => {
        const [codexTab] = findButton(mount, 'Codex');
        expect(codexTab).toBeDefined();
        await act(async () => { codexTab?.click(); });

        // Diagnostic & probe button live in the visible Codex tab without duplicate buttons or unusable project form.
        expect(mount.textContent).toContain('engine.codexMissing');
        expect(mount.textContent).not.toContain('engine.projectSection');
        const probes = findButton(mount, 'engine.probe');
        expect(probes).toHaveLength(1);

        // Fresh result switches from missing -> unsupported without sticking to stale closure state.
        await act(async () => { probes[0]?.click(); });
        expect(mount.textContent).toContain('engine.codexUnsupported');
      },
    );
  });

  it.each([
    ['inspectChat', 'codex-start-timeout', 'engine.codexStartTimeout'],
    ['openChat', 'codex-start-timeout', 'engine.codexStartTimeout'],
    ['inspectChat', 'main-not-attached', 'engine.mainNotAttached'],
    ['openChat', 'main-not-attached', 'engine.mainNotAttached'],
  ] as const)('offers a fresh check after %s fails with %s without reusing consent or submitting', async (stage, code, message) => {
    await renderDialog(
      { chatAvailable: true, runtimes: [{ source: 'local', version: '0.172.0', location: '…/bin/codex' }],
        products: [{ engine: 'claude-code', status: 'missing', project: false, write: false, group: false }] },
      (op, current) => {
        if (op.op === stage) throw Object.assign(new Error('Private detail'), { code: `dsh-bot/${code}` });
        if (op.op === 'inspectChat') return { ...current, inspection: {
          account: 'demo', model: 'test', directory: op.directory, sources: [], inspectionId: 'checked',
        } };
        return current;
      },
      async (mount, calls, store, closed) => {
        await act(async () => { findButton(mount, 'Codex')[0]?.click(); });
        await act(async () => { findButton(mount, 'engine.verify')[0]?.click(); });
        if (stage === 'openChat') await act(async () => { findButton(mount, 'engine.useCodex')[0]?.click(); });
        expect(mount.textContent).toContain(message);
        expect(mount.textContent).not.toContain('Private detail');
        expect(mount.textContent).not.toContain('engine.bindError');
        expect(findButton(mount, 'engine.verify')[0]?.disabled).toBe(false);
        expect(findButton(mount, 'engine.useCodex')).toHaveLength(0);
        expect(calls.filter(op => op.op === stage)).toHaveLength(1);
        expect(calls.some(op => op.op === 'sendChat')).toBe(false);
        expect(store.get().page?.preference).toBeUndefined();
        expect(closed()).toBe(false);
      },
    );
  });

  it.each([
    [false, undefined, 'engine.mainNotAttached'],
    [false, 'dsh-bot/codex-sign-in-required', 'engine.codexSignInRequired'],
    [true, undefined, 'engine.bindError'],
  ] as const)('uses the main connection status for a failed inspection with online=%s code=%s', async (online, code, label) => {
    await renderDialog(
      { online, chatAvailable: true, runtimes: [{ source: 'local', version: '0.172.0', location: '…/bin/codex' }] },
      (op, current) => {
        if (op.op === 'inspectChat') throw Object.assign(new Error('Private detail'), { code });
        return current;
      },
      async (mount, calls, store, closed) => {
        await act(async () => { findButton(mount, 'Codex')[0]?.click(); });
        await act(async () => { findButton(mount, 'engine.verify')[0]?.click(); });
        expect(mount.textContent).toContain(label);
        expect(mount.textContent).not.toContain('Private detail');
        expect(calls.filter(op => op.op === 'inspectChat')).toHaveLength(1);
        expect(calls.some(op => op.op === 'sendChat' || op.op === 'openChat')).toBe(false);
        expect(store.get().page?.preference).toBeUndefined();
        expect(closed()).toBe(false);
      },
    );
  });

  it('keeps the login error visible when the CLI itself is available', async () => {
    await renderDialog(
      { chatAvailable: true, runtimes: [{ source: 'local', version: '0.172.0', location: '…/bin/codex' }],
        products: [{ engine: 'claude-code', status: 'missing', project: false, write: false, group: false }] },
      (op, current) => {
        if (op.op === 'inspectChat') throw Object.assign(new Error('Login required'), { code: 'dsh-bot/codex-sign-in-required' });
        return current;
      },
      async (mount, calls) => {
        await act(async () => { findButton(mount, 'Codex')[0]?.click(); });
        await act(async () => { findButton(mount, 'engine.verify')[0]?.click(); });
        expect(calls.some(op => op.op === 'inspectChat')).toBe(true);
        expect(mount.textContent).toContain('engine.codexSignInRequired');
      },
    );
  });

  it('distinguishes ambiguous multiple Codex installations from missing or unsupported programs and clears error once available', async () => {
    let available = false;
    await renderDialog(
      {
        runtimes: [],
        engineIssue: 'ambiguous',
        connections: [{ executor: 'codex', status: 'absent' }],
      },
      (_op, current) => {
        if (!available) return current;
        return {
          ...current,
          chatAvailable: true,
          engineIssue: undefined,
          runtimes: [{ source: 'local', version: '0.172.0', location: '…/bin/codex' }],
        };
      },
      async (mount) => {
        expect(mount.textContent).toContain('engine.codexAmbiguous');
        expect(mount.textContent).not.toContain('engine.codexMissing');
        expect(mount.textContent).not.toContain('engine.codexUnsupported');
        const [probe] = findButton(mount, 'engine.probe');
        await act(async () => { probe?.click(); });
        expect(mount.textContent).toContain('engine.codexAmbiguous');
        available = true;
        await act(async () => { probe?.click(); });
        expect(mount.textContent).not.toContain('engine.codexAmbiguous');
        expect(mount.textContent).toContain('engine.verify');
      },
    );
  });
});
