import type { SessionEventLikeEntry } from '@deepseek-ai/dsh-api-session-controller/client';
import type { ChatNode, ChatSnapshot, ToolCallBlock } from '@deepseek-ai/dsh-client-ui-chat/client';

/**
 * Native structured tool-error codes that mean access or approval prevented
 * the call. APPROVAL_REJECTED does not distinguish a human decision from a
 * policy rejection, so presentation must not attribute it to a user click.
 * Shell/process failures carry no structured code and are deliberately not
 * guessed from text.
 */
export const PERMISSION_DENIAL_CODES: ReadonlySet<string> = new Set(['FS_SANDBOX_DENIED', 'AUTO_REVIEW_DENIED', 'APPROVAL_REJECTED']);

const denied = (block: ToolCallBlock): boolean =>
  ('kind' in block && block.kind === 'tool-result' && block.isError && PERMISSION_DENIAL_CODES.has(block.error?.code ?? ''))
  || block.subCalls.some(denied);

/**
 * Whether a member's native Chat projection holds a settled tool call (or PTC
 * subcall) rejected by access or approval controls.
 * @param snapshot - the child Session's native Chat projection.
 * @returns true when at least one such denial is loaded.
 */
export function hasPermissionDenial(snapshot: ChatSnapshot | undefined): boolean {
  return (snapshot?.nodes.values() ?? []).some(node =>
    node.kind === 'tool-call' && denied((node as ChatNode<'tool-call'>).data.root));
}

/** Some hosts retain a child event window without mounting native Chat.
 * Only consider structured receipts for this delivery, never streamed text. */
export function hasPermissionEvent(entries: readonly SessionEventLikeEntry[], inputId?: string) {
  let active = !inputId;
  for (const { event } of entries) {
    if (!active && event.type === 'user/message' && event.data.id === inputId) active = true;
    if (active && event.type === 'tool/result' && event.data.message.isError &&
        PERMISSION_DENIAL_CODES.has(event.data.error?.code ?? '')) return true;
  }
  return false;
}
