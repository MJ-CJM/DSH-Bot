import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess';
import { openCodexThread, type CodexThread } from './codex-thread.js';
import { ProjectSnapshot } from './project-snapshot.js';
import type { Runtime } from './runtime.js';
import { OperationError } from '../common/operations.js';
import type { DispatchAccess } from '../../shared/external-dispatch.js';

export type EngineThread = Pick<
  CodexThread,
  'id' | 'email' | 'model' | 'instructionSources' | 'closed' | 'validate' | 'waitForClose' | 'close' | 'readLimits'
> & {
  currentContext?(): { contextUsed: number; contextWindow: number } | undefined;
  send(...args: [...Parameters<CodexThread['send']>, authorizeWrite?: () => void]): ReturnType<CodexThread['send']>;
};
export interface EngineTimeouts {
  peerTextOnly?: boolean;
  chatMaxDurationMs?: number;
  chatInterruptTimeoutMs?: number;
}
export async function openEngineThread(
  runtime: Runtime,
  subprocess: SubprocessRuntime,
  cwd: string,
  model: string | undefined,
  timeout: number,
  access: DispatchAccess,
  options: EngineTimeouts,
  signal: AbortSignal,
): Promise<EngineThread> {
  if (!runtime.engine || runtime.engine === 'codex')
    return openCodexThread(runtime.entry, subprocess, cwd, model, timeout, access, options, signal);
  if (
    runtime.source !== 'local' ||
    typeof runtime.entry === 'string' ||
    !model ||
    runtime.model !== model ||
    (access !== 'read-only' && (!runtime.project?.editable || runtime.project.directory !== cwd)) ||
    !runtime.entry.valid()
  )
    throw new OperationError('approval-denied');
  const { openAgent } = await import('./local-agent.js');
  if (runtime.engine==='acp') {
    if(!runtime.acp||access!=='read-only')throw new OperationError('approval-denied');
    if(runtime.acp.live){
      const {restartableThread}=await import('./acp-recovery.js');
      const {entry,acp}=runtime;
      return restartableThread(s=>openAgent('acp',entry,subprocess,model,timeout,options,s,undefined,undefined,acp),
        signal,()=>entry.valid()&&!!acp.live?.valid());
    }
    if(runtime.acp.record.state!=='ready')throw new OperationError('approval-denied');
    return openAgent('acp',runtime.entry,subprocess,model,timeout,options,signal,undefined,undefined,runtime.acp);
  }
  const snapshot =
    runtime.project?.directory === cwd
      ? new ProjectSnapshot(runtime.project, access === 'workspace-write')
      : undefined;
  const thread = await openAgent(runtime.engine, runtime.entry, subprocess, model, timeout, options, signal,runtime.profile);
  if (!snapshot) return thread;
  return {
    ...thread,
    get closed() {
      return thread.closed;
    },
    get instructionSources() {
      return snapshot.sources;
    },
    async validate() {
      await thread.validate();
      snapshot.validate();
    },
    async send(text, cancel, before, progress, usage, received, authorizeWrite) {
      if (snapshot.write && !authorizeWrite) throw new OperationError('approval-denied');
      const result = await thread.send(snapshot.prompt(text), cancel, before, progress, usage, received);
      if (result.state !== 'completed') return result;
      await thread.validate();
      const output = snapshot.finish(result.output, () => {
        cancel.throwIfAborted();
        if (!authorizeWrite || thread.closed || typeof runtime.entry === 'string' || !runtime.entry.valid())
          throw new OperationError('conflict');
        authorizeWrite();
      });
      return { ...result, output };
    },
  };
}
