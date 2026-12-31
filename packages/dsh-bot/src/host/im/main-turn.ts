import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-commands';
import { syncCommand } from '../../shared/channel-chat.js';
import { ensureMainVisible } from '../main-presence.js';
import { assertAllowed } from './contract.js';

// A public, log-only command gives a channel exchange its position in the
// Bot's real conversation. No user prompt, assistant turn, or tool invocation
// enters the native agent. The server alone can mint a display marker.
const writes = new WeakMap<AbortSignal, { agent: Agent; key: string; check(): void }>();
const marker = (key: string) => `${syncCommand}:${key}`;

export function registerChannelTurns(ctx: Context) {
  ctx.inject(['commands'], (scope) => {
    scope.effect(
      () =>
        scope.commands.register({
          name: syncCommand,
          description: 'Display a linked message / 显示已关联的通道消息',
          recordInput: false,
          handler({ agent, signal, rawInput }) {
            const slot = writes.get(signal);
            if (!slot || slot.agent !== agent || rawInput !== ` ${slot.key}`)
              return { kind: 'error', text: 'Open the Bot conversation / 请打开 Bot 会话' };
            slot.check();
            return { kind: 'success', text: marker(slot.key) };
          },
        }),
      'dsh-bot: channel main conversation command'
    );
  });
}

export async function appendChannelTurn(
  ctx: Context,
  agent: Agent,
  key: string,
  check: () => void,
  onNew: () => void
) {
  const find = () =>
    agent.session.snapshotEvents().find((e) => e.type === 'command/done' && e.data.text === marker(key));
  check();
  const initialized = await ensureMainVisible(agent, check, 'channel');
  check();
  const existing = find();
  // A failed flush can leave the marker visible in memory. Remember the
  // notification before writing, but publish only after a verified flush.
  if (initialized || !existing) onNew();
  if (!existing) {
    const commands = ctx.get('commands');
    assertAllowed(commands);
    const signal = new AbortController().signal;
    writes.set(signal, { agent, key, check });
    try {
      const out = await commands.execute(agent, `/${syncCommand} ${key}`, [], signal);
      assertAllowed(out?.result.kind === 'success' && find());
    } finally {
      writes.delete(signal);
    }
  }
  check();
  assertAllowed(await ctx.sessions.flush(agent.session));
  check();
}
