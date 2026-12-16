import { beforeEach, describe, expect, it } from 'vitest';
import { chatInputKey, loadChatInput, saveChatInput } from './chat-input';

describe('chat input kept while clicking elsewhere', () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    const sessionStorage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    };
    Object.assign(globalThis, { window: { sessionStorage } });
  });

  it('keeps the text per chat and per workspace for a new chat', () => {
    expect(chatInputKey('c1', 'w1')).toBe('chat:c1');
    expect(chatInputKey(undefined, 'w1')).toBe('new:w1');
    saveChatInput(chatInputKey('c1', 'w1'), 'Wie beantrage ich');
    saveChatInput(chatInputKey(undefined, 'w1'), 'Neue Frage');
    expect(loadChatInput('chat:c1')).toBe('Wie beantrage ich');
    expect(loadChatInput('new:w1')).toBe('Neue Frage');
    expect(loadChatInput('new:w2')).toBe('');
  });

  it('forgets empty text', () => {
    saveChatInput('chat:c1', 'x');
    saveChatInput('chat:c1', '  ');
    expect(loadChatInput('chat:c1')).toBe('');
  });
});
