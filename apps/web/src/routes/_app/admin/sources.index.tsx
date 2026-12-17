import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { ConnectorActions } from '@/components/admin/connector-actions';
import { SyncPanel } from '@/components/admin/sync-panel';
import { DOCUMENT_ACCEPT } from '@/components/upload-bar';
import { KbUploadBar } from '@/components/kb-upload-bar';
import { DeleteSourceDialog } from '@/components/admin/delete-source-dialog';
import { Empty, ErrorBox, Loading, PageHead, SyncStatusBadge } from '@/components/ui';
import { accessOf } from '@/lib/access';
import { ExperimentalBadge } from '@/components/admin/experimental-badge';
import { shownSyncStatus, sourceAddress, typeLabel, useAdminWorkspaces, useConnectors } from '@/lib/admin-connectors';
import { fmtDuration, fmtNumber, fmtRelative } from '@/lib/format';
import { defineMessages, msg, useT } from '@/lib/i18n';
import { useMe } from '@/lib/queries';
import type { ConnectorWithSync } from '@/lib/types';
import { useWorkspace } from '@/lib/workspace';
import { TablePager, usePagination } from '@/components/table-pager';

export const Route = createFileRoute('/_app/admin/sources/')({
  validateSearch: (s: Record<string, unknown>): { tab?: 'sync' } => ({ tab: s.tab === 'sync' ? 'sync' : undefined }),
  component: SourcesPage,
});

const M = defineMessages({
  de: {
    auth: {
      delegated: 'Delegated',
      application: 'Application',
      accessKey: 'Zugangsschlüssel',
      apiToken: 'API-Token',
      appPassword: 'App-Passwort',
      token: 'Token',
      public: 'öffentlich',
      serviceKey: 'Service-Key',
      builtin: 'eingebaut',
    },
    workspaceScope: (name: string) => ` · Workspace ${name}`,
    title: (scope: string) => `Quellen${scope}`,
    uploadDocs: 'Dokumente hochladen',
    uploadDocsHint:
      'PDF, Word, Excel, PowerPoint, Text, Markdown, CSV, HTML bis 25 MB je Datei, in die Quelle „Uploads“ dieses Workspace.',
    create: 'Quelle anlegen',
    tabs: 'Ansicht',
    tabList: 'Übersicht',
    tabSync: 'Sync-Verlauf & Fehler',
    empty: (scope: string) => `Noch keine Quellen${scope}. Legen Sie die erste Quelle an.`,
    colSource: 'Quelle',
    colType: 'Typ',
    colAuth: 'Anmeldung',
    colWorkspaces: 'Workspaces',
    colDocuments: 'Dokumente',
    colLastSync: 'Letzter Sync',
    colStatus: 'Status',
    runningFor: (d: string) => `läuft seit ${d}`,
    errors: (n: number) => `${n} Fehler`,
    delete: 'Löschen',
    footer: 'Läuft ein Sync, startet kein zweiter. „Nicht erreichbar“ löscht nichts: Inhalte bleiben im Index.',
  },
  en: {
    auth: {
      delegated: 'Delegated',
      application: 'Application',
      accessKey: 'Access key',
      apiToken: 'API token',
      appPassword: 'App password',
      token: 'Token',
      public: 'public',
      serviceKey: 'Service key',
      builtin: 'built-in',
    },
    workspaceScope: (name: string) => ` · Workspace ${name}`,
    title: (scope: string) => `Sources${scope}`,
    uploadDocs: 'Upload documents',
    uploadDocsHint:
      'PDF, Word, Excel, PowerPoint, text, Markdown, CSV, HTML up to 25 MB per file, into the source „Uploads“ of this workspace.',
    create: 'Add source',
    tabs: 'View',
    tabList: 'Overview',
    tabSync: 'Sync history & errors',
    empty: (scope: string) => `No sources yet${scope}. Add the first source.`,
    colSource: 'Source',
    colType: 'Type',
    colAuth: 'Sign-in',
    colWorkspaces: 'Workspaces',
    colDocuments: 'Documents',
    colLastSync: 'Last sync',
    colStatus: 'Status',
    runningFor: (d: string) => `running for ${d}`,
    errors: (n: number) => (n === 1 ? '1 error' : `${n} errors`),
    delete: 'Delete',
    footer: 'While a sync is running, no second one starts. “Unreachable” deletes nothing: content stays in the index.',
  },
});

/** How the source signs in, for the "Anmeldung" column. */
function authLabel(c: ConnectorWithSync): string {
  const a = msg(M).auth;
  switch (c.type) {
    case 'sharepoint':
      return c.config.auth === 'delegated' ? a.delegated : a.application;
    case 's3':
      return a.accessKey;
    case 'bookstack':
    case 'moodle':
      return a.apiToken;
    case 'webdav':
      return a.appPassword;
    case 'git':
      return c.hasSecrets ? a.token : a.public;
    case 'agent':
      return a.serviceKey;
    case 'wiki':
      return a.builtin;
    case 'api':
      return a.serviceKey;
    default:
      return '–';
  }
}

function SourcesPage() {
  const t = useT(M);
  const me = useMe();
  const access = accessOf(me);
  const connectors = useConnectors();
  const workspaces = useAdminWorkspaces();
  const { workspaceId } = useWorkspace();
  const [del, setDel] = useState<ConnectorWithSync | null>(null);
  const qc = useQueryClient();
  const wsName = new Map((workspaces.data ?? me.workspaces).map((w) => [w.id, w.name]));
  const list = (connectors.data ?? []).filter((c) => !workspaceId || c.workspaceIds.includes(workspaceId));
  const { pageItems, pager } = usePagination(list, workspaceId ?? '');
  const scope = workspaceId ? t.workspaceScope(wsName.get(workspaceId) ?? '') : '';
  const tab = Route.useSearch().tab ?? 'list';
  const navigate = useNavigate();

  return (
    <div className="content">
      <PageHead title={t.title(scope)}>
        {access.workspaceAdmin ? (
          <Link to="/admin/sources/new" className="btn pri">
            <Plus className="i" />
            {t.create}
          </Link>
        ) : null}
      </PageHead>
      <div className="seg" role="tablist" aria-label={t.tabs} style={{ marginBottom: 12 }}>
        {(['list', 'sync'] as const).map((x) => (
          <button
            key={x}
            type="button"
            role="tab"
            aria-selected={tab === x}
            className={tab === x ? 'on' : ''}
            onClick={() =>
              void navigate({ to: '/admin/sources', search: x === 'sync' ? { tab: 'sync' } : {}, replace: true })
            }
          >
            {x === 'sync' ? t.tabSync : t.tabList}
          </button>
        ))}
      </div>
      {tab === 'list' && workspaceId && access.isWorkspaceAdmin(workspaceId) ? (
        <KbUploadBar
          workspaceId={workspaceId}
          accept={DOCUMENT_ACCEPT}
          label={t.uploadDocs}
          hint={t.uploadDocsHint}
          onDone={() => void qc.invalidateQueries({ queryKey: ['admin-connectors'] })}
        />
      ) : null}
      {tab === 'sync' ? <SyncPanel /> : null}
      {tab === 'list' && connectors.isPending ? <Loading /> : null}
      {connectors.error ? <ErrorBox error={connectors.error} /> : null}
      {tab === 'list' && connectors.data && !list.length ? <Empty>{t.empty(scope)}</Empty> : null}
      {tab === 'list' && list.length ? (
        <table className="t">
          <thead>
            <tr>
              <th>{t.colSource}</th>
              <th>{t.colType}</th>
              <th>{t.colAuth}</th>
              <th>{t.colWorkspaces}</th>
              <th>{t.colDocuments}</th>
              <th>{t.colLastSync}</th>
              <th>{t.colStatus}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {pageItems.map((c) => (
              <tr key={c.id}>
                <td>
                  <Link
                    to="/admin/sources/$id"
                    params={{ id: c.id }}
                    className="row"
                    style={{ gap: 6, display: 'inline-flex' }}
                  >
                    <span
                      className="swatch"
                      style={{ width: 12, height: 12, background: c.color ?? 'var(--accent)', cursor: 'inherit' }}
                      aria-hidden
                    />
                    <b>{c.name}</b>
                  </Link>
                  {sourceAddress(c.type, c.config) ? (
                    <div className="small muted" style={{ overflowWrap: 'anywhere' }}>
                      {sourceAddress(c.type, c.config)}
                    </div>
                  ) : null}
                </td>
                <td>
                  {typeLabel(c.type)}
                  <ExperimentalBadge type={c.type} />
                </td>
                <td>{authLabel(c)}</td>
                <td className="small">{c.workspaceIds.map((w) => wsName.get(w) ?? w.slice(0, 8)).join(', ')}</td>
                <td>{fmtNumber(c.sync.documents)}</td>
                <td className="small">
                  {c.sync.startedAt
                    ? `${fmtRelative(c.sync.startedAt)} · ${c.sync.status === 'running' ? t.runningFor(fmtDuration(c.sync.startedAt, new Date().toISOString())) : fmtDuration(c.sync.startedAt, c.sync.finishedAt)}`
                    : '–'}
                </td>
                <td>
                  <SyncStatusBadge status={shownSyncStatus(c)} message={c.sync.message} />
                  {c.sync.failed ? <div className="small muted">{t.errors(c.sync.failed)}</div> : null}
                </td>
                <td>
                  <span className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                    <ConnectorActions connector={c} compact />
                    {!['wiki', 'upload'].includes(c.type) ? (
                      <button type="button" className="ib" title={t.delete} onClick={() => setDel(c)}>
                        <Trash2 className="i" />
                      </button>
                    ) : null}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <TablePager {...pager} />
      {tab === 'list' ? (
        <div className="small muted" style={{ marginTop: 10 }}>
          {t.footer}
        </div>
      ) : null}
      {del ? (
        <DeleteSourceDialog
          source={{ id: del.id, name: del.name, documents: del.sync.documents }}
          onClose={() => setDel(null)}
        />
      ) : null}
    </div>
  );
}
