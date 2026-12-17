import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ErrorBox, Loading, Modal, SyncStatusBadge } from '@/components/ui';
import { api } from '@/lib/api';
import { fmtDateTime, fmtDuration, fmtNumber } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import type { SyncRunDetail } from '@/lib/types';
import { TablePager, usePagination } from '@/components/table-pager';

const M = defineMessages({
  de: {
    title: (name: string) => `Sync-Lauf · ${name}`,
    details: 'Details',
    close: 'Schließen',
    started: 'Start',
    duration: 'Dauer',
    added: 'Neu',
    updated: 'Geändert',
    removed: 'Gelöscht',
    errors: 'Fehler',
    indexed: (n: number) => `Eingelesene Dokumente (${n})`,
    noneIndexed: 'In diesem Lauf wurde kein Dokument neu eingelesen (unverändert oder nichts gefunden).',
    log: (n: number) => `Protokoll (${n})`,
    noLog: 'Keine Einträge in diesem Lauf.',
    capped: 'Liste gekürzt auf 500 Einträge.',
    all: 'Alle',
    level: { error: 'Fehler', warn: 'Übersprungen', info: 'Info' } as Record<string, string>,
  },
  en: {
    title: (name: string) => `Sync run · ${name}`,
    details: 'Details',
    close: 'Close',
    started: 'Start',
    duration: 'Duration',
    added: 'New',
    updated: 'Changed',
    removed: 'Deleted',
    errors: 'Errors',
    indexed: (n: number) => `Documents read (${n})`,
    noneIndexed: 'No document was read in this run (unchanged or nothing found).',
    log: (n: number) => `Log (${n})`,
    noLog: 'No entries in this run.',
    capped: 'List cut to 500 entries.',
    all: 'All',
    level: { error: 'Error', warn: 'Skipped', info: 'Info' },
  },
});

/** Button that opens the details of a run (`latest` = the newest of the source). */
export function SyncRunDetailsButton({
  connectorId,
  name,
  runId = 'latest',
}: {
  connectorId: string;
  name: string;
  runId?: string;
}) {
  const t = useT(M);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn sm" onClick={() => setOpen(true)}>
        {t.details}
      </button>
      {open ? (
        <SyncRunDetails connectorId={connectorId} name={name} runId={runId} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

/** What a sync run did: counters, the documents it read and every log entry of its time window. */
function SyncRunDetails({
  connectorId,
  name,
  runId,
  onClose,
}: {
  connectorId: string;
  name: string;
  runId: string;
  onClose: () => void;
}) {
  const t = useT(M);
  const [level, setLevel] = useState<'all' | 'error' | 'warn' | 'info'>('all');
  const q = useQuery({
    queryKey: ['admin-sync-run', connectorId, runId],
    queryFn: () => api<SyncRunDetail>(`/api/admin/connectors/${encodeURIComponent(connectorId)}/runs/${runId}`),
  });
  const d = q.data;
  const log = (d?.log ?? []).filter((l) => level === 'all' || l.level === level);
  const docs = usePagination(d?.documents);
  const logPage = usePagination(log, level);
  return (
    <Modal
      title={t.title(name)}
      size="wide"
      onClose={onClose}
      footer={
        <button type="button" className="btn pri" onClick={onClose}>
          {t.close}
        </button>
      }
    >
      {q.isPending ? <Loading /> : null}
      {q.error ? <ErrorBox error={q.error} /> : null}
      {d ? (
        <>
          <div className="row" style={{ gap: 14, flexWrap: 'wrap', marginBottom: 10 }}>
            <SyncStatusBadge status={d.run.status} message={d.run.message} />
            <span className="small">
              {t.started}: {fmtDateTime(d.run.started_at)}
            </span>
            <span className="small">
              {t.duration}: {fmtDuration(d.run.started_at, d.run.finished_at)}
            </span>
            <span className="small">
              {t.added} {fmtNumber(d.run.added)} · {t.updated} {fmtNumber(d.run.updated)} · {t.removed}{' '}
              {fmtNumber(d.run.deleted)} ·{' '}
              <span style={{ color: d.run.failed ? 'var(--err)' : undefined }}>
                {t.errors} {fmtNumber(d.run.failed)}
              </span>
            </span>
          </div>
          {d.run.message ? <div className="notice warn small">{d.run.message}</div> : null}

          <h5 style={{ marginTop: 12 }}>{t.indexed(d.documents.length)}</h5>
          {d.documents.length ? (
            <div style={{ maxHeight: 220, overflowY: 'auto' }}>
              <table className="t">
                <tbody>
                  {docs.pageItems.map((doc) => (
                    <tr key={doc.id}>
                      <td>
                        <Link to="/document/$id" params={{ id: doc.id }} onClick={onClose}>
                          {doc.title}
                        </Link>
                        <div className="small muted mono">{doc.uri}</div>
                      </td>
                      <td className="small muted" style={{ whiteSpace: 'nowrap' }}>
                        {fmtDateTime(doc.indexed_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="small muted">{t.noneIndexed}</div>
          )}
          <TablePager {...docs.pager} />
          {d.documents.length >= 500 ? <div className="small muted">{t.capped}</div> : null}

          <div className="row" style={{ marginTop: 14, marginBottom: 6, gap: 6 }}>
            <h5 style={{ margin: 0 }}>{t.log(d.log.length)}</h5>
            <span style={{ flex: 1 }} />
            {(['all', 'error', 'warn', 'info'] as const).map((lv) => (
              <button
                key={lv}
                type="button"
                className={`pill ${level === lv ? 'on' : ''}`}
                onClick={() => setLevel(lv)}
              >
                {lv === 'all' ? t.all : t.level[lv]} (
                {lv === 'all' ? d.log.length : d.log.filter((l) => l.level === lv).length})
              </button>
            ))}
          </div>
          {log.length ? (
            <div style={{ maxHeight: 260, overflowY: 'auto' }}>
              <table className="t">
                <tbody>
                  {logPage.pageItems.map((l, i) => (
                    <tr key={i}>
                      <td>
                        <span className={`st ${l.level === 'error' ? 'err' : l.level === 'warn' ? 'warn' : 'info'}`}>
                          {t.level[l.level]}
                        </span>
                      </td>
                      <td>
                        {l.external_id ? <div className="small mono">{l.external_id}</div> : null}
                        <div className="small">{l.message}</div>
                      </td>
                      <td className="small muted" style={{ whiteSpace: 'nowrap' }}>
                        {fmtDateTime(l.at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="small muted">{t.noLog}</div>
          )}
          <TablePager {...logPage.pager} />
        </>
      ) : null}
    </Modal>
  );
}
