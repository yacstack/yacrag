import type { ChatEvent } from '@yacrag/services';
import type { Citation } from '@yacrag/shared';
import type { UIMessageChunk } from 'ai';

/** Metadata of the answer message: the chat (from `start`) and the stored message (at `finish`). */
export type ChatMessageMetadata = { chatId: string; messageId?: string };

/** Custom data parts: the sources of the answer, replaced in place (same `id`) whenever they grow. */
export type ChatDataTypes = { citations: Citation[] };

export type ChatChunk = UIMessageChunk<ChatMessageMetadata, ChatDataTypes>;

const TEXT_ID = 'answer';

/**
 * The chat's events as AI SDK UI message stream chunks (protocol v1, as `useChat` and `readUIMessageStream` read it):
 * `start` with the chat ID, each search as a `search` tool call with its result, the sources as `data-citations`,
 * the answer as `text-start`/`text-delta`/`text-end`, then `finish` with the message ID, or `error`.
 */
export async function* toUIMessageChunks(events: AsyncIterable<ChatEvent>): AsyncGenerator<ChatChunk> {
  let chatId = '';
  let text = false;
  let searches = 0;
  for await (const ev of events) {
    if (ev.type === 'meta') {
      if (!chatId) {
        chatId = ev.chatId;
        yield { type: 'start', messageMetadata: { chatId: ev.chatId } };
      }
      yield { type: 'data-citations', id: 'citations', data: ev.citations };
    } else if (ev.type === 'search') {
      const toolCallId = `search-${++searches}`;
      yield { type: 'tool-input-available', toolCallId, toolName: 'search', input: { query: ev.query } };
      yield { type: 'tool-output-available', toolCallId, output: { hits: ev.hits } };
    } else if (ev.type === 'delta') {
      if (!text) {
        text = true;
        yield { type: 'text-start', id: TEXT_ID };
      }
      yield { type: 'text-delta', id: TEXT_ID, delta: ev.text };
    } else if (ev.type === 'done') {
      if (text) yield { type: 'text-end', id: TEXT_ID };
      yield { type: 'finish', finishReason: 'stop', messageMetadata: { chatId, messageId: ev.messageId } };
    } else {
      yield { type: 'error', errorText: ev.message };
    }
  }
}
