import '../../../scripts/deepening/network-guard.mjs';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { LoopbackAdapter } from './deepening/loopback-adapter.mjs';

// Instrument only the product in the disposable, audited installation. The DSH
// services, credential-free handshakes, persisted choices and UI are exercised
// together. Nothing looks up the user's CLI, API configuration or profile.
const home = process.env.DSH_HOME;
assert.ok(home?.includes('/.dsh-dev/work-review-engines-') && home.endsWith('/home'));
const product = (file) =>
  import(
    pathToFileURL(join(home, 'profiles/b4-browser/node_modules/dsh-botgroup/lib/host/external-dispatch', file)).href
  );
const { CodexRuntimeResolver } = await product('runtime.js');
const { ProductDirectory } = await product('products.js');
const { ExternalDispatch } = await product('service.js');

export const name = 'engine-switch-fixture';
export const inject = ['sessions', 'llm', 'dshBots', 'sessionController'];
export function apply(ctx, { outputDir, endpoint, suite }) {
  assert.equal(suite, 'engine-switch');
  assert.equal(process.env.DSH_HOME, join(outputDir, 'home'));
  assert.ok(outputDir.includes('/.dsh-dev/work-review-'));
  const file = (name) => join(outputDir, name);
  ctx.effect(() => {
    const abort = new AbortController();
    const restore = [];
    const replace = (obj, k, fn) => {
      const old = obj[k];
      obj[k] = fn;
      restore.push(() => {
        obj[k] = old;
      });
    };
    const target = new URL(endpoint);
    assert.equal(target.hostname, '127.0.0.1');
    assert.ok(process.env.DP_MOCK_PORT);
    target.port = process.env.DP_MOCK_PORT;
    const adapter = new LoopbackAdapter(target.href);
    const remove = ctx.llm.registerAdapter(['dp-loopback'], adapter);
    const codex = ['local', 'bundled'].map((source) => ({
      source,
      version: '0.153.4',
      location: `Offline · ${source}`,
      entry: file('fixture.cjs'),
      generation: `${source}-runtime-1`,
      mode: 'never',
    }));
    const options = [
      { auth: 'cli', model: 'sonnet', option: 'cli-sonnet', preferred: true },
      { auth: 'api', model: 'haiku', option: 'api-haiku', preferred: true },
      { auth: 'api', model: 'sonnet', option: 'api-sonnet', preferred: false },
    ];
    if (existsSync(file('drop-model'))) options.pop();
    const products = [
      {
        engine: 'claude-code',
        status: 'ready',
        login: 'api',
        version: 'test',
        options,
        defaultModel: 'haiku',
        project: false,
        write: false,
        group: false,
      },
    ];
    replace(CodexRuntimeResolver.prototype, 'discover', async () => {});
    replace(CodexRuntimeResolver.prototype, 'view', () => ({
      runtimes: codex.map(({ source, location, version }) => ({ source, version, location })),
      products,
    }));
    replace(CodexRuntimeResolver.prototype, 'get', (source) => codex.find((c) => c.source === (source ?? 'local')));
    replace(ProductDirectory.prototype, 'get', (engine, option) => {
      const item = options.find((i) => i.option === option);
      if (engine !== 'claude-code' || !item) return;
      return {
        engine,
        model: item.model,
        mode: 'never',
        source: 'local',
        location: 'offline',
        version: '1',
        generation: item.option,
        entry: { file: file('stub-claude'), stamp: 'checked', version: '1', valid: () => true },
        profile: {
          auth: item.auth,
          identity: `synthetic-${item.auth}`,
          key: () => 'offline-test-only',
          valid: () => true,
        },
      };
    });
    const request = ExternalDispatch.prototype.request;
    replace(ExternalDispatch.prototype, 'request', async function (bot, op) {
      try {
        const page = await request.call(this, bot, op);
        if (op.op !== 'list') {
          const {
            directory,
            option,
            op: kind,
            source,
            engine,
            access,
            useSavedModel,
            choice,
            includeInstructions,
            includeRole,
          } = op;
          appendFileSync(
            file('events.jsonl'),
            `${JSON.stringify({
              kind,
              engine,
              source,
              option,
              directory,
              access,
              useSavedModel,
              choice,
              includeRole,
              includeInstructions,
              model: page.chat?.model,
              defaults: page.engineDefaults,
              bound: !!page.preference,
              privateCalls: adapter.count,
            })}\n`
          );
        }
        return page;
      } catch (error) {
        appendFileSync(file('errors.log'), `${op.op} ${String(error)} ${error.stack}\n`);
        throw error;
      }
    });
    const init = async () => {
      const registry = ctx.dshBots;
      await registry.waitUntilReady();
      let prior = true;
      const bot = await registry.get('engines').catch(() => {
        prior = false;
        return registry.create({
          id: 'engines',
          name: 'Studio',
          template: 'minimal',
          model: { provider: 'dp-loopback', model: 'fixture' },
        });
      });
      for (let i = 0; i < 200 && !registry.mainSessions; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      const { sessionId } = await registry.openConversation(bot.id);
      const { agent } = await ctx.sessionController.resolveAgent(sessionId);
      if (!prior) {
        agent.followup(
          createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Offline project' }] })
        );
        await agent.whenIdle();
        await ctx.sessions.flush(agent.session);
      }
      const cwd = agent.ctx.get('workingDirectory').get(agent.session);
      let sibling;
      if (existsSync(file('drop-model'))) {
        const other = await registry.create({
          id: 'other',
          name: 'Notes',
          template: 'minimal',
          model: { provider: 'dp-loopback', model: 'fixture' },
        });
        const second = await registry.openConversation(other.id);
        const { agent: another } = await ctx.sessionController.resolveAgent(second.sessionId);
        another.followup(
          createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Other project' }] })
        );
        await another.whenIdle();
        await ctx.sessions.flush(another.session);
        sibling = { sessionId: second.sessionId, cwd: another.ctx.get('workingDirectory').get(another.session) };
        assert.notEqual(sibling.sessionId, sessionId);
        assert.notEqual(sibling.cwd, cwd);
      }
      await writeFile(
        file('ready.json'),
        JSON.stringify({ sessionId, prior, cwd, botId: bot.id, requests: adapter.count, sibling })
      );
      if (!abort.signal.aborted) console.log('B4_WEB_READY');
    };
    const starting = init().catch((error) => {
      console.warn(error.stack);
      console.log('B4_WEB_FAILED');
    });
    return async () => {
      abort.abort();
      await starting;
      for (const cancel of restore.reverse()) cancel();
      remove();
    };
  });
}
