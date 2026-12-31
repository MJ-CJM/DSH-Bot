import { desktop040Versions } from './desktop-runtime.mjs';
import assert from 'node:assert/strict';
import { dismissFirstRunOverlays, installOverlayHandler } from '../../packages/dsh-bot/scripts/screenshot-support.ts';

// The first English client on a fresh 0.4 profile can show its notice
// after the directory is usable. Closing it mid-navigation can replace
// the selected session. Later clients share the same Host and receipt.
export async function prepareGroupPage(page, { runtime, firstEnglishClient, checkpoint }) {
  const welcome = firstEnglishClient && desktop040Versions.includes(runtime);
  if (welcome) {
    const notice = { name: 'Preview Notice', exact: true };
    await page.getByRole('dialog', notice).or(page.getByRole('alertdialog', notice)).waitFor();
  }
  const overlays = [];
  await dismissFirstRunOverlays(page, event => overlays.push(event), checkpoint);
  if (welcome) assert.ok(overlays.some(event => event.title === 'Preview Notice' && event.outcome === 'dismissed'));
  await installOverlayHandler(page, () => {});
  return welcome;
}

// Both the directory and the native session tree affect the button's
// position. Keep the click and require exactly one successful open.
export async function openGroupFromDirectory(page, launch, treeName, ready, report) {
  // The Bots panel can replace the session tree entirely in a narrow window.
  if (treeName) await page.getByRole('treeitem', { name: treeName, exact: true }).first().waitFor();
  await page.evaluate(async () => { await document.fonts.ready; });
  await launch.hover();
  const opened = [];
  const observe = response => {
    if (new URL(response.url()).pathname.endsWith('/dshBot.groups/open')) opened.push(response.status());
  };
  page.on('response', observe);
  try {
    await launch.click();
    await ready.waitFor();
    assert.deepEqual(opened, [200], 'One click must open exactly one group session');
  } finally {
    page.off('response', observe);
    report(opened);
  }
}
