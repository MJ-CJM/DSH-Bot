import type { Agent } from '@deepseek-ai/dsh-agent';
import { PERSONA_PREFIX_SECTION, PERSONA_SUFFIX_SECTION } from '@deepseek-ai/dsh-system-prompt';
import type { BotRecord } from '../shared/schema.js';
import { DshBotError } from './errors.js';

type Persona = BotRecord['persona'];
const workVariable = 'dsh_bot_work_instructions';

// DSH 0.4 admits section changes as separate messages. A history reset
// removes those deltas, but the Host still remembers the last admission.
// Date the new contribution with the durable reset, never the current step.
// Only the retained head and notice are consulted, never erased content.
function afterReset(agent: Agent, text: string, section: string) {
  const session = agent.session;
  const [first, next] = session?.surface?.nodes ?? [];
  if (first === undefined || next === undefined) return text;
  const notice = session.eventAt(next);
  if (notice?.type !== 'user/message' || notice.data.source?.kind !== 'dsh-bot-memory-forget' ||
      !notice.surfaceOp || notice.surfaceOp === 'append' || notice.surfaceOp.op !== 'replace') return text;
  const head = session.eventAt(first);
  if (head?.type !== 'system/message') return text;
  const source = head.data.message.source;
  if (source.kind !== 'system-prompt' || !('sections' in source) || !Array.isArray(source.sections)) return text;
  if (!text && !source.sections.some(item => item?.name === section && item.contentIndex !== undefined)) return text;
  const reset = new Date(notice.time).toISOString();
  return `History cleared at ${reset}.\n${text}`;
}

/** Shadow the preset's public persona slots in the narrower Agent scope.
 * Only committed persona prose is refreshed; models, tools and permissions stay
 * with their original generation. A step already sent to a provider is immutable.
 */
export function installLivePersona(agent: Agent, read: () => Persona | undefined,
  subscribe: (changed: () => void) => () => void,
  readMainInstructions?: () => string | undefined) {
  let current: Persona | undefined;
  const releases: Array<() => void> = [];
  let disposed = false;
  let updateError: unknown;
  const clear = () => { for (const off of releases.splice(0).reverse()) off(); };
  const register = (persona: Persona) => {
    try {
      // Variable values are inserted once, so Markdown examples such as {{ticket_id}} stay literal.
      // Keeping this in the persona slot also works when the Bot uses a complete system prompt.
      if (readMainInstructions) releases.push(agent.ctx.systemPrompt.variable(workVariable, ({ scope }) => {
        const instructions = scope === agent ? readMainInstructions() : undefined;
        return instructions ? `## Bot work instructions\n${instructions}\n\n` : '';
      }));
      releases.push(agent.ctx.systemPrompt.section({
        name: PERSONA_PREFIX_SECTION,
        order: agent.ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
        text: ({ scope }) => {
          if (updateError) throw updateError;
          if (scope !== agent) return persona.prefix;
          const text = readMainInstructions?.() ? `{{${workVariable}}}${persona.prefix}` : persona.prefix;
          return afterReset(agent, text, PERSONA_PREFIX_SECTION);
        },
        ...(persona.complete ? { complete: true } : {}),
      }));
      releases.push(agent.ctx.systemPrompt.section({
        name: PERSONA_SUFFIX_SECTION,
        order: agent.ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX'),
        text: ({ scope }) => {
          if (updateError) throw updateError;
          const text = persona.suffix ?? '';
          return scope === agent ? afterReset(agent, text, PERSONA_SUFFIX_SECTION) : text;
        },
      }));
    } catch (error) { clear(); throw error; }
  };
  const apply = (next: Persona) => {
    if (current && current.prefix === next.prefix && current.suffix === next.suffix &&
      Boolean(current.complete) === Boolean(next.complete)) { updateError = undefined; return; }
    const previous = current;
    clear();
    current = undefined;
    try { register(next); current = { ...next }; updateError = undefined; }
    catch (error) {
      if (previous) { register(previous); current = previous; }
      throw error;
    }
  };
  const refresh = () => {
    if (disposed) throw new DshBotError('bot/unavailable', 'Bot persona context is unloading');
    const next = read();
    if (!next) throw new DshBotError('bot/unavailable', 'This Bot generation is no longer available');
    apply(next);
  };
  let offStep: () => void;
  let offChange: (() => void) | undefined;
  try {
    // AgentLoop assembles before pre-step. Refresh synchronously after a registry
    // commit, not in pre-step, so the very next assembly sees the new complete flag.
    offChange = subscribe(() => {
      if (disposed) return;
      try {
        const persona = read();
        if (!persona) return; // pre-step still rejects a retired generation.
        apply(persona);
      } catch (error) { updateError = error; }
    });
    // Register the listener before the first committed read: preset activation
    // and home/model setup may have awaited across a completed persona update.
    refresh();
    offStep = agent.ctx.on('agent/pre-step', async (_input, next) => {
      if (updateError) throw updateError;
      refresh();
      return next();
    }, { prepend: true });
  } catch (error) { offChange?.(); clear(); throw error; }
  return () => { if (disposed) return; disposed = true; offChange?.(); offStep(); clear(); };
}
