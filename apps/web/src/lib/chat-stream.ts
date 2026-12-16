import type { ChatRequest, Citation } from '@yacrag/shared';
import { apiFetch } from './api';
import { defineMessages, msg } from './i18n';

const M = defineMessages({
  de: { noResponse: 'Keine Antwort vom Server' },
  en: { noResponse: 'No response from the server' },
});

export type ChatStreamEvent =
  | { type: 'start'; chatId: string }
  | { type: 'citations'; citations: Citation[] }
  | { type: 'search'; query: string }
  | { type: 'delta'; text: string }
  | { type: 'done'; messageId: string }
  | { type: 'error'; message: string };

/** The chunks of the AI SDK UI message stream (protocol v1) the chat sends; others are ignored. */
type Chunk =
  | { type: 'start'; messageMetadata?: { chatId?: string } }
  | { type: 'data-citations'; data: Citation[] }
  | { type: 'tool-input-available'; toolName: string; input: { query?: string } }
  | { type: 'text-delta'; delta: string }
  | { type: 'finish'; messageMetadata?: { messageId?: string } }
  | { type: 'error'; errorText: string }
  | { type: string };

function toEvent(c: Chunk): ChatStreamEvent | null {
  switch (c.type) {
    case 'start': {
      const chatId = (c as { messageMetadata?: { chatId?: string } }).messageMetadata?.chatId;
      return chatId ? { type: 'start', chatId } : null;
    }
    case 'data-citations':
      return { type: 'citations', citations: (c as { data: Citation[] }).data };
    case 'tool-input-available': {
      const t = c as { toolName: string; input: { query?: string } };
      return t.toolName === 'search' ? { type: 'search', query: t.input.query ?? '' } : null;
    }
    case 'text-delta':
      return { type: 'delta', text: (c as { delta: string }).delta };
    case 'finish': {
      const messageId = (c as { messageMetadata?: { messageId?: string } }).messageMetadata?.messageId;
      return messageId ? { type: 'done', messageId } : null;
    }
    case 'error':
      return { type: 'error', message: (c as { errorText: string }).errorText };
    default:
      return null;
  }
}

/** One SSE block: its `data:` lines as a chunk; `[DONE]` ends the stream. */
function parseBlock(block: string): Chunk | 'done' | null {
  const data = block
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).replace(/^ /, ''))
    .join('\n');
  if (!data) return null;
  if (data === '[DONE]') return 'done';
  try {
    return JSON.parse(data) as Chunk;
  } catch {
    return null;
  }
}

/**
 * Asks a question and yields the answer's events as they arrive. The server sends an AI SDK UI message stream
 * (SSE); `EventSource` cannot POST, so the response body is read and split by hand.
 */
export async function* streamChat(req: ChatRequest, signal?: AbortSignal): AsyncGenerator<ChatStreamEvent> {
  const res = await apiFetch('/api/chat', { method: 'POST', body: req, signal });
  if (!res.body) throw new Error(msg(M).noResponse);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value.replace(/\r\n/g, '\n');
    let idx: number;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const chunk = parseBlock(buf.slice(0, idx));
      buf = buf.slice(idx + 2);
      if (chunk === 'done') return;
      const ev = chunk && toEvent(chunk);
      if (ev) yield ev;
    }
  }
  const last = buf.trim() ? parseBlock(buf) : null;
  const ev = last && last !== 'done' ? toEvent(last) : null;
  if (ev) yield ev;
}
