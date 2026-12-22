import { directedTask } from './codex-chat-task.js';
import type { GroupRecord } from './groups.js';

export function followsBot(group: Pick<GroupRecord,'modelSelection'|'memberModelSelections'>, memberId: string) {
  return !group.modelSelection && !group.memberModelSelections?.some(m => m.memberId === memberId);
}

/** Resolve the real member separately, using the normal group mention bindings. */
export function explicitEngineTask(text: string) {
  const match = /^[@＠][^\s,，:：@＠]+[\s,，:：]+([\s\S]+)$/iu.exec(text.trim());
  if (!match) return;
  return directedTask({ source: {kind:'user'}, content:[{type:'text',text:match[1]}] });
}

export function explicitCodexTask(text:string) {
  const task=explicitEngineTask(text);
  return task?.executor==='codex' ? task.text : undefined;
}
