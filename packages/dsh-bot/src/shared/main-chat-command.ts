import type { Executor } from './external-dispatch.js';

/** DSH-owned log-only row for a Bot main chat turn; its body stays in the Bot's storage domain. */
export const mainChatCommand = 'dsh-bot-chat-turn';

/** The directory needs recency without copying a prompt or engine output into its index. */
export const mainChatActivity = (engine: Executor) => `[dsh-bot:chat:${engine}]`;
