import { createFileRoute } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import type { AuditEntry } from '@yacrag/shared';
import { Empty, ErrorBox, Loading, PageHead } from '@/components/ui';
import { AppSelect } from '@/components/app-select';
import { accessOf } from '@/lib/access';
import { api } from '@/lib/api';
import { download, fmtDateTime } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { useMe } from '@/lib/queries';
import type { AdminUser } from '@/lib/types';
import { TablePager, usePagination } from '@/components/table-pager';

export const Route = createFileRoute('/_app/admin/audit')({
  component: AuditPage,
});

const M = defineMessages({
  de: {
    origin: {
      user: 'Web',
      local_admin: 'Lokaler Admin',
      service_key: 'Service-Key',
      mcp_client: 'MCP',
      system: 'System',
    } as Record<AuditEntry['actorType'], string>,
    periods: { '1': 'heute', '7': 'letzte 7 Tage', '30': 'letzte 30 Tage', '': 'alle' } as Record<string, string>,
    csvHead: ['Zeit', 'Wer', 'Name', 'Herkunft', 'Aktion', 'Objekt', 'Details'],
    onlyTenantAdmins: 'Das Audit-Log sehen nur Mandanten-Admins.',
    title: 'Audit-Log',
    period: 'Zeitraum',
    periodOption: (label: string) => `Zeitraum: ${label}`,
    originLabel: 'Herkunft',
    originAll: 'Herkunft: alle',
    actionPlaceholder: 'Aktion, z. B. wiki.page.update',
    actorPlaceholder: 'Akteur-ID',
    count: 'Anzahl',
    entries: (n: number) => `${n} Einträge`,
    load: 'Laden',
    searchPlaceholder: 'In der Liste suchen: Person oder Objekt …',
    exportCsv: 'Export CSV',
    empty: 'Keine Einträge für diese Auswahl.',
    shown: (n: number, of: number) => `${n} von ${of} geladenen Einträgen`,
    time: 'Zeit',
    who: 'Wer',
    action: 'Aktion',
    object: 'Objekt',
    details: 'Details',
  },
  en: {
    origin: {
      user: 'Web',
      local_admin: 'Local admin',
      service_key: 'Service key',
      mcp_client: 'MCP',
      system: 'System',
    },
    periods: { '1': 'today', '7': 'last 7 days', '30': 'last 30 days', '': 'all' },
    csvHead: ['Time', 'Who', 'Name', 'Origin', 'Action', 'Object', 'Details'],
    onlyTenantAdmins: 'Only tenant admins can see the audit log.',
    title: 'Audit log',
    period: 'Period',
    periodOption: (label: string) => `Period: ${label}`,
    originLabel: 'Origin',
    originAll: 'Origin: all',
    actionPlaceholder: 'Action, e.g. wiki.page.update',
    actorPlaceholder: 'Actor ID',
    count: 'Count',
    entries: (n: number) => `${n} entries`,
    load: 'Load',
    searchPlaceholder: 'Search the list: person or object …',
    exportCsv: 'Export CSV',
    empty: 'No entries for this selection.',
    shown: (n: number, of: number) => `${n} of ${of} loaded entries`,
    time: 'Time',
    who: 'Who',
    action: 'Action',
    object: 'Object',
    details: 'Details',
  },
});

const PERIODS = ['1', '7', '30', ''];

const csvCell = (v: string) => (/[",\n;]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

function detailsText(d: Record<string, unknown>): string {
  return Object.entries(d)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(' · ');
}

/** S21: who did what, from where (NFR-06). */
function AuditPage() {
  const t = useT(M);
  const me = useMe();
  const access = accessOf(me);
  const [actor, setActor] = useState('');
  const [action, setAction] = useState('');
  const [limit, setLimit] = useState(200);
  const [applied, setApplied] = useState({ actor: '', action: '', limit: 200 });
  const [origin, setOrigin] = useState('');
  const [period, setPeriod] = useState('7');
  const [text, setText] = useState('');

  const log = useQuery({
    queryKey: ['audit', applied],
    queryFn: () =>
      api<AuditEntry[]>('/api/admin/audit', {
        query: { limit: applied.limit, actor: applied.actor || undefined, action: applied.action || undefined },
      }),
    enabled: access.tenantAdmin,
  });
  const users = useQuery({
    queryKey: ['admin-users'],
    queryFn: () => api<AdminUser[]>('/api/admin/users'),
    enabled: access.tenantAdmin,
  });
  const names = useMemo(() => new Map((users.data ?? []).map((u) => [u.id, u.name])), [users.data]);

  const rows = useMemo(() => {
    const since = period ? Date.now() - Number(period) * 86400_000 : 0;
    const needle = text.trim().toLowerCase();
    return (log.data ?? []).filter((e) => {
      if (origin && e.actorType !== origin) return false;
      if (since && new Date(e.at).getTime() < since) return false;
      if (needle) {
        const hay =
          `${e.actor} ${names.get(e.actor) ?? ''} ${e.target ?? ''} ${e.action} ${detailsText(e.details)}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [log.data, origin, period, text, names]);
  const { pageItems, pager } = usePagination(rows, `${origin}|${period}|${text.trim()}`);

  const exportCsv = () => {
    const head = t.csvHead;
    const lines = rows.map((e) =>
      [
        e.at,
        e.actor,
        names.get(e.actor) ?? '',
        t.origin[e.actorType] ?? e.actorType,
        e.action,
        e.target ?? '',
        JSON.stringify(e.details),
      ]
        .map(csvCell)
        .join(';'),
    );
    download(
      `audit-${new Date().toISOString().slice(0, 10)}.csv`,
      `\uFEFF${[head.join(';'), ...lines].join('\n')}`,
      'text/csv;charset=utf-8',
    );
  };

  if (!access.tenantAdmin)
    return (
      <div className="content">
        <div className="notice err">{t.onlyTenantAdmins}</div>
      </div>
    );

  return (
    <div className="content">
      <PageHead title={t.title} />
      <form
        className="row"
        style={{ marginBottom: 10, gap: 8 }}
        onSubmit={(e) => {
          e.preventDefault();
          setApplied({ actor: actor.trim(), action: action.trim(), limit });
        }}
      >
        <AppSelect
          className="select"
          value={period}
          onChange={(v) => setPeriod(v)}
          aria-label={t.period}
          options={PERIODS.map((p) => ({ value: p, label: t.periodOption(t.periods[p] ?? p) }))}
        />
        <AppSelect
          className="select"
          value={origin}
          onChange={(v) => setOrigin(v)}
          aria-label={t.originLabel}
          options={[
            { value: '', label: t.originAll },
            ...Object.entries(t.origin).map(([k, v]) => ({ value: k, label: v })),
          ]}
        />
        <input
          className="input"
          placeholder={t.actionPlaceholder}
          value={action}
          onChange={(e) => setAction(e.target.value)}
        />
        <input
          className="input"
          placeholder={t.actorPlaceholder}
          value={actor}
          onChange={(e) => setActor(e.target.value)}
        />
        <AppSelect
          className="select"
          value={String(limit)}
          onChange={(v) => setLimit(Number(v))}
          aria-label={t.count}
          options={[100, 200, 500, 1000].map((n) => ({ value: String(n), label: t.entries(n) }))}
        />
        <button type="submit" className="btn">
          {log.isFetching ? <span className="spinner" /> : <RefreshCw className="i" />}
          {t.load}
        </button>
        <input
          className="input wide"
          placeholder={t.searchPlaceholder}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="button" className="btn" onClick={exportCsv} disabled={!rows.length}>
          <Download className="i" />
          {t.exportCsv}
        </button>
      </form>
      {log.isPending ? <Loading /> : null}
      {log.error ? <ErrorBox error={log.error} /> : null}
      {log.data && !rows.length ? <Empty>{t.empty}</Empty> : null}
      {rows.length ? (
        <>
          <div className="small muted" style={{ marginBottom: 6 }}>
            {t.shown(rows.length, log.data?.length ?? 0)}
          </div>
          <table className="t">
            <thead>
              <tr>
                <th>{t.time}</th>
                <th>{t.who}</th>
                <th>{t.originLabel}</th>
                <th>{t.action}</th>
                <th>{t.object}</th>
                <th>{t.details}</th>
              </tr>
            </thead>
            <tbody>
              {pageItems.map((e) => (
                <tr key={e.id}>
                  <td className="small" style={{ whiteSpace: 'nowrap' }}>
                    {fmtDateTime(e.at)}
                  </td>
                  <td>
                    {names.get(e.actor) ?? e.actor}
                    {names.has(e.actor) ? <div className="small muted mono">{e.actor}</div> : null}
                  </td>
                  <td>{t.origin[e.actorType] ?? e.actorType}</td>
                  <td className="mono">{e.action}</td>
                  <td className="mono small" style={{ overflowWrap: 'anywhere' }}>
                    {e.target ?? '–'}
                  </td>
                  <td className="small muted" style={{ overflowWrap: 'anywhere', maxWidth: 360 }}>
                    {detailsText(e.details)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <TablePager {...pager} />
        </>
      ) : null}
    </div>
  );
}
