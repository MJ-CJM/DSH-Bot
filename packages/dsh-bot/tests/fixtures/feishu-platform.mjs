// Minimal Feishu endpoint fixture. The real SDK decodes the binary event and
// the real dsh-im Realtime consumer signs and checks the reply route.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';

const clientConfig = { PingInterval: 5, ReconnectCount: 1, ReconnectInterval: 1, ReconnectNonce: 1 };
// The SDK sends a protobuf control frame, distinct from WebSocket-level ping/pong.
const pingHeader = Buffer.from([10, 4, ...Buffer.from('type'), 18, 4, ...Buffer.from('ping')]);
function frame(event, n, control = false) {
  const varint = (value) =>
    value < 128 ? [value] : [(value & 127) | 128, ...varint(Math.floor(value / 128))];
  function field(tag, content) {
    const bytes = Buffer.from(content);
    return [tag, ...varint(bytes.length), ...bytes];
  }
  const attrs = control
    ? { type: 'pong' }
    : { type: 'event', message_id: event.header.event_id, trace_id: 'fixture', sum: '1', seq: '0' };
  const headers = Object.entries(attrs).flatMap(([k, v]) => field(42, [...field(10, k), ...field(18, v)]));
  return Buffer.from([
    8,
    ...varint(n),
    16,
    ...varint(n),
    24,
    1,
    32,
    control ? 0 : 1,
    ...headers,
    ...field(66, JSON.stringify(event)),
  ]);
}
export async function platform({ helpId } = {}) {
  const modelCalls = [],
    reactions = [],
    helpReplies = [],
    routes = [],
    replies = [],
    errors = [],
    incoming = new Map(),
    sockets = new Map();
  const appId = 'cli_0123456789abcdef',
    otherId = 'cli_9876543210abcdef',
    bot = `ou_${'b'.repeat(32)}`,
    otherBot = `ou_${'c'.repeat(32)}`,
    actor = `ou_${'a'.repeat(32)}`;
  let sequence = 0,
    acks = 0,
    heartbeats = 0,
    connections = 0,
    port;
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, 'http://127.0.0.1').pathname;
      routes.push(`${req.method} ${path}`);
      const data = [];
      for await (const chunk of req) data.push(chunk);
      // Two tenants can contain the same sender, chat and message identifiers.
      // Choose the synthetic account by its credentials, never by message id.
      const other =
        req.headers.authorization === 'Bearer synthetic-other' ||
        ((path.includes('/auth/v3/') || path === '/callback/ws/endpoint') &&
          Buffer.concat(data).toString().includes(otherId));
      const token = other ? 'synthetic-other' : 'synthetic-local';
      const ok = (body) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 0, msg: 'ok', ...body }));
      };
      if (path === '/v1/chat/completions') {
        const request = JSON.parse(Buffer.concat(data).toString());
        assert.equal(request.model, 'computer-fixture');
        const last = request.messages.findLast((m) => m.role === 'user');
        const job = JSON.parse(last.content.split('\n').at(-1));
        modelCalls.push({ time: Date.now(), task: job.task, feedback: job.receipt?.code });
        const slow = job.task.includes('停止演练');
        const plan =
          job.task === '用你的电脑算一下 17 加 25，保存到 result.txt。'
            ? {
                language: 'python',
                reason: 'Compute and verify a saved value',
                packages: [],
                outputs: ['result.txt'],
                script:
                  'from pathlib import Path\np = Path("result.txt")\np.write_text(str(sum([17,25])))\nassert int(p.read_text()) - 25 == 17\nprint(p.read_text())',
              }
            : {
                language: 'python',
                reason: 'Validate CSV rows using pytest',
                packages: slow ? [] : [{ kind: 'python', name: 'pytest', version: '8.3.5' }],
                outputs: slow ? [] : ['tests.txt'],
                script: slow
                  ? 'import time\ntime.sleep(25)\nprint("late")'
                  : 'import csv,io,pytest,contextlib,pathlib\nrows=list(csv.reader(io.StringIO("label\\na\\n\\nb\\n")))[1:]\n' +
                    'def nonempty(rows): return len(' +
                    (job.receipt?.code === 1 ? '[v for v in rows if v]' : 'rows') +
                    ')\n' +
                    'count=nonempty(rows)\n' +
                    'pathlib.Path("test_local.py").write_text(f"def test_blank(): assert {count} == 2\\ndef test_one(): assert {nonempty([[1]])} == 1\\ndef test_empty(): assert {nonempty([])} == 0\\n")\n' +
                    'buf=io.StringIO()\nwith contextlib.redirect_stdout(buf):\n    status=pytest.main(["-q","-p","no:cacheprovider","test_local.py"])\n' +
                    'pathlib.Path("tests.txt").write_text(buf.getvalue())\nprint(count)\nraise SystemExit(status)',
              };
        return ok({ choices: [{ message: { content: JSON.stringify(plan) } }] });
      }
      if (path.startsWith('/open-apis/application/v7/app_slash_commands'))
        return ok({ data: { items: [], has_more: false } });
      if (path.includes('/auth/v3/'))
        return ok({ tenant_access_token: token, app_access_token: token, expire: 7200 });
      if (path.endsWith('/bot/v3/info/') || path.endsWith('/bot/v3/info'))
        return ok({
          bot: { app_name: 'Local QA', activate_status: 1, open_id: other ? otherBot : bot },
        });
      if (path === '/callback/ws/endpoint')
        return ok({
          data: {
            URL: `ws://127.0.0.1:${port}/ws?device_id=${other ? 'other' : 'fixture'}&service_id=1`,
            ClientConfig: clientConfig,
          },
        });
      const reaction = path.match(/^\/open-apis\/im\/v1\/messages\/(om_[a-z0-9]+)\/reactions(?:\/([^/]+))?$/);
      if (helpId && reaction) {
        const [, messageId, removalId] = reaction;
        assert.ok(incoming.has(other ? `other:${messageId}` : messageId));
        if (req.method === 'DELETE') {
          assert.ok(reactions.some((entry) => entry.id === removalId && entry.messageId === messageId));
          reactions.push({ messageId, action: 'DELETE' });
          return ok({ data: {} });
        }
        assert.equal(req.method, 'POST');
        assert.equal(removalId, undefined);
        const action = JSON.parse(Buffer.concat(data).toString()).reaction_type.emoji_type;
        const id = `reaction${reactions.length + 1}`;
        reactions.push({ id, messageId, action });
        return ok({ data: { reaction_id: id } });
      }
      const [, id, reply] = path.match(/^\/open-apis\/im\/v1\/messages\/(om_[a-z0-9]+)(\/reply)?$/) ?? [];
      if (id) {
        const key = other ? `other:${id}` : id;
        assert.ok(incoming.has(key));
        if (req.method === 'GET' && !reply) return ok({ data: { items: [incoming.get(key)] } });
        assert.equal(req.method, 'POST');
        assert.equal(reply, '/reply');
        const payload = JSON.parse(Buffer.concat(data).toString());
        assert.equal(payload.msg_type, 'text');
        if (helpId && id === helpId) {
          helpReplies.push(payload.msg_type);
          return ok({ data: { message_id: `om_${randomUUID().replaceAll('-', '')}` } });
        }
        replies.push({ id, other, text: JSON.parse(payload.content).text, thread: payload.reply_in_thread });
        return ok({ data: { message_id: `om_${replies.length}` } });
      }
      errors.push(path);
      res.writeHead(404).end();
    } catch (e) {
      errors.push(String(e));
      res.writeHead(400).end();
    }
  });
  const ws = new WebSocketServer({ server, path: '/ws' });
  ws.on('connection', (socket, request) => {
    sockets.set(socket, new URL(request.url, 'http://127.0.0.1').searchParams.get('device_id') === 'other');
    socket.on('close', () => sockets.delete(socket));
    connections++;
    socket.on('message', bytes => {
      if (Buffer.from(bytes).includes(pingHeader)) {
        heartbeats++;
        socket.send(frame(clientConfig, 0, true));
      } else {
        acks++;
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  port = server.address().port;
  function send(text, { group = false, mention = group, wrongMention = false, thread, messageId, other = false, stranger = false } = {}) {
    const sender = stranger ? `ou_${'f'.repeat(32)}` : actor;
    const targets = [...sockets].filter(([, isOther]) => isOther === other);
    assert.equal(targets.length, 1);
    const id = messageId ?? `om_${randomUUID().replaceAll('-', '')}`;
    const at = String(Date.now()),
      content = JSON.stringify({ text: (mention ? '@_user_1 ' : '') + text });
    const chat = `oc_${(group ? '2' : '1').repeat(32)}`;
    const message = {
      message_id: id,
      create_time: at,
      chat_id: chat,
      chat_type: group ? 'group' : 'p2p',
      message_type: 'text',
      content,
      mentions: mention ? [{ id: { open_id: other !== wrongMention ? otherBot : bot }, key: '@_user_1', name: 'Local QA' }] : [],
      ...(thread ? { thread_id: thread } : {}),
    };
    incoming.set(other ? `other:${id}` : id, {
      ...message,
      sender: { sender_type: 'user', id_type: 'open_id', id: sender },
      body: { content },
    });
    const event = {
      schema: '2.0',
      header: {
        event_id: randomUUID(),
        event_type: 'im.message.receive_v1',
        create_time: at,
        app_id: other ? otherId : appId,
        tenant_key: 'local',
      },
      event: {
        sender: {
          sender_id: { open_id: sender },
          sender_name: 'Test user',
          sender_type: 'user',
          tenant_key: 'local',
        },
        message,
      },
    };
    for (const [socket] of targets) socket.send(frame(event, ++sequence));
    return id;
  }
  return {
    send,
    port,
    appId,
    otherId,
    actor,
    modelCalls,
    reactions,
    helpReplies,
    replies,
    routes,
    errors,
    incoming,
    get received() {
      return acks + heartbeats;
    },
    get heartbeats() {
      return heartbeats;
    },
    get connections() {
      return connections;
    },
    disconnect() {
      assert.equal(sockets.size, 1);
      for (const socket of sockets.keys()) socket.terminate();
    },
    get connected() {
      return sockets.size;
    },
    async close() {
      for (const s of sockets.keys()) s.terminate();
      ws.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
