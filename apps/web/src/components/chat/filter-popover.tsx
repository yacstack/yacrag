import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Filter } from 'lucide-react';
import type { SearchFilters } from '@yacrag/shared';
import { AppSelect } from '@/components/app-select';
import { useClickOutside } from '@/components/ui';
import { sourceLabel } from '@/lib/format';
import { useDocumentTypeLabel } from '@/lib/document-types';
import { defineMessages, useT } from '@/lib/i18n';
import { useMe, useSettings, useSources, useTags } from '@/lib/queries';

const M = defineMessages({
  de: {
    allSourcesShort: 'alle Quellen',
    days30: '30 Tage',
    months12: '12 Monate',
    allSources: 'Alle Quellen',
    buttonTitle: 'Filter für die Antwort',
    filter: 'Filter',
    reset: 'Zurücksetzen',
    workspace: 'Workspace',
    fixedWorkspace: (name: string) => `Sucht in „${name}“. Wechseln über den Workspace oben in der Leiste.`,
    source: 'Quelle',
    clearSelection: 'Auswahl aufheben',
    selectAllSources: 'Alle Quellen auswählen',
    all: 'Alle',
    noSources: 'Keine Quellen',
    documentType: 'Dokumentart',
    tags: 'Tags',
    period: 'Zeitraum (geändert)',
    any: 'beliebig',
    last30Days: 'letzte 30 Tage',
    last12Months: 'letzte 12 Monate',
  },
  en: {
    allSourcesShort: 'all sources',
    days30: '30 days',
    months12: '12 months',
    allSources: 'All sources',
    buttonTitle: 'Filters for the answer',
    filter: 'Filters',
    reset: 'Reset',
    workspace: 'Workspace',
    fixedWorkspace: (name: string) => `Searches in "${name}". Switch with the workspace in the top bar.`,
    source: 'Source',
    clearSelection: 'Clear selection',
    selectAllSources: 'Select all sources',
    all: 'All',
    noSources: 'No sources',
    documentType: 'Document type',
    tags: 'Tags',
    period: 'Period (modified)',
    any: 'any time',
    last30Days: 'last 30 days',
    last12Months: 'last 12 months',
  },
});

export interface ChatFilterState {
  workspaceIds: string[];
  sourceIds: string[];
  tags: string[];
  documentTypes: string[];
  since: '' | '30d' | '12m';
}

export const EMPTY_FILTERS: ChatFilterState = {
  workspaceIds: [],
  sourceIds: [],
  tags: [],
  documentTypes: [],
  since: '',
};

/** Filters for the API; the top-bar workspace applies when none is chosen here. */
export function toSearchFilters(f: ChatFilterState, topWorkspace: string | null): SearchFilters | undefined {
  const out: SearchFilters = {};
  const ws = f.workspaceIds.length ? f.workspaceIds : topWorkspace ? [topWorkspace] : [];
  if (ws.length) out.workspaceIds = ws;
  if (f.sourceIds.length) out.sourceIds = f.sourceIds;
  if (f.tags.length) out.tags = f.tags;
  if (f.documentTypes.length) out.documentTypes = f.documentTypes;
  if (f.since) {
    const d = new Date();
    if (f.since === '30d') d.setDate(d.getDate() - 30);
    else d.setFullYear(d.getFullYear() - 1);
    out.from = d.toISOString();
  }
  return Object.keys(out).length ? out : undefined;
}

const toggle = (xs: string[], x: string) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);

/** The filter pill of the composer (S02.9): workspace, source, tags, document type, period. */
export function FilterPopover({
  value,
  onChange,
  topWorkspace,
  fixedWorkspace = false,
}: {
  value: ChatFilterState;
  onChange: (f: ChatFilterState) => void;
  topWorkspace: string | null;
  /** The chat belongs to `topWorkspace`: no other workspace can be chosen. */
  fixedWorkspace?: boolean;
}) {
  const t = useT(M);
  const me = useMe();
  const [open, setOpen] = useState(false);
  // The period list opens in a portal outside `ref`: a click into it must not close the popover.
  const ref = useClickOutside<HTMLDivElement>(open, () => setOpen(false));
  const btnRef = useRef<HTMLButtonElement>(null);
  const [place, setPlace] = useState<CSSProperties>({});

  // Fit the popover into the window: open towards the larger free space and cap its height there,
  // so it never runs under the top bar or off the screen.
  useLayoutEffect(() => {
    if (!open) return;
    const fit = () => {
      const r = btnRef.current?.getBoundingClientRect();
      if (!r) return;
      const top = document.querySelector('.top')?.getBoundingClientRect().bottom ?? 0;
      const gap = 16;
      const above = r.top - top - gap;
      const below = window.innerHeight - r.bottom - gap;
      setPlace(
        below > above
          ? { top: 'calc(100% + 8px)', bottom: 'auto', maxHeight: Math.max(160, below) }
          : { maxHeight: Math.max(160, above) },
      );
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [open]);
  // Sources and tags follow the workspaces chosen here, else the one from the top bar.
  const chosen = fixedWorkspace ? [] : value.workspaceIds;
  const scope = chosen.length ? chosen : topWorkspace ? [topWorkspace] : [];
  const sources = useSources(scope);
  const tags = useTags(scope);
  const settings = useSettings();
  const docType = useDocumentTypeLabel();
  const wsName = (id: string) => me.workspaces.find((w) => w.id === id)?.name ?? id;

  const allIds = (sources.data ?? []).map((s) => s.connectorId);
  const allSources = allIds.length > 0 && allIds.every((id) => value.sourceIds.includes(id));
  // A workspace fixed by the top bar is no filter: it is neither in the label nor makes the button look active.
  const parts = [
    ...chosen.map(wsName),
    ...value.documentTypes.map(docType),
    ...value.tags,
    ...(allSources
      ? [t.allSourcesShort]
      : value.sourceIds.map((id) => sources.data?.find((s) => s.connectorId === id)?.name ?? id)),
    ...(value.since === '30d' ? [t.days30] : value.since === '12m' ? [t.months12] : []),
  ];
  const label = parts.length
    ? parts.length > 2
      ? `${parts.slice(0, 2).join(' · ')} +${parts.length - 2}`
      : parts.join(' · ')
    : t.allSources;
  const active = parts.length > 0;

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button
        ref={btnRef}
        type="button"
        className={`pill ${active ? 'on' : ''}`}
        onClick={() => setOpen((o) => !o)}
        title={t.buttonTitle}
      >
        <Filter className="i" />
        {label}
      </button>
      {open ? (
        <div className="popover small" style={place}>
          <div className="row" style={{ marginBottom: 6 }}>
            <b style={{ flex: 1 }}>{t.filter}</b>
            <button type="button" className="btn sm" onClick={() => onChange(EMPTY_FILTERS)}>
              {t.reset}
            </button>
          </div>
          {fixedWorkspace && topWorkspace ? (
            <>
              <div className="fgroup-label">{t.workspace}</div>
              <div>{t.fixedWorkspace(wsName(topWorkspace))}</div>
            </>
          ) : (
            <>
              <div className="fgroup-label">{t.workspace}</div>
              <div>
                {me.workspaces.map((w) => (
                  <button
                    key={w.id}
                    type="button"
                    className={`chip ${value.workspaceIds.includes(w.id) ? 'on' : ''}`}
                    onClick={() => onChange({ ...value, workspaceIds: toggle(value.workspaceIds, w.id) })}
                  >
                    {w.name}
                  </button>
                ))}
              </div>
            </>
          )}
          <div className="fgroup-label fgroup-sep">
            {t.source}
          </div>
          <div>
            {allIds.length > 1 ? (
              <button
                type="button"
                className={`chip ${allSources ? 'on' : ''}`}
                onClick={() => onChange({ ...value, sourceIds: allSources ? [] : allIds })}
                title={allSources ? t.clearSelection : t.selectAllSources}
              >
                {t.all}
              </button>
            ) : null}
            {(sources.data ?? []).map((s) => (
              <button
                key={s.connectorId}
                type="button"
                className={`chip ${value.sourceIds.includes(s.connectorId) ? 'on' : ''}`}
                onClick={() => onChange({ ...value, sourceIds: toggle(value.sourceIds, s.connectorId) })}
              >
                {s.name !== s.connectorId ? s.name : sourceLabel(s.sourceType)} <span className="muted">{s.count}</span>
              </button>
            ))}
            {sources.data && !sources.data.length ? <span className="muted">{t.noSources}</span> : null}
          </div>
          <div className="fgroup-label fgroup-sep">
            {t.documentType}
          </div>
          <div>
            {(settings.data?.documentTypes ?? []).map((dt) => (
              <button
                key={dt}
                type="button"
                className={`chip ${value.documentTypes.includes(dt) ? 'on' : ''}`}
                onClick={() => onChange({ ...value, documentTypes: toggle(value.documentTypes, dt) })}
              >
                {docType(dt)}
              </button>
            ))}
          </div>
          {tags.data?.length ? (
            <>
              <div className="fgroup-label fgroup-sep">
                {t.tags}
              </div>
              <div>
                {tags.data.slice(0, 40).map((tag) => (
                  <button
                    key={tag.concept}
                    type="button"
                    className={`chip ${value.tags.includes(tag.concept) ? 'on' : ''}`}
                    onClick={() => onChange({ ...value, tags: toggle(value.tags, tag.concept) })}
                  >
                    {tag.concept} <span className="muted">{tag.count}</span>
                  </button>
                ))}
              </div>
            </>
          ) : null}
          <div className="fgroup-label fgroup-sep">
            {t.period}
          </div>
          <AppSelect
            className="select"
            value={value.since}
            onChange={(v) => onChange({ ...value, since: v as ChatFilterState['since'] })}
            options={[
              { value: '', label: t.any },
              { value: '30d', label: t.last30Days },
              { value: '12m', label: t.last12Months },
            ]}
          />
        </div>
      ) : null}
    </div>
  );
}
