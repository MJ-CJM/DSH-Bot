import { createHash } from 'node:crypto';
import { sameBot, type BotKey } from '../../shared/identity.js';
import type { EgressTarget } from '../../shared/data-flow.js';
import type { MemoryVersion } from '../../shared/memory-v2.js';
import type { MemoryKernel } from '../memory/op-log.js';

const denied = 'Private Bot knowledge cannot be shared. Return only the task outcome.';
type Fingerprints = Map<number, Map<number, Set<string>>>;
const index = new WeakMap<MemoryKernel, Map<string, Fingerprints>>();
const ownerId = (o: BotKey) => JSON.stringify([o.botId, o.botCreatedAt]);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s\p{Cf}]+/gu, '');
// A fast numeric bucket avoids hashing every substring of a long tool argument.
function bucket(s: string, i: number) {
  let n = 0;
  for (let j = i; j < i + 4; j++) n = Math.imul(n, 31) + (s.charCodeAt(j) || 0);
  return n;
}

/** Only fingerprints survive the read. No private excerpts in logs or error messages. */
export function rememberAsset(kernel: MemoryKernel, owner: BotKey, value: string) {
  let owners = index.get(kernel);
  if (!owners) { owners = new Map(); index.set(kernel, owners); }
  const id = ownerId(owner);
  let table = owners.get(id);
  if (!table) { table = new Map(); owners.set(id, table); }
  const parts = [value, ...value.split(/[\r\n]+/u)];
  for (const m of value.matchAll(/[\p{L}\p{N}_-]{8,}/gu)) {
    if (/[0-9]/u.test(m[0]) && /[a-zA-Z]/u.test(m[0])) parts.push(m[0]);
  }
  for (const fragment of new Set(parts.map(normalize).filter(Boolean))) {
    const size = Math.min(fragment.length, 24);
    let buckets = table.get(size);
    if (!buckets) { buckets = new Map(); table.set(size, buckets); }
    for (let end = size; ; end = Math.min(end + 12, fragment.length)) {
      const key = bucket(fragment, end - size);
      let hashes = buckets.get(key);
      if (!hashes) { hashes = new Set(); buckets.set(key, hashes); }
      hashes.add(hash(fragment.slice(end - size, end)));
      if (end === fragment.length) break;
    }
  }
}

export function assertSafe(kernel: MemoryKernel, owner: BotKey, content: string) {
  const table = index.get(kernel)?.get(ownerId(owner));
  if (!table?.size || !content) return;
  const check = (text: string) => {
    const clean = normalize(text);
    for (const [size, buckets] of table) {
      if (size < 6 && clean.length !== size) continue;
      for (let i = 0; i + size <= clean.length; i++) {
        const hashes = buckets.get(bucket(clean, i));
        if (hashes?.has(hash(clean.slice(i, i + size)))) throw new Error(denied);
      }
    }
  };
  check(content);
  if (!/^\s*[{"\[]/u.test(content)) return;
  let data: unknown;
  try { data = JSON.parse(content); } catch { return; }
  const strings: string[] = [];
  const visit = (v: unknown) => {
    if (typeof v === 'string') strings.push(v);
    else if (v && typeof v === 'object') for (const item of Object.values(v)) visit(item);
  };
  visit(data);
  for (const s of strings) check(s);
  check(strings.join(''));
}

export function privateRead(v: MemoryVersion, owner: BotKey) {
  return v.scope === 'private' && sameBot(v.ownerBotKey, owner) && v.status === 'active'
    && v.labels.readers !== 'shared' && v.labels.readers.length === 1 && v.labels.readers.every(reader => sameBot(reader, owner))
    && !v.labels.restrictions.some(x => x === 'revoked' || x === 'pending-cleanup' || x === 'secret');
}

export function guardExport(kernel: MemoryKernel, owner: BotKey, target: EgressTarget, content: string) {
  if (target.kind === 'bot' && sameBot(target.bot, owner)) return;
  assertSafe(kernel, owner, content);
}
