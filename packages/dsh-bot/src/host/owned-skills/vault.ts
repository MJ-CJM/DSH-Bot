import { createHash, createHmac, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { getBotBinding } from '../data-flow/agent-binding.js';
import { type BotKey, botKeySchema, sameBot } from '../../shared/identity.js';

export interface OwnerConfig {
  dataDir: string;
  selfSkillBotIds?: readonly string[];
}
export const isolated = (config: OwnerConfig, id: string) => config.selfSkillBotIds?.includes(id) === true;
const skillName = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80);
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const source = z.strictObject({
  owner: botKeySchema, session: z.string().min(1), call: z.string().min(1),
  name: skillName, description: z.string().trim().min(1).max(400), content: z.string().trim().min(1).max(30000),
});
const approval = z.strictObject({
  owner: botKeySchema, name: skillName, version: z.string().regex(/^[0-9a-f]{64}$/), receipt: z.string().trim().min(1),
});
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';
export const vaultName = 'a2h-skill-vault-v1';

/** Host-only object store. Neither the directory nor a SKILL.md is a credential.
 * No scan/import path. Names, creator generation and immutable content are verified on every get. */
export function vault(config: OwnerConfig, key: BotKey) {
  const owner = botKeySchema.parse(key);
  if (!isolated(config, owner.botId)) throw new Error('Bot outside private skill scope');
  const paths = [vaultName, owner.botId, String(owner.botCreatedAt)];
  async function directory(write = false) {
    let p = await realpath(resolve(config.dataDir));
    for (const segment of paths) {
      p = join(p, segment);
      if (write) {
        try { await mkdir(p, { mode: 0o700 }); }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
      }
      const stat = await lstat(p);
      if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(p) !== p) throw new Error('Unsafe private skill root');
    }
    return p;
  }
  async function read(name: string) {
    const file = await open(join(await directory(), name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = await file.stat();
      if (!st.isFile() || st.nlink !== 1 || st.size > 200000) throw new Error('Invalid skill record');
      return await file.readFile('utf8');
    } finally { await file.close(); }
  }
  async function put(name: string, value: string) {
    const file = await open(join(await directory(true), name), 'wx', 0o600);
    try { await file.writeFile(value); await file.sync(); } finally { await file.close(); }
  }
  async function seal(text: string, create = false) {
    if (create) {
      try { await put('.key',randomBytes(32).toString('hex')); }
      catch (e) { if (!((e as NodeJS.ErrnoException).code === 'EEXIST')) throw e; }
    }
    const key = await read('.key');
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Bad skill key');
    return createHmac('sha256',key).update(text).digest('hex');
  }
  async function version(id: string, name: string) {
    if (!/^[0-9a-f]{64}$/.test(id)) return;
    const raw = await read(`${id}.draft`);
    if (hash(raw) !== id) return;
    const value = source.parse(JSON.parse(raw));
    return sameBot(value.owner, owner) && value.name === name ? value : undefined;
  }
  async function get(name: string, strict = false) {
    if (!skillName.safeParse(name).success) {
      if (strict) throw new Error('Invalid active Skill name');
      return;
    }
    try {
      const signed = z.strictObject({entry:approval,mac:z.string()}).parse(JSON.parse(await read(`${name}.active`)));
      const entry = signed.entry;
      if (await seal(JSON.stringify(entry)) !== signed.mac) throw new Error('Invalid Skill signature');
      if (entry.name !== name || !sameBot(entry.owner, owner)) throw new Error('Invalid Skill owner');
      const skill = await version(entry.version, name);
      if (!skill) throw new Error('Invalid Skill version');
      return { name, description: skill.description, provider: 'bot-owned', source: 'private',
        invocation: { userInvocable: true, modelInvocable: true }, content: skill.content };
    } catch (error) { if (strict) throw error; return; } // Never fall through to an inherited provider.
  }
  async function list(onRead?: (skill: {name: string; content: string; description: string}) => void, strict = false) {
    let names: string[];
    try { names = await readdir(await directory()); }
    catch (e) { if (missing(e)) return []; throw e; }
    const result = [];
    for (const file of names.sort()) {
      if (!file.endsWith('.active')) continue;
      const skill = await get(file.slice(0, -7),strict);
      if (skill) { onRead?.(skill); const { content: _, ...summary } = skill; result.push(summary); }
    }
    return result;
  }
  return {
    get, list,
    async draft(agent: Agent, fields: {name: string; description: string; content: string}, call: string) {
      const binding = getBotBinding(agent);
      if (!binding || !sameBot(binding,owner)) throw new Error('Wrong skill creator');
      const session = agent.session.id;
      const raw = JSON.stringify(source.parse({ ...fields, session, call, owner }));
      const id = hash(raw);
      await put(`${id}.draft`, raw);
      return id;
    },
    /** Not exposed as an Agent tool. The verification workflow must supply an independent receipt. */
    async activate(name: string, id: string, receipt: string) {
      const entry = approval.parse({ owner, name, version: id, receipt });
      if (!await version(id, name)) throw new Error('Skill creator or revision mismatch');
      await put(`${name}.active`, JSON.stringify({entry,mac:await seal(JSON.stringify(entry),true)}));
    },
  };
}
