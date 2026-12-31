// The same Feishu user, chat, topic and message identifiers deliberately
// exist in both applications. The traffic here is confined to the local SDK fixture.
import assert from 'node:assert/strict';

export async function exercisePeerChannels({
  page, wait, local, id, primary, peer, openSession, openChannels, discover, pair,
  sync, dm, topic, channelInput, switchTo, text, note,
}) {
  await openChannels(peer);
  await text('channels.off').waitFor();
  // The second application has just been released by the first Bot. The
  // primary application must remain ineligible for the second Bot.
  await discover(peer);
  await pair(false, true);
  assert.equal(await sync.inputValue(), '');
  assert.equal(local.replies.length, 1);
  assert.equal(local.replies[0].other, false);
  const dmOptions = { other: true, messageId: id };
  local.send('河流私信', dmOptions);
  await wait('same DM identifier delivered to a second Bot', () => local.replies.length >= 2);
  const answer = local.replies.at(-1);
  assert.equal(answer.id, id);
  assert.equal(answer.other, true);
  assert.equal(answer.text, '你好，已收到。');
  local.send('河流私信', dmOptions);
  await pair(true, true);
  // Only a mention of the Bot actually receiving this event grants it a turn.
  local.send('点名另一位', { other: true, group: true, wrongMention: true });
  const room = { group: true, thread: 'omt_iris' };
  const messageId = local.send('鸢尾话题', room);
  local.send('河流话题', { ...room, other: true, messageId });
  await wait('each application replied in its own original topic', () => local.replies.length >= 4);
  const both = local.replies.slice(2);
  assert.equal(both.length, 2);
  assert.ok(both.every(r => r.id === messageId && r.thread));
  assert.equal(both.filter(r => r.other && r.text === '你好，已收到。').length, 1);
  assert.equal(both.filter(r => !r.other && r.text === '继续讨论回归测试。').length, 1);
  note('same-DM-and-topic-ids-two-Bots-two-apps-dedup-wrong-mention-ignored');

  await openSession(peer.sessionId);
  await wait('only the second Bot DM and topic', async () => await dm.count() === 1 && await topic.count() === 1);
  await dm.getByText('河流私信', { exact: true }).waitFor();
  await topic.getByText('河流话题', { exact: true }).waitFor();
  if (!await channelInput.isVisible()) await switchTo('dm');
  await channelInput.fill('河流接话');
  await channelInput.press('Enter');
  await wait('reply in second Bot original DM', () => local.replies.length >= 6);
  assert.equal(local.replies.length, 6);
  assert.ok(local.replies.slice(4).every(r => r.id === id && r.other && !r.thread));
  assert.deepEqual(local.replies.slice(4).map(r => r.text), ['【来自 DSH】\n河流接话', '继续讨论回归测试。']);
  await dm.last().getByText('河流接话', { exact: true }).waitFor();
  assert.equal(await dm.count(), 2);
  assert.equal(await topic.count(), 1);
  await openSession(primary.sessionId);
  await wait('first Bot retains only its own channels', async () => await dm.count() === 4 && await topic.count() === 2);
  await topic.last().getByText('鸢尾话题', { exact: true }).waitFor();
  const messages = await page.locator('[data-channel-scope]').allInnerTexts();
  assert.doesNotMatch(messages.join(' '), /河流私信|河流接话|河流话题|点名另一位/);
  note('continuation-returns-to-second-Bot-only-original-main-intact');
}
