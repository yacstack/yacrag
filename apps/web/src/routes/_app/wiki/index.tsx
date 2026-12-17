import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { BookOpen, Plus } from 'lucide-react';
import type { WikiSpace } from '@yacrag/shared';
import { Empty, ErrorBox, Loading, PageHead } from '@/components/ui';
import { CreateSpaceDialog } from '@/components/wiki/create-space-dialog';
import { accessOf } from '@/lib/access';
import { fmtDate } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { useMe, useSpaces } from '@/lib/queries';
import { useWorkspace } from '@/lib/workspace';
import { useActiveKb, validateKbSearch } from '@/lib/kb-scope';
import { TablePager, usePagination } from '@/components/table-pager';

export const Route = createFileRoute('/_app/wiki/')({
  validateSearch: validateKbSearch,
  component: WikiOverview,
});

const M = defineMessages({
  de: {
    title: 'Wiki',
    space: 'Bereich',
    empty: (inWorkspace: boolean) => `Noch keine Wiki-Bereiche${inWorkspace ? ' in diesem Workspace' : ''}.`,
    emptyCanCreate: 'Legen Sie mit „+ Bereich“ den ersten an.',
    emptyAdminsCreate: 'Bereiche legen Workspace-Admins an.',
    workspace: (name: string) => `Workspace ${name}`,
    slug: 'Kürzel',
    created: 'Angelegt',
  },
  en: {
    title: 'Wiki',
    space: 'Space',
    empty: (inWorkspace: boolean) => `No wiki spaces yet${inWorkspace ? ' in this workspace' : ''}.`,
    emptyCanCreate: 'Create the first one with "+ Space".',
    emptyAdminsCreate: 'Workspace admins create wiki spaces.',
    workspace: (name: string) => `Workspace ${name}`,
    slug: 'Short name',
    created: 'Created',
  },
});

function WikiOverview() {
  const t = useT(M);
  const me = useMe();
  const access = accessOf(me);
  const spaces = useSpaces();
  const { workspaceId } = useWorkspace();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [creating, setCreating] = useState(false);

  const kb = useActiveKb();
  const visible = (spaces.data ?? []).filter(
    (s) =>
      (!workspaceId || s.workspaceId === workspaceId) &&
      (!kb || (kb.isDefault ? s.workspaceId === kb.workspaceId : kb.wikiSpaceIds.includes(s.id))),
  );
  const groups = new Map<string, WikiSpace[]>();
  for (const s of visible) groups.set(s.workspaceId, [...(groups.get(s.workspaceId) ?? []), s]);
  const wsName = (id: string) => me.workspaces.find((w) => w.id === id)?.name ?? id;
  const canCreate = access.adminWorkspaces.length > 0;

  return (
    <div className="content">
      <PageHead title={t.title}>
        {canCreate ? (
          <button type="button" className="btn pri" onClick={() => setCreating(true)}>
            <Plus className="i" />
            {t.space}
          </button>
        ) : null}
      </PageHead>
      {spaces.isPending ? <Loading /> : null}
      {spaces.error ? <ErrorBox error={spaces.error} /> : null}
      {spaces.data && !visible.length ? (
        <Empty>
          {t.empty(Boolean(workspaceId))} {canCreate ? t.emptyCanCreate : t.emptyAdminsCreate}
        </Empty>
      ) : null}
      {[...groups.entries()].map(([ws, list]) => (
        <div key={ws} className="card" style={{ marginBottom: 12 }}>
          <h5>{t.workspace(wsName(ws))}</h5>
          <SpaceTable list={list} />
        </div>
      ))}
      {creating ? (
        <CreateSpaceDialog
          workspaces={access.adminWorkspaces}
          defaultWorkspaceId={workspaceId}
          onClose={() => setCreating(false)}
          onCreated={async (s) => {
            await qc.invalidateQueries({ queryKey: ['wiki-spaces'] });
            await navigate({ to: '/wiki/$spaceId', params: { spaceId: s.id } });
          }}
        />
      ) : null}
    </div>
  );
}

/** The spaces of one workspace, paged. */
function SpaceTable({ list }: { list: WikiSpace[] }) {
  const t = useT(M);
  const navigate = useNavigate();
  const { pageItems, pager } = usePagination(list);
  return (
    <>
      <table className="t">
        <thead>
          <tr>
            <th>{t.space}</th>
            <th>{t.slug}</th>
            <th>{t.created}</th>
          </tr>
        </thead>
        <tbody>
          {pageItems.map((s) => (
            <tr
              key={s.id}
              className="clickable"
              onClick={() => void navigate({ to: '/wiki/$spaceId', params: { spaceId: s.id } })}
            >
              <td>
                <Link
                  to="/wiki/$spaceId"
                  params={{ spaceId: s.id }}
                  style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}
                >
                  <BookOpen className="i" />
                  <b>{s.name}</b>
                </Link>
              </td>
              <td className="mono small">{s.slug}</td>
              <td className="small muted">{fmtDate(s.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <TablePager {...pager} />
    </>
  );
}
