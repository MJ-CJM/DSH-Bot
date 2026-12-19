import { lstatSync, realpathSync } from 'node:fs';
import { dirname, resolve, basename } from 'node:path';
import { vaultName } from './vault.js';

const segments = ['skills', 'skill.md', vaultName, '.dsh-backups', 'skill-orch', 'memory-owner', 'dsh_bot_memory'];
const dirs = ['profiles','storages','sessions'];
const allowed = (p: string) => {
  const parts = p.normalize('NFKC').toLowerCase().split('/');
  return !parts.some((s, i) => segments.includes(s) || (parts[i - 1] === '.dsh' && dirs.includes(s)));
};
export function assertPath(input: string, cwd = process.cwd()) {
  if (!input || input.includes('\0')) throw new Error('Invalid file path');
  const p = resolve(cwd, input);
  if (!allowed(input) || !allowed(p)) throw new Error('Private skill boundary');
  let current = p;
  for (;;) {
    try {
      const st = lstatSync(current);
      if (st.isFile() && st.nlink !== 1) throw new Error('Ambiguous file owner');
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(current) === current) throw e;
      current = dirname(current);
    }
  }
  if (!allowed(realpathSync(current))) throw new Error('Private skill boundary');
}

const pattern = (name: string) => name.replace(/[a-z]/g,c => '[' + c + c.toUpperCase() + ']').replaceAll('.', '[.]');
const deny = [...segments.map(s=>'/'+pattern(s)),...dirs.map(s=>'/'+pattern('.dsh')+'/'+pattern(s))]
  .map(s => '(regex #"' + s + '(/|$)")').join(' ');
export const seatbelt = '(deny file-read* file-write* ' + deny + ')';
/** Preserve native policy. macOS forbids nested sandbox_init, so extend the existing
 * runner's profile when present. Full-access and search processes get a new profile. */
export function privateArgv(argv: readonly string[], platform = process.platform): string[] {
  if (!argv[0] || platform !== 'darwin') throw new Error('Private skill sandbox unavailable');
  if (basename(argv[0]) === 'sandbox-exec') {
    if (argv[1] !== '-p' || !argv[2]?.startsWith('(version 1)')) throw new Error('Unrecognized native sandbox');
    return ['/usr/bin/sandbox-exec','-p',argv[2]+' '+seatbelt,...argv.slice(3)];
  }
  return ['/usr/bin/sandbox-exec','-p','(version 1)(allow default) '+seatbelt,...argv];
}

/** Some file tool implementations resolve against the executing Agent context
 * rather than the preset. Check dispatch independently of the provider scope. */
export async function checkFileCall(exec: import('@deepseek-ai/dsh-tools').ToolExecution) {
  if (!exec.agent) throw new Error('Missing private skill tool identity');
  if (!['read','read_image','edit','write','apply_patch','present','grep','glob','bash','pwsh'].includes(exec.name)) return;
  const wd = exec.agent.ctx.get('workingDirectory');
  const cwd = wd && await wd.ensure(exec.agent,exec.signal);
  if (!cwd) throw new Error('Missing workspace directory');
  return checkPaths(exec,cwd);
}
export function checkPaths(exec: import('@deepseek-ai/dsh-tools').ToolExecution, cwd?:string) {
  if (!['read','read_image','edit','write','apply_patch','present','grep','glob','bash','pwsh'].includes(exec.name)) return;
  const args = exec.arguments as Record<string,unknown>;
  if (!args || !exec.agent) throw new Error('Missing private skill tool identity');
  if (exec.name === 'pwsh') throw new Error('No protected PowerShell runner');
  const validate = (input: unknown) => {
    if (typeof input !== 'string') throw new Error('Missing file path');
    assertPath(input,cwd);
  };
  if (exec.name === 'bash') {
    if (args.workdir !== undefined) validate(args.workdir);
  } else if (exec.name === 'glob' || exec.name === 'grep') {
    if (args.path !== undefined) validate(args.path);
  } else if (exec.name === 'apply_patch') {
    const text = args.input ?? args.patch;
    if (typeof text !== 'string') throw new Error('Missing patch');
    const matches = [...text.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gmu)];
    if (!matches.length) throw new Error('No patch paths');
    for (const m of matches) validate(m[1]?.trim());
  } else if (exec.name === 'present') {
    if (!Array.isArray(args.files)) throw new Error('Missing files');
    for (const f of args.files) validate(f.path);
  } else validate(args.file_path);
}
