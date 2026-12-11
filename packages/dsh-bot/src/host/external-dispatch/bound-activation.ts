import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SubagentProvider, SubagentRuntime } from '@deepseek-ai/dsh-subagent';
import { compatibleActivationSpec } from '../common/subagent-activation.js';
import { OperationError } from '../common/operations.js';

import type { DispatchAccess } from '../../shared/external-dispatch.js';
import type { SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess';

interface Admission {
  access?: DispatchAccess;
  operation: string;
  parent: Agent;
  target: SubagentProvider;
  directory: string;
  text: string;
  signal: AbortSignal;
  validate(): Promise<void>;
  beforeStart(): void;
}

const current = new AsyncLocalStorage<Admission>();

/** The verified Codex package launches its official wrapper through the Host spawn service.
 * Pin the sandbox for this process only, independent of the account's project defaults. */
export function codexSandboxSpec(spec: SubprocessSpawnSpec): SubprocessSpawnSpec {
  const approval = current.getStore();
  if (!approval?.access || approval.target.name !== 'codex' || approval.directory !== spec.cwd ||
      spec.argv.length !== 4 || spec.argv[2] !== 'app-server' || spec.argv[3] !== '--stdio')
    throw new OperationError('conflict');
  approval.signal.throwIfAborted();
  return { ...spec, argv: [...spec.argv,
    '-c', 'sandbox_mode=' + JSON.stringify(approval.access),
    '-c', 'sandbox_workspace_write.writable_roots=[]',
    '-c', 'sandbox_workspace_write.exclude_tmpdir_env_var=true',
    '-c', 'sandbox_workspace_write.exclude_slash_tmp=true',
    '-c', 'sandbox_workspace_write.network_access=false',
  ] };
}

/** Only the bound receiver gets the authorized directory and plaintext. Native lookup carries an opaque receipt. */
export async function startBoundActivation(ctx: Context, native: SubagentRuntime, admission: Admission) {
  const name = 'dsh-bot-dispatch-' + randomUUID();
  let consumed = false;
  let forwarded = false;
  const removed = new AbortController();
  const signal = AbortSignal.any([admission.signal, removed.signal]);
  const bridge: SubagentProvider = {
    name, inheritsParentContext: false, capabilities: admission.target.capabilities,
    async start(request) {
      if (current.getStore() !== admission || consumed || request.parent !== admission.parent ||
        request.prompt.length !== 1 || request.prompt[0]?.type !== 'text' || request.prompt[0].text !== admission.operation)
        throw new OperationError('conflict');
      consumed = true;
      await admission.validate();
      request.signal.throwIfAborted();
      signal.throwIfAborted();
      if (!admission.target.start || native.getProvider(name) !== bridge) throw new OperationError('conflict');
      admission.beforeStart();
      const run = await admission.target.start({ ...request, cwd: admission.directory, prompt: [{ type: 'text', text: admission.text }] });
      forwarded = true;
      return run;
    },
  };
  const unsubscribe = ctx.on('subagent/provider-removed', id => { if (id === name) removed.abort(); });
  let release: (() => void) | undefined;
  try {
    release = native.registerProvider(bridge);
    if (native.getProvider(name) !== bridge) throw new OperationError('conflict');
    const activation = await current.run(admission, () => native.startActivation(compatibleActivationSpec({
      provider: name, label: admission.target.name, delivery: 'caller', signal,
      request: { parent: admission.parent, cwd: tmpdir(), prompt: [{ type: 'text', text: admission.operation }] },
    })));
    if (!forwarded) {
      await activation.dispose();
      throw new OperationError('conflict');
    }
    return activation;
  } finally {
    unsubscribe();
    release?.();
  }
}
