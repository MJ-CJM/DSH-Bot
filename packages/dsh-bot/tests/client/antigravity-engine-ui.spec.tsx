// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { EngineManager } from '../../src/client/components/EngineManager.js';
import { MainChatToolbarMenu } from '../../src/client/components/MainChatActions.js';
import type { AcpOperation, EngineDirectory } from '../../src/shared/acp.js';
import type { DispatchOperation, DispatchPage } from '../../src/shared/external-dispatch.js';
import { bot } from './helpers.js';

describe('Antigravity engine UI visibility & honest auth guidance', () => {
  it('shows Antigravity directly in the main chat engine menu alongside Codex, Claude Code, and OpenCode', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const record = bot({ id: 'researcher', name: 'Researcher', defaultCwd: '/project' });
    const page: DispatchPage = {
      kind: 'dispatch',
      enabled: true,
      sessionId: 'main',
      online: true,
      previewChars: 256,
      chatAvailable: true,
      runtimes: [{ engine: 'codex', source: 'local', version: '0.172.0', location: '…/bin/codex' }],
      products: [
        { engine: 'claude-code', status: 'identity', login: 'subscription', version: '2.1.348', project: false, write: false, group: false },
        { engine: 'opencode', status: 'ready', login: 'profile', version: '2.5.1', defaultModel: 'zhipuai/glm-5.4', options: [{ auth: 'cli', model: 'zhipuai/glm-5.4', option: 'oc1', preferred: true }], project: false, write: false, group: true },
        { engine: 'antigravity', status: 'ready', login: 'api', version: '1.6.1', defaultModel: 'gemini-4-neon', options: [
          { auth: 'api', model: 'gemini-4-neon', option: 'agy1', preferred: true },
          { auth: 'api', model: 'gemini-4-neon-high', option: 'agy2', preferred: false },
          { auth: 'api', model: 'gemini-4-carbon', option: 'agy3', preferred: false },
        ], project: false, write: false, group: true },
      ],
      acp: [{ id: 'acp:1886c643-802e-434d-939a-ef5ac14ad1a2', name: 'Goose Local', state: 'ready', option: 'goose' }],
      connections: [{ executor: 'codex', status: 'verified' }],
      rows: [],
    };
    const requests: DispatchOperation[] = [];
    const actions = {
      watch: () => () => {},
      allow: async () => {},
      request: async (_owner: unknown, op: DispatchOperation) => {
        requests.push(op);
        return structuredClone(page);
      },
      engines: async () => ({ kind: 'engines' as const, available: true, builtins: [], connections: [] }),
    };
    const mount = document.body.appendChild(document.createElement('div'));
    const root = createRoot(mount);
    try {
      await act(async () => {
        root.render(
          <MainChatToolbarMenu
            bot={record}
            sessionId="main"
            actions={actions}
            page={page}
            t={(key) => String(key)}
          />,
        );
      });
      const trigger = mount.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
      expect(trigger).not.toBeNull();
      await act(async () => { trigger?.click(); });
      const text = document.body.textContent ?? '';
      expect(text).toContain('DSH');
      expect(text).toContain('Codex');
      expect(text).toContain('Claude Code');
      expect(text).toContain('OpenCode');
      expect(text).toContain('Antigravity');
      expect(text).toContain('Goose Local');
      const entry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent === 'Antigravity');
      expect(entry).toBeDefined();
      await act(async () => { entry?.click(); });
      const detect = [...document.querySelectorAll('button')].find(el => el.textContent === 'engine.antigravityDetect');
      expect(detect).toBeDefined();
      const sources = [...document.querySelectorAll('select option')].filter(el => el.textContent?.endsWith('API_KEY'));
      expect(sources.map(el => el.textContent)).toEqual(['GEMINI_API_KEY', 'DSH_BOT_ANTIGRAVITY_API_KEY']);
      expect(sources.map(el => el.hasAttribute('disabled'))).toEqual([true, false]);
      expect(document.body.textContent).toContain('engine.antigravityKeys');
      expect(document.body.textContent).toContain('engine.antigravityPinned');
      expect(document.body.textContent).not.toContain('engine.product.pinned');
      const picker = (id: string) => document.querySelector<HTMLSelectElement>('option[value="' + id + '"]')?.closest('select');
      const levels = picker('agy2');
      expect(levels).not.toBe(picker('agy3'));
      expect(levels?.textContent).toContain('groups.reasoningDefault');
      expect(levels?.textContent).toContain('high');
      const choose = async (id: string) => {
        const select = picker(id);
        if (!select) throw Error('missing option ' + id);
        await act(async () => { select.value = id; select.dispatchEvent(new Event('change', { bubbles: true })); });
      };
      await choose('agy2');
      expect(picker('agy3')?.value).toBe('agy1');
      expect(levels?.value).toBe('agy2');
      await choose('agy3');
      expect(picker('agy2')).toBeUndefined();
      const probes = () => requests.filter(op => op.op === 'refreshConnections');
      expect(probes()).toHaveLength(0);
      await act(async () => { detect?.click(); });
      expect(probes()).toMatchObject([{ probe: 'antigravity', target: 'engine' }]);
    } finally {
      await act(async () => root.unmount());
      mount.remove();
      vi.unstubAllGlobals();
    }
  });

  it('explains local sign-in and optional API keys but keeps the picker blocked until ACP returns models', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const ops: AcpOperation[] = [];
    const onUse = vi.fn();
    const directory: EngineDirectory = {
      kind: 'engines',
      available: true,
      environment: {
        enabled: true,
        editable: true,
        platform: 'darwin',
        arch: 'arm64',
        versions: { codex: ['0.172.0'], claude: ['2.1.348'], opencode: ['2.5.1'], antigravity: ['1.6.0'] },
        host: '0.3.0-rc.4',
        supported: true,
        compatible: true,
        subprocess: true,
      },
      builtins: [
        { engine: 'codex', status: 'missing', users: [] },
        { engine: 'antigravity', status: 'identity', login: 'signedIn', version: '1.6.0', users: [] },
      ],
      connections: [],
    };
    const mount = document.body.appendChild(document.createElement('div'));
    const root = createRoot(mount);
    try {
      await act(async () => {
        root.render(
          <EngineManager
            request={async (op) => {
              ops.push(op);
              return directory;
            }}
            picker={{ bot: 'Researcher', current: 'dsh', disabled: false, onUse }}
            initial="antigravity"
            t={(key) => String(key)}
          />,
        );
      });
      expect(mount.textContent).toContain('Antigravity');
      expect(mount.textContent).toContain('1.6.0');
      expect(mount.textContent).toContain('engine.login.signedIn');
      expect(mount.textContent).toContain('engine.product.antigravityHelp');
      expect(mount.textContent).toContain('engine.product.api');
      expect(mount.textContent).toContain('GEMINI_API_KEY');
      expect(mount.textContent).toContain('DSH_BOT_ANTIGRAVITY_API_KEY');
      expect(mount.textContent).not.toContain('engines.guide');
      // Login alone is not an ACP model binding.
      expect([...mount.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'acp.recheck')).toBe(false);
      const checkBtn = [...mount.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'engine.antigravityDetect');
      expect(checkBtn).toBeDefined();
      await act(async () => { checkBtn?.click(); });
      expect(ops).toContainEqual({ op: 'checkLogin', engine: 'antigravity' });
      expect(onUse).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      mount.remove();
      vi.unstubAllGlobals();
    }
  });
});
