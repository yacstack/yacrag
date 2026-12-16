import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookPlus, Code, Diff, Download, Eye, Save, X } from 'lucide-react';
import type { Draft } from '@yacrag/shared';
import { AppSelect } from '@/components/app-select';
import { Markdown } from '@/components/markdown';
import { CopyButton, ErrorBox, Loading, useToast } from '@/components/ui';
import { DiffView } from '@/components/wiki/diff-view';
import { api } from '@/lib/api';
import { diffLines } from '@/lib/diff';
import { download, fmtDate, fmtRelative } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { qk } from '@/lib/queries';
import { AdoptDialog, slugify } from './adopt-dialog';
import { useUnsaved } from '@/lib/unsaved';

type View = 'preview' | 'markdown' | 'changes';

const M = defineMessages({
  de: {
    draft: 'Entwurf',
    inWiki: 'Im Wiki',
    changedSinceAdoption: 'Geändert seit Übernahme',
    saved: (v: number) => `Version ${v} gespeichert`,
    saveFailed: 'Speichern fehlgeschlagen',
    close: 'Schließen',
    title: 'Titel',
    version: 'Version',
    versionOf: (v: number, total: number) => `Version ${v} von ${total}`,
    privateTitle: 'Nur für dich sichtbar, nicht durchsuchbar, nicht im Index',
    privateLabel: 'Entwurf · nur für dich',
    preview: 'Vorschau',
    markdown: 'Markdown',
    changes: 'Änderungen',
    copyMarkdown: 'Markdown kopieren',
    downloadMarkdown: 'Als Markdown herunterladen',
    saveVersion: 'Als neue Version speichern',
    notInWiki: 'Noch nicht im Wiki',
    saveFirst: 'Erst speichern',
    applyChanges: 'Änderungen übernehmen',
    addToWiki: 'Ins Wiki übernehmen',
    compare: (a: number, b: number | null) => `Vergleich Version ${a} → ${b}`,
    footer: (changed: string, deletion: string) =>
      `Geändert ${changed} · Löschung am ${deletion} (30 Tage nach der letzten Änderung)`,
  },
  en: {
    draft: 'Draft',
    inWiki: 'In wiki',
    changedSinceAdoption: 'Changed since added',
    saved: (v: number) => `Version ${v} saved`,
    saveFailed: 'Save failed',
    close: 'Close',
    title: 'Title',
    version: 'Version',
    versionOf: (v: number, total: number) => `Version ${v} of ${total}`,
    privateTitle: 'Visible only to you, not searchable, not indexed',
    privateLabel: 'Draft · only you',
    preview: 'Preview',
    markdown: 'Markdown',
    changes: 'Changes',
    copyMarkdown: 'Copy Markdown',
    downloadMarkdown: 'Download as Markdown',
    saveVersion: 'Save as new version',
    notInWiki: 'Not in wiki yet',
    saveFirst: 'Save first',
    applyChanges: 'Apply changes',
    addToWiki: 'Add to wiki',
    compare: (a: number, b: number | null) => `Comparing version ${a} → ${b}`,
    footer: (changed: string, deletion: string) =>
      `Changed ${changed} · Deleted on ${deletion} (30 days after the last change)`,
  },
});

export const fetchDraft = (id: string, version?: number) =>
  api<Draft>(`/api/drafts/${id}`, { query: version ? { version } : undefined });

/** Status of a draft relative to the wiki (S25.3). */
export function DraftStatus({
  draft,
}: {
  draft: Pick<Draft, 'wikiPageId' | 'changedSinceAdoption'> & { adoptedVersion?: number | null };
}) {
  const t = useT(M);
  if (!draft.wikiPageId) return <span className="st info">{t.draft}</span>;
  return (
    <>
      <span className="st ok">
        {t.inWiki}
        {draft.adoptedVersion ? ` · v${draft.adoptedVersion}` : ''}
      </span>{' '}
      {draft.changedSinceAdoption ? <span className="st warn">{t.changedSinceAdoption}</span> : null}
    </>
  );
}

/**
 * A draft next to the chat (S23): versions, preview or Markdown (editable), changes against the previous version,
 * copy, download and "Ins Wiki übernehmen".
 */
export function DraftPane({ draftId, onClose }: { draftId: string; onClose: () => void }) {
  const t = useT(M);
  const qc = useQueryClient();
  const toast = useToast();
  const latest = useQuery({ queryKey: qk.draft(draftId), queryFn: () => fetchDraft(draftId) });
  const [version, setVersion] = useState<number | null>(null);
  const shownVersion = version ?? latest.data?.version ?? null;
  const shown = useQuery({
    queryKey: qk.draft(draftId, shownVersion ?? undefined),
    queryFn: () => fetchDraft(draftId, shownVersion ?? undefined),
    enabled: shownVersion !== null,
  });
  const previous = useQuery({
    queryKey: qk.draft(draftId, (shownVersion ?? 1) - 1),
    queryFn: () => fetchDraft(draftId, (shownVersion ?? 1) - 1),
    enabled: shownVersion !== null && shownVersion > 1,
  });
  const [view, setView] = useState<View>('preview');
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [saving, setSaving] = useState(false);
  const [adopt, setAdopt] = useState(false);

  useEffect(() => {
    setVersion(null);
  }, [draftId]);
  useEffect(() => {
    if (shown.data) {
      setText(shown.data.content);
      setTitle(shown.data.title);
    }
  }, [shown.data]);

  const draft = shown.data ?? latest.data;
  const dirty = Boolean(shown.data && (text !== shown.data.content || title !== shown.data.title));
  useUnsaved(dirty);
  const changes = useMemo(
    () => (previous.data && shown.data ? diffLines(previous.data.content, shown.data.content) : null),
    [previous.data, shown.data],
  );

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const saved = await api<Draft>(`/api/drafts/${draftId}`, {
        method: 'PUT',
        body: { title: title.trim() || draft.title, content: text, chatId: draft.chatId },
      });
      qc.setQueryData(qk.draft(draftId), saved);
      qc.setQueryData(qk.draft(draftId, saved.version), saved);
      await qc.invalidateQueries({ queryKey: qk.drafts });
      setVersion(null);
      toast.ok(t.saved(saved.version));
    } catch (e) {
      toast.error(e, t.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  if (latest.error) {
    return (
      <div className="docpane">
        <div className="dhead">
          <span style={{ flex: 1 }} />
          <button type="button" className="ib" onClick={onClose} aria-label={t.close}>
            <X className="i" />
          </button>
        </div>
        <div className="dbody">
          <ErrorBox error={latest.error} />
        </div>
      </div>
    );
  }
  if (!draft || !latest.data)
    return (
      <div className="docpane">
        <Loading />
      </div>
    );
  const versions = Array.from({ length: latest.data.version }, (_, i) => latest.data.version - i);

  return (
    <div className="docpane">
      <div className="dhead">
        {view === 'markdown' ? (
          <input
            className="input"
            style={{ fontWeight: 700, minWidth: 180 }}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-label={t.title}
          />
        ) : (
          <b>{draft.title}</b>
        )}
        <AppSelect
          className="pill"
          value={String(shownVersion ?? '')}
          onChange={(v) => setVersion(Number(v))}
          aria-label={t.version}
          options={versions.map((v) => ({ value: String(v), label: t.versionOf(v, latest.data.version) }))}
        />
        <span className="st info" title={t.privateTitle}>
          {t.privateLabel}
        </span>
        <span style={{ flex: 1 }} />
        <button type="button" className="ib" onClick={onClose} aria-label={t.close}>
          <X className="i" />
        </button>
      </div>
      <div className="dhead" style={{ background: 'var(--bg)' }}>
        <span className="seg">
          <button type="button" className={view === 'preview' ? 'on' : ''} onClick={() => setView('preview')}>
            <Eye className="i" />
            {t.preview}
          </button>
          <button type="button" className={view === 'markdown' ? 'on' : ''} onClick={() => setView('markdown')}>
            <Code className="i" />
            {t.markdown}
          </button>
          <button
            type="button"
            className={view === 'changes' ? 'on' : ''}
            onClick={() => setView('changes')}
            disabled={(shownVersion ?? 1) < 2}
          >
            <Diff className="i" />
            {t.changes}
          </button>
        </span>
        <CopyButton text={text} iconOnly label={t.copyMarkdown} />
        <button
          type="button"
          className="ib"
          title={t.downloadMarkdown}
          onClick={() => download(`${slugify(draft.title)}.md`, text, 'text/markdown;charset=utf-8')}
        >
          <Download className="i" />
        </button>
        {view === 'markdown' ? (
          <button type="button" className="btn sm" disabled={!dirty || saving} onClick={save}>
            {saving ? <span className="spinner" /> : <Save className="i" />}
            {t.saveVersion}
          </button>
        ) : null}
        <span style={{ flex: 1 }} />
        <span className="small muted">{draft.wikiPageId ? <DraftStatus draft={latest.data} /> : t.notInWiki}</span>
        <button
          type="button"
          className="btn pri"
          onClick={() => setAdopt(true)}
          disabled={dirty}
          title={dirty ? t.saveFirst : undefined}
        >
          <BookPlus className="i" />
          {draft.wikiPageId ? t.applyChanges : t.addToWiki}
        </button>
      </div>
      <div className="dbody">
        {shown.isPending ? <Loading /> : null}
        {view === 'preview' ? <Markdown text={text} /> : null}
        {view === 'markdown' ? (
          <textarea
            className="md-src"
            style={{ minHeight: '60vh' }}
            value={text}
            onChange={(e) => setText(e.target.value)}
            spellCheck={false}
          />
        ) : null}
        {view === 'changes' ? (
          changes ? (
            <>
              <div className="small muted" style={{ marginBottom: 6 }}>
                {t.compare((shownVersion ?? 2) - 1, shownVersion)}
              </div>
              <DiffView lines={changes} />
            </>
          ) : (
            <Loading />
          )
        ) : null}
      </div>
      <div className="small muted" style={{ borderTop: '1px solid var(--line)', padding: '8px 14px' }}>
        {t.footer(fmtRelative(draft.updatedAt), fmtDate(draft.expiresAt))}
      </div>
      {adopt && latest.data ? <AdoptDialog draft={latest.data} onClose={() => setAdopt(false)} /> : null}
    </div>
  );
}
