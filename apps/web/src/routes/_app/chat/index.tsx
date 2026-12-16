import { createFileRoute, retainSearchParams } from '@tanstack/react-router';
import { ChatView } from '@/components/chat/chat-view';
import { validateChatSearch, type ChatSearch } from '@/lib/chat-search';

export const Route = createFileRoute('/_app/chat/')({
  validateSearch: validateChatSearch,
  // The knowledge base choice stays when the chat moves between new chat, chat and draft.
  search: { middlewares: [retainSearchParams<ChatSearch>(['kb'])] },
  component: NewChat,
});

function NewChat() {
  const { doc, kb } = Route.useSearch();
  return <ChatView key="new" docId={doc} kb={kb} />;
}
