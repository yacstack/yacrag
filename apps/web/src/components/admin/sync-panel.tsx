import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { ConnectorActions } from '@/components/admin/connector-actions';
import { SyncRunDetailsButton } from '@/components/admin/sync-run-details';
import { Empty, ErrorBox, Loading, SyncStatusBadge } from '@/components/ui';
import { api } from '@/lib/api';
import { shownSyncStatus, typeLabel, useConnectors } from '@/lib/admin-connectors';
import { fmtDateTime, fmtDuration, fmtElapsed, fmtNumber } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import type { ConnectorDetail, ConnectorWithSync } from '@/lib/types';
import { useWorkspace } from '@/lib/workspace';
import { TablePager, usePagination } from '@/components/table-pager';

const M = defineMessages({
  de: {
    progressFull: (checked: string, expected: string, pct: number) =>
      `${checked} von ca. ${expected} geprüft (${pct} %)`,
    progressChecked: (checked: string) => `${checked} Einträge geprüft`,
    progressListing: 'Liste wird gelesen …',
    progressDone: (n: string) => ` · ${n} verarbeitet`,
    refresh: 'Aktualisieren',
    runningNow: 'Läuft gerade',
    documents: 'Dokumente',
    errorsLastRuns: 'Fehler (letzte Läufe)',
    skippedRuns: 'Übersprungene Termine',
    unreachable: 'Nicht erreichbar / Anmeldung erneuern',
    emptyWorkspace: (ws: string) => `Keine Quellen in Workspace ${ws}.`,
    empty: 'Keine Quellen.',
    time: 'Zeit',
    source: 'Quelle',
    duration: 'Dauer',
    added: 'Neu',
    updated: 'Geändert',
    removed: 'Gelöscht',
    errors: 'Fehler',
    result: 'Ergebnis',
    nothingDeleted: 'nichts gelöscht',
    skipped: (n: number) => `${n}× Termin übersprungen, weil der Lauf noch lief`,
    errorsPerDocument: 'Fehler pro Dokument',
    noErrors: 'Keine Fehler in den letzten Läufen.',
    footer:
      'Fehlerhafte Dokumente werden beim nächsten Sync erneut versucht; „Vollständig neu“ liest alle Dokumente der Quelle erneut ein.',
  },
  en: {
    progressFull: (checked: string, expected: string, pct: number) =>
      `${checked} of approx. ${expected} checked (${pct} %)`,
    progressChecked: (checked: string) => `${checked} entries checked`,
    progressListing: 'Reading list …',
    progressDone: (n: string) => ` · ${n} processed`,
    refresh: 'Refresh',
    runningNow: 'Running now',
    documents: 'Documents',
    errorsLastRuns: 'Errors (last runs)',
    skippedRuns: 'Skipped runs',
    unreachable: 'Unreachable / renew sign-in',
    emptyWorkspace: (ws: string) => `No sources in workspace ${ws}.`,
    empty: 'No sources.',
    time: 'Time',
    source: 'Source',
    duration: 'Duration',
    added: 'Added',
    updated: 'Changed',
    removed: 'Deleted',
    errors: 'Errors',
    result: 'Result',
    nothingDeleted: 'nothing deleted',
    skipped: (n: number) =>
      n === 1
        ? 'Scheduled run skipped once because the previous run was still going'
        : `Scheduled run skipped ${n}× because the previous run was still going`,
    errorsPerDocument: 'Errors per document',
    noErrors: 'No errors in the last runs.',
    footer: 'Failed documents are retried on the next sync; “Full resync” re-reads all documents of the source.',
  },
});

/** Current time, ticking every second while `active`, so the runtime of a running sync counts up. */
function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

/**
 * Progress of a running sync. A full run has an estimate (documents before the run), so it gets a bar with
 * "x von ca. y"; an incremental run only lists changes, so it shows a moving bar and the count so far.
 */
function SyncProgress({ sync }: { sync: ConnectorWithSync['sync'] }) {
  const t = useT(M);
  const done = sync.added + sync.updated + sync.failed;
  const share = sync.expected ? Math.min(sync.checked / sync.expected, 0.99) : null;
  return (
    <div className="small muted" style={{ marginTop: 4 }}>
      <div
        className={`syncbar ${share === null ? 'indet' : ''}`}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={share === null ? undefined : Math.round(share * 100)}
      >
        <i style={share === null ? undefined : { width: `${Math.max(share * 100, 2)}%` }} />
      </div>
      <div style={{ marginTop: 4 }}>
        {sync.expected
          ? t.progressFull(fmtNumber(sync.checked), fmtNumber(sync.expected), Math.round((share ?? 0) * 100))
          : sync.checked
            ? t.progressChecked(fmtNumber(sync.checked))
            : t.progressListing}
        {done ? t.progressDone(fmtNumber(done)) : null}
      </div>
    </div>
  );
}

/** S13: health of every source the caller manages (FR-ADM-02); a tab of the sources page. */
export function SyncPanel() {
  const t = useT(M);
  const connectors = useConnectors();
  const { workspaceId } = useWorkspace();
  const list = (connectors.data ?? []).filter((c) => !workspaceId || c.workspaceIds.includes(workspaceId));
  const withErrors = list.filter((c) => c.sync.failed > 0);
  // Per-document failures come from the processing log of each source with errors.
  const logs = useQueries({
    queries: withErrors.slice(0, 10).map((c) => ({
      queryKey: ['admin-connector', c.id],
      queryFn: () => api<ConnectorDetail>(`/api/admin/connectors/${encodeURIComponent(c.id)}`),
    })),
  });
  const failures = logs
    .flatMap((q) =>
      q.data ? q.data.log.filter((l) => l.level === 'error').map((l) => ({ ...l, connector: q.data })) : [],
    )
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 30);

  const sum = (f: (c: (typeof list)[number]) => number) => list.reduce((n, c) => n + f(c), 0);
  const unreachable = list.filter((c) => c.sync.status === 'unreachable' || c.sync.status === 'reauth_required').length;
  const running = list.filter((c) => c.sync.status === 'running');
  // Running sources first, then by last start.
  const sorted = [...list].sort(
    (a, b) =>
      Number(b.sync.status === 'running') - Number(a.sync.status === 'running') ||
      (b.sync.startedAt ?? '').localeCompare(a.sync.startedAt ?? ''),
  );
  const now = useNow(running.length > 0);
  const sources = usePagination(sorted, workspaceId ?? '');
  const errors = usePagination(failures);

  return (
    <>
      <div className="row" style={{ justifyContent: 'flex-end', marginBottom: 8 }}>
        <button type="button" className="btn" onClick={() => void connectors.refetch()}>
          {connectors.isFetching ? <span className="spinner" /> : <RefreshCw className="i" />}
          {t.refresh}
        </button>
      </div>
      <div className="row" style={{ marginBottom: 12, alignItems: 'stretch' }}>
        <div className="card stat">
          <div className="muted small">{t.runningNow}</div>
          <b style={{ color: running.length ? 'var(--accent-deep)' : undefined }}>{running.length}</b>
        </div>
        <div className="card stat">
          <div className="muted small">{t.documents}</div>
          <b>{fmtNumber(sum((c) => c.sync.documents))}</b>
        </div>
        <div className="card stat">
          <div className="muted small">{t.errorsLastRuns}</div>
          <b style={{ color: sum((c) => c.sync.failed) ? 'var(--err)' : undefined }}>
            {fmtNumber(sum((c) => c.sync.failed))}
          </b>
        </div>
        <div className="card stat">
          <div className="muted small">{t.skippedRuns}</div>
          <b style={{ color: sum((c) => c.sync.skippedRuns) ? 'var(--warn)' : undefined }}>
            {fmtNumber(sum((c) => c.sync.skippedRuns))}
          </b>
        </div>
        <div className="card stat">
          <div className="muted small">{t.unreachable}</div>
          <b>{unreachable}</b>
        </div>
      </div>
      {connectors.isPending ? <Loading /> : null}
      {connectors.error ? <ErrorBox error={connectors.error} /> : null}
      {connectors.data && !list.length ? <Empty>{t.empty}</Empty> : null}
      {sorted.length ? (
        <table className="t">
          <thead>
            <tr>
              <th>{t.time}</th>
              <th>{t.source}</th>
              <th>{t.duration}</th>
              <th>{t.added}</th>
              <th>{t.updated}</th>
              <th>{t.removed}</th>
              <th>{t.errors}</th>
              <th>{t.result}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {sources.pageItems.map((c) => (
              <tr key={c.id}>
                <td className="small">{fmtDateTime(c.sync.startedAt)}</td>
                <td>
                  <Link to="/admin/sources/$id" params={{ id: c.id }}>
                    {c.name}
                  </Link>
                  <div className="small muted">{typeLabel(c.type)}</div>
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  {c.sync.startedAt
                    ? c.sync.status === 'running'
                      ? fmtElapsed(c.sync.startedAt, now)
                      : fmtDuration(c.sync.startedAt, c.sync.finishedAt)
                    : '–'}
                </td>
                <td>{c.sync.added}</td>
                <td>{c.sync.updated}</td>
                <td>{c.sync.deleted}</td>
                <td style={{ color: c.sync.failed ? 'var(--err)' : undefined }}>{c.sync.failed}</td>
                <td>
                  <SyncStatusBadge status={shownSyncStatus(c)} message={c.sync.message} />
                  {c.sync.status === 'running' ? <SyncProgress sync={c.sync} /> : null}
                  {c.sync.status === 'unreachable' ? <div className="small muted">{t.nothingDeleted}</div> : null}
                  {c.sync.skippedRuns ? <div className="small muted">{t.skipped(c.sync.skippedRuns)}</div> : null}
                  {c.sync.message && c.sync.status !== 'ok' ? (
                    <div className="small muted">{c.sync.message}</div>
                  ) : null}
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  {c.sync.startedAt ? <SyncRunDetailsButton connectorId={c.id} name={c.name} /> : null}
                  <ConnectorActions connector={c} compact />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <TablePager {...sources.pager} />
      <div className="card" style={{ marginTop: 12 }}>
        <h5>{t.errorsPerDocument}</h5>
        {withErrors.length === 0 ? (
          <div className="small muted">{t.noErrors}</div>
        ) : failures.length ? (
          <table className="t">
            <tbody>
              {errors.pageItems.map((f, i) => (
                <tr key={i}>
                  <td className="small muted" style={{ whiteSpace: 'nowrap' }}>
                    {fmtDateTime(f.at)}
                  </td>
                  <td>
                    <Link to="/admin/sources/$id" params={{ id: f.connector.id }}>
                      {f.connector.name}
                    </Link>
                  </td>
                  <td className="mono small" style={{ overflowWrap: 'anywhere' }}>
                    {f.external_id ?? '–'}
                  </td>
                  <td>{f.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Loading />
        )}
        <TablePager {...errors.pager} />
        <div className="small muted" style={{ marginTop: 6 }}>
          {t.footer}
        </div>
      </div>
    </>
  );
}
