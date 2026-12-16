import { Link, createFileRoute } from '@tanstack/react-router';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Download, Search, Sparkles, ThumbsDown, ThumbsUp } from 'lucide-react';
import type { AnalyticsAnswer, AnalyticsResult } from '@yacrag/shared';
import { Empty, ErrorBox, Loading, PageHead, useToast } from '@/components/ui';
import { AppSelect } from '@/components/app-select';
import { api } from '@/lib/api';
import { download, fmtDateTime, fmtNumber } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { useKbs, useMe, useSettings } from '@/lib/queries';
import { useWorkspace } from '@/lib/workspace';
import { Checkbox } from '@/components/shadcn/checkbox';

export const Route = createFileRoute('/_app/admin/analytics')({
  component: AnalyticsPage,
});

const M = defineMessages({
  de: {
    title: 'Analytics',
    intro:
      'Fragen und Antworten aus den Chats, ohne Namen der fragenden Personen. Workspace-Admins sehen ihre Workspaces, Mandanten-Admins alle. Gelöschte Chats und Chats nach Ablauf der Aufbewahrung fehlen.',
    periods: {
      '7': 'letzte 7 Tage',
      '30': 'letzte 30 Tage',
      '90': 'letzte 90 Tage',
      '365': 'letztes Jahr',
      '': 'alle',
    } as Record<string, string>,
    period: 'Zeitraum',
    rating: 'Bewertung',
    ratings: { '': 'Bewertung: alle', up: 'Hilfreich', down: 'Nicht hilfreich', none: 'Unbewertet' } as Record<
      string,
      string
    >,
    category: 'Kategorie',
    allCategories: 'Kategorie: alle',
    uncategorized: 'Ohne Kategorie',
    onlyNotFound: 'Nur unbeantwortete',
    search: 'In Fragen und Antworten suchen',
    answers: 'Antworten',
    up: 'Hilfreich',
    down: 'Nicht hilfreich',
    notFound: 'Nichts gefunden',
    of: (n: string) => `von ${n}`,
    categorize: (n: string) => `${n} ohne Kategorie: jetzt kategorisieren`,
    recategorize: 'Alle neu kategorisieren',
    recategorizeHint: 'Nach einer Änderung der Kategorien (Einstellungen) die Fragen neu zuordnen.',
    categorizing: 'Kategorisiere …',
    categorized: (n: number) => `${n} Fragen kategorisiert`,
    noLlm: 'Kein Sprachmodell konfiguriert: Kategorisieren ist nicht möglich.',
    time: 'Zeit',
    workspace: 'Workspace',
    question: 'Frage und Antwort',
    sources: 'Quellen',
    feedback: 'Bewertung',
    more: 'ganze Antwort',
    less: 'kürzer',
    empty: 'Keine Fragen für diese Auswahl.',
    prev: 'Zurück',
    next: 'Weiter',
    range: (from: number, to: number, total: string) => `${from}–${to} von ${total}`,
    exportCsv: 'Export CSV',
    csvHead: [
      'Zeit',
      'Workspace',
      'Kategorie',
      'Frage',
      'Antwort',
      'Quellen',
      'Nichts gefunden',
      'Bewertung',
      'Kommentar',
    ],
    yes: 'ja',
    off: 'Analytics ist ausgeschaltet. Mandanten-Admins schalten sie unter Einstellungen ein, danach Workspace-Admins für ihre Workspaces und Wissensbasen.',
    counted: 'Gezählt werden Fragen aus Workspaces und Wissensbasen mit eingeschalteter Analytics, ab dem Einschalten.',
    allKbs: 'Wissensbasis: alle',
  },
  en: {
    title: 'Analytics',
    intro:
      'Questions and answers from the chats, without the names of the people who asked. Workspace admins see their workspaces, tenant admins all of them. Deleted chats and chats past the retention period are missing.',
    periods: { '7': 'last 7 days', '30': 'last 30 days', '90': 'last 90 days', '365': 'last year', '': 'all' },
    period: 'Period',
    rating: 'Rating',
    ratings: { '': 'Rating: all', up: 'Helpful', down: 'Not helpful', none: 'Not rated' },
    category: 'Category',
    allCategories: 'Category: all',
    uncategorized: 'No category',
    onlyNotFound: 'Unanswered only',
    search: 'Search questions and answers',
    answers: 'Answers',
    up: 'Helpful',
    down: 'Not helpful',
    notFound: 'Nothing found',
    of: (n: string) => `of ${n}`,
    categorize: (n: string) => `${n} without category: categorize now`,
    recategorize: 'Categorize all again',
    recategorizeHint: 'After changing the categories (settings), sort the questions again.',
    categorizing: 'Categorizing …',
    categorized: (n: number) => `${n} questions categorized`,
    noLlm: 'No language model configured: categorizing is not possible.',
    time: 'Time',
    workspace: 'Workspace',
    question: 'Question and answer',
    sources: 'Sources',
    feedback: 'Rating',
    more: 'whole answer',
    less: 'shorter',
    empty: 'No questions for this selection.',
    prev: 'Previous',
    next: 'Next',
    range: (from: number, to: number, total: string) => `${from}–${to} of ${total}`,
    exportCsv: 'Export CSV',
    csvHead: ['Time', 'Workspace', 'Category', 'Question', 'Answer', 'Sources', 'Nothing found', 'Rating', 'Comment'],
    yes: 'yes',
    off: 'Analytics is switched off. Tenant admins switch it on under Settings, then workspace admins for their workspaces and knowledge bases.',
    counted:
      'Questions count from workspaces and knowledge bases with analytics switched on, from the moment it was switched on.',
    allKbs: 'Knowledge base: all',
  },
});

const PAGE = 50;
const csv = (v: string) => `"${v.replace(/"/g, '""')}"`;

/** Questions and answers of the chats, anonymous, with ratings and the categories the language model chose. */
function AnalyticsPage() {
  const t = useT(M);
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const { workspaceId } = useWorkspace();
  const [days, setDays] = useState('30');
  const [rating, setRating] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  const [kbId, setKbId] = useState('');
  const [busy, setBusy] = useState(false);
  const settings = useSettings();
  const enabled = Boolean(settings.data?.analyticsEnabled);
  const kbs = useKbs(workspaceId);
  const wsName = new Map(me.workspaces.map((w) => [w.id, w.name]));

  useEffect(() => {
    const id = setTimeout(() => setQ(input.trim()), 300);
    return () => clearTimeout(id);
  }, [input]);
  // Every filter change starts on the first page.
  useEffect(() => setOffset(0), [workspaceId, days, rating, category, notFound, q, kbId]);
  // A knowledge base of another workspace does not apply after a switch.
  useEffect(() => setKbId(''), [workspaceId]);

  const query = {
    workspaceId: workspaceId ?? undefined,
    days: days || undefined,
    rating: rating || undefined,
    category: category ?? undefined,
    notFound: notFound ? 'true' : undefined,
    kbId: kbId || undefined,
    q: q || undefined,
  };
  const data = useQuery({
    queryKey: ['analytics', query, offset],
    queryFn: () => api<AnalyticsResult>('/api/admin/analytics', { query: { ...query, limit: PAGE, offset } }),
    placeholderData: keepPreviousData,
    enabled,
  });
  const s = data.data?.summary;
  const items = data.data?.items ?? [];
  const total = data.data?.total ?? 0;
  const pct = (n: number) => (s?.answers ? ` · ${Math.round((n / s.answers) * 100)} %` : '');

  const categorize = async (redo: boolean) => {
    setBusy(true);
    let sum = 0;
    try {
      // 100 questions per call; again while some are left (redo only on the first call).
      for (let first = true; ; first = false) {
        const r = await api<{ available: boolean; categorized: number; remaining: number }>(
          '/api/admin/analytics/categorize',
          {
            method: 'POST',
            body: { workspaceId: workspaceId ?? undefined, redo: redo && first },
          },
        );
        if (!r.available) {
          toast.error(new Error(t.noLlm));
          break;
        }
        sum += r.categorized;
        if (!r.remaining || !r.categorized) break;
      }
      toast.ok(t.categorized(sum));
      await qc.invalidateQueries({ queryKey: ['analytics'] });
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  const exportCsv = () => {
    const rows = items.map((a) =>
      [
        fmtDateTime(a.askedAt),
        a.workspaceId ? (wsName.get(a.workspaceId) ?? a.workspaceId) : '',
        a.category ?? '',
        a.question,
        a.answer,
        a.sources.map((x) => x.title).join('; '),
        a.notFound ? t.yes : '',
        a.feedback ? (a.feedback.rating === 'up' ? t.up : t.down) : '',
        a.feedback?.comment ?? '',
      ]
        .map(csv)
        .join(';'),
    );
    download(
      `analytics-${new Date().toISOString().slice(0, 10)}.csv`,
      [t.csvHead.map(csv).join(';'), ...rows].join('\n'),
      'text/csv;charset=utf-8',
    );
  };

  return (
    <div className="content">
      <PageHead title={t.title}>
        <button type="button" className="btn" disabled={!items.length} onClick={exportCsv}>
          <Download className="i" />
          {t.exportCsv}
        </button>
      </PageHead>
      <p className="small muted" style={{ marginTop: 0 }}>
        {t.intro} {t.counted}
      </p>
      {settings.data && !enabled ? <div className="notice info">{t.off}</div> : null}

      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        <AppSelect
          className="input w-auto"
          aria-label={t.period}
          value={days}
          onChange={(v) => setDays(v)}
          options={Object.entries(t.periods).map(([v, l]) => ({ value: v, label: l }))}
        />
        <AppSelect
          className="input w-auto"
          aria-label={t.rating}
          value={rating}
          onChange={(v) => setRating(v)}
          options={Object.entries(t.ratings).map(([v, l]) => ({ value: v, label: l }))}
        />
        {workspaceId && (kbs.data ?? []).some((k) => !k.isDefault) ? (
          <AppSelect
            className="input w-auto"
            aria-label={t.allKbs}
            value={kbId}
            onChange={(v) => setKbId(v)}
            options={[
              { value: '', label: t.allKbs },
              ...(kbs.data ?? []).filter((k) => !k.isDefault).map((k) => ({ value: k.id, label: k.name })),
            ]}
          />
        ) : null}
        <label className="small row" style={{ gap: 6, alignItems: 'center' }}>
          <Checkbox checked={notFound} onCheckedChange={(checked) => setNotFound(checked === true)} />
          {t.onlyNotFound}
        </label>
        <label className="row" style={{ gap: 6, alignItems: 'center', flex: 1, minWidth: 220 }}>
          <Search className="i" aria-hidden />
          <input
            className="input"
            type="search"
            placeholder={t.search}
            aria-label={t.search}
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        </label>
      </div>

      {s ? (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          <div className="card stat">
            <div className="small muted">{t.answers}</div>
            <b>{fmtNumber(s.answers)}</b>
          </div>
          <div className="card stat">
            <div className="small muted">{t.up}</div>
            <b>{fmtNumber(s.up)}</b>
            <span className="small muted">{pct(s.up)}</span>
          </div>
          <div className="card stat">
            <div className="small muted">{t.down}</div>
            <b>{fmtNumber(s.down)}</b>
            <span className="small muted">{pct(s.down)}</span>
          </div>
          <div className="card stat">
            <div className="small muted">{t.notFound}</div>
            <b>{fmtNumber(s.notFound)}</b>
            <span className="small muted">{pct(s.notFound)}</span>
          </div>
        </div>
      ) : null}

      {s ? (
        <div className="card" style={{ marginBottom: 12 }}>
          <div
            className="row"
            style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
          >
            <h5 style={{ margin: 0 }}>{t.category}</h5>
            <span className="row" style={{ gap: 6 }}>
              {s.uncategorized ? (
                <button type="button" className="btn sm pri" disabled={busy} onClick={() => void categorize(false)}>
                  {busy ? <span className="spinner" /> : <Sparkles className="i" />}
                  {busy ? t.categorizing : t.categorize(fmtNumber(s.uncategorized))}
                </button>
              ) : null}
              <button
                type="button"
                className="btn sm"
                disabled={busy || !s.answers}
                title={t.recategorizeHint}
                onClick={() => void categorize(true)}
              >
                {t.recategorize}
              </button>
            </span>
          </div>
          <div style={{ marginTop: 8 }}>
            <button type="button" className={`chip ${category === null ? 'on' : ''}`} onClick={() => setCategory(null)}>
              {t.allCategories}
            </button>
            {s.categories.map((c) => (
              <button
                key={c.name}
                type="button"
                className={`chip ${category === c.name ? 'on' : ''}`}
                onClick={() => setCategory(c.name)}
              >
                {c.name} <span className="muted">{fmtNumber(c.count)}</span>
              </button>
            ))}
            {s.uncategorized ? (
              <button type="button" className={`chip ${category === '' ? 'on' : ''}`} onClick={() => setCategory('')}>
                {t.uncategorized} <span className="muted">{fmtNumber(s.uncategorized)}</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {data.error ? <ErrorBox error={data.error} /> : null}
      {data.isPending ? <Loading /> : null}
      {data.data && !items.length ? <Empty>{t.empty}</Empty> : null}
      {items.length ? (
        <>
          <table className="t">
            <thead>
              <tr>
                <th>{t.time}</th>
                <th>{t.question}</th>
                <th>{t.sources}</th>
                <th>{t.feedback}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((a) => (
                <AnswerRow key={a.id} a={a} ws={a.workspaceId ? (wsName.get(a.workspaceId) ?? null) : null} />
              ))}
            </tbody>
          </table>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
            <span className="small muted">{t.range(offset + 1, offset + items.length, fmtNumber(total))}</span>
            {total > PAGE ? (
              <span className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn sm"
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - PAGE))}
                >
                  {t.prev}
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={offset + PAGE >= total}
                  onClick={() => setOffset(offset + PAGE)}
                >
                  {t.next}
                </button>
              </span>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

function AnswerRow({ a, ws }: { a: AnalyticsAnswer; ws: string | null }) {
  const t = useT(M);
  const [open, setOpen] = useState(false);
  const long = a.answer.length > 300;
  return (
    <tr>
      <td className="small" style={{ whiteSpace: 'nowrap', verticalAlign: 'top' }}>
        {fmtDateTime(a.askedAt)}
        {ws ? <div className="muted">{ws}</div> : null}
        {a.category ? (
          <div className="st info" style={{ marginTop: 4 }}>
            {a.category}
          </div>
        ) : null}
      </td>
      <td style={{ verticalAlign: 'top', overflowWrap: 'anywhere' }}>
        <b>{a.question}</b>
        <div
          className="small"
          style={{ whiteSpace: 'pre-wrap', marginTop: 4, color: a.notFound ? 'var(--warn)' : undefined }}
        >
          {open || !long ? a.answer : `${a.answer.slice(0, 300)} …`}
        </div>
        {long ? (
          <button type="button" className="linklike small" onClick={() => setOpen(!open)}>
            {open ? t.less : t.more}
          </button>
        ) : null}
      </td>
      <td className="small" style={{ verticalAlign: 'top' }}>
        {a.sources.map((x) => (
          <div key={x.n}>
            [{x.n}]{' '}
            <Link to="/document/$id" params={{ id: x.documentId }}>
              {x.title}
            </Link>
          </div>
        ))}
      </td>
      <td className="small" style={{ verticalAlign: 'top' }}>
        {a.feedback?.rating === 'up' ? (
          <ThumbsUp className="i" aria-label={t.up} style={{ color: 'var(--ok)' }} />
        ) : null}
        {a.feedback?.rating === 'down' ? (
          <ThumbsDown className="i" aria-label={t.down} style={{ color: 'var(--err)' }} />
        ) : null}
        {a.feedback?.comment ? <div className="muted">{a.feedback.comment}</div> : null}
      </td>
    </tr>
  );
}
