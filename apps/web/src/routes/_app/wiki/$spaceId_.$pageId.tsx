import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { WikiPage } from '@yacrag/shared';
import { ErrorBox, Loading } from '@/components/ui';
import { api } from '@/lib/api';
import { usePageNames, usePageTitle } from '@/lib/page-title';

/**
 * `/wiki/<space>/<page id>` is the `source.uri` the API gives wiki documents (search hits, chat citations).
 * Resolves the page and continues to the page view by path.
 */
export const Route = createFileRoute('/_app/wiki/$spaceId_/$pageId')({
  component: WikiPageById,
});

function WikiPageById() {
  const { spaceId, pageId } = Route.useParams();
  const navigate = useNavigate();
  usePageTitle(usePageNames().wiki);
  const page = useQuery({
    queryKey: ['wiki-page-by-id', pageId],
    queryFn: () => api<WikiPage>(`/api/wiki/pages/${pageId}`),
    retry: false,
  });
  useEffect(() => {
    if (page.data)
      void navigate({
        to: '/wiki/$spaceId',
        params: { spaceId: page.data.spaceId || spaceId },
        search: { path: page.data.path },
        replace: true,
      });
  }, [page.data, spaceId, navigate]);
  return <div className="content">{page.error ? <ErrorBox error={page.error} /> : <Loading />}</div>;
}
