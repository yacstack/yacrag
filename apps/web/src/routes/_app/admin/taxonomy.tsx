import { createFileRoute, Link } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Plus, Save, Search, Tags, X } from 'lucide-react';
import { ErrorBox, Loading, PageHead, useToast } from '@/components/ui';
import { accessOf } from '@/lib/access';
import { api } from '@/lib/api';
import { Input } from '@/components/shadcn/input';
import { useDocumentTypeLabel } from '@/lib/document-types';
import { defineMessages, LOCALE_NAMES, LOCALES, useT, type Locale } from '@/lib/i18n';
import { qk, useMe, useSettings, useTags } from '@/lib/queries';
import type { InstanceSettings } from '@/lib/types';
import type { DocumentTypeLabels } from '@yacrag/shared';
import { useUnsaved } from '@/lib/unsaved';

export const Route = createFileRoute('/_app/admin/taxonomy')({
  component: KeywordsPage,
});

const M = defineMessages({
  de: {
    retagStarted: 'Neu-Verschlagwortung gestartet',
    retagRunning: (task: string) => `Läuft im Hintergrund (Task ${task}). Fortschritt unter`,
    jobs: 'Jobs',
    retagFailed: 'Neu-Verschlagwortung fehlgeschlagen',
    title: 'Schlagwörter & Dokumentarten',
    startRetag: 'Alle neu verschlagworten',
    intro:
      'Schlagwörter vergibt die KI beim Import: bis zu 5 Hauptthemen je Dokument, dazu die Tags aus der Quelle (Frontmatter, SharePoint, BookStack, #Tags). Vorhandene Schlagwörter werden bevorzugt wiederverwendet. Auch die Dokumentart wählt die KI aus der Liste unten. Ohne Sprachmodell bleiben nur die Tags der Quelle, und die Dokumentart ist „Sonstiges“.',
    areas: 'Schlagwort-Bereiche',
    areasHint: 'Die häufigsten Schlagwörter Ihrer Workspaces. Ein Klick sucht die Dokumente dazu.',
    filter: 'Schlagwort filtern',
    noTags: 'Noch keine Schlagwörter. Sie entstehen beim nächsten Import oder mit „Alle neu verschlagworten“.',
    more: (n: number) => `+ ${n} weitere`,
    typesSaved: 'Dokumentarten gespeichert',
    saveFailed: 'Speichern fehlgeschlagen',
    docTypes: 'Dokumentarten',
    docTypesHint:
      'Die KI ordnet jedes Dokument genau einer dieser Arten zu, außer die Quelle liefert eine passende (Feld documentType oder type).',
    remove: (x: string) => `${x} entfernen`,
    save: 'Speichern',
    addDocType: 'Dokumentart hinzufügen',
    adminsOnly: 'Ändern dürfen Mandanten-Admins.',
    labels: 'Bezeichnungen je Sprache',
    labelsHint:
      'Was die Oberfläche in der jeweiligen Sprache anzeigt. Dokumente, Filter, API und KI nutzen weiter den Namen. Leer = der Name.',
    name: 'Name',
    labelFor: (type: string, language: string) => `Bezeichnung von „${type}“ auf ${language}`,
  },
  en: {
    retagStarted: 'Re-tagging started',
    retagRunning: (task: string) => `Running in the background (task ${task}). Progress under`,
    jobs: 'Jobs',
    retagFailed: 'Re-tagging failed',
    title: 'Keywords & document types',
    startRetag: 'Re-tag everything',
    intro:
      'The AI assigns keywords at import: up to 5 main topics per document, plus the tags of the source (frontmatter, SharePoint, BookStack, #tags). Existing keywords are reused where they fit. The AI also picks the document type from the list below. Without a language model only the source tags remain and the document type is “Sonstiges”.',
    areas: 'Keyword areas',
    areasHint: 'The most frequent keywords of your workspaces. A click searches the documents for it.',
    filter: 'Filter keywords',
    noTags: 'No keywords yet. They appear with the next import or with “Re-tag everything”.',
    more: (n: number) => `+ ${n} more`,
    typesSaved: 'Document types saved',
    saveFailed: 'Saving failed',
    docTypes: 'Document types',
    docTypesHint:
      'The AI assigns every document exactly one of these types, unless the source supplies a matching one (field documentType or type).',
    remove: (x: string) => `Remove ${x}`,
    save: 'Save',
    addDocType: 'Add document type',
    adminsOnly: 'Only tenant admins can make changes.',
    labels: 'Labels per language',
    labelsHint:
      'What the interface shows in each language. Documents, filters, the API and the AI keep using the name. Empty = the name.',
    name: 'Name',
    labelFor: (type: string, language: string) => `Label of “${type}” in ${language}`,
  },
});

function KeywordsPage() {
  const t = useT(M);
  const access = accessOf(useMe());
  const toast = useToast();
  const [retagBusy, setRetagBusy] = useState(false);

  const retag = async () => {
    setRetagBusy(true);
    try {
      const r = await api<{ taskId: string }>('/api/admin/retag', { method: 'POST' });
      toast.ok(
        t.retagStarted,
        <>
          {t.retagRunning(r.taskId.slice(0, 8))} <Link to="/tasks">{t.jobs}</Link>.
        </>,
      );
    } catch (e) {
      toast.error(e, t.retagFailed);
    } finally {
      setRetagBusy(false);
    }
  };

  return (
    <div className="content">
      <PageHead title={t.title}>
        {access.tenantAdmin ? (
          <button type="button" className="btn" disabled={retagBusy} onClick={retag}>
            {retagBusy ? <span className="spinner" /> : <Tags className="i" />}
            {t.startRetag}
          </button>
        ) : null}
      </PageHead>
      <div className="notice info">{t.intro}</div>
      <div className="grid2" style={{ marginTop: 10, alignItems: 'start' }}>
        <KeywordAreas />
        <DocumentTypes canEdit={access.tenantAdmin} />
      </div>
    </div>
  );
}

const SHOWN = 80;

/** Most frequent keywords as suggestions for keyword areas; each links to the search filtered by it. */
function KeywordAreas() {
  const t = useT(M);
  const tags = useTags();
  const [q, setQ] = useState('');
  const all = (tags.data ?? []).filter((x) => x.concept.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="card">
      <h5>{t.areas}</h5>
      <div className="small muted" style={{ marginBottom: 8 }}>
        {t.areasHint}
      </div>
      <input
        className="input"
        placeholder={t.filter}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        style={{ marginBottom: 8 }}
      />
      {tags.isPending ? <Loading /> : null}
      {tags.error ? <ErrorBox error={tags.error} /> : null}
      {tags.data && !tags.data.length ? <div className="small muted">{t.noTags}</div> : null}
      <div>
        {all.slice(0, SHOWN).map((tag) => (
          <Link key={tag.concept} className="chip" to="/search" search={{ tag: [tag.concept] }}>
            <Search className="i" style={{ width: 11, height: 11 }} />
            {tag.concept} <span className="muted">{tag.count}</span>
          </Link>
        ))}
        {all.length > SHOWN ? <span className="small muted">{t.more(all.length - SHOWN)}</span> : null}
      </div>
    </div>
  );
}

/** Labels of the listed types only, without empty values: what is saved and compared. */
function labelsOf(types: string[], labels: DocumentTypeLabels): DocumentTypeLabels {
  const out: DocumentTypeLabels = {};
  for (const type of types) {
    const entry = Object.fromEntries(
      LOCALES.flatMap((l) => (labels[type]?.[l]?.trim() ? [[l, labels[type][l].trim()]] : [])),
    );
    if (Object.keys(entry).length) out[type] = entry;
  }
  return out;
}

function DocumentTypes({ canEdit }: { canEdit: boolean }) {
  const t = useT(M);
  const settings = useSettings();
  const docType = useDocumentTypeLabel();
  const qc = useQueryClient();
  const toast = useToast();
  const [types, setTypes] = useState<string[]>([]);
  const [labels, setLabels] = useState<DocumentTypeLabels>({});
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!settings.data) return;
    setTypes(settings.data.documentTypes);
    setLabels(settings.data.documentTypeLabels ?? {});
  }, [settings.data]);
  const stored = settings.data?.documentTypes ?? [];
  const changed =
    JSON.stringify(types) !== JSON.stringify(stored) ||
    JSON.stringify(labelsOf(types, labels)) !==
      JSON.stringify(labelsOf(types, settings.data?.documentTypeLabels ?? {}));
  const setLabel = (type: string, locale: Locale, value: string) =>
    setLabels((cur) => ({ ...cur, [type]: { ...cur[type], [locale]: value } }));
  useUnsaved(Boolean(settings.data) && (changed || input.trim() !== ''));
  const add = () => {
    const v = input.trim();
    if (v && !types.includes(v)) setTypes([...types, v]);
    setInput('');
  };
  const save = async () => {
    setBusy(true);
    try {
      const next = await api<InstanceSettings>('/api/admin/settings', {
        method: 'PUT',
        body: { documentTypes: types, documentTypeLabels: labelsOf(types, labels) },
      });
      qc.setQueryData(qk.settings, next);
      toast.ok(t.typesSaved);
    } catch (e) {
      toast.error(e, t.saveFailed);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <h5>{t.docTypes}</h5>
      <div className="small muted" style={{ marginBottom: 8 }}>
        {t.docTypesHint}
      </div>
      {settings.error ? <ErrorBox error={settings.error} /> : null}
      <div>
        {types.map((type) => (
          <span className="chip" key={type}>
            {canEdit ? type : docType(type)}
            {canEdit && types.length > 1 ? (
              <button
                type="button"
                className="ib"
                style={{ width: 16, height: 16 }}
                onClick={() => setTypes(types.filter((x) => x !== type))}
                aria-label={t.remove(type)}
              >
                <X className="i" style={{ width: 11, height: 11 }} />
              </button>
            ) : null}
          </span>
        ))}
      </div>
      {canEdit ? (
        <>
          <div className="row" style={{ marginTop: 6, gap: 6 }}>
            <input
              className="input"
              placeholder={t.addDocType}
              value={input}
              maxLength={100}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  add();
                }
              }}
            />
            <button type="button" className="btn sm" onClick={add} disabled={!input.trim()}>
              <Plus className="i" />
            </button>
          </div>
          <h5 style={{ marginTop: 14 }}>{t.labels}</h5>
          <div className="small muted" style={{ marginBottom: 6 }}>
            {t.labelsHint}
          </div>
          <table className="t">
            <thead>
              <tr>
                <th>{t.name}</th>
                {LOCALES.map((l) => (
                  <th key={l}>{LOCALE_NAMES[l]}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {types.map((type) => (
                <tr key={type}>
                  <td className="small">{type}</td>
                  {LOCALES.map((l) => (
                    <td key={l}>
                      <Input
                        className="h-8"
                        value={labels[type]?.[l] ?? ''}
                        placeholder={type}
                        maxLength={100}
                        aria-label={t.labelFor(type, LOCALE_NAMES[l])}
                        onChange={(e) => setLabel(type, l, e.target.value)}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <button
            type="button"
            className="btn pri sm"
            style={{ marginTop: 8 }}
            disabled={!changed || busy}
            onClick={save}
          >
            {busy ? <span className="spinner" /> : <Save className="i" />}
            {t.save}
          </button>
        </>
      ) : (
        <div className="small muted" style={{ marginTop: 6 }}>
          {t.adminsOnly}
        </div>
      )}
    </div>
  );
}
