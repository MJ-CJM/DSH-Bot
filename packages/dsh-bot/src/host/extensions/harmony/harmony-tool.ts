import { registeredTool } from '../../data-flow/tool-definition.js';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import { z } from 'zod';
import en from '../../../../locale/en.json' with { type: 'json' };
import { OperationError } from '../../common/operations.js';
import type { HarmonyWork } from './harmony-run.js';
import { hasAssignmentFileTool } from '../../supergroup/workspace-files.js';

export const HARMONY_TOOL = 'bot_harmony_verify';
const registered = new WeakMap<Agent, { definition: ToolDefinition; active(): boolean }>();
const request = z.strictObject({ action: z.enum(['build', 'verify']) });

export function ownsHarmonyTool(agent: Agent, name: string) {
  const grant = registered.get(agent);
  return name === HARMONY_TOOL && !!grant?.active() && hasAssignmentFileTool(agent, 'write') &&
    registeredTool(agent, name) === grant.definition;
}

export function registerHarmonyTool(agent: Agent, work: HarmonyWork,
  scope: { active(): boolean; signal: AbortSignal; check(): Promise<void> }) {
  const definition = defineTool({
    name: HARMONY_TOOL, description: en.tools['bot_harmony_verify.description'],
    parameters: { action: { type: 'string', required: true, enum: work.deviceAllowed ? ['build', 'verify'] : ['build'],
      description: en.tools['bot_harmony_verify.action'] } },
    output: { schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(_args, exec) {
      if (exec.agent !== agent || exec.parent !== undefined || !ownsHarmonyTool(agent, exec.name))
        throw new OperationError('approval-denied');
      return JSON.parse(JSON.stringify(await work.execute(request.parse(exec.arguments).action, {
        signal: AbortSignal.any([exec.signal, scope.signal]),
        check: async () => {
          await scope.check();
          if (!ownsHarmonyTool(agent, exec.name)) throw new OperationError('approval-denied');
        },
      })));
    },
  });
  const release = agent.ctx.tools.register(definition);
  registered.set(agent, { definition, active: scope.active });
  return () => { registered.delete(agent); release(); };
}
