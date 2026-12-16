export interface ChatSearch {
  doc?: string;
  /** Knowledge bases switched on, comma-separated; absent = all of the chat's workspace. */
  kb?: string;
}

const UUID = /^[0-9a-f-]{36}$/i;

/** `?doc=<draftId>` opens a draft next to the chat (S23); `?kb=<id>,<id>` narrows the chat to knowledge bases. */
export const validateChatSearch = (s: Record<string, unknown>): ChatSearch => {
  const kb = typeof s.kb === 'string' ? s.kb.split(',').filter((x) => UUID.test(x)) : [];
  return {
    doc: typeof s.doc === 'string' && UUID.test(s.doc) ? s.doc : undefined,
    kb: kb.length ? kb.join(',') : undefined,
  };
};
