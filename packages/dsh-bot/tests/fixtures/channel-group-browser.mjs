// Real client and Host, with a synthetic Feishu tenant and a local Codex app-server.
// No UI RPC write is replaced. Match Bots by id + creation time, never by display name alone.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { json, tables } from './channel-group-audit.mjs';
import { openStoredSidebarSession } from '../../../../scripts/deepening/sidebar-session.mjs';

const journalOf = async (dir) => (await readFile(join(dir, 'local.jsonl'), 'utf8')).trim().split('\n').map(s => JSON.parse(s));
const names = ['Iris', 'River', 'Cedar'];
const mainSelector = '[data-conversation-content][data-conversation-session]:visible';
const groupSelector = '[data-workspace-group-composer]:visible';
const badge = '[data-group-linked-channels]';
const rowsFor = async dir => Object.values((await tables(dir, 'dsh_bot_main_session')).bindings);
const identity = bot => ({ botId: bot.id, botCreatedAt: bot.createdAt });

export async function runChannelGroupJourney({
  dir, page, wait, checks, showBots, admin, local, resume, desktop, snapshot, capacity, linkedMembers, main, t, click, tab, button, text, onboarding,
}) {
  const note = name => { checks.push(name); console.log('PASS', name); };
  const shot = name => snapshot((resume ? 'cold-' : '') + name, page);
  const btn = (loc, key) => loc.getByRole('button', { name: t[key], exact: true });
  const separateFolders = !desktop && execFileSync('scripts/dsh', ['--version'], { encoding: 'utf8' }).trim() === '0.2.1-rc.2';
  const firstJournal = await journalOf(dir);
  assert.ok(firstJournal.at(-1).guestDenied);
  note('channel-roster-owner-only');
  const botsPage = async () => {
    if (!await main.isVisible()) await showBots(page);
    await main.waitFor();
  };
  const create = async name => {
    await botsPage();
    await click('navigation.myBots');
    await main.locator('[data-bots-create-cta]').click();
    const form = page.locator('form[data-create-bot]');
    await form.getByRole('textbox', { name: t['editor.name'], exact: true }).fill(name);
    if (name === names[0]) await shot('bot-create');
    await btn(form, 'chat.createAndChat').click();
    await form.waitFor({ state: 'hidden' });
    const chat = page.locator(mainSelector);
    await chat.waitFor();
    const record = await wait(`durable Bot and main binding ${name}`, async () => {
      const bot = Object.values((await tables(dir, 'dsh_bot')).bots).find(row => row.name === name);
      if (!bot) return;
      const binding = (await rowsFor(dir)).filter(r => r.botId === bot.id && r.botCreatedAt === bot.createdAt);
      if (!binding.length) return;
      assert.equal(binding.length, 1);
      const { sessionId } = binding[0];
      if (await chat.getAttribute('data-conversation-session') !== sessionId) return;
      const workspaces = Object.values((await tables(dir, 'workspace')).workspaces);
      const owners = workspaces.filter(w => w.sessionIds.includes(sessionId));
      if (owners.length !== 1 || owners[0].title !== (separateFolders ? name : 'Bots')) return;
      if (!separateFolders) assert.equal(workspaces.filter(w => w.title === name).length, 0);
      return { ...identity(bot), sessionId, name };
    });
    return record;
  };
  const stage = join(dir, 'journey.json');
  const participants = [];
  if (!resume) {
    for (const name of names) participants.push(await create(name));
    assert.equal(new Set(participants.map(r => r.sessionId)).size, 3);
    assert.equal((await journalOf(dir)).length, 1);
    note(separateFolders ? 'create-three-bots-no-model-pinned-host-keeps-private-folders' : 'create-three-bots-no-model-three-mains-directly-under-Bots');
  } else participants.push(...(await json(stage)).participants);
  const primary = participants[0];
  const linkedBots = new Set([primary.botId]);
  const openSession = async id => {
    const { workspaces } = await tables(dir, 'workspace');
    await openStoredSidebarSession(page, id, workspaces);
    await page.locator(`[data-conversation-session="${id}"]:visible`).first().waitFor();
  };
  const engine = page.getByRole('button', { name: t['engine.settings'], exact: true }).first();
  const dialog = page.getByRole('dialog', { name: t['engine.settings'], exact: true });
  const codex = page.locator('[data-main-chat-composer]:visible textarea');
  const select = async name => {
    await engine.click();
    await page.getByRole('menuitem', { name, exact: true }).click();
    await dialog.waitFor();
  };
  const cwd = join(dir, 'home', 'dsh-bot', 'bots', primary.botId, 'home');
  const chooseCodex = async reuse => {
    await select('Codex');
    if (reuse) {
      const compact = dialog.locator('[data-engine-reused]');
      await compact.waitFor();
      assert.equal(await compact.locator('code').innerText(), cwd);
      assert.match(await compact.innerText(), /fixture/);
      assert.equal(await dialog.locator('select,input[type=radio],input[id$="-directory"]').count(), 0);
    } else assert.equal(await dialog.locator('input[id$="-directory"]').inputValue(), cwd);
    await btn(dialog, 'engine.verify').click();
    await dialog.getByText(t['engine.connectionVerified'], { exact: true }).waitFor();
    if (!reuse) {
      assert.match(await dialog.innerText(), /DSHONLY JA-LOCAL/);
      await btn(dialog, 'materials.empty').click();
    }
    assert.equal(await dialog.locator('input[type=checkbox]:checked').count(), 0);
    await shot(reuse ? 'codex-reuse' : 'codex-first');
    await btn(dialog, 'engine.useCodex').click();
    await dialog.waitFor({ state: 'hidden' });
    await codex.waitFor();
  };
  const sendCodex = async (task, value, n) => {
    await codex.fill(task);
    await codex.press('Enter');
    const replies = page.locator('[data-bot-main-chat-reply][data-state="completed"]').filter({ hasText: `TURN_RECEIPT ${value}` });
    await replies.nth(n - 1).waitFor({ timeout: 19000 });
    assert.equal(await replies.count(), n);
  };
  const openBot = async (target) => {
    await botsPage();
    await click('navigation.myBots');
    await main.locator(`[data-directory-id="${target.botId}"] [data-directory-open]`).first().click();
    await page.locator(`[data-conversation-session="${target.sessionId}"]:visible`).first().waitFor();
  };
  if (resume) await openSession(primary.sessionId);
  else {
    await openSession(primary.sessionId);
    for (const { sessionId, name } of participants) {
      if (separateFolders) await openSession(sessionId);
      const row = page.locator(`[role="treeitem"][data-row-key="session:${sessionId}"]:visible`);
      await row.getByText(name, { exact: true }).first().waitFor();
      assert.equal(await row.count(), 1);
    }
    assert.equal((await journalOf(dir)).length, 1);
    if (separateFolders) await openSession(primary.sessionId);
    const nativeTurns = page.locator('[data-conversation-content]:visible [data-chat-flow-kind="turn-process"]:visible');
    await wait('no completed task before user input', async () =>
      await page.locator('[data-bot-first-chat]:visible').count() > 0 && await nativeTurns.count() === 0);
    await shot('created-empty-mains');
    await openBot(primary);
    note('empty-mains-named-and-visible-reopen-from-sidebar-and-Bot-directory');
    await engine.waitFor();
    const input = page.locator('[data-conversation-content]:visible [contenteditable="true"]:visible').last();
    await input.fill('DSHONLY JA-LOCAL');
    await input.press('Enter');
    await page.getByText('PASSED JA-LOCAL', { exact: true }).first().waitFor({ timeout: 15000 });
    await wait('first real DSH turn remains visible', async () =>
      await nativeTurns.count() === 1 && await nativeTurns.first().getAttribute('data-chat-turn') === '2');
    note('native-DSH-first-turn');
    await chooseCodex(false);
    await sendCodex('remember CODEXONLY', 'CODEXONLY', 1);
    await sendCodex('repeat', 'CODEXONLY', 2);
    assert.deepEqual((await readFile(join(cwd, 'turns.txt'), 'utf8')).trim().split('\n').slice(-2), ['remember CODEXONLY', 'repeat']);
    await shot('codex-main');
    note('switch-to-Codex-checked-directory-default-no-history-two-turns');
    await wait('same Bot main activity identifies Codex without exposing its input', async () => {
      const entries = Object.values((await tables(dir, 'dsh_bot')).activities);
      const row = entries.find(r => r.sessionId === primary.sessionId);
      return row?.botId === primary.botId && row.lastMessage?.role === 'user' &&
        row.lastMessage.preview === '[dsh-bot:chat:codex]';
    });
    note('same-main-Codex-activity-without-private-text');
  }


  const openChannels = async (bot = primary) => {
    await botsPage();
    await click('navigation.myBots');
    await main.locator(`[data-directory-id="${bot.botId}"] [data-directory-settings]`).click();
    await main.locator('[data-bot-settings="profile"]').waitFor();
    await tab('channels.tab');
    await main.locator(`[data-bot-channels="${bot.botId}"]`).waitFor();
  };
  const dm = page.locator('[data-channel-scope="dm"]');
  const topic = page.locator('[data-channel-scope="topic"]');
  const channelInput = page.locator('[data-channel-composer="dm"] textarea');
  const dest = page.locator('[data-channel-destination]:visible');
  const switchTo = async kind => {
    await dest.click();
    const item = page.locator(`[data-channel-choice="${kind}"]`);
    await item.waitFor();
    await item.click();
    await item.waitFor({ state: 'hidden' });
  };
  const sync = main.locator('[data-channel-sync]');
  const connect = async other => {
    await admin('bot.bind-credentials', {
      domain: 'feishu', appId: other ? local.otherId : local.appId, appSecret: other ? 'second-fixture-only' : 'local-fixture-only',
    });
    await wait('Feishu SDK socket', () => local.connected === (other ? 2 : 1));
    await delay(350);
    if (other) await main.locator('[data-channel-add]').click();
    await discover(primary);
  };
  const discover = async bot => {
    await click('channels.discover');
    const choice = main.getByRole('combobox', { name: t['channels.account'], exact: true });
    await choice.waitFor();
    assert.equal(await choice.locator('option:not([value=""])').count(), 1);
    assert.ok(await choice.inputValue());
    await main.getByLabel(t['providers.feishu.trust']).check();
    await main.getByRole('button', { name: t['channels.bind'].replace('{name}', bot.name) }).click();
    await text('channels.connected').waitFor();
  };
  const pair = async (group, other = false) => {
    if (group) await main.locator('[data-channel-pair] > summary').click();
    await click('channels.pair');
    const code = main.locator('code:visible').filter({ hasText: 'DSH-' });
    await code.waitFor();
    local.send(await code.innerText(), { group, other });
    await click('channels.delegate');
    await click('channels.enable');
    await button('channels.enable').waitFor({ state: 'hidden' });
    await sync.waitFor();
    await delay(200);
  };
  if (onboarding) {
    const { checkOnboarding } = await import('./channel-onboarding.mjs');
    return checkOnboarding({ page, main, t, local, primary, other: participants[1], dialog, select, btn,
      note, shot, wait, pair, openChannels, openSession, switchTo, sync, channelInput, journal: () => journalOf(dir) });
  }
  if (!resume) {
    await openChannels();
    await text('channels.off').waitFor();
    await connect(false);
    await pair(false);
    assert.equal(await sync.inputValue(), '');
    await sync.selectOption({ index: 1 });
    await wait('default DM', async () => !!await sync.inputValue());
    assert.equal(local.replies.length, 0);
    const request = local.send('请整理回归清单');
    await wait('private task', () => local.replies.length >= 2);
    assert.deepEqual(local.replies.map(r => r.id), [request, request]);
    assert.match(local.replies[1].text, /退出后不可访问/);
    local.send('请整理回归清单', { messageId: request });
    await pair(true);
    local.send('未点名', { group: true, mention: false });
    local.send('未经配对的群成员', { group: true, stranger: true });
    const groupTask = local.send('请整理回归清单', { group: true, thread: 'omt_iris' });
    await wait('group mentions with thread summary', () => local.replies.length >= 4);
    assert.deepEqual(local.replies.slice(2).map(r => r.id), [groupTask, groupTask]);
    assert.ok(local.replies.slice(2).every(r => r.thread));
    assert.match(local.replies[3].text, /已生成/);
    assert.doesNotMatch(local.replies[3].text, /退出后不可访问/);
    note('linked-Bot-private-task-dedup-group-topic-skip-unmentioned-and-unapproved');
    await openSession(primary.sessionId);
    await wait('same main DM and topic', async () => await dm.count() === 1 && await topic.count() === 1);
    await dm.first().getByText(/退出后不可访问/).waitFor();
    assert.equal(await page.locator('[data-bot-main-chat-reply][data-state="completed"]').count(), 2);
    await shot('channel-on-Codex-main');
    if (!await channelInput.isVisible()) await switchTo('dm');
    await channelInput.fill('来自客户端的接话');
    await channelInput.press('Enter');
    await wait('synchronized user message and reply', () => local.replies.length >= 6);
    assert.deepEqual(local.replies.slice(4).map(r => r.id), [request, request]);
    assert.equal(local.replies[4].text, '【来自 DSH】\n来自客户端的接话');
    assert.equal(local.replies[5].text, '继续讨论回归测试。');
    local.send('来自飞书的接话');
    await wait('same DM history', () => local.replies.length >= 7);
    await dm.last().getByText('来自飞书的接话', { exact: true }).waitFor();
    assert.equal(await topic.count(), 1);
    assert.equal(await dm.count(), 3);
    assert.doesNotMatch(await topic.innerText(), /来自客户端|来自飞书|退出后不可访问/);
    await switchTo('local');
    await codex.waitFor();
    await sendCodex('repeat', 'CODEXONLY', 3);
    assert.deepEqual((await readFile(join(cwd, 'turns.txt'), 'utf8')).trim().split('\n').slice(-3),
      ['remember CODEXONLY', 'repeat', 'repeat']);
    assert.equal(local.replies.length, 7);
    await shot('return-to-codex');
    note('DSH-Feishu-DM-DSH-same-main-switch-back-to-active-Codex-thread');
  }


  const groupStorage = () => tables(dir, 'dsh_bot_groups');
  const composer = page.locator(groupSelector);
  const input = composer.getByRole('combobox', { name: t['groups.message'], exact: true });
  // Capture the conversation and its controls without the host's path inspector.
  const conversationShot = async name => {
    const bounds = await composer.boundingBox();
    const viewport = page.viewportSize();
    if (!bounds || !viewport) return;
    const x = Math.max(0, Math.floor(bounds.x - 8));
    await snapshot((resume ? 'cold-' : '') + name, page, {
      x, y: 0, width: Math.min(Math.ceil(bounds.width + 16), viewport.width - x), height: viewport.height,
    });
  };
  const consent = page.locator('[data-group-engine-consent]:visible');
  const groupName = 'Orchard';
  const assertBadge = async (row, count = 1) => {
    const linked = row.locator(badge);
    await linked.waitFor();
    assert.equal(await linked.count(), 1);
    const names = t['providers.feishu.name'] + (count > 1 ? ` ×${count}` : '');
    assert.equal((await linked.innerText()).trim(), t['channels.groupLinked'].replace('{names}', names));
    assert.equal(await linked.getAttribute('title'), t['channels.groupHint'].replace('{names}', names));
    assert.doesNotMatch(await row.innerText(), /cli_|ou_|oc_|Local QA|DSH-[A-F0-9]{12}|CODEXONLY/);
  };
  const openCreate = async () => {
    await botsPage();
    const nav = main.getByRole('navigation', { name: t['navigation.sections'], exact: true });
    await btn(nav, 'groups.title').click();
    await click('groups.create');
    const form = main.getByRole('form', { name: t['groups.create'], exact: true });
    await form.waitFor();
    return form;
  };
  const createGroup = async (name, bots) => {
    const form = await openCreate();
    await form.getByRole('textbox', { name: t['groups.name'], exact: true }).fill(name);
    const options = form.locator('[data-group-member-options]');
    for (const person of bots) {
      const row = options.locator('label').filter({ hasText: person.name });
      if (linkedBots.has(person.botId)) await assertBadge(row);
      else assert.equal(await row.locator(badge).count(), 0);
      await row.locator('input').check();
    }
    assert.equal(await options.locator('input:checked').count(), bots.length);
    if (bots.length === 16) {
      assert.equal(await options.locator('input').count(), 17);
      assert.equal(await options.locator('input:disabled:not(:checked)').count(), 1);
    }
    await shot(`group-create-${name}`);
    await btn(form, 'groups.createSubmit').click();
    await input.waitFor({ timeout: 18000 });
    const session = await composer.getAttribute('data-workspace-group-composer');
    const data = await groupStorage();
    const groups = Object.values(data.groups).filter(g => g.name === name && g.rootSessionId === session);
    assert.equal(groups.length, 1);
    const { id, createdAt } = groups[0];
    const members = Object.values(data.members).filter(m => m.group.groupId === id && m.removedAt === undefined);
    assert.equal(members.length, bots.length);
    for (const { botId, botCreatedAt } of bots)
      assert.ok(members.some(m => m.bot.botId === botId && m.bot.botCreatedAt === botCreatedAt));
    return { id, createdAt, session, name, members };
  };
  const details = async (group, count = 1) => {
    await page.locator(`[data-group-details-opener="${group.id}"]:visible`).click();
    const panel = page.locator('[data-group-details]:visible');
    await panel.getByRole('tab', { name: t['groups.view.members'], exact: true }).click();
    const rows = panel.locator('[data-group-member]:visible');
    await rows.first().waitFor();
    assert.equal(await rows.count(), group.members.length);
    const row = rows.filter({ hasText: primary.name });
    if (count) await assertBadge(row, count);
    for (const bot of participants.slice(1)) {
      if (linkedBots.has(bot.botId)) await assertBadge(rows.filter({ hasText: bot.name }));
    }
    assert.equal(await panel.locator(`${badge}:visible`).count(), count ? linkedBots.size : 0);
    await shot(`group-members-${count}`);
    if (count > 1 && !desktop) {
      const size = page.viewportSize();
      await page.setViewportSize({ width: 480, height: 680 });
      await row.locator(badge).scrollIntoViewIfNeeded();
      await assertBadge(row, count);
      const fits = await row.locator(badge).evaluate(el => {
        const rect = el.getBoundingClientRect();
        return rect.width > 20 && rect.height > 8 && rect.left >= 0 && rect.right <= innerWidth &&
          el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1;
      });
      await shot('group-members-narrow');
      assert.ok(fits, 'badge visible on a narrow screen');
      await page.setViewportSize(size);
    }
    await btn(panel, 'actions.close').click();
    await panel.waitFor({ state: 'hidden' });
  };
  const mention = async (person, tag, linked = linkedBots.has(person.botId)) => {
    await input.fill('@');
    const options = page.getByRole('listbox').getByRole('option');
    const match = options.filter({ has: page.getByText(person.name, { exact: true }) });
    await match.waitFor();
    if (linked) await assertBadge(match);
    else assert.equal(await match.locator(badge).count(), 0);
    await shot(`mention-${tag}`);
    await match.click();
    assert.equal(await input.inputValue(), `@${person.name} `);
    await input.pressSequentially(`GROUPONLY ${tag}`);
    assert.equal(await input.inputValue(), `@${person.name} GROUPONLY ${tag}`);
  };
  const readTurns = async group => Object.values((await groupStorage()).turns).filter(v => v.group.groupId === group.id);
  const deliveries = async id => Object.values((await groupStorage()).deliveries).filter(d => d.turnId === id);
  const send = async (group, tag, bots, external = false, hold = false) => {
    const before = (await readTurns(group)).map(turn => turn.id);
    const current = (await input.inputValue());
    assert.ok(current.endsWith(tag));
    await btn(composer, 'groups.send').click();
    if (external === true) {
      await consent.waitFor({ timeout: 13500 });
      assert.equal((await readTurns(group)).length, before.length);
      const dialog = page.getByRole('dialog').filter({ has: consent });
      assert.ok((await consent.innerText()).includes(primary.name));
      assert.doesNotMatch(await consent.innerText(), /CODEXONLY|DSHONLY|来自飞书|来自客户端|退出后不可访问/);
      await shot(`consent-${tag}`);
      await btn(dialog, 'groupCode.sendRead').click();
      await consent.waitFor({ state: 'hidden' });
    }
    const turn = await wait(`one group turn ${tag}`, async () => {
      const created = (await readTurns(group)).filter(v => !before.includes(v.id));
      if (!created.length) return;
      assert.equal(created.length, 1);
      return created[0];
    });
    const rows = await wait(`terminal deliveries ${tag}`, async () => {
      const ds = await deliveries(turn.id);
      if (ds.length < bots.length || ds.some(d => !['cancelled', 'completed', 'failed'].includes(d.state) &&
            !(hold && d.state === 'running'))) return;
      return ds;
    }, bots.length > 3 ? 70000 : 35000);
    assert.deepEqual(rows.map(d => d.bot.botId).sort(), bots.map(b => b.botId).sort());
    for (const d of rows) {
      assert.equal(d.state, hold ? 'running' : 'completed', d.reasonCode ?? d.state);
      assert.equal(!!d.codex, !!external && d.bot.botId === primary.botId);
      assert.ok(bots.some(b => b.botId === d.bot.botId && b.botCreatedAt === d.bot.botCreatedAt));
      if (d.codex) assert.equal(d.codex.write, false);
    }
    if (!hold) {
      const cards = page.locator('[data-workspace-group-message] [data-group-message]').filter({ hasText: /PASSED JA-|TURN_RECEIPT JA-/ });
      await wait(`every addressed reply shown ${tag}`, async () =>
        await cards.filter({ hasText: tag }).count() === rows.length);
      const replies = cards.filter({ hasText: tag });
      // Check every actual speaker and output ID. A repeated response must
      // never conceal a missing participant, including in the 16-member case.
      const authors = await replies.evaluateAll(nodes => nodes.map(node => ({
        id: node.dataset.groupMessage, kind: node.dataset.groupAuthor,
        name: node.querySelector('strong[title]')?.textContent,
      })));
      for (const row of rows) {
        const name = bots.find(b => b.botId === row.bot.botId).name;
        assert.deepEqual(authors.filter(author => author.id === row.outputMessageId),
          [{ id: row.outputMessageId, kind: 'bot', name }]);
      }
      const onChannel = rows.filter(d => linkedBots.has(d.bot.botId));
      for (const d of onChannel)
        await assertBadge(page.locator(`[data-group-message="${d.outputMessageId}"]`));
      assert.equal(await replies.locator(badge).count(), onChannel.length);
      assert.equal(await page.locator('[data-group-author="user"]').locator(badge).count(), 0);
    }
    // The execution header can trail the last published message by one refresh.
    // Capture only after the client agrees with the persisted delivery state.
    const state = hold ? 'running' : 'idle';
    await page.locator(`[data-group-turn="${turn.id}"][data-group-turn-state="${state}"]`).first().waitFor({ state: 'attached' });
    await shot(`receipts-${tag}`);
    if (tag === 'JA-ALL' || tag === 'JA-FULL') await conversationShot(`conversation-${tag}`);
    return turn;
  };
  const group = resume ? (await json(stage)).group : await createGroup(groupName, participants);
  if (resume) await openSession(group.session);
  await details(group);
  note('bound-Bot-visible-in-three-member-roster-with-same-generation');
  if (!resume) {
    await mention(primary, 'JA-IRIS');
    await send(group, 'JA-IRIS', [primary], true);
    note('mention-only-Feishu-linked-Codex-Bot-with-independent-group-consent');
  }


  const picker = composer.locator('[data-group-reply-picker]');
  const chooseMembers = async people => {
    await picker.click();
    const choices = page.locator('[data-reply-member]:visible');
    await choices.first().waitFor();
    assert.equal(await choices.count(), group.members.length);
    const linked = choices.filter({ hasText: primary.name });
    await assertBadge(linked);
    assert.equal(await choices.locator(badge).count(), 1);
    await shot('group-destinations');
    await conversationShot('conversation-picker');
    await page.getByText(t['groups.replyPicker.multiple'], { exact: true }).first().click();
    const many = page.locator('[data-group-multiple-replies]');
    await assertBadge(many.locator('label').filter({ hasText: primary.name }));
    for (const person of people)
      await many.locator('label').filter({ hasText: person.name }).locator('input').check();
    assert.equal(await many.locator('input:checked').count(), people.length);
    await shot('two-members-selected');
    await many.getByRole('button', {
      name: t['groups.replyPicker.individual'].replace('{count}', String(people.length)), exact: true,
    }).click();
    await many.waitFor({ state: 'hidden' });
  };
  const [, river, cedar] = participants;
  if (!resume) {
    const dual = [primary, cedar];
    await chooseMembers(dual);
    await input.fill('GROUPONLY JA-PAIR');
    await send(group, 'JA-PAIR', dual, 'reuse');
    assert.equal(local.replies.length, 7);
    note('two-selected-separate-Codex-and-DSH-replies-third-silent');
    await input.fill('@everyone GROUPONLY JA-ALL');
    await send(group, 'JA-ALL', participants, 'reuse');
    assert.equal(local.replies.length, 7);
    note('everyone-three-deliveries-one-reply-each');
    await mention(river, 'JA-RIVER');
    await send(group, 'JA-RIVER', [river]);
    note('temporary-audience-clears-unlinked-member-can-reply-alone');
    await chooseMembers([river, cedar]);
    await input.fill('GROUPONLY JA-HOLD');
    const hold = await send(group, 'JA-HOLD', [river, cedar], false, true);
    const pending = await deliveries(hold.id);
    await wait('two group member calls started', async () =>
      (await journalOf(dir)).filter(row => row.native && row.key === 'JA-HOLD').length === 2);
    const stop = page.locator(`[data-group-stop-member="${pending[0].id}"]:visible`);
    await stop.first().click();
    await wait('one cancelled while other is running', async () => {
      const ds = await deliveries(hold.id);
      return ds.some(d => d.id === pending[0].id && d.state === 'cancelled') &&
        ds.some(d => d.id === pending[1].id && d.state === 'running');
    });
    await shot('one-stopped');
    await btn(page, 'execution.stopTurn').first().click();
    await wait('whole round cancelled', async () => (await deliveries(hold.id)).every(d => d.state === 'cancelled'));
    await mention(cedar, 'JA-NEXT');
    await send(group, 'JA-NEXT', [cedar]);
    note('cancel-one-then-round-next-turn-completes');
    const other = await createGroup('Cove', [primary, river]);
    await mention(primary, 'JA-SECOND');
    await send(other, 'JA-SECOND', [primary], true);
    assert.doesNotMatch(await page.locator(mainSelector).innerText(), /JA-PAIR|JA-IRIS|JA-ALL|JA-NEXT|来自客户端/);
    await openSession(group.session);
    await input.waitFor();
    assert.doesNotMatch(await page.locator(mainSelector).innerText(), /JA-SECOND|来自客户端/);
    assert.equal(local.replies.length, 7);
    note('shared-bot-two-DSH-groups-separate-histories-no-Feishu-outbound');
    await writeFile(stage, JSON.stringify({ participants, group, other, turns: await readTurns(group) }), { flag: 'wx' });
  }


  if (resume) {
    const prior = await json(stage);
    const initial = await readTurns(group);
    assert.deepEqual(initial.map(v => v.id).sort(), prior.turns.map(v => v.id).sort());
    assert.equal(local.replies.length, 0);
    assert.equal((await journalOf(dir)).length, firstJournal.length);
    await wait('SDK reconnected with persisted fixture credentials', () => local.connected === 1);
    await page.getByText('PASSED JA-NEXT', { exact: true }).first().waitFor();
    await mention(primary, 'JA-RESTART');
    await send(group, 'JA-RESTART', [primary], true);
    assert.equal(local.replies.length, 0);
    note('restart-quiet-history-intact-Codex-group-asks-for-read-access-again');
    await openSession(primary.sessionId);
    await wait('one main keeps history', async () => await dm.count() === 3 && await topic.count() === 1);
    await page.getByText('PASSED JA-LOCAL', { exact: true }).first().waitFor();
    await wait('no stale collaboration warning after restore', async () =>
      await page.locator(mainSelector).getByText(t['supergroup.unavailable']).count() === 0);
    note('restored-main-native-turn-without-stale-collaboration-warning');
    const beforeReconnect = local.connections;
    const beforeHeartbeat = local.heartbeats;
    local.disconnect();
    await wait('live SDK reconnect and control frames after forced transport loss', () =>
      local.connected === 1 && local.connections > beforeReconnect && local.heartbeats > beforeHeartbeat);
    assert.equal(local.replies.length, 0);
    assert.equal(await dm.count(), 3);
    note('SDK-reconnected-no-task-replay');
    const item = local.send('来自飞书的接话');
    await wait('new private reply after restart', () => local.replies.length === 1);
    assert.equal(local.replies[0].id, item);
    assert.match(local.replies[0].text, /继续讨论/);
    await wait('new DM same native session', async () => await dm.count() === 4);
    await shot('feishu-restored');
    if (await channelInput.isVisible()) await switchTo('local');
    await select('DSH');
    await btn(dialog, 'engine.useDsh').click();
    await dialog.waitFor({ state: 'hidden' });
    await engine.filter({ hasText: 'DSH' }).waitFor();
    await chooseCodex(true);
    await sendCodex('remember CODEXONLY', 'CODEXONLY', 4);
    assert.equal(local.replies.length, 1);
    note('restart-Feishu-history-Codex-source-model-and-workspace-reused-no-repeat');

    await openChannels();
    await sync.waitFor();
    const before = await sync.inputValue();
    assert.ok(before);
    await connect(true);
    const chooser = main.locator('[data-channel-chooser]');
    await chooser.waitFor();
    assert.equal(await chooser.locator('option').count(), 2);
    const added = await chooser.inputValue();
    assert.ok(added);
    await openSession(group.session);
    await details(group, 2);
    const latest = page.locator('[data-workspace-group-message] [data-group-message]').filter({ hasText: 'TURN_RECEIPT JA-RESTART' });
    await assertBadge(latest, 2);
    await openChannels();
    await chooser.waitFor();
    await chooser.selectOption(added);
    await wait('only the additional channel selected', async () => await chooser.inputValue() === added);
    await main.getByText(t['channels.accountDetails'], { exact: true }).click();
    await click('channels.unbind');
    await button('channels.unbind').last().click();
    await chooser.waitFor({ state: 'hidden' });
    await sync.waitFor();
    assert.equal(await sync.inputValue(), before);
    await openSession(group.session);
    await details(group);
    note('two-bindings-one-member-unlink-second-keeps-default-and-roster');

    // Removing a group membership must not remove the Bot or its separate
    // channel binding. A subsequent edit offers the same Bot as a candidate.
    const beforeEdits = (await journalOf(dir)).length;
    await page.locator(`[data-group-details-opener="${group.id}"]:visible`).click();
    const panel = page.locator('[data-group-details]:visible');
    await panel.getByRole('tab', { name: t['groups.view.members'], exact: true }).click();
    const edit = page.locator('[data-roster-management]:visible');
    const linked = edit.locator(`[data-roster-member="${primary.botId}"]`);
    const rows = panel.locator('[data-group-member]:visible');
    const save = async n => {
      await edit.locator('[data-roster-save]').click();
      await edit.waitFor({ state: 'hidden' });
      await wait('updated group roster', async () => await rows.count() === n);
    };
    await panel.locator('[data-group-edit-members]').click();
    await assertBadge(linked);
    const action = key => linked.getByRole('button', { name: `${t[key]} ${primary.name}`, exact: true });
    await action('groups.roster.remove').click();
    await save(2);
    assert.equal(await rows.locator(badge).count(), 0);
    await wait('former member has no current link on historical replies', async () =>
      await latest.count() === 1 && await latest.locator(badge).count() === 0);
    await panel.locator('[data-group-edit-members]').click();
    const candidate = edit.locator('li').filter({ hasText: primary.name });
    await assertBadge(candidate);
    await shot('group-add-linked');
    await btn(candidate, 'groups.roster.add').click();
    await assertBadge(linked);
    await action('groups.moveUp').click();
    await action('groups.moveUp').click();
    await save(3);
    await assertBadge(rows.filter({ hasText: primary.name }));
    await btn(panel, 'actions.close').click();
    await panel.waitFor({ state: 'hidden' });
    await assertBadge(latest);
    assert.equal((await journalOf(dir)).length, beforeEdits);
    note('remove-and-readd-linked-Bot-without-model-or-channel-activity');
    if (linkedMembers) {
      const { exercisePeerChannels } = await import('./channel-group-peers.mjs');
      await exercisePeerChannels({
        page, wait, local, id: item, primary, peer: river, openSession, openChannels, discover, pair,
        sync, dm, topic, channelInput, switchTo, text, note,
      });
      linkedBots.add(river.botId);
      await openSession(group.session);
      await details(group);
      await mention(river, 'JA-NATIVE');
      await send(group, 'JA-NATIVE', [river]);
      await input.fill('@everyone GROUPONLY JA-LINKED');
      // Returning after changing members and switching pages requires a fresh grant.
      await send(group, 'JA-LINKED', participants, true);
      await conversationShot('conversation-JA-LINKED');
      assert.equal(local.replies.length, 6);
      note('two-linked-members-one-unlinked-correct-authors-and-badges-no-broadcast');
    }
  }
  if (capacity) {
    const additions = [];
    for (let i = 1; i <= 14; i++) additions.push(await create(`Orchid ${String(i).padStart(2, '0')}`));
    const members = [...participants, ...additions.slice(0, -1)];
    const crew = await createGroup('Canopy', members);
    await details(crew);
    await picker.click();
    const choices = page.locator('[data-reply-member]:visible');
    await choices.first().waitFor();
    assert.equal(await choices.count(), 16);
    for (const member of members) if (linkedBots.has(member.botId)) await assertBadge(choices.filter({ hasText: member.name }));
    assert.equal(await choices.locator(badge).count(), linkedBots.size);
    await page.keyboard.press('Escape');
    await input.fill('@everyone GROUPONLY JA-FULL');
    const turn = await send(crew, 'JA-FULL', members, true);
    const rows = await deliveries(turn.id);
    assert.equal(new Set(rows.map(r => r.outputMessageId)).size, 16);
    const peak = Math.max(...rows.map(r => rows.filter(d => d.startedAt <= r.startedAt && d.endedAt > r.startedAt).length));
    assert.ok(peak >= 2 && peak <= 4, `peak simultaneous dispatches ${peak}`);
    assert.equal(local.replies.length, linkedMembers ? 6 : 1);
    await writeFile(join(dir, 'capacity.json'), JSON.stringify({ crew, additions, peak, turnId: turn.id }), { flag: 'wx' });
    participants.push(...additions);
    note(`sixteen-distinct-replies-no-seventeenth-member-no-broadcast-peak-${peak}`);
  }
  const allMains = await rowsFor(dir);
  assert.equal(allMains.length, capacity ? 17 : 3);
  for (const { botId, botCreatedAt, sessionId } of participants) {
    assert.equal(allMains.filter(b => b.botId === botId && b.botCreatedAt === botCreatedAt && b.sessionId === sessionId).length, 1);
  }
  assert.equal(local.replies.length, linkedMembers ? 6 : resume ? 1 : 7);
  note('main-ids-unchanged-no-broadcast');
}
