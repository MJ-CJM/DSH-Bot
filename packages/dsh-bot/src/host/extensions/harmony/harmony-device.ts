import { randomUUID } from 'node:crypto';
import { lstat, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { HarmonyConfig, HarmonySelector } from './harmony-config.js';
import type { HarmonyCommandResult } from './harmony-process.js';

export interface HarmonyPage { name: string; passed: boolean; tree?: string; screenshot?: string; error?: string }
export interface HarmonyDeviceReceipt { target: string; installed: boolean; launched: boolean; pages: HarmonyPage[]; error?: string }
type DeviceCommand = (args: string[]) => Promise<HarmonyCommandResult>;
type Attributes = Record<string, unknown>;
type Layout = { attributes?: Attributes; children?: Layout[] };

const matches = (item: Attributes, selector: HarmonySelector) => 'key' in selector
  ? item.key === selector.key || item.id === selector.key : item.text === selector.text;

export function appLayout(document: unknown, bundle: string) {
  const nodes: Attributes[] = [];
  const stack = (Array.isArray(document) ? document : [document]).map(node => ({ node: node as Layout, owner: '' }));
  for (let visited = 0; stack.length && visited < 30000; visited++) {
    const item = stack.pop();
    if (!item) break;
    const { node, owner } = item;
    if (!node || typeof node !== 'object') continue;
    const attributes = node.attributes ?? {};
    const current = typeof attributes.bundleName === 'string' && attributes.bundleName ? attributes.bundleName : owner;
    if (current === bundle) nodes.push({ key: attributes.key, id: attributes.id, text: attributes.text, bounds: attributes.bounds,
      visible: attributes.visible, type: attributes.type });
    if (Array.isArray(node.children)) for (const child of node.children) stack.push({ node: child, owner: current });
  }
  return nodes;
}

export function tapPoint(nodes: Attributes[], selector: HarmonySelector) {
  const points = nodes.flatMap(node => {
    if (!matches(node, selector) || node.visible === 'false' || typeof node.bounds !== 'string') return [];
    const match = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/u.exec(node.bounds);
    if (!match) return [];
    const left = Number(match[1]), top = Number(match[2]), right = Number(match[3]), bottom = Number(match[4]);
    if (right <= left || bottom <= top || right > 16000 || bottom > 16000) return [];
    return [[String(Math.floor((left + right) / 2)), String(Math.floor((top + bottom) / 2))]];
  });
  const [point] = points;
  if (points.length !== 1 || !point) throw new Error('The approved tap target is missing or ambiguous');
  return point;
}

function foregroundPid(windows: string) {
  const focus = windows.match(/^Focus window:\s*(\d+)\s*$/mu)?.[1];
  return focus && windows.split('\n').map(row => row.trim().split(/\s+/u)).find(row =>
    row.length > 8 && /^\d+$/u.test(row[2] ?? '') && row[3] === focus)?.[2];
}

export async function smokeHarmony(config: HarmonyConfig, hap: string, root: string, command: DeviceCommand,
  capture: (name: string, origin: string | Buffer) => Promise<string>, signal: AbortSignal): Promise<HarmonyDeviceReceipt> {
  const device = config.device;
  if (!device) throw new Error('No approved emulator and page checks');
  const target = `127.0.0.1:${device.port}`, pages: HarmonyPage[] = [];
  const report = { target, installed: false, launched: false, pages };
  const run = async (args: string[], expected?: RegExp) => {
    const result = await command(args);
    if (result.exitCode !== 0 || !result.complete || (expected && !expected.test(result.output)))
      throw new Error(`Device action failed: ${args.slice(0, 3).join(' ')}`);
    return result.output;
  };
  const shell = (args: string[], expected?: RegExp) => run(['shell', ...args], expected);
  let appPid = '';
  const assertForeground = async (cleanup?: string) => {
    // Both interpolated values originate from the validated owner config or our UUID.
    const output = await shell([`pidof ${config.bundle}; hidumper -s WindowManagerService -a "-a"` +
      (cleanup ? `; rm -f ${cleanup}` : '')]);
    const pids = output.split('\n', 1)[0]?.trim().split(/\s+/u);
    if (!appPid || !pids?.includes(appPid) || foregroundPid(output) !== appPid)
      throw new Error('Approved application is not the foreground window');
  };
  const pull = async (kind: 'json' | 'png') => {
    const token = randomUUID();
    const remote = `/data/local/tmp/dsh-a2h-${token}.${kind}`, local = join(root, 'tmp', `${token}.${kind}`);
    let cleaned = false;
    try {
      await assertForeground();
      await shell(['uitest', kind === 'json' ? 'dumpLayout' : 'screenCap', '-p', remote],
        kind === 'json' ? /DumpLayout saved to:/u : /(?:success|saved)/iu);
      await run(['file', 'recv', remote, local], /FileTransfer finish/u);
      await assertForeground(remote);
      cleaned = true;
      const data = await lstat(local);
      if (!data.isFile() || data.nlink !== 1 || data.size > (kind === 'png' ? 32 : 6) * 1024 * 1024)
        throw new Error('Device evidence is unavailable or exceeds the artifact limit');
      return await readFile(local);
    } finally {
      await rm(local, { force: true });
      if (!cleaned && !signal.aborted) await shell(['rm', '-f', remote]).catch(() => {});
    }
  };
  const layout = async () => appLayout(JSON.parse((await pull('json')).toString('utf8')), config.bundle);
  try {
    // hdc may report failures with exit 0, so require its positive operation receipts.
    const connected = await run(['list', 'targets', '-v']);
    if (!connected.split('\n').some(line => {
      const columns = line.trim().split(/\s+/u);
      return columns[0] === target && columns[1] === 'TCP' && columns[2] === 'Connected';
    })) throw new Error('The approved local emulator is disconnected');
    await run(['install', hap], /install bundle successfully/iu);
    report.installed = true;
    await shell(['aa', 'force-stop', config.bundle]);
    await shell(['aa', 'start', '-b', config.bundle, '-a', config.ability, '-m', config.module], /start ability successfully/iu);
    for (let attempt = 0; attempt < 15; attempt++) {
      await delay(350, undefined, { signal });
      const candidate = (await shell(['pidof', config.bundle])).trim();
      if (!/^\d+$/u.test(candidate)) continue;
      appPid = candidate;
      try { await assertForeground(); report.launched = true; break; } catch { signal.throwIfAborted(); }
    }
    if (!report.launched) throw new Error('Approved application never reached the foreground');
    for (const [index, step] of device.scenarios.entries()) {
      const page: HarmonyPage = { name: step.name, passed: false };
      pages.push(page);
      try {
        if (step.tap) {
          const point = tapPoint(await layout(), step.tap);
          await assertForeground();
          await shell(['uitest', 'uiInput', 'click', ...point], /No Error/iu);
        } else if (step.back) {
          await assertForeground();
          await shell(['uitest', 'uiInput', 'keyEvent', 'Back'], /No Error/iu);
        }
        let nodes: Attributes[] = [];
        for (let attempt = 0; attempt < 6; attempt++) {
          await delay(350, undefined, { signal });
          nodes = await layout();
          if (nodes.some(node => matches(node, step.expect) && node.visible !== 'false')) { page.passed = true; break; }
        }
        page.tree = await capture(`page-${index + 1}.json`, JSON.stringify(nodes, null, 2));
        const screenshot = await pull('png');
        if (screenshot.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('Invalid device screenshot');
        page.screenshot = await capture(`page-${index + 1}.png`, screenshot);
        if (!page.passed) throw new Error('Expected page did not appear');
      } catch (error) {
        signal.throwIfAborted();
        page.passed = false;
        page.error = error instanceof Error ? error.message : 'Page check failed';
        break;
      }
    }
    return report;
  } catch (error) {
    signal.throwIfAborted();
    return { ...report, error: error instanceof Error ? error.message : 'Device verification failed' };
  }
}
