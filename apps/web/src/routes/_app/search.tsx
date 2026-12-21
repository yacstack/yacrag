import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { FlaskConical, RotateCcw, Save, Search, SlidersHorizontal } from 'lucide-react';
import {
  FILETYPES,
  HYBRID_DEFAULTS,
  type DocumentStatus,
  type HybridSearch,
  type SearchFilters,
  type SearchHit,
} from '@yacrag/shared';
import { HybridFields, hybridDiff, hybridValid, sameHybrid } from '@/components/hybrid-search';
import { HitCard, HitModal } from '@/components/search-hit';
import { Empty, ErrorBox, Loading, useToast } from '@/components/ui';
import { AppSelect } from '@/components/app-select';
import { accessOf } from '@/lib/access';
import { api, errorMessage } from '@/lib/api';
import { sourceLabel, statusLabel } from '@/lib/format';
import { useDocumentTypeLabel } from '@/lib/document-types';
import { defineMessages, useT } from '@/lib/i18n';
import { qk, useMe, useSettings, useSources, useTags } from '@/lib/queries';
import type { InstanceSettings } from '@/lib/types';
import { useWorkspace } from '@/lib/workspace';
import { usePageNames, usePageTitle } from '@/lib/page-title';
import { validateKbSearch } from '@/lib/kb-scope';

type Since = '30d' | '12m';

const M = defineMessages({
  de: {
    placeholder: 'Suchbegriff oder Frage',
    search: 'Suche',
    submit: 'Suchen',
    filter: 'Filter',
    source: 'Quelle',
    clearSelection: 'Auswahl aufheben',
    selectAllSources: 'Alle Quellen auswählen',
    all: 'Alle',
    none: 'keine',
    documentType: 'Dokumentart',
    tags: 'Schlagwörter',
    filetype: 'Dateityp',
    language: 'Sprache',
    changed: 'Geändert',
    any: 'beliebig',
    last30Days: 'letzte 30 Tage',
    last12Months: 'letzte 12 Monate',
    status: 'Status',
    intro: 'Suchbegriff eingeben. Die Suche verbindet BM25 (Wortlaut) und Vektor (Bedeutung).',
    searching: 'Suche läuft …',
    hits: (n: number) => `${n} Treffer`,
    workspace: (name: string) => `Workspace ${name}`,
    allWorkspaces: 'alle Workspaces',
    noHits: 'Keine Treffer. Filter lockern oder anders formulieren.',
    tune: 'Feineinstellung',
    tuneTitle: 'Hybride Suche ausprobieren',
    tuneHint:
      'Regler verschieben: Die Suche läuft sofort mit den neuen Werten, nur für dich. Jeder Treffer zeigt, wie sich sein Platz gegenüber dem Standard verändert.',
    tuneActive: 'Testwerte aktiv. ▲/▼ zeigen den Platz gegenüber dem Standard, „neu“ fehlt im Standard-Ergebnis.',
    tuneReset: 'Zurücksetzen',
    lab: 'Labor',
    labHint: 'Such-Labor: dieselbe Suche mit drei Einstellungen nebeneinander vergleichen',
    tuneSave: 'Als Standard speichern',
    tuneSaved: 'Als Standard für die Instanz gespeichert',
    tuneInvalid: 'Mindestens ein Gewicht muss größer als 0 sein.',
    testValues: 'Testwerte',
    dropped: (n: number) => `${n} Treffer des Standards fehlen`,
  },
  en: {
    placeholder: 'Search term or question',
    search: 'Search',
    submit: 'Search',
    filter: 'Filters',
    source: 'Source',
    clearSelection: 'Clear selection',
    selectAllSources: 'Select all sources',
    all: 'All',
    none: 'none',
    documentType: 'Document type',
    tags: 'Keywords',
    filetype: 'File type',
    language: 'Language',
    changed: 'Modified',
    any: 'any time',
    last30Days: 'last 30 days',
    last12Months: 'last 12 months',
    status: 'Status',
    intro: 'Enter a search term. Search combines BM25 (wording) and vector (meaning).',
    searching: 'Searching …',
    hits: (n: number) => (n === 1 ? '1 result' : `${n} results`),
    workspace: (name: string) => `Workspace ${name}`,
    allWorkspaces: 'all workspaces',
    noHits: 'No results. Loosen the filters or rephrase.',
    tune: 'Fine-tuning',
    tuneTitle: 'Try the hybrid search',
    tuneHint:
      'Move the sliders: the search runs right away with the new values, for you only. Each hit shows how its rank changed against the default.',
    tuneActive: 'Test values active. ▲/▼ show the rank against the default, “new” is missing from the default result.',
    tuneReset: 'Reset',
    lab: 'Lab',
    labHint: 'Search lab: compare the same search with three settings side by side',
    tuneSave: 'Save as default',
    tuneSaved: 'Saved as the default of the instance',
    tuneInvalid: 'At least one weight must be above 0.',
    testValues: 'test values',
    dropped: (n: number) => `${n} hits of the default are missing`,
  },
});

interface SearchParams {
  q?: string;
  src?: string[];
  dt?: string[];
  tag?: string[];
  ft?: string[];
  lang?: string[];
  since?: Since;
  st?: DocumentStatus[];
  /** Knowledge base of the sidebar group the search was opened from. */
  kb?: string;
}

const strings = (v: unknown): string[] | undefined => {
  const arr = Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
  const out = arr.filter((x): x is string => typeof x === 'string' && x.length > 0);
  return out.length ? out : undefined;
};
const STATUSES: DocumentStatus[] = ['active', 'draft', 'archived'];

export const Route = createFileRoute('/_app/search')({
  validateSearch: (s: Record<string, unknown>): SearchParams => ({
    q: typeof s.q === 'string' && s.q.trim() ? s.q : undefined,
    src: strings(s.src),
    dt: strings(s.dt),
    tag: strings(s.tag),
    ft: strings(s.ft),
    lang: strings(s.lang),
    since: s.since === '30d' || s.since === '12m' ? s.since : undefined,
    st: strings(s.st)?.filter((x): x is DocumentStatus => STATUSES.includes(x as DocumentStatus)),
    kb: validateKbSearch(s).kb,
  }),
  component: SearchPage,
});

function sinceIso(since: Since | undefined): string | undefined {
  if (!since) return undefined;
  const d = new Date();
  if (since === '30d') d.setDate(d.getDate() - 30);
  else d.setFullYear(d.getFullYear() - 1);
  return d.toISOString();
}

function SearchPage() {
  const t = useT(M);
  const params = Route.useSearch();
  usePageTitle(params.q ? `„${params.q}“` : null, usePageNames().search);
  const navigate = useNavigate({ from: Route.fullPath });
  const me = useMe();
  const { workspaceId } = useWorkspace();
  // Facets count only documents of the workspace chosen at the top.
  const scope = workspaceId ? [workspaceId] : [];
  const sources = useSources(scope);
  const tags = useTags(scope);
  const settings = useSettings();
  const docType = useDocumentTypeLabel();
  const qc = useQueryClient();
  const toast = useToast();
  const access = accessOf(me);
  // Admins may try other values of the hybrid search; the API accepts them from everybody (bounded, own results only).
  const canTune = access.workspaceAdmin;
  const stored = useMemo<HybridSearch>(() => ({ ...HYBRID_DEFAULTS, ...settings.data?.hybridSearch }), [settings.data]);
  const [tuneOpen, setTuneOpen] = useState(false);
  const [tuning, setTuning] = useState<HybridSearch | null>(null);
  const [applied, setApplied] = useState<HybridSearch | null>(null);
  const [savingTune, setSavingTune] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setApplied(tuning), 300);
    return () => clearTimeout(id);
  }, [tuning]);
  const override = useMemo(
    () => (applied && hybridValid(applied) && !sameHybrid(applied, stored) ? hybridDiff(applied, stored) : null),
    [applied, stored],
  );
  const [input, setInput] = useState(params.q ?? '');
  const [open, setOpen] = useState<SearchHit | null>(null);
  useEffect(() => setInput(params.q ?? ''), [params.q]);

  const status = useMemo<DocumentStatus[]>(() => params.st ?? ['active'], [params.st]);
  const filters = useMemo<SearchFilters>(() => {
    const f: SearchFilters = { status };
    if (workspaceId) f.workspaceIds = [workspaceId];
    if (params.src) f.sourceIds = params.src;
    if (params.dt) f.documentTypes = params.dt;
    if (params.tag) f.tags = params.tag;
    if (params.ft) f.filetypes = params.ft as SearchFilters['filetypes'];
    if (params.lang) f.languages = params.lang;
    if (params.kb) f.kbIds = [params.kb];
    const from = sinceIso(params.since);
    if (from) f.from = from;
    return f;
  }, [workspaceId, status, params.src, params.dt, params.tag, params.ft, params.lang, params.since, params.kb]);

  const results = useQuery({
    queryKey: ['search', params.q, filters, override],
    queryFn: () =>
      api<{ hits: SearchHit[] }>('/api/search', {
        method: 'POST',
        body: { query: params.q, filters, limit: 50, ...(override ? { hybrid: override } : {}) },
      }),
    enabled: Boolean(params.q),
  });
  // With test values: the same search with the defaults, to show how each hit moved.
  const baseline = useQuery({
    queryKey: ['search', params.q, filters, null],
    queryFn: () =>
      api<{ hits: SearchHit[] }>('/api/search', { method: 'POST', body: { query: params.q, filters, limit: 50 } }),
    enabled: Boolean(params.q) && Boolean(override),
  });
  const baseRank = useMemo(
    () => (override && baseline.data ? new Map(baseline.data.hits.map((h, i) => [h.chunkId, i + 1])) : null),
    [override, baseline.data],
  );
  const dropped =
    baseRank && results.data
      ? [...baseRank.keys()].filter((id) => !results.data.hits.some((h) => h.chunkId === id)).length
      : 0;

  const saveTuning = async () => {
    if (!tuning) return;
    setSavingTune(true);
    try {
      const next = await api<InstanceSettings>('/api/admin/settings', {
        method: 'PUT',
        body: { hybridSearch: tuning },
      });
      qc.setQueryData(qk.settings, next);
      setTuning(null);
      toast.ok(t.tuneSaved);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSavingTune(false);
    }
  };

  const set = (patch: Partial<SearchParams>) =>
    void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
  const toggle = (key: 'src' | 'dt' | 'tag' | 'ft' | 'lang', value: string) => {
    const cur = params[key] ?? [];
    const next = cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value];
    set({ [key]: next.length ? next : undefined });
  };
  const toggleStatus = (value: DocumentStatus) => {
    const next = status.includes(value) ? status.filter((x) => x !== value) : [...status, value];
    set({ st: next.length ? next : undefined });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void navigate({ search: (prev) => ({ ...prev, q: input.trim() || undefined }) });
  };

  const wsName = workspaceId ? me.workspaces.find((w) => w.id === workspaceId)?.name : null;
  // Built-in sources (`wiki-<ws>`, `api-<ws>`, `upload-<ws>`) share a name in every workspace; the workspace tells them apart.
  const connectorLabel = (s: { connectorId: string; sourceType: string; name: string }) => {
    const base = s.name === s.connectorId ? sourceLabel(s.sourceType) : s.name;
    const ws = /^(?:wiki|api|upload)-(.+)$/.exec(s.connectorId)?.[1];
    const wsLabel = ws ? me.workspaces.find((w) => w.id === ws)?.name : undefined;
    return wsLabel ? `${base} (${wsLabel})` : base;
  };
  const sourceName = (connectorId: string) => {
    const s = sources.data?.find((x) => x.connectorId === connectorId);
    return s ? connectorLabel(s) : undefined;
  };
  const visibleSources = (sources.data ?? []).filter((s) => {
    const ws = /^(?:wiki|api|upload)-(.+)$/.exec(s.connectorId)?.[1];
    return !workspaceId || !ws || ws === workspaceId;
  });

  const allSources = visibleSources.length > 0 && visibleSources.every((s) => params.src?.includes(s.connectorId));

  return (
    <div className="content">
      <form className="row stickybar" onSubmit={submit}>
        <input
          className="input wide"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={t.placeholder}
          aria-label={t.search}
          autoFocus
        />
        <button type="submit" className="btn pri">
          <Search className="i" />
          {t.submit}
        </button>
        {canTune ? (
          <button
            type="button"
            className={`btn ${override ? 'on' : ''}`}
            aria-expanded={tuneOpen}
            onClick={() => setTuneOpen((o) => !o)}
          >
            <SlidersHorizontal className="i" />
            {t.tune}
            {override ? <span className="st warn">{t.testValues}</span> : null}
          </button>
        ) : null}
      </form>
      {canTune && tuneOpen ? (
        <div className="card" style={{ marginBottom: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
            <h5 style={{ margin: 0 }}>{t.tuneTitle}</h5>
            <div className="row" style={{ gap: 6 }}>
              <Link to="/search-lab" search={{ q: params.q }} className="btn sm" title={t.labHint}>
                <FlaskConical className="i" />
                {t.lab}
              </Link>
              <button type="button" className="btn sm" disabled={!tuning} onClick={() => setTuning(null)}>
                <RotateCcw className="i" />
                {t.tuneReset}
              </button>
              {access.tenantAdmin ? (
                <button
                  type="button"
                  className="btn sm pri"
                  disabled={!tuning || !hybridValid(tuning) || sameHybrid(tuning, stored) || savingTune}
                  onClick={() => void saveTuning()}
                >
                  {savingTune ? <span className="spinner" /> : <Save className="i" />}
                  {t.tuneSave}
                </button>
              ) : null}
            </div>
          </div>
          <div className="small muted" style={{ marginBottom: 8 }}>
            {override ? t.tuneActive : t.tuneHint}
          </div>
          <HybridFields value={tuning ?? stored} onChange={setTuning} base={stored} />
          {tuning && !hybridValid(tuning) ? (
            <div className="small" style={{ color: 'var(--err)' }}>
              {t.tuneInvalid}
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="split">
        <div className="card small" style={{ alignSelf: 'start' }}>
          <h5>{t.filter}</h5>
          <FilterGroup label={t.source}>
            {visibleSources.length > 1 ? (
              <button
                type="button"
                className={`chip ${allSources ? 'on' : ''}`}
                onClick={() => set({ src: allSources ? undefined : visibleSources.map((s) => s.connectorId) })}
                title={allSources ? t.clearSelection : t.selectAllSources}
              >
                {t.all}
              </button>
            ) : null}
            {visibleSources.map((s) => (
              <button
                key={s.connectorId}
                type="button"
                className={`chip ${params.src?.includes(s.connectorId) ? 'on' : ''}`}
                onClick={() => toggle('src', s.connectorId)}
                title={sourceLabel(s.sourceType)}
              >
                {connectorLabel(s)} <span className="muted">{s.count}</span>
              </button>
            ))}
            {sources.data && !visibleSources.length ? <span className="muted">{t.none}</span> : null}
          </FilterGroup>
          <FilterGroup label={t.documentType}>
            {(settings.data?.documentTypes ?? []).map((dt) => (
              <button
                key={dt}
                type="button"
                className={`chip ${params.dt?.includes(dt) ? 'on' : ''}`}
                onClick={() => toggle('dt', dt)}
              >
                {docType(dt)}
              </button>
            ))}
          </FilterGroup>
          <FilterGroup label={t.tags}>
            {(tags.data ?? []).slice(0, 30).map((tag) => (
              <button
                key={tag.concept}
                type="button"
                className={`chip ${params.tag?.includes(tag.concept) ? 'on' : ''}`}
                onClick={() => toggle('tag', tag.concept)}
              >
                {tag.concept} <span className="muted">{tag.count}</span>
              </button>
            ))}
            {tags.data && !tags.data.length ? <span className="muted">{t.none}</span> : null}
          </FilterGroup>
          <FilterGroup label={t.filetype}>
            {FILETYPES.map((f) => (
              <button
                key={f}
                type="button"
                className={`chip ${params.ft?.includes(f) ? 'on' : ''}`}
                onClick={() => toggle('ft', f)}
              >
                {f}
              </button>
            ))}
          </FilterGroup>
          <FilterGroup label={t.language}>
            {['de', 'en'].map((l) => (
              <button
                key={l}
                type="button"
                className={`chip ${params.lang?.includes(l) ? 'on' : ''}`}
                onClick={() => toggle('lang', l)}
              >
                {l}
              </button>
            ))}
          </FilterGroup>
          <FilterGroup label={t.changed}>
            <AppSelect
              className="select w-full"
              value={params.since ?? ''}
              onChange={(v) => set({ since: (v || undefined) as Since | undefined })}
              options={[
                { value: '', label: t.any },
                { value: '30d', label: t.last30Days },
                { value: '12m', label: t.last12Months },
              ]}
            />
          </FilterGroup>
          <FilterGroup label={t.status}>
            {STATUSES.map((s) => (
              <button
                key={s}
                type="button"
                className={`chip ${status.includes(s) ? 'on' : ''}`}
                onClick={() => toggleStatus(s)}
              >
                {statusLabel(s)}
              </button>
            ))}
          </FilterGroup>
        </div>
        <div style={{ minWidth: 0 }}>
          {!params.q ? <Empty>{t.intro}</Empty> : null}
          {results.isFetching ? <Loading label={t.searching} /> : null}
          {results.error ? <ErrorBox error={results.error} /> : null}
          {results.data ? (
            <>
              <div className="small muted" style={{ marginBottom: 8 }}>
                {t.hits(results.data.hits.length)} · {wsName ? t.workspace(wsName) : t.allWorkspaces}
                {override ? ` · ${t.testValues}` : ''}
                {dropped ? ` · ${t.dropped(dropped)}` : ''}
              </div>
              {!results.data.hits.length ? <Empty>{t.noHits}</Empty> : null}
              {results.data.hits.map((h, i) => (
                <HitCard
                  key={h.chunkId}
                  hit={h}
                  rank={i + 1}
                  baseRank={baseRank ? (baseRank.get(h.chunkId) ?? 0) : null}
                  query={params.q ?? ''}
                  sourceName={sourceName(h.source.id)}
                  onOpen={() => setOpen(h)}
                />
              ))}
            </>
          ) : null}
          {open ? (
            <HitModal
              hit={open}
              query={params.q ?? ''}
              sourceName={sourceName(open.source.id)}
              maxBm25={Math.max(0, ...(results.data?.hits ?? []).map((h) => h.scoring.bm25?.score ?? 0))}
              onClose={() => setOpen(null)}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="fgroup">
      <div className="fgroup-label">{label}</div>
      <div>{children}</div>
    </div>
  );
}
