import { describe, expect, it } from 'vitest';
import type { MemoryKernel } from '../lib/host/memory/op-log.js';
import type { MemoryVersion } from '../lib/shared/memory-v2.js';
import { assertSafe, guardExport, privateRead, rememberAsset } from '../lib/host/owned-skills/privacy.js';
import { assertPath } from '../lib/host/owned-skills/paths.js';

const owner = { botId: 'ui', botCreatedAt: 42 };
const peer = { botId: 'leader', botCreatedAt: 7 };
const later = { ...owner, botCreatedAt: 43 };
const secret = 'private_ref_7239514a851aca3276';
const content = 'Only for the local procedure.\nInternal reference ' + secret + '.';
const createKernel = () => ({} as MemoryKernel);
describe('private knowledge in member sessions', () => {
  it('requires a live private version, the exact generation and its sole reader', () => {
    const v = { scope: 'private', ownerBotKey: owner, status: 'active',
      labels: {readers: [owner], restrictions: []} } as unknown as MemoryVersion;
    expect(privateRead(v, owner)).toBe(true);
    for (const other of [peer, later]) expect(privateRead(v, other)).toBe(false);
    for (const change of [{scope:'shared'}, {status:'expired'}, {status:'forgotten'},
      {labels:{readers:'shared'}}, {labels:{readers:[owner,peer]}}, {labels:{readers:[owner],restrictions:['pending-cleanup']}}]) {
      expect(privateRead({...v,...change} as MemoryVersion,owner)).toBe(false);
    }
  });
  it('allows ordinary reporting but rejects verbatim excerpts, identifiers, Unicode spacing and split blocks', () => {
    const kernel = createKernel();
    rememberAsset(kernel, owner, content);
    expect(() => assertSafe(kernel, owner, 'UI check passed.')).not.toThrow();
    for (const text of [content, 'check '+secret, secret.toUpperCase(), secret.split('').join('\u200b '),
      JSON.stringify({blocks:[{text:secret.slice(0,12)},{text:secret.slice(12)}]})]) {
      expect(() => assertSafe(kernel, owner, text)).toThrow('Private Bot knowledge');
    }
  });
  it('keeps independent scopes and allows a self-target without granting Leader special access', () => {
    const kernel = createKernel();
    rememberAsset(kernel, owner, content);
    expect(() => assertSafe(createKernel(),owner,secret)).not.toThrow();
    expect(() => assertSafe(kernel,later,secret)).not.toThrow();
    expect(() => guardExport(kernel,owner,{kind:'bot',bot:owner},secret)).not.toThrow();
    for (const bot of [later,peer]) expect(() => guardExport(kernel,owner,{kind:'bot',bot},secret)).toThrow();
    expect(() => guardExport(kernel,owner,{kind:'shared'},secret)).toThrow();
    expect(() => guardExport(kernel,owner,{kind:'external',destination:'fixture'},secret)).toThrow();
    expect(() => guardExport(kernel,owner,{kind:'group',groupId:'test',groupCreatedAt:8,members:[owner,peer]},secret)).toThrow();
  });
  it('protects the private store from ordinary file tools', () => {
    for (const path of ['.dsh/storages/dsh_bot_memory', 'dsh_bot_memory/payloads', 'memory-owner/owner.json'])
      expect(() => assertPath(path)).toThrow('Private skill boundary');
  });
});
