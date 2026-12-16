/**
 * The unsent text of the chat input, kept per chat (and per workspace for a new chat) in the tab's sessionStorage,
 * so it is still there after clicking elsewhere and coming back. Sending clears it; closing the tab drops it.
 */
const PREFIX = 'kb.chat.input.';

/** Storage key of the input: an existing chat by its ID, a new chat by its workspace. */
export const chatInputKey = (chatId: string | undefined, workspaceId: string | null): string =>
  chatId ? `chat:${chatId}` : `new:${workspaceId ?? 'none'}`;

function store(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function loadChatInput(key: string): string {
  return store()?.getItem(PREFIX + key) ?? '';
}

export function saveChatInput(key: string, text: string): void {
  const s = store();
  if (!s) return;
  try {
    if (text.trim()) s.setItem(PREFIX + key, text);
    else s.removeItem(PREFIX + key);
  } catch {
    // Storage full or blocked: the text just is not kept.
  }
}
