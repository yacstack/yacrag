import { queryOptions, useQuery } from '@tanstack/react-query';
import type { ChatModels, ChatSummary, KnowledgeBase, WikiPageSummary, WikiSpace } from '@yacrag/shared';
import { api } from './api';
import type { AuthConfig, DraftSummary, InstanceSettings, MeResponse, SourceCount, TagCount } from './types';
import { useWorkspace } from './workspace';
import { defineMessages, msg } from './i18n';

const M = defineMessages({
  de: { notSignedIn: 'Nicht angemeldet' },
  en: { notSignedIn: 'Not signed in' },
});

/** Query keys and fetchers shared by several screens. */
export const qk = {
  me: ['me'] as const,
  authConfig: ['auth-config'] as const,
  chats: (q?: string) => ['chats', q ?? ''] as const,
  chat: (id: string) => ['chat', id] as const,
  drafts: ['drafts'] as const,
  draft: (id: string, v?: number) => ['draft', id, v ?? 'latest'] as const,
  spaces: ['wiki-spaces'] as const,
  pages: (spaceId: string) => ['wiki-pages', spaceId] as const,
  settings: ['settings'] as const,
  sources: (ws: string[] = []) => ['sources', ...ws] as const,
  tags: (ws: string[] = []) => ['tags', ...ws] as const,
  kbs: ['kbs'] as const,
  chatModels: ['chat-models'] as const,
};

/** Models the chat offers and the default a new chat starts with (Einstellungen → Chat-Modelle). */
export const useChatModels = () =>
  useQuery({ queryKey: qk.chatModels, queryFn: () => api<ChatModels>('/api/chat/models'), staleTime: 60_000 });

/** Knowledge bases of the person's workspaces; with `workspaceId` only those of that workspace. */
export const useKbs = (workspaceId?: string | null) =>
  useQuery({
    queryKey: qk.kbs,
    queryFn: () => api<KnowledgeBase[]>('/api/kbs'),
    select: (list) => (workspaceId ? list.filter((k) => k.workspaceId === workspaceId) : list),
  });

export const meQuery = queryOptions({
  queryKey: qk.me,
  queryFn: () => api<MeResponse>('/api/me'),
  staleTime: 60_000,
  retry: false,
});

export const authConfigQuery = queryOptions({
  queryKey: qk.authConfig,
  queryFn: () => api<AuthConfig>('/api/auth/config'),
  staleTime: Infinity,
});

/** The signed-in person; only used below the authenticated layout, where it is loaded. */
export function useMe(): MeResponse {
  const { data } = useQuery(meQuery);
  if (!data) throw new Error(msg(M).notSignedIn);
  return data;
}

/**
 * The person's chats. With a workspace chosen in the top bar only chats started there; `all` returns every chat
 * (same request, shared cache), e.g. to count those that belong to no workspace.
 */
export const useChats = (q?: string, all = false) => {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: qk.chats(q),
    queryFn: () => api<ChatSummary[]>('/api/chats', { query: { q } }),
    select: (list) => (all || !workspaceId ? list : list.filter((c) => c.workspaceId === workspaceId)),
  });
};
/** The person's drafts ("Meine Dokumente"), filtered like `useChats`. */
export const useDrafts = (all = false) => {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: qk.drafts,
    queryFn: () => api<DraftSummary[]>('/api/drafts'),
    select: (list) => (all || !workspaceId ? list : list.filter((d) => d.workspaceId === workspaceId)),
  });
};
export const useSpaces = () => useQuery({ queryKey: qk.spaces, queryFn: () => api<WikiSpace[]>('/api/wiki/spaces') });
/** `live`: poll every 5 s (reading view), so pages others add or rename show up without reloading. */
export const usePages = (spaceId: string | undefined, live = false) =>
  useQuery({
    queryKey: qk.pages(spaceId ?? ''),
    queryFn: () => api<WikiPageSummary[]>(`/api/wiki/spaces/${spaceId}/pages`),
    enabled: Boolean(spaceId),
    refetchInterval: live ? 5_000 : false,
  });
/** Folder paths of a space (also empty ones); same key prefix as the pages, so invalidating pages refreshes them. */
export const useFolders = (spaceId: string | undefined, live = false) =>
  useQuery({
    queryKey: [...qk.pages(spaceId ?? ''), 'folders'],
    queryFn: () => api<string[]>(`/api/wiki/spaces/${spaceId}/folders`),
    enabled: Boolean(spaceId),
    refetchInterval: live ? 5_000 : false,
  });
export const useSettings = () =>
  useQuery({ queryKey: qk.settings, queryFn: () => api<InstanceSettings>('/api/admin/settings'), staleTime: 60_000 });
/**
 * Sources and tags with document counts, limited to `workspaceIds` (usually the workspace of the top bar);
 * empty = all workspaces of the person.
 */
export const useSources = (workspaceIds: string[] = []) =>
  useQuery({
    queryKey: qk.sources(workspaceIds),
    queryFn: () => api<SourceCount[]>('/api/sources', { query: { workspaceId: workspaceIds } }),
  });
export const useTags = (workspaceIds: string[] = []) =>
  useQuery({
    queryKey: qk.tags(workspaceIds),
    queryFn: () => api<TagCount[]>('/api/tags', { query: { workspaceId: workspaceIds } }),
  });
