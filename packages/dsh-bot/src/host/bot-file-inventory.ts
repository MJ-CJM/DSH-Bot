import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { rootFiles, topicFolders, topicName, type UnavailableFile } from '../shared/bot-files.js';
import { safeDirectory } from './reference-memory/files.js';

const rootMetadata = new Set(['.owner', '.generated.json', '.move.json', '.promotion.json', '.notes-layout', '.notes-migration']);
const systemNames = new Set(['.DS_Store', '.localized', '.Spotlight-V100', '.Trashes', 'desktop.ini', 'Thumbs.db']);
type Folder = UnavailableFile['folder'];
type Reason = UnavailableFile['reason'];

export function topicLink(path: string): string {
  const label = path.slice(path.lastIndexOf('/') + 1, -3).replace(/[\\[\]_*~`<>!&]/gu, '\\$&');
  const url = path.split('/').map(part => encodeURIComponent(part).replace(/[!'()*]/gu,
    c => '%' + c.charCodeAt(0).toString(16).toUpperCase())).join('/');
  return `- [${label}](${url})`;
}

export async function topicInventory(root: string, maxBytes: number) {
  const paths: string[] = [];
  const unavailable: UnavailableFile[] = [];
  // Only these literal children are traversed. Other directories and links are display-only.
  const folders: Folder[] = [''];
  for (const folder of folders) {
    const dir = join(root, folder);
    const subfolders: Folder[] = folder === '' ? [topicFolders.legacy] :
      folder === topicFolders.legacy ? [topicFolders.notes, topicFolders.archive] : [];
    let names: string[];
    try {
      await safeDirectory(dir, false);
      names = await readdir(dir);
    } catch (error) {
      if (!folder) throw error;
      const i = folder.lastIndexOf('/');
      unavailable.push({ folder: i < 0 ? '' : topicFolders.legacy, name: folder.slice(i + 1), reason: 'unreadable' });
      continue;
    }
    for (const child of subfolders) {
      const childName = child.slice(child.lastIndexOf('/') + 1);
      try {
        if (!names.includes(childName)) await safeDirectory(join(root, child));
        // lstat checks the entry itself, never the target of a link.
        if ((await lstat(join(root, child))).isDirectory()) folders.push(child);
      } catch {
        if (!names.includes(childName)) unavailable.push({ folder, name: childName, reason: 'unreadable' });
      }
    }
    for (const name of names.sort()) {
      if (systemNames.has(name) || name.startsWith('._') || /^\.write-[a-f0-9-]{36}$/u.test(name) ||
        (!folder && (rootMetadata.has(name) || rootFiles.some(p => p === name)))) continue;
      const path = folder ? `${folder}/${name}` : name;
      if (folders.includes(path as Folder)) continue;
      let reason: Reason;
      try {
        const stat = await lstat(join(dir, name));
        if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink !== 1)) reason = 'link';
        else if (stat.isDirectory()) reason = 'directory';
        else if (!stat.isFile() || !/\.md$/iu.test(name)) reason = 'format';
        else if (!topicName.safeParse(name).success) reason = 'name';
        else if (stat.size > maxBytes) reason = 'size';
        else if (folder !== topicFolders.notes && folder !== topicFolders.archive) reason = 'location';
        else { paths.push(path); continue; }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        reason = 'unreadable';
      }
      unavailable.push({ folder, name, reason });
    }
  }
  return { paths: paths.sort(), unavailable };
}
