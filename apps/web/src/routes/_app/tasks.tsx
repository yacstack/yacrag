import { createFileRoute } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { CircleStop, RefreshCw } from 'lucide-react';
import { Empty, ErrorBox, Loading, PageHead, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import type { TaskRow } from '@/lib/types';
import { TablePager, usePagination } from '@/components/table-pager';

export const Route = createFileRoute('/_app/tasks')({
  component: JobsPage,
});

const STATUS: Record<TaskRow['status'], string> = {
  working: 'info',
  input_required: 'warn',
  completed: 'ok',
  failed: 'err',
  cancelled: 'err',
};

const M = defineMessages({
  de: {
    kinds: {
      retag: 'Neu-Tagging',
      reindex: 'Neu-Indexierung',
      sync: 'Synchronisierung',
      research: 'Recherche',
    } as Record<string, string>,
    cancelRequested: 'Abbruch angefordert',
    cancelFailed: 'Abbrechen fehlgeschlagen',
    title: 'Jobs & Tasks',
    refresh: 'Aktualisieren',
    intro:
      'Angezeigt werden Ihre eigenen Aufgaben: MCP-Tasks aus KI-Clients und im Web gestartete Jobs (z. B. Neu-Tagging). Sync-Läufe stehen im Sync-Dashboard.',
    empty: 'Keine Aufgaben.',
    job: 'Job',
    started: 'Gestartet',
    progress: 'Fortschritt',
    status: 'Status',
    lastUpdate: (time: string) => `zuletzt ${time}`,
    cancel: 'Abbrechen',
  },
  en: {
    kinds: { retag: 'Re-tagging', reindex: 'Re-indexing', sync: 'Synchronisation', research: 'Research' },
    cancelRequested: 'Cancellation requested',
    cancelFailed: 'Cancelling failed',
    title: 'Jobs & tasks',
    refresh: 'Refresh',
    intro:
      'Shows your own jobs: MCP tasks from AI clients and jobs started in the web app (e.g. re-tagging). Sync runs are in the sync dashboard.',
    empty: 'No jobs.',
    job: 'Job',
    started: 'Started',
    progress: 'Progress',
    status: 'Status',
    lastUpdate: (time: string) => `last ${time}`,
    cancel: 'Cancel',
  },
});

/** Progress a task may report in its status message ("412/600") or result. */
function progressOf(t: TaskRow): { done: number; total: number } | null {
  const m = /(\d+)\s*\/\s*(\d+)/.exec(t.statusMessage ?? '');
  if (m) return { done: Number(m[1]), total: Number(m[2]) };
  return null;
}

/** S20: background tasks (MCP tasks and web jobs) of the signed-in person. */
function JobsPage() {
  const t = useT(M);
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const tasks = useQuery({
    queryKey: ['tasks'],
    queryFn: () => api<TaskRow[]>('/api/tasks'),
    refetchInterval: (q) => (q.state.data?.some((t) => t.status === 'working') ? 5_000 : false),
  });
  const { pageItems, pager } = usePagination(tasks.data);

  const cancel = async (task: TaskRow) => {
    setBusy(task.id);
    try {
      await api(`/api/tasks/${encodeURIComponent(task.id)}/cancel`, { method: 'POST' });
      toast.ok(t.cancelRequested, t.kinds[task.kind] ?? task.kind);
      await qc.invalidateQueries({ queryKey: ['tasks'] });
    } catch (e) {
      toast.error(e, t.cancelFailed);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="content">
      <PageHead title={t.title} back="/chat">
        <button type="button" className="btn" onClick={() => void tasks.refetch()}>
          {tasks.isFetching ? <span className="spinner" /> : <RefreshCw className="i" />}
          {t.refresh}
        </button>
      </PageHead>
      <div className="notice info small">{t.intro}</div>
      {tasks.isPending ? <Loading /> : null}
      {tasks.error ? <ErrorBox error={tasks.error} /> : null}
      {tasks.data && !tasks.data.length ? <Empty>{t.empty}</Empty> : null}
      {tasks.data?.length ? (
        <table className="t">
          <thead>
            <tr>
              <th>{t.job}</th>
              <th>{t.started}</th>
              <th>{t.progress}</th>
              <th>{t.status}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {pageItems.map((task) => {
              const p = progressOf(task);
              const open = task.status === 'working' || task.status === 'input_required';
              return (
                <tr key={task.id}>
                  <td>
                    <b>{t.kinds[task.kind] ?? task.kind}</b>
                    <div className="small muted mono">{task.id}</div>
                    {task.error ? (
                      <div className="small" style={{ color: 'var(--err)' }}>
                        {task.error}
                      </div>
                    ) : null}
                  </td>
                  <td className="small">
                    {fmtDateTime(task.createdAt)}
                    <div className="muted">{t.lastUpdate(fmtDateTime(task.updatedAt))}</div>
                  </td>
                  <td style={{ width: 220 }}>
                    {p ? (
                      <>
                        <div style={{ height: 8, background: 'var(--bg)', borderRadius: 4, overflow: 'hidden' }}>
                          <i
                            style={{
                              display: 'block',
                              height: '100%',
                              background: 'var(--accent)',
                              width: `${Math.min(100, (p.done / Math.max(1, p.total)) * 100)}%`,
                            }}
                          />
                        </div>
                        <span className="small muted">
                          {p.done} / {p.total}
                        </span>
                      </>
                    ) : (
                      <span className="small muted">{task.statusMessage ?? '–'}</span>
                    )}
                  </td>
                  <td>
                    <span className={`st ${STATUS[task.status]}`}>{task.status}</span>
                    {task.cancelRequested && open ? <div className="small muted">{t.cancelRequested}</div> : null}
                  </td>
                  <td>
                    {open ? (
                      <button
                        type="button"
                        className="btn danger sm"
                        disabled={busy === task.id || task.cancelRequested}
                        onClick={() => cancel(task)}
                      >
                        <CircleStop className="i" />
                        {t.cancel}
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
      <TablePager {...pager} />
    </div>
  );
}
