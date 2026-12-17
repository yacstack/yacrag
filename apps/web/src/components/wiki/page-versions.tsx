import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Undo2 } from 'lucide-react';
import type { WikiPage, WikiVersion } from '@yacrag/shared';
import { ErrorBox, Loading } from '@/components/ui';
import { ApiError, api, apiWithEtag } from '@/lib/api';
import { diffLines } from '@/lib/diff';
import { fmtDateTime } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { toEditorText } from '@/lib/frontmatter';
import type { WikiVersionText } from '@/lib/types';
import { DiffView } from './diff-view';
import { TablePager, usePagination } from '@/components/table-pager';

const M = defineMessages({
  de: {
    restored: (v: number, n: number) => `Version ${v} wiederhergestellt als Version ${n}.`,
    stale: 'Die Seite wurde inzwischen geändert. Die Ansicht wurde neu geladen; bitte erneut prüfen.',
    versions: 'Versionen',
    deleted: 'gelöscht',
    compare: (a: number, b: number) => `Vergleich ${a} → ${b}`,
    firstVersion: (v: number) => `Version ${v} (erste Version)`,
    restore: (v: number) => `Version ${v} wiederherstellen`,
    current: 'aktuelle Version',
    restoreHint: 'Wiederherstellen legt den alten Inhalt als neue Version an; der Verlauf bleibt vollständig.',
  },
  en: {
    restored: (v: number, n: number) => `Version ${v} restored as version ${n}.`,
    stale: 'The page was changed in the meantime. The view was reloaded; please check again.',
    versions: 'Versions',
    deleted: 'deleted',
    compare: (a: number, b: number) => `Changes ${a} → ${b}`,
    firstVersion: (v: number) => `Version ${v} (first version)`,
    restore: (v: number) => `Restore version ${v}`,
    current: 'current version',
    restoreHint: 'Restoring saves the old content as a new version; the history stays complete.',
  },
});

const textOf = (v: WikiVersionText) => {
  const { title: _t, ...attributes } = v.attributes;
  return toEditorText(v.title, attributes, v.content);
};

/** S07: versions with author and time, comparison with the previous version, restore as a new version. */
export function PageVersions({
  page,
  selected,
  onSelect,
  onRestored,
  onStale,
}: {
  page: WikiPage;
  selected: number | undefined;
  onSelect: (v: number) => void;
  onRestored: (page: WikiPage) => Promise<void>;
  onStale: () => Promise<void>;
}) {
  const t = useT(M);
  const versions = useQuery({
    queryKey: ['wiki-versions', page.id, page.version],
    queryFn: () => api<WikiVersion[]>(`/api/wiki/pages/${page.id}/versions`),
  });
  const list = useMemo(() => [...(versions.data ?? [])].sort((a, b) => b.version - a.version), [versions.data]);
  const { pageItems, pager } = usePagination(list);
  const v = selected ?? list[0]?.version ?? page.version;
  const prevVersion = list.filter((x) => x.version < v).map((x) => x.version)[0];
  const cur = useQuery({
    queryKey: ['wiki-version', page.id, v],
    queryFn: () => api<WikiVersionText>(`/api/wiki/pages/${page.id}/versions/${v}`),
  });
  const prev = useQuery({
    queryKey: ['wiki-version', page.id, prevVersion],
    queryFn: () => api<WikiVersionText>(`/api/wiki/pages/${page.id}/versions/${prevVersion}`),
    enabled: prevVersion !== undefined,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const diff = useMemo(() => {
    if (!cur.data) return null;
    return diffLines(prev.data ? textOf(prev.data) : '', textOf(cur.data));
  }, [cur.data, prev.data]);

  const restore = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiWithEtag<WikiPage>(`/api/wiki/pages/${page.id}/versions/${v}/restore`, {
        method: 'POST',
        ifMatch: page.etag,
      });
      await onRestored(res.data);
      setNotice(t.restored(v, res.data.version));
    } catch (e) {
      if (e instanceof ApiError && e.status === 412) {
        setError(new Error(t.stale));
        await onStale();
      } else setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="split">
      <div className="card">
        <h5>{t.versions}</h5>
        {versions.isPending ? <Loading /> : null}
        {versions.error ? <ErrorBox error={versions.error} /> : null}
        <table className="t">
          <tbody>
            {pageItems.map((x) => (
              <tr
                key={x.version}
                className="clickable"
                onClick={() => onSelect(x.version)}
                style={x.version === v ? { background: 'var(--soft)' } : undefined}
              >
                <td>
                  <b>{x.version}</b>
                </td>
                <td>
                  {x.author}
                  {x.deleted ? (
                    <>
                      {' '}
                      <span className="st err">{t.deleted}</span>
                    </>
                  ) : null}
                  <br />
                  <span className="muted small">{fmtDateTime(x.createdAt)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <TablePager {...pager} />
      </div>
      <div>
        <div className="row" style={{ marginBottom: 8 }}>
          <b>{prevVersion !== undefined ? t.compare(prevVersion, v) : t.firstVersion(v)}</b>
          <span style={{ flex: 1 }} />
          {v !== page.version ? (
            <button type="button" className="btn" onClick={restore} disabled={busy || !cur.data}>
              {busy ? <span className="spinner" /> : <Undo2 className="i" />}
              {t.restore(v)}
            </button>
          ) : (
            <span className="small muted">{t.current}</span>
          )}
        </div>
        {notice ? <div className="notice ok">{notice}</div> : null}
        {error ? <ErrorBox error={error} /> : null}
        {cur.error ? <ErrorBox error={cur.error} /> : null}
        {cur.isPending || (prevVersion !== undefined && prev.isPending) ? <Loading /> : null}
        {diff ? <DiffView lines={diff} /> : null}
        <div className="small muted" style={{ marginTop: 8 }}>
          {t.restoreHint}
        </div>
      </div>
    </div>
  );
}
