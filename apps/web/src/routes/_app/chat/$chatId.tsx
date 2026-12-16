import { createFileRoute, retainSearchParams } from '@tanstack/react-router';
import { ChatView } from '@/components/chat/chat-view';
import { validateChatSearch, type ChatSearch } from '@/lib/chat-search';

export const Route = createFileRoute('/_app/chat/$chatId')({
  validateSearch: validateChatSearch,
  // The knowledge base choice stays when the chat moves between new chat, chat and draft.
  search: { middlewares: [retainSearchParams<ChatSearch>(['kb'])] },
  component: ChatPage,
});

function ChatPage() {
  const { chatId } = Route.useParams();
  const { doc, kb } = Route.useSearch();
  return <ChatView key={chatId} chatId={chatId} docId={doc} kb={kb} />;
}
