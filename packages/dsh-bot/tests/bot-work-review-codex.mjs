// Launched by the isolated fixture as a local, deterministic Codex app-server double.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
assert.ok(process.cwd().includes('/.dsh-dev/work-review-'));
const threadId = randomUUID();
let previous;
const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
const event = (method, data) => send({ method, params: { threadId, ...data } });
const track = text => appendFileSync('turns.txt', `${text}\n`);
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  const reply = result => send({ id, result });
  switch (method) {
    case 'initialized': return;
    case 'initialize': return reply({});
    case 'account/read': return reply({ account: { type: 'chatgpt', email: 'fixture@example.invalid' } });
    case 'config/read': return reply({ config: {} });
    case 'mcpServerStatus/list': return reply({ data: [] });
    case 'thread/start': return reply({ thread: { id: threadId, ephemeral: true }, model: 'fixture',
      modelProvider: 'openai', cwd: params.cwd, sandbox: { type: 'readOnly', networkAccess: false }, approvalPolicy: 'never' });
    case 'turn/start': {
      assert.equal(params.threadId, threadId);
      const turnId = randomUUID();
      const text = params.input[0].text;
      track(text);
      reply({ turn: { id: turnId, status: 'inProgress' } });
      if (text === 'HOLD') return;
      if (text.startsWith('remember ')) previous = text.slice(9);
      if (process.cwd().includes('/.dsh-dev/work-review-journey-')) {
        assert.doesNotMatch(text, /DSHONLY|来自飞书的接话|来自客户端的接话|请整理回归清单|退出后不可访问|DSH-[A-F0-9]{12}/);
        if (text.endsWith('remember CODEXONLY')) {
          assert.match(text, /"previousCompletedRounds":\[\]/);
          previous = 'CODEXONLY';
        }
        const tag = [...text.matchAll(/JA-[A-Z]+/g)].at(-1)?.[0];
        if (tag) {
          assert.doesNotMatch(text, /CODEXONLY/);
          previous = tag;
        }
      }
      setTimeout(() => {
        event('item/completed', { turnId, item: { type: 'agentMessage', phase: 'final_answer', text: `TURN_RECEIPT ${previous}` } });
        event('turn/completed', { turn: { id: turnId, status: 'completed' } });
      }, 40);
      return;
    }
    case 'turn/interrupt':
      track('interrupt');
      reply({});
      return event('turn/completed', { turn: { id: params.turnId, status: 'interrupted' } });
    default: throw Error(`Unexpected call ${method}`);
  }
});
