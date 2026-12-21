import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { FlaskConical, Plus, RotateCcw, Save, Search, Undo2, X } from 'lucide-react';
import { HYBRID_DEFAULTS, type HybridSearch, type SearchFilters, type SearchHit } from '@yacrag/shared';
import { HybridChanges, HybridFields, hybridValid, sameHybrid } from '@/components/hybrid-search';
import { InfoTip } from '@/components/info-tip';
import { HitModal, RankMove, fmt } from '@/components/search-hit';
import { ConfirmDialog, Empty, ErrorBox, Loading, PageHead, useToast } from '@/components/ui';
import { accessOf } from '@/lib/access';
import { api } from '@/lib/api';
import { sourceLabel } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { qk, useMe, useSettings, useSources } from '@/lib/queries';
import type { InstanceSettings } from '@/lib/types';
import { useWorkspace } from '@/lib/workspace';
import { usePageNames } from '@/lib/page-title';

const M = defineMessages({
  de: {
    title: 'Such-Labor',
    intro:
      'Dieselbe Suche mit mehreren Einstellungen nebeneinander. A ist die Referenz: die anderen Spalten zeigen, wie sich jeder Treffer gegenüber A bewegt; „+ Spalte“ fügt bis zu vier hinzu. Die Werte gelten nur hier, bis ein Mandanten-Admin eine Spalte als Standard speichert.',
    placeholder: 'Suchbegriff oder Frage',
    addColumn: 'Spalte',
    addColumnHint: 'Weitere Spalte zum Vergleich (höchstens 4)',
    removeColumn: (c: string) => `Spalte ${c} entfernen`,
    submit: 'Suchen',
    asChat: 'Wie der Chat',
    asChatHint: 'Wie eine Suche des Chats: 8 Treffer, Mindest-Ähnlichkeit mindestens 0,30',
    rerank: 'Reranker',
    rerankOn:
      'Reranker an: ordnet die Kandidaten mit einem Cross-Encoder neu, der Frage und Abschnitt zusammen liest. Klick schaltet ihn für diese Spalte aus.',
    rerankOff: 'Reranker aus: Reihenfolge nur aus der hybriden Suche (RRF). Klick schaltet ihn für diese Spalte ein.',
    rerankNone: 'Kein Reranker eingerichtet (RERANK_PROVIDER und RERANK_MODEL in der Umgebung).',
    rerankLabel: 'Rerank',
    rerankHint:
      'Relevanz laut Reranker (0–1): er liest Frage und Abschnitt zusammen und bestimmt mit diesem Wert die Reihenfolge. Treffer unter RERANK_MIN_SCORE fallen weg.',
    enterQuery: 'Suchbegriff eingeben. Tipp: echte Fragen aus dem Chat oder den Analytics nehmen.',
    noAccess: 'Das Such-Labor ist für Workspace- und Mandanten-Admins.',
    loadDefault: 'Standard laden',
    save: 'Als Standard speichern',
    saved: (c: string) => `Spalte ${c} als Standard gespeichert`,
    saveTitle: (c: string) => `Spalte ${c} als Standard speichern?`,
    saveText:
      'Die Werte gelten danach für alle Suchen, den Chat, die Recherche und MCP im ganzen Mandanten. Das ändert sich gegenüber dem jetzigen Standard:',
    saveConfirm: 'Speichern',
    factory: 'Werkseinstellung',
    factoryHint: 'Den gespeicherten Standard auf die eingebauten Werte zurücksetzen',
    factoryTitle: 'Standard auf Werkseinstellung zurücksetzen?',
    factoryText:
      'Der gespeicherte Standard wird für den ganzen Mandanten auf die eingebauten Werte gesetzt. Das ändert sich:',
    factoryConfirm: 'Zurücksetzen',
    factoryDone: 'Standard auf Werkseinstellung zurückgesetzt',
    isDefault: 'Standard',
    invalid: 'Mindestens ein Gewicht muss größer als 0 sein.',
    searching: 'Suche läuft …',
    hits: (n: number) => `${n} Treffer`,
    sameTop: (same: number, n: number) => `Top ${n} wie A: ${same}/${n}`,
    noHits: 'Keine Treffer',
    docId: 'Dokument-ID',
    sim: (v: string) => `Ähnl. ${v}`,
    simLabel: 'Ähnlichkeit',
    wordOnly: 'nur BM25',
    simHint:
      'Vektor-Ähnlichkeit (0–1, ähnliche Bedeutung). Die Mindest-Ähnlichkeit schneidet hier ab; Treffer nur über BM25 (Wortlaut) haben keine.',
    rrfHint:
      'RRF-Score: je Liste Gewicht / (k + Platz), zusammengezählt. Bestimmt die Reihenfolge, ist aber keine Ähnlichkeit.',
    chunkId: 'Chunk-ID',
    chatCut: 'Bis hier liest der Chat (8 Treffer)',
    column: (c: string) => `Spalte ${c}`,
    workspaceHint: (name: string) => `Workspace ${name}`,
    allWorkspaces: 'alle Workspaces',
  },
  en: {
    title: 'Search lab',
    intro:
      'The same search with several settings side by side. A is the reference: the other columns show how each hit moves against A; “+ Column” adds up to four. The values apply here only until a tenant admin saves a column as the default.',
    placeholder: 'Search term or question',
    addColumn: 'Column',
    addColumnHint: 'Another column to compare (at most 4)',
    removeColumn: (c: string) => `Remove column ${c}`,
    submit: 'Search',
    asChat: 'Like the chat',
    asChatHint: 'Like a search of the chat: 8 hits, minimum similarity at least 0.30',
    rerank: 'Reranker',
    rerankOn:
      'Reranker on: a cross-encoder that reads question and passage together reorders the candidates. Click to turn it off for this column.',
    rerankOff: 'Reranker off: order from the hybrid search (RRF) only. Click to turn it on for this column.',
    rerankNone: 'No reranker configured (RERANK_PROVIDER and RERANK_MODEL in the environment).',
    rerankLabel: 'Rerank',
    rerankHint:
      'Relevance by the reranker (0–1): it reads question and passage together and sets the order by this value. Hits below RERANK_MIN_SCORE are dropped.',
    enterQuery: 'Enter a search term. Tip: use real questions from the chat or the analytics.',
    noAccess: 'The search lab is for workspace and tenant admins.',
    loadDefault: 'Load default',
    save: 'Save as default',
    saved: (c: string) => `Column ${c} saved as the default`,
    saveTitle: (c: string) => `Save column ${c} as the default?`,
    saveText:
      'The values then apply to every search, the chat, research and MCP in the whole tenant. This changes against the current default:',
    saveConfirm: 'Save',
    factory: 'Factory settings',
    factoryHint: 'Reset the stored default to the built-in values',
    factoryTitle: 'Reset the default to factory settings?',
    factoryText: 'The stored default is set to the built-in values for the whole tenant. This changes:',
    factoryConfirm: 'Reset',
    factoryDone: 'Default reset to factory settings',
    isDefault: 'default',
    invalid: 'At least one weight must be above 0.',
    searching: 'Searching …',
    hits: (n: number) => (n === 1 ? '1 result' : `${n} results`),
    sameTop: (same: number, n: number) => `top ${n} as in A: ${same}/${n}`,
    noHits: 'No results',
    docId: 'Document ID',
    sim: (v: string) => `sim. ${v}`,
    simLabel: 'Similarity',
    wordOnly: 'BM25 only',
    simHint:
      'Vector similarity (0–1, similar meaning). The minimum similarity cuts here; hits found only by BM25 (wording) have none.',
    rrfHint: 'RRF score: per list weight / (k + rank), summed. It sets the order but is not a similarity.',
    chunkId: 'Chunk ID',
    chatCut: 'The chat reads up to here (8 hits)',
    column: (c: string) => `Column ${c}`,
    workspaceHint: (name: string) => `Workspace ${name}`,
    allWorkspaces: 'all workspaces',
  },
});

/** Column names; the lab starts with A and B, „+ Spalte“ adds up to D. */
const NAMES = ['A', 'B', 'C', 'D'] as const;
const MIN_COLUMNS = 2;
const fits = (n: number) => n >= MIN_COLUMNS && n <= NAMES.length;
/** Hits per column; the chat reads the first 8 of each search. */
const LIMIT = 20;
const CHAT_LIMIT = 8;
const CHAT_MIN_SIMILARITY = 0.3;
const STORE_KEY = 'kb.searchLab.columns';
const RERANK_KEY = 'kb.searchLab.rerank';

function loadRerank(): boolean[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(RERANK_KEY) ?? 'null') as unknown;
    if (Array.isArray(raw) && fits(raw.length)) return raw.map((x) => x !== false);
  } catch {
    /* fresh start */
  }
  return [];
}

/** Starting point of column i: the stored default, more weight on BM25, more weight on vector, the default again. */
const preset = (i: number, base: HybridSearch): HybridSearch =>
  i === 1
    ? { ...base, keywordWeight: Math.min(3, base.keywordWeight * 2 || 1) }
    : i === 2
      ? { ...base, vectorWeight: Math.min(3, base.vectorWeight * 2 || 1) }
      : base;

function loadColumns(base: HybridSearch): HybridSearch[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(STORE_KEY) ?? 'null') as Partial<HybridSearch>[] | null;
    if (Array.isArray(raw) && fits(raw.length)) return raw.map((c) => ({ ...base, ...c }));
  } catch {
    /* fresh start */
  }
  return [preset(0, base), preset(1, base)];
}

export const Route = createFileRoute('/_app/search-lab')({
  validateSearch: (s: Record<string, unknown>): { q?: string } => ({
    q: typeof s.q === 'string' && s.q.trim() ? s.q : undefined,
  }),
  component: SearchLabPage,
});

function SearchLabPage() {
  const t = useT(M);
  const names = usePageNames();
  const params = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const me = useMe();
  const access = accessOf(me);
  const { workspaceId } = useWorkspace();
  const settings = useSettings();
  const sources = useSources(workspaceId ? [workspaceId] : []);
  const qc = useQueryClient();
  const toast = useToast();
  const stored = useMemo<HybridSearch>(() => ({ ...HYBRID_DEFAULTS, ...settings.data?.hybridSearch }), [settings.data]);

  const [input, setInput] = useState(params.q ?? '');
  useEffect(() => setInput(params.q ?? ''), [params.q]);
  const [cols, setCols] = useState<HybridSearch[] | null>(null);
  const [applied, setApplied] = useState<HybridSearch[] | null>(null);
  const [asChat, setAsChat] = useState(false);
  const [rerank, setRerank] = useState<boolean[]>(loadRerank);
  useEffect(() => window.localStorage.setItem(RERANK_KEY, JSON.stringify(rerank)), [rerank]);
  const [confirm, setConfirm] = useState<{ col: number } | 'factory' | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [open, setOpen] = useState<{ hit: SearchHit; hits: SearchHit[] } | null>(null);

  // Columns start from the stored values (or the last session's) once the settings are there.
  useEffect(() => {
    if (settings.data && !cols) setCols(loadColumns(stored));
  }, [settings.data, stored, cols]);
  useEffect(() => {
    if (!cols) return;
    window.localStorage.setItem(STORE_KEY, JSON.stringify(cols));
    const id = setTimeout(() => setApplied(cols), 300);
    return () => clearTimeout(id);
  }, [cols]);

  const filters = useMemo<SearchFilters>(
    () => ({ status: ['active'], ...(workspaceId ? { workspaceIds: [workspaceId] } : {}) }),
    [workspaceId],
  );
  const limit = asChat ? CHAT_LIMIT : LIMIT;
  /** Rerank per column; columns without an entry search with the reranker (like the rest of the platform). */
  const rerankOf = (i: number) => rerank[i] ?? true;
  const results = useQueries({
    queries: (cols ?? []).map((_, i) => {
      const h = applied?.[i];
      const hybrid = h && asChat ? { ...h, minSimilarity: Math.max(h.minSimilarity, CHAT_MIN_SIMILARITY) } : h;
      return {
        queryKey: ['search-lab', params.q, filters, limit, hybrid, rerankOf(i)],
        queryFn: () =>
          api<{ hits: SearchHit[]; reranker: boolean }>('/api/search', {
            method: 'POST',
            body: { query: params.q, filters, limit, hybrid, ...(rerankOf(i) ? {} : { rerank: false }) },
          }),
        enabled: Boolean(params.q) && Boolean(hybrid) && hybridValid(hybrid!) && access.workspaceAdmin,
      };
    }),
  });
  const hitsA = results[0]?.data?.hits;
  /** Whether the instance has a reranker; known after the first answer. */
  const rerankerAvailable = results.find((r) => r.data)?.data?.reranker;
  const rankInA = useMemo(() => new Map((hitsA ?? []).map((h, i) => [h.chunkId, i + 1])), [hitsA]);

  const sourceName = (connectorId: string) => {
    const s = sources.data?.find((x) => x.connectorId === connectorId);
    return s ? (s.name === s.connectorId ? sourceLabel(s.sourceType) : s.name) : undefined;
  };
  const wsName = workspaceId ? me.workspaces.find((w) => w.id === workspaceId)?.name : null;

  const setCol = (i: number, v: HybridSearch) => setCols((cs) => cs && cs.map((c, j) => (j === i ? v : c)));
  const addColumn = () => {
    if (!cols || cols.length >= NAMES.length) return;
    setCols([...cols, preset(cols.length, stored)]);
    setRerank((rs) => [...cols.map((_, j) => rs[j] ?? true), true]);
  };
  const removeColumn = (i: number) => {
    if (!cols || cols.length <= MIN_COLUMNS) return;
    const drop = <T,>(xs: T[]) => xs.filter((_, j) => j !== i);
    setCols(drop(cols));
    setApplied((a) => a && drop(a));
    setRerank((rs) => drop(cols.map((_, j) => rs[j] ?? true)));
    setHover(null);
  };
  /** Stores the hybrid values as the tenant's default; errors stay in the confirmation dialog. */
  const storeDefault = async (hybridSearch: HybridSearch, done: string) => {
    const next = await api<InstanceSettings>('/api/admin/settings', { method: 'PUT', body: { hybridSearch } });
    qc.setQueryData(qk.settings, next);
    toast.ok(done);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void navigate({ search: { q: input.trim() || undefined } });
  };

  if (!access.workspaceAdmin)
    return (
      <div className="content">
        <PageHead title={t.title} back="/search" />
        <Empty>{t.noAccess}</Empty>
      </div>
    );

  return (
    <div className="content">
      <PageHead
        title={t.title}
        pageTitle={params.q ? `„${params.q}“ – ${t.title}` : `${t.title} – ${names.search}`}
        back="/search"
      />
      <form className="row" style={{ gap: 6 }} onSubmit={submit}>
        <input
          className="input wide"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={t.placeholder}
          aria-label={t.placeholder}
          autoFocus
        />
        <button type="submit" className="btn pri">
          <Search className="i" />
          {t.submit}
        </button>
        <button
          type="button"
          className={`btn ${asChat ? 'on' : ''}`}
          aria-pressed={asChat}
          title={t.asChatHint}
          onClick={() => setAsChat((x) => !x)}
        >
          {t.asChat}
        </button>
        <button
          type="button"
          className="btn"
          title={t.addColumnHint}
          disabled={!cols || cols.length >= NAMES.length}
          onClick={addColumn}
        >
          <Plus className="i" />
          {t.addColumn}
        </button>
        {access.tenantAdmin ? (
          <button
            type="button"
            className="btn"
            title={t.factoryHint}
            disabled={!settings.data || sameHybrid(stored, HYBRID_DEFAULTS)}
            onClick={() => setConfirm('factory')}
          >
            <Undo2 className="i" />
            {t.factory}
          </button>
        ) : null}
      </form>
      <div className="small muted" style={{ margin: '4px 0 12px' }}>
        <FlaskConical className="i" /> {t.intro} {wsName ? t.workspaceHint(wsName) : t.allWorkspaces}.
      </div>
      {!cols ? <Loading /> : null}
      {cols ? (
        <div className="lab-grid">
          {cols.map((col, i) => {
            const name = NAMES[i]!;
            const r = results[i]!;
            const hits = r.data?.hits ?? [];
            const top = Math.min(CHAT_LIMIT, hits.length, results[0]?.data?.hits.length ?? 0);
            const same = i && top ? hits.slice(0, top).filter((h) => (rankInA.get(h.chunkId) ?? 99) <= top).length : 0;
            return (
              <section key={name} className="card lab-col" aria-label={t.column(name)}>
                <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                  <h5 style={{ margin: 0 }}>{name}</h5>
                  {sameHybrid(col, stored) ? <span className="st ok">{t.isDefault}</span> : null}
                  <span style={{ flex: 1 }} />
                  <button
                    type="button"
                    className={`btn sm ${rerankerAvailable && rerankOf(i) ? 'on' : ''}`}
                    aria-pressed={Boolean(rerankerAvailable && rerankOf(i))}
                    title={rerankerAvailable === false ? t.rerankNone : rerankOf(i) ? t.rerankOn : t.rerankOff}
                    disabled={rerankerAvailable === false}
                    onClick={() => setRerank((rs) => cols.map((_, j) => (j === i ? !rerankOf(j) : (rs[j] ?? true))))}
                  >
                    {t.rerank}
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    title={t.loadDefault}
                    aria-label={t.loadDefault}
                    disabled={sameHybrid(col, stored)}
                    onClick={() => setCol(i, stored)}
                  >
                    <RotateCcw className="i" />
                  </button>
                  {access.tenantAdmin ? (
                    <button
                      type="button"
                      className="btn sm"
                      title={t.save}
                      aria-label={t.save}
                      disabled={!hybridValid(col) || sameHybrid(col, stored)}
                      onClick={() => setConfirm({ col: i })}
                    >
                      <Save className="i" />
                    </button>
                  ) : null}
                  {i > 0 && cols.length > MIN_COLUMNS ? (
                    <button
                      type="button"
                      className="btn sm"
                      title={t.removeColumn(name)}
                      aria-label={t.removeColumn(name)}
                      onClick={() => removeColumn(i)}
                    >
                      <X className="i" />
                    </button>
                  ) : null}
                </div>
                <HybridFields
                  value={col}
                  onChange={(v) => setCol(i, v)}
                  base={stored}
                  idPrefix={`lab-${name}`}
                  compact
                />
                {!hybridValid(col) ? (
                  <div className="small" style={{ color: 'var(--err)' }}>
                    {t.invalid}
                  </div>
                ) : null}
                <div className="lab-hits">
                  {!params.q ? <Empty>{t.enterQuery}</Empty> : null}
                  {r.isFetching ? <Loading label={t.searching} /> : null}
                  {r.error ? <ErrorBox error={r.error} /> : null}
                  {r.data ? (
                    <div className="small muted lab-head">
                      <span>
                        {t.hits(hits.length)}
                        {i && top ? ` · ${t.sameTop(same, top)}` : ''}
                      </span>
                      <span>
                        {t.simLabel} <InfoTip label={t.simHint}>{t.simHint}</InfoTip>
                      </span>
                      {hits.some((h) => h.scoring.rerank != null) ? (
                        <span>
                          {t.rerankLabel} <InfoTip label={t.rerankHint}>{t.rerankHint}</InfoTip>
                        </span>
                      ) : null}
                      <span>
                        RRF <InfoTip label={t.rrfHint}>{t.rrfHint}</InfoTip>
                      </span>
                    </div>
                  ) : null}
                  {r.data && !hits.length ? <Empty>{t.noHits}</Empty> : null}
                  {hits.map((h, k) => (
                    <div key={h.chunkId}>
                      {k === CHAT_LIMIT && !asChat ? <div className="lab-cut">{t.chatCut}</div> : null}
                      <button
                        type="button"
                        className={`lab-hit ${hover === h.chunkId ? 'hl' : ''}`}
                        onMouseEnter={() => setHover(h.chunkId)}
                        onMouseLeave={() => setHover(null)}
                        onFocus={() => setHover(h.chunkId)}
                        onBlur={() => setHover(null)}
                        onClick={() => setOpen({ hit: h, hits })}
                      >
                        <span className="lab-rank">{k + 1}</span>
                        <span className="lab-title">
                          <b>{h.title}</b>
                          <span className="small muted">
                            {' '}
                            · {sourceName(h.source.id) ?? sourceLabel(h.source.type)}
                          </span>
                        </span>
                        <span className="lab-ids" title={`${t.docId} ${h.documentId}\n${t.chunkId} ${h.chunkId}`}>
                          d {h.documentId.slice(0, 6)} · c {h.chunkId.slice(0, 6)}
                        </span>
                        {i ? <RankMove rank={k + 1} baseRank={rankInA.get(h.chunkId) ?? 0} label="A" /> : null}
                        <span className="lab-sim">
                          {h.scoring.vector ? t.sim(fmt(h.scoring.vector.similarity, 2)) : t.wordOnly}
                        </span>
                        {h.scoring.rerank != null ? (
                          <span className="score lab-rerank">{fmt(h.scoring.rerank, 2)}</span>
                        ) : null}
                        <span className="score">{fmt(h.scoring.rrf)}</span>
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      ) : null}
      {confirm && cols ? (
        <ConfirmDialog
          title={confirm === 'factory' ? t.factoryTitle : t.saveTitle(NAMES[confirm.col]!)}
          text={
            <>
              <p style={{ marginTop: 0 }}>{confirm === 'factory' ? t.factoryText : t.saveText}</p>
              <HybridChanges from={stored} to={confirm === 'factory' ? HYBRID_DEFAULTS : cols[confirm.col]!} />
            </>
          }
          confirmLabel={confirm === 'factory' ? t.factoryConfirm : t.saveConfirm}
          danger={confirm === 'factory'}
          onConfirm={() =>
            confirm === 'factory'
              ? storeDefault(HYBRID_DEFAULTS, t.factoryDone)
              : storeDefault(cols[confirm.col]!, t.saved(NAMES[confirm.col]!))
          }
          onClose={() => setConfirm(null)}
        />
      ) : null}
      {open ? (
        <HitModal
          hit={open.hit}
          query={params.q ?? ''}
          sourceName={sourceName(open.hit.source.id)}
          maxBm25={Math.max(0, ...open.hits.map((h) => h.scoring.bm25?.score ?? 0))}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </div>
  );
}
