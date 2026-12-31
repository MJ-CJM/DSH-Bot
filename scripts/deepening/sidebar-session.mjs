/** Native draft initialization can precede the engine binding. Exercise the
 * explicit confirmation in that case, after checking the held text. */
export async function reviewDshDraft(page, t, marker, verify) {
  const adopt = page.getByRole('button', { name: t['engine.adoptDraft'].replace('{name}', 'DSH'), exact: true });
  const composer = page.locator('[contenteditable="true"]:visible').first();
  await adopt.or(composer).first().waitFor();
  if (await adopt.isVisible()) {
    const held = page.getByRole('textbox').filter({ hasText: marker });
    verify((await held.textContent()).replace(/\u00a0/g, ' ').trim());
    await adopt.click();
  }
  await composer.waitFor();
  return composer;
}

/** Select rows by identity, including when different Bots share a display name. */
export function botDirectoryMore(panel, botId) {
  return panel.locator(`[data-bots-list]:visible [data-directory-kind="bot"][data-directory-id="${botId}"] button[aria-haspopup="menu"]`);
}

export async function selectBotDirectoryAction(panel, botId, label) {
  const row = panel.locator(`[data-bots-list]:visible [data-directory-kind="bot"][data-directory-id="${botId}"]`);
  await row.waitFor();
  const detail = row.locator('[data-directory-detail]');
  if ((label === 'Profile' || label === '详情') && await detail.count()) {
    await detail.click();
    return;
  }
  await botDirectoryMore(panel, botId).click();
  await panel.page().getByRole('menu').getByRole('menuitem', { name: label, exact: true }).click();
}

/** Task navigation is a button within Overview. A previous sidebar jump
 * may have selected a different primary tab, e.g. personal context. */
export async function openBotWork(detail, t) {
  await detail.locator('[data-detail-navigation]').getByRole('tab', { name: t['detail.overview'], exact: true }).click();
  await detail.locator('[data-detail-section]').getByRole('button', { name: t['detail.work'], exact: true }).click();
  await detail.locator('[data-detail-section="work"]').waitFor();
}

export async function openAdvancedWork(detail) {
  const section = detail.locator('[data-proactive-advanced]');
  await section.waitFor();
  if (!await section.evaluate(node => node.open)) await section.locator('summary').first().click();
  await detail.locator('[data-proactive-advanced][open]').waitFor();
}

/** When a test owns the workspace fixture, match its durable ID. Two
 * workspace rows can have the same title after restoring a profile. */
export async function openStoredSidebarSession(page, sessionId, workspaces) {
  const matches = Object.entries(workspaces).filter(([, row]) => row.sessionIds.includes(sessionId));
  if (matches.length !== 1) throw new Error('Expected exactly one native workspace for the fixture session');
  const [[id, owner]] = matches;
  const key = JSON.stringify(`workspace:${id}`);
  const folded = page.locator(`[role="treeitem"][data-row-key=${key}][aria-expanded="false"]:visible`);
  await navigateSidebarSession(page, sessionId, folded);
  return owner;
}

export async function openSidebarSession(page, sessionId, workspace) {
  const folded = workspace ? page.locator('[role="treeitem"][data-row-key^="workspace:"][aria-expanded="false"]:visible')
    .filter({ has: page.getByText(workspace, { exact: true }) }) : undefined;
  await navigateSidebarSession(page, sessionId, folded);
}

/** Navigate the native sidebar, including paged overflow in both supported locales. */
async function navigateSidebarSession(page, sessionId, folded) {
  const target = page.getByRole('treeitem').and(page.locator(`[data-row-key="session:${sessionId}"]:visible`));
  // The host may finish restoring workspace expansion after the rows
  // are first visible. React to that state in the same loop as paging.
  const more = page.getByRole('button', {
    name: /^(?:Show \d+ more sessions|显示更多\s*\d+\s*个会话|展开其余\s*\d+\s*个会话)$/,
  }).and(page.locator(':visible:enabled')).first();
  // Wait for native rows to arrive before deciding whether the target is folded.
  // Repeated expansion also handles groups with more than one overflow page.
  const deadline = Date.now() + 20000;
  while (!await target.isVisible()) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(`Sidebar session still hidden after expanding overflow: ${sessionId}`);
    const available = folded ? target.or(folded).or(more) : target.or(more);
    await available.first().waitFor({ state: 'visible', timeout: remaining });
    if (await target.isVisible()) break;
    const action = folded && await folded.isVisible() ? folded : more;
    if (await action.isVisible()) await action.click({ timeout: Math.max(1, Math.min(1200, deadline - Date.now())) }).catch(error => {
      // The host expanded this row while the click was waiting for it to settle.
      if (error.name !== 'TimeoutError' || action !== folded) throw error;
    });
  }
  await target.click();
  await page.locator(`[data-row-key="session:${sessionId}"][aria-selected="true"]`).waitFor({ state: 'visible' });
}

/** A session selection may finish after its content first appears. Verify the global panel owns focus. */
export async function openBotsPanel(page, label, recordFailure = async () => {}) {
  const entry = page.getByRole('navigation').getByRole('button', { name: label, exact: true });
  const panel = page.locator('[data-bots-page]:visible');
  const attempts = [];
  const deadline = Date.now() + 20000;
  const timeout = () => Math.max(1, Math.min(4000, deadline - Date.now()));
  for (let attempt = 1; attempt <= 3 && Date.now() < deadline; attempt++) {
    try {
      await entry.waitFor({ state: 'visible', timeout: timeout() });
      await entry.click({ trial: true, timeout: timeout() });
      if (await entry.getAttribute('aria-current') !== 'page') await entry.click({ timeout: timeout() });
      await panel.waitFor({ state: 'visible', timeout: timeout() });
      // Consecutive animation frames allow native selection/render effects to settle, without a blind sleep.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (await entry.getAttribute('aria-current') === 'page' && await panel.isVisible()) return;
      throw new Error('Native panel selection was superseded by session navigation');
    } catch (error) {
      const failure = { attempt, error: String(error) }; attempts.push(failure);
      await recordFailure(failure);
    }
  }
  throw new Error(`Bots panel did not become active: ${JSON.stringify(attempts)}`);
}
