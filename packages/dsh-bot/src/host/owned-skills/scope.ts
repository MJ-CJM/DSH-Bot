import { rememberAsset } from './privacy.js';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { getBotBinding } from '../data-flow/agent-binding.js';
import { sameBot } from '../../shared/identity.js';
import { assertPath, privateArgv } from './paths.js';
import { vault } from './vault.js';

interface Files {
  resolve(path: string, options?: {cwd?: string}): Promise<unknown>;
  processPath(target: unknown): string;
  lstat(path: string, options?: {cwd?:string}, signal?: AbortSignal): Promise<unknown>;
}
interface Spawner { spawn(spec: { argv: readonly string[]; cwd?: string }): unknown }
interface Runtime {
  get(key: string): unknown;
  provide(key: string, value: unknown): () => void;
}
export function hostIO(root: Context) {
  const parent = root as unknown as Runtime;
  return () => ({
    fs: parent.get('fs') as Files,
    subprocess: parent.get('subprocess') as Spawner,
  });
}
export function privateFiles(fs: Files) {
  return new Proxy(fs, {get(target, key) {
    if (key === 'resolve') return async (path: string, options?: {cwd?: string}) => {
      assertPath(path, options?.cwd);
      const resolved = await target.resolve(path, options);
      assertPath(target.processPath(resolved));
      return resolved;
    };
    if (key === 'lstat') return (path: string, options?: {cwd?: string}, signal?: AbortSignal) => {
      assertPath(path, options?.cwd);
      return target.lstat(path, options, signal);
    };
    const value: unknown = Reflect.get(target,key);
    return typeof value === 'function' ? value.bind(target) : value;
  }});
}
export const name = 'bot-owned-skill-scope';
export const inject = ['dshBots'];
export function apply(ctx: Context, config: {botId: string}) {
  const registry = ctx.dshBots;
  const bot = registry.presetBot(config.botId);
  const owner = { botId: bot.id, botCreatedAt: bot.createdAt };
  const store = vault(registry.config,owner);
  const runtime = ctx as unknown as Runtime;
  const io = registry.skillHostIO();
  if (!io.subprocess || !io.fs) throw new Error('Missing host I/O services for skill isolation');
  const owns = (options: {scope?: Agent}) => {
    const bound = options?.scope && getBotBinding(options.scope);
    return !!bound && sameBot(bound,owner) && !!registry.botSnapshot(bot.id,bot.createdAt);
  };
  const protect = (text: string) => {
    if (!registry.memoryKernel) throw new Error('Private knowledge boundary unavailable');
    rememberAsset(registry.memoryKernel, owner, text);
  };
  const list = async (options: {scope?: Agent}) => {
    if (!owns(options)) return [];
    const items = await store.list();
    for (const item of items) protect(item.description);
    return items;
  };
  const skills = {
    list,
    snapshot: async (options: {scope?: Agent}) => ({skills:await list(options),complete:true}),
    get: async (key: string, options: {scope?: Agent}) => {
      if (!owns(options)) return;
      const skill = await store.get(key);
      if (skill) { protect(skill.content); protect(skill.description); }
      return skill;
    },
  };
  ctx.effect(() => runtime.provide('skills',skills));
  ctx.effect(() => runtime.provide('fs',privateFiles(io.fs)));
  ctx.effect(() => runtime.provide('subprocess',{
    spawn(spec: Parameters<Spawner['spawn']>[0]) {
      if (spec.cwd) assertPath(spec.cwd);
      return io.subprocess.spawn({...spec,argv:privateArgv(spec.argv)});
    },
  }));
}
