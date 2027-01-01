// End-to-end on the native editor, with the real IM panel and a loopback tenant.
// Never start a QR registration, contact Feishu or use a user credential.
import assert from 'node:assert/strict';

export async function checkOnboarding({
  page,
  main,
  t,
  local,
  primary,
  other,
  dialog,
  select,
  btn,
  note,
  shot,
  wait,
  pair,
  openChannels,
  openSession,
  switchTo,
  sync,
  channelInput,
  journal,
}) {
  const input = page.locator('[data-conversation-content]:visible [contenteditable="true"]:visible').last();
  const nativeCalls = async () => (await journal()).filter((e) => e.native).length;
  await select('DSH');
  const rows = dialog.getByRole('checkbox').filter({ visible: true });
  assert.equal(await rows.count(), 2);
  assert.equal(await rows.first().isChecked(), false);
  const expand = dialog.getByText(t['engine.viewPair'], { exact: true }).last();
  await expand.click();
  await dialog.locator('pre:visible').filter({ hasText: 'TURN_RECEIPT CODEXONLY' }).waitFor();
  assert.equal(await rows.last().isChecked(), false);
  await expand.click();
  await rows.last().check();
  await shot('return-choose');
  await btn(dialog, 'engine.useDsh').click();
  await dialog.waitFor({ state: 'hidden' });
  await input.waitFor();
  const label = t['engine.returnOne'].replace('{engine}', 'Codex').replace('{count}', '1');
  await shot('return-draft');
  const chip = input.getByText(label, { exact: true }).first();
  await chip.waitFor();
  await chip.hover();
  const heading = t['materials.quote'].replace('{engine}', 'Codex');
  await page.getByText(heading, { exact: true }).last().waitFor();
  await shot('return-preview');
  assert.equal(await nativeCalls(), 1);
  await page.mouse.move(30, 30);
  await input.focus();
  await input.press('End');
  await page.keyboard.insertText('FOLLOWUP JA-LOCAL');
  await shot('return-writing');
  await input.press('Enter');
  await wait('followup with only selected Codex exchange', async () =>
    (await journal()).some((e) => e.returnedSelection)
  );
  await page.getByText('PASSED JA-LOCAL', { exact: true }).nth(1).waitFor();
  assert.equal(await nativeCalls(), 2);
  await shot('return-sent');
  note('selected-one-native-quote-and-explicit-followup');

  await openChannels();
  const setup = main.locator('[data-channel-setup="feishu"]');
  const configure = setup.locator('[data-channel-configure="feishu"]');
  await configure.waitFor();
  await shot('setup-empty');
  await setup.locator('summary').click();
  await setup.getByText(/im.message.receive_v1/).waitFor();
  await shot('setup-steps');
  await setup.locator('summary').click();
  await configure.click();
  const settings = page.getByRole('dialog').filter({ has: btn(page, 'channels.backCheck') });
  await settings
    .getByText(/扫码接入机器人|Scan.*bot/i)
    .first()
    .waitFor();
  await shot('setup-im');
  await settings.getByRole('button', { name: /App ID.*App Secret/ }).click();
  await settings.getByLabel('App ID', { exact: true }).fill(local.appId);
  await settings.getByLabel('App Secret', { exact: true }).fill('local-fixture-only');
  await settings.getByRole('button', { name: /^(绑定并连接|Connect)$/ }).click();
  await wait('Feishu SDK socket', () => local.connected === 1);
  await btn(settings, 'channels.backCheck').click();
  const confirm = main.getByRole('button', { name: t['channels.bind'].replace('{name}', primary.name) });
  await confirm.waitFor();
  assert.ok(await confirm.isDisabled());
  const identity = setup.getByText(t['channels.accountIdentity'], { exact: true });
  await identity.click();
  const identifiers = setup.locator('details[open] code');
  await identifiers.last().waitFor();
  assert.equal(await identifiers.count(), 2);
  assert.ok((await identifiers.first().innerText()).trim());
  assert.match(await identifiers.last().innerText(), /^[a-f0-9]{64}$/);
  await identity.click();
  assert.ok(await confirm.isDisabled());
  await shot('setup-bind');
  await main.getByLabel(t['providers.feishu.trust']).check();
  await confirm.click();
  await btn(main, 'channels.pair').waitFor();
  await shot('setup-pair');
  await pair(false);
  await main
    .getByText(t['channels.tryDm'].replace('{platform}', t['providers.feishu.name']).replace('{name}', 'Local QA'))
    .waitFor();
  assert.equal(await sync.inputValue(), '');
  await main.getByText(t['channels.syncLocalHint'], { exact: true }).waitFor();
  await shot('setup-authorized');
  note('im-panel-configure-return-and-confirm-pair');
  await sync.selectOption({ index: 1 });
  await wait('default direct message', async () => !!(await sync.inputValue()));
  await main.getByText(t['channels.syncHint'], { exact: true }).waitFor();
  assert.equal(await main.getByText(t['channels.syncLocalHint'], { exact: true }).count(), 0);
  note('local-default-and-explicit-dm-sync-without-outbound');
  assert.equal(local.replies.length, 0);
  const request = local.send('请整理回归清单');
  await wait('authorized app reply', () => local.replies.length === 2);
  assert.deepEqual(
    local.replies.map((item) => item.id),
    [request, request]
  );
  await openSession(primary.sessionId);
  await page.locator('[data-channel-scope="dm"]').first().waitFor();
  if (!(await channelInput.isVisible())) await switchTo('dm');
  await channelInput.fill('UNSENT_PRIVATE_DRAFT');
  await page.getByRole('button', { name: t['timeline.quote'], exact: true }).last().click();
  const excerpt = page.getByRole('dialog', { name: t['timeline.quote'] });
  await btn(excerpt, 'timeline.all').click();
  await btn(excerpt, 'timeline.toDraft').click();
  await excerpt.waitFor({ state: 'hidden' });
  const reply = input.getByText(t['timeline.replyQuote'].replace('{engine}', 'Codex'), { exact: true }).first();
  await reply.hover();
  const remove = input.getByRole('button');
  await remove.click();
  await reply.waitFor({ state: 'hidden' });
  await switchTo('dm');
  assert.equal(await channelInput.inputValue(), 'UNSENT_PRIVATE_DRAFT');
  assert.equal(local.replies.length, 2);
  assert.equal(await nativeCalls(), 2);
  note('native-reply-quote-removal-without-extra-message');
  await openChannels(other);
  await configure.waitFor();
  await setup
    .getByText(
      t['channels.occupied'].replace('{platform}', t['providers.feishu.name']).replace('{name}', other.name)
    )
    .waitFor();
  assert.equal(await setup.getByRole('combobox').count(), 0);
  await shot('setup-occupied');
  await page.setViewportSize({ width: 480, height: 720 });
  await configure.scrollIntoViewIfNeeded();
  await configure.click({ trial: true });
  await shot('setup-narrow');
  assert.ok(await setup.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
  assert.equal(await nativeCalls(), 2);
  assert.equal(local.replies.length, 2);
  note('onboarding-complete');
}
