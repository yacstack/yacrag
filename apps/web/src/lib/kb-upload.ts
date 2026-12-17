import { useQueryClient } from '@tanstack/react-query';
import type { KnowledgeBase, KnowledgeBaseInput } from '@yacrag/shared';
import { accessOf } from './access';
import { api } from './api';
import { qk, useMe } from './queries';

/** Folder of the source „Uploads“ that uploads from a knowledge base go to: its name, without slashes. */
export const kbUploadFolder = (name: string) => name.replace(/[/\\]+/g, '-').trim() || 'Wissensbasis';

/** Whether a person can upload into the knowledge base: it has its folder or the whole source „Uploads“ already, or they may add one. */
export function kbUploadable(kb: KnowledgeBase, isAdmin: boolean): boolean {
  if (kb.isDefault) return false;
  const uploadId = `upload-${kb.workspaceId}`;
  return isAdmin || kb.sourceIds.includes(uploadId) || kb.folders.some((f) => f.sourceId === uploadId);
}

/**
 * Where uploads made in a knowledge base go (admin page, Documents and Media opened with `?kb=`): for any other than
 * the standard one into its folder of the source „Uploads“, so they belong to it. A knowledge base without such a
 * folder gets one with the first upload, if the person may edit it; for anyone else the files stay at the top level.
 */
export function useKbUpload(kb: KnowledgeBase | null): { folder?: string; prepare?: () => Promise<void> } {
  const qc = useQueryClient();
  const access = accessOf(useMe());
  if (!kb || kb.isDefault) return {};
  const uploadId = `upload-${kb.workspaceId}`;
  const own = kb.folders.find((f) => f.sourceId === uploadId)?.path;
  if (own) return { folder: own };
  const folder = kbUploadFolder(kb.name);
  // The whole source „Uploads“ belongs to it already: any folder does.
  if (kb.sourceIds.includes(uploadId)) return { folder };
  if (!access.isWorkspaceAdmin(kb.workspaceId)) return {};
  return {
    folder,
    prepare: async () => {
      const body: KnowledgeBaseInput = {
        workspaceId: kb.workspaceId,
        name: kb.name,
        sourceIds: kb.sourceIds,
        wikiSpaceIds: kb.wikiSpaceIds,
        folders: [...kb.folders, { sourceId: uploadId, path: folder }],
        color: kb.color,
        analytics: kb.analytics,
        title: kb.title,
        accentLight: kb.accentLight,
        accentDark: kb.accentDark,
      };
      await api(`/api/admin/kbs/${kb.id}`, { method: 'PUT', body });
      await qc.invalidateQueries({ queryKey: qk.kbs });
    },
  };
}
