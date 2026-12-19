import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cliProfile } from '../src/host/external-dispatch/acp-profile.js';
import { recoveryHistory } from '../src/host/external-dispatch/acp-recovery.js';
import { acpOperation } from '../src/shared/acp.js';
import type { DispatchRow } from '../src/shared/external-dispatch.js';

describe('text-only CLI approval', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('binds the selected provider, not merely the short model name', () => {
    const parent = resolve('.dsh-dev');
    mkdirSync(parent, { recursive: true });
    const home = realpathSync(mkdtempSync(join(parent, 'qwen-')));
    try {
      vi.stubEnv('QWEN_HOME', home);
      vi.stubEnv('DASHSCOPE_API_KEY', 'temporary-key');
      const entry = {
        id: 'primary',
        envKey: 'DASHSCOPE_API_KEY',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      };
      const settings = (rows: unknown[], baseUrl?: string) =>
        writeFileSync(
          join(home, 'settings.json'),
          JSON.stringify({
            security: { auth: { selectedType: 'openai' } },
            model: { name: 'primary', baseUrl },
            modelProviders: { openai: rows },
          }),
          { mode: 0o600 },
        );
      const other = { ...entry, baseUrl: 'https://api.openai.com/v1', envKey: 'OPENAI_API_KEY' };
      settings([entry, other]);
      expect(() => cliProfile('qwen')).toThrow('ambiguous');
      settings([entry, other, { ...entry, id: 'alternate' }], entry.baseUrl);
      const grant = cliProfile('qwen');
      expect(grant.models).toEqual(['primary', 'alternate']);
      expect(JSON.stringify(grant)).not.toContain('temporary-key');
      expect(grant.valid()).toBe(true);
      vi.stubEnv('DASHSCOPE_API_KEY', 'new-key');
      expect(grant.valid()).toBe(false);
      expect(() => grant.authorize()).toThrow('changed');
      settings([{ ...entry, baseUrl: other.baseUrl }]);
      expect(() => cliProfile('qwen')).toThrow('endpoint');
      settings([{ ...entry, apiKey: 'inline' }]);
      expect(() => cliProfile('qwen')).toThrow('config');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
  it('does not route a Goose OpenAI key to a user-supplied host or a local fixture', () => {
    vi.stubEnv('GOOSE_PROVIDER', 'openai');
    vi.stubEnv('GOOSE_MODEL', 'model-a');
    vi.stubEnv('OPENAI_API_KEY', 'temporary-secret');
    vi.stubEnv('OPENAI_HOST', 'https://api.openai.com');
    const grant = cliProfile('goose');
    expect(grant.models).toEqual(['model-a']);
    vi.stubEnv('OPENAI_HOST', 'https://test.invalid');
    expect(grant.valid()).toBe(false);
    expect(() => cliProfile('goose')).toThrow('endpoint');
    vi.stubEnv('OPENAI_HOST', 'http://127.0.0.1:7777');
    vi.stubEnv('LOCAL_MODEL_API_KEY', undefined);
    expect(() => cliProfile('goose')).toThrow('variable');
  });
  it('rejects credentials, model and endpoint overrides in the owner Remote', () => {
    const op = {
      op: 'connectProfile',
      id: 'acp:' + randomUUID(),
      revision: randomUUID(),
      ticket: randomUUID(),
      consent: true,
    };
    expect(acpOperation.safeParse(op).success).toBe(true);
    for (const change of [
      { consent: false },
      { ticket: 'again' },
      { endpoint: 'fake' },
      { key: 'secret' },
      { model: 'alt' },
    ])
      expect(acpOperation.safeParse({ ...op, ...change }).success).toBe(false);
  });
  it('restores only completed non-memory pairs from this private chat and epoch', () => {
    const row = {
      chatId: 'a',
      memoryEpoch: 4,
      state: 'completed',
      executor: 'acp',
      timelineCommandId: 'cmd',
      userText: 'one',
      output: 'ok',
      createdAt: 1,
    };
    const rows = [
      row,
      { ...row, userText: 'two', createdAt: 2 },
      ...[
        { state: 'stopped' },
        { state: 'failed' },
        { chatId: 'b' },
        { memoryDerived: true },
        { group: {} },
        { memoryEpoch: 3 },
        { executor: 'codex' },
        { timelineCommandId: undefined },
      ].map((o) => ({ ...row, userText: 'hidden', ...o })),
    ] as DispatchRow[];
    expect(recoveryHistory(rows, 'a', 4, 6, 1000).map((r) => r.question)).toEqual(['one', 'two']);
    expect(recoveryHistory(rows, 'a', 4, 1, 1000).map((r) => r.question)).toEqual(['two']);
    expect(recoveryHistory(rows, 'a', 4, 2, 1)).toEqual([]);
  });
});
