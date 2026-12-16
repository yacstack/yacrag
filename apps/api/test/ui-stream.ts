/** Reads an AI SDK UI message stream (SSE `data:` lines with JSON chunks, ended by `[DONE]`) as the tests need it. */
export function readUIStream(text: string) {
  const chunks = text
    .split('\n')
    .filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]')
    .map((l) => JSON.parse(l.slice(6)) as Record<string, unknown> & { type: string });
  const start = chunks.find((c) => c.type === 'start') as { messageMetadata: { chatId: string } } | undefined;
  const finish = chunks.find((c) => c.type === 'finish') as { messageMetadata: { messageId: string } } | undefined;
  return {
    chunks,
    chatId: start?.messageMetadata.chatId ?? '',
    messageId: finish?.messageMetadata.messageId ?? '',
    text: chunks.flatMap((c) => (c.type === 'text-delta' ? [c.delta as string] : [])).join(''),
    /** Every state of the sources, in order. */
    citations: chunks.flatMap((c) => (c.type === 'data-citations' ? [c.data as unknown[]] : [])),
    searches: chunks.flatMap((c) => (c.type === 'tool-input-available' ? [(c.input as { query: string }).query] : [])),
    error: (chunks.find((c) => c.type === 'error') as { errorText?: string } | undefined)?.errorText,
    terminated: text.trimEnd().endsWith('data: [DONE]'),
  };
}
