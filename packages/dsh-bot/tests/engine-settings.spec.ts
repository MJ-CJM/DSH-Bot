import type { Context } from '@deepseek-ai/cordis';
import { assert, describe, expect, it, vi } from 'vitest';
import { Capabilities } from '../src/host/capabilities/service.js';
import { engineEnvironment, onlyEngineSwitchChanged, saveEngineSwitch } from '../src/host/external-dispatch/settings.js';
import { Config } from '../src/host/registry-config.js';
import type { DshBotRegistry } from '../src/host/registry.js';
import { acpOperation } from '../src/shared/acp.js';

function profile() {
  const entry = { options: { name: 'dsh-botgroup' }, fiber: { uid: 2 } };
  let raw: Record<string, unknown> = { seedExamples: false, externalDispatch: { maxTaskChars: 5067, codexModel: 'fixture' } };
  const loader = { locate: () => 'dsh-bot', resolve: () => entry };
  const services = {
    loader,
    configEditor: {
      entries: () => [entry],
      edit: vi.fn(async (_entry, update) => { raw = update(raw); }),
    },
    pluginPackages: { resolution: { entries: [{ scope: 'installation', name: '@deepseek-ai/dsh-subagent', version: '0.3.0-rc.3' }] } },
    subprocess: {},
  };
  const ctx = { fiber: {}, get: (name: keyof typeof services) => services[name] } as unknown as Context;
  return { ctx, services, entry, get raw() { return raw; } };
}

describe('owner engine switch', () => {
  it('adds only the enabled field and checks live apply', async () => {
    const f = profile();
    const old = structuredClone(f.raw);
    expect(await saveEngineSwitch(f.ctx, false, () => undefined, () => true)).toBeUndefined();
    expect(f.raw).toEqual({ ...old, externalDispatch: { maxTaskChars: 5067, codexModel: 'fixture', enabled: true } });
    expect(await saveEngineSwitch(f.ctx, false, () => undefined, () => true)).toBe('changed');
    expect(await saveEngineSwitch(f.ctx, true, () => undefined, () => false)).toBe('apply');
    expect(f.raw.externalDispatch).toMatchObject({ enabled: false });
  });
  it('guards owner replacement, concurrent work and missing native editors', async () => {
    const f = profile();
    expect(await saveEngineSwitch(f.ctx, false, () => 'busy', () => true)).toBe('busy');
    expect(await saveEngineSwitch(f.ctx, false, () => {
      f.entry.fiber.uid++;
      return undefined;
    }, () => true)).toBe('changed');
    f.entry.options.name = 'unrelated';
    expect(await saveEngineSwitch(f.ctx, false, () => undefined, () => true)).toBe('editor');
    expect(f.raw.externalDispatch).not.toHaveProperty('enabled');
  });
  it('does not accept a program path, model, or truthy string with the switch', () => {
    const input = { op: 'configure', enabled: true, expectedEnabled: false };
    expect(acpOperation.parse(input)).toEqual(input);
    for (const extra of [{ path: '/tmp/binary' }, { model: 'x' }, { enabled: 'true' }, { expectedEnabled: undefined }]) {
      expect(acpOperation.safeParse({ ...input, ...extra }).success).toBe(false);
    }
  });
  it('limits hot apply to an isolated change even on a fresh profile', () => {
    const before = Config({});
    const after = Config({ externalDispatch: { ...before.externalDispatch, enabled: true } });
    expect(onlyEngineSwitchChanged(before, after)).toBe(true);
    expect(onlyEngineSwitchChanged(after, before)).toBe(true);
    expect(onlyEngineSwitchChanged(after, after)).toBe(false);
    expect(onlyEngineSwitchChanged(before, { ...after, dataDir: '/different' })).toBe(false);
    after.externalDispatch.codexModel = 'different';
    expect(onlyEngineSwitchChanged(before, after)).toBe(false);
  });
  it('distinguishes host compatibility from profile state and ignores profile shadow packages', () => {
    const f = profile();
    const [row] = f.services.pluginPackages.resolution.entries;
    assert.isDefined(row);
    for (const version of ['0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0-rc.5']) {
      row.version = version;
      expect(engineEnvironment(f.ctx, false)).toMatchObject({ enabled: false, available: false, host: version, compatible: true });
      expect(engineEnvironment(f.ctx, true).available).toBe(process.platform === 'darwin' && process.arch === 'arm64');
    }
    for (const version of ['0.3.0-rc.1', '0.3.0-rc.6', '0.2.2-rc.5']) {
      row.version = version;
      expect(engineEnvironment(f.ctx, true)).toMatchObject({ compatible: false, available: false });
    }
    row.scope = 'profile';
    row.version = '0.3.0-rc.4';
    expect(engineEnvironment(f.ctx, true).host).toBeUndefined();
  });
  it('serializes duplicate clicks, retires on disable and avoids discovering programs while disabled', async () => {
    const f = profile();
    const config = Config({});
    const kernel = { assertOwnership() {}, assertReadable() {}, listeners: new Set(), domain: { table: () => new Map() } };
    const registry = { config, memoryOutlets: { kernel } } as unknown as DshBotRegistry;
    const service = new Capabilities(f.ctx, registry);
    const write = f.services.configEditor.edit;
    write.mockImplementation(async (_, update) => {
      config.externalDispatch.enabled = update({externalDispatch: { enabled: config.externalDispatch.enabled }}).externalDispatch.enabled;
      service.engineChanged();
    });
    const change = (enabled: boolean) => service.request({ action: 'engines', operation: {op:'configure', enabled, expectedEnabled: !enabled} });
    try {
      f.services.pluginPackages.resolution.entries.length = 0;
      const results = await Promise.all([change(true), change(true)]);
      expect(results[0]).toMatchObject({environment:{enabled:true}});
      expect(results[1]).toMatchObject({problem:'changed'});
      expect(write).toHaveBeenCalledTimes(1);
      expect(await change(false)).toMatchObject({environment:{enabled:false},builtins:[],available:false});
      expect(await service.request({action:'engines',operation:{op:'checkLogin',engine:'codex'}})).toMatchObject({problem:'unsupported'});
    } finally { await service.close(); }
  });
});
