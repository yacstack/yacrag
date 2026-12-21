import { createFileRoute } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { sameValues, useUnsaved } from '@/lib/unsaved';
import { Download, Save, Trash2 } from 'lucide-react';
import type { ChatSummary } from '@yacrag/shared';
import { LanguageSwitch } from '@/components/language-switch';
import { AppSelect } from '@/components/app-select';
import { BackButton, ConfirmDialog, ErrorBox, Loading, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { useDocumentTypeLabel } from '@/lib/document-types';
import { download } from '@/lib/format';
import { defineMessages, getLocale, isLocale, msg, useT, type Locale } from '@/lib/i18n';
import { useMe, useSettings } from '@/lib/queries';
import { applyTheme, storedTheme, type Theme } from '@/lib/theme';
import type { ChatDetail, DraftSummary, TaskRow } from '@/lib/types';
import { usePageTitle } from '@/lib/page-title';

const M = defineMessages({
  de: {
    saved: 'Präferenzen gespeichert',
    saveFailed: 'Speichern fehlgeschlagen',
    exportFailed: 'Export fehlgeschlagen',
    exportFile: (date: string) => `meine-daten-${date}.json`,
    title: 'Präferenzen',
    save: 'Speichern',
    answers: 'Antworten',
    language: 'Sprache',
    languages: { auto: 'Wie die Frage (automatisch)', de: 'Deutsch', en: 'Englisch' },
    languageHint:
      'Sprache der Chat-Antworten. Automatisch: die Sprache der Frage; lässt sie keine erkennen (etwa nur ein Begriff), die Sprache der Oberfläche.',
    length: 'Länge',
    lengths: { kurz: 'Kurz', ausgewogen: 'Ausgewogen', ausfuehrlich: 'Ausführlich' },
    style: 'Stil',
    styles: { sachlich: 'Sachlich', freundlich: 'Freundlich', stichpunkte: 'Stichpunkte' },
    sources: 'Quellen',
    alwaysShow: 'Immer anzeigen',
    instructions: 'Persönliche Anweisungen',
    instructionsPlaceholder:
      'z. B. Ich arbeite im Vertrieb. Antworte kurz, mit Stichpunkten, und nenne bei Fristen immer die Quelle.',
    instructionsHint: 'Gilt für alle deine Chats und Dokumente. Admins sehen den Text nicht.',
    defaults: 'Standards',
    workspace: 'Workspace',
    allWorkspaces: 'Alle meine Workspaces',
    startFilter: 'Filter beim Start',
    noRestriction: 'Keine Einschränkung',
    model: 'Modell',
    instanceDefault: 'Standard der Instanz',
    newAnswersAs: 'Neue Antworten als',
    asText: 'Text (Dokument nur auf Wunsch)',
    asDocument: 'Dokument neben dem Chat',
    historyData: 'Verlauf und Daten',
    keepChats: 'Chats behalten',
    retention: (days: number) => `${days} Tage (Vorgabe Mandant)`,
    drafts: 'Entwürfe',
    draftRetention: '30 Tage nach letzter Änderung',
    exportData: 'Meine Daten exportieren',
    deleteAllChats: 'Alle Chats löschen',
    appearance: 'Darstellung',
    themes: { light: 'Hell', dark: 'Dunkel', system: 'System' },
    uiLanguage: 'Sprache der Oberfläche',
    deleteAllTitle: 'Alle Chats löschen?',
    deleteAllText: 'Alle deine Chats werden mit ihren Nachrichten gelöscht. Dokumente (Entwürfe) bleiben erhalten.',
    deleteAll: 'Alle löschen',
    chatsDeleted: (n: number) => (n === 1 ? '1 Chat gelöscht' : `${n} Chats gelöscht`),
  },
  en: {
    saved: 'Preferences saved',
    saveFailed: 'Saving failed',
    exportFailed: 'Export failed',
    exportFile: (date: string) => `my-data-${date}.json`,
    title: 'Preferences',
    save: 'Save',
    answers: 'Answers',
    language: 'Language',
    languages: { auto: 'Same as the question (automatic)', de: 'German', en: 'English' },
    languageHint:
      'Language of chat answers. Automatic: the language of the question; if it shows none (a single term, say), the interface language.',
    length: 'Length',
    lengths: { kurz: 'Short', ausgewogen: 'Balanced', ausfuehrlich: 'Detailed' },
    style: 'Style',
    styles: { sachlich: 'Factual', freundlich: 'Friendly', stichpunkte: 'Bullet points' },
    sources: 'Sources',
    alwaysShow: 'Always show',
    instructions: 'Personal instructions',
    instructionsPlaceholder:
      'e.g. I work in sales. Answer briefly, in bullet points, and always cite the source for deadlines.',
    instructionsHint: 'Applies to all your chats and documents. Admins cannot see this text.',
    defaults: 'Defaults',
    workspace: 'Workspace',
    allWorkspaces: 'All my workspaces',
    startFilter: 'Filter at start',
    noRestriction: 'No restriction',
    model: 'Model',
    instanceDefault: 'Instance default',
    newAnswersAs: 'New answers as',
    asText: 'Text (document only on request)',
    asDocument: 'Document next to the chat',
    historyData: 'History and data',
    keepChats: 'Keep chats',
    retention: (days: number) => `${days} days (tenant default)`,
    drafts: 'Drafts',
    draftRetention: '30 days after last change',
    exportData: 'Export my data',
    deleteAllChats: 'Delete all chats',
    appearance: 'Appearance',
    themes: { light: 'Light', dark: 'Dark', system: 'System' },
    uiLanguage: 'Interface language',
    deleteAllTitle: 'Delete all chats?',
    deleteAllText: 'All your chats will be deleted with their messages. Documents (drafts) are kept.',
    deleteAll: 'Delete all',
    chatsDeleted: (n: number) => (n === 1 ? '1 chat deleted' : `${n} chats deleted`),
  },
});

export const Route = createFileRoute('/_app/preferences')({
  component: PreferencesPage,
});

interface Preferences {
  answerLanguage: 'auto' | 'de' | 'en';
  answerLength: 'kurz' | 'ausgewogen' | 'ausfuehrlich';
  answerStyle: 'sachlich' | 'freundlich' | 'stichpunkte';
  instructions: string;
  defaultWorkspaceId: string | null;
  defaultDocumentTypes: string[];
  answerAsDocument: boolean;
  theme: Theme;
  uiLanguage: Locale;
}

const defaults = (): Preferences => ({
  answerLanguage: 'auto',
  answerLength: 'ausgewogen',
  answerStyle: 'sachlich',
  instructions: '',
  defaultWorkspaceId: null,
  defaultDocumentTypes: [],
  answerAsDocument: false,
  theme: 'system',
  uiLanguage: getLocale(),
});

/** Stored preferences are free-form JSON; unknown or broken values fall back to the defaults. */
function normalize(raw: Record<string, unknown> | undefined): Preferences {
  const r = raw ?? {};
  const fallback = defaults();
  const pick = <K extends keyof Preferences>(k: K, ok: (v: unknown) => boolean): Preferences[K] =>
    ok(r[k]) ? (r[k] as Preferences[K]) : fallback[k];
  const oneOf = (xs: string[]) => (v: unknown) => typeof v === 'string' && xs.includes(v);
  return {
    answerLanguage: pick('answerLanguage', oneOf(['auto', 'de', 'en'])),
    answerLength: pick('answerLength', oneOf(['kurz', 'ausgewogen', 'ausfuehrlich'])),
    answerStyle: pick('answerStyle', oneOf(['sachlich', 'freundlich', 'stichpunkte'])),
    instructions: pick('instructions', (v) => typeof v === 'string'),
    defaultWorkspaceId: pick('defaultWorkspaceId', (v) => typeof v === 'string' || v === null),
    defaultDocumentTypes: pick(
      'defaultDocumentTypes',
      (v) => Array.isArray(v) && v.every((x) => typeof x === 'string'),
    ),
    answerAsDocument: pick('answerAsDocument', (v) => typeof v === 'boolean'),
    theme: pick('theme', oneOf(['light', 'dark', 'system'])),
    uiLanguage: pick('uiLanguage', isLocale),
  };
}

/** Preferences (S26). */
function PreferencesPage() {
  const t = useT(M);
  const docType = useDocumentTypeLabel();
  usePageTitle(t.title);
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useSettings();
  const stored = useQuery({
    queryKey: ['preferences'],
    queryFn: () => api<Record<string, unknown>>('/api/me/preferences'),
  });
  const [prefs, setPrefs] = useState<Preferences>(defaults);
  // The preferences as stored; the form is dirty while it differs from them.
  const [base, setBase] = useState<Preferences>(defaults);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!stored.data) return;
    const loaded = {
      ...normalize(stored.data),
      theme: 'theme' in stored.data ? normalize(stored.data).theme : storedTheme(),
    };
    setPrefs(loaded);
    setBase(loaded);
  }, [stored.data]);
  useUnsaved(Boolean(stored.data) && !sameValues(prefs, base));

  const set = <K extends keyof Preferences>(k: K, v: Preferences[K]) => setPrefs((p) => ({ ...p, [k]: v }));

  const save = async (next = prefs) => {
    setSaving(true);
    try {
      // Keep keys other clients may have stored.
      const body = { ...(stored.data ?? {}), ...next };
      await api('/api/me/preferences', { method: 'PUT', body });
      qc.setQueryData(['preferences'], body);
      // Read the texts now: the language may have just been switched.
      toast.ok(msg(M).saved);
    } catch (e) {
      toast.error(e, msg(M).saveFailed);
    } finally {
      setSaving(false);
    }
  };

  const exportData = async () => {
    setExporting(true);
    try {
      const [chats, drafts, tasks] = await Promise.all([
        api<ChatSummary[]>('/api/chats'),
        api<DraftSummary[]>('/api/drafts'),
        api<TaskRow[]>('/api/tasks'),
      ]);
      const fullChats = await Promise.all(chats.map((c) => api<ChatDetail>(`/api/chats/${c.id}`)));
      const fullDrafts = await Promise.all(drafts.map((d) => api(`/api/drafts/${d.id}`)));
      const data = {
        exportedAt: new Date().toISOString(),
        user: me,
        preferences: stored.data ?? {},
        chats: fullChats,
        drafts: fullDrafts,
        tasks,
      };
      download(t.exportFile(new Date().toISOString().slice(0, 10)), JSON.stringify(data, null, 2), 'application/json');
    } catch (e) {
      toast.error(e, t.exportFailed);
    } finally {
      setExporting(false);
    }
  };

  if (stored.isPending)
    return (
      <div className="content">
        <Loading />
      </div>
    );
  if (stored.error)
    return (
      <div className="content">
        <ErrorBox error={stored.error} />
      </div>
    );

  const toggleType = (type: string) =>
    set(
      'defaultDocumentTypes',
      prefs.defaultDocumentTypes.includes(type)
        ? prefs.defaultDocumentTypes.filter((x) => x !== type)
        : [...prefs.defaultDocumentTypes, type],
    );

  return (
    <div className="content">
      <div className="row" style={{ marginBottom: 12 }}>
        <BackButton to="/chat" />
        <h4 className="title">{t.title}</h4>
        <span style={{ flex: 1 }} />
        <button type="button" className="btn pri" disabled={saving} onClick={() => void save()}>
          {saving ? <span className="spinner" /> : <Save className="i" />}
          {t.save}
        </button>
      </div>
      <div className="grid2">
        <div>
          <div className="card" style={{ marginBottom: 12 }}>
            <h5>{t.answers}</h5>
            <div className="kv" style={{ alignItems: 'center' }}>
              <div>{t.language}</div>
              <div>
                <AppSelect
                  className="select"
                  value={prefs.answerLanguage}
                  onChange={(v) => set('answerLanguage', v as Preferences['answerLanguage'])}
                  options={[
                    { value: 'auto', label: t.languages.auto },
                    { value: 'de', label: t.languages.de },
                    { value: 'en', label: t.languages.en },
                  ]}
                />
                <div className="small muted" style={{ marginTop: 4 }}>
                  {t.languageHint}
                </div>
              </div>
              <div>{t.length}</div>
              <div>
                <AppSelect
                  className="select"
                  value={prefs.answerLength}
                  onChange={(v) => set('answerLength', v as Preferences['answerLength'])}
                  options={[
                    { value: 'kurz', label: t.lengths.kurz },
                    { value: 'ausgewogen', label: t.lengths.ausgewogen },
                    { value: 'ausfuehrlich', label: t.lengths.ausfuehrlich },
                  ]}
                />
              </div>
              <div>{t.style}</div>
              <div>
                <AppSelect
                  className="select"
                  value={prefs.answerStyle}
                  onChange={(v) => set('answerStyle', v as Preferences['answerStyle'])}
                  options={[
                    { value: 'sachlich', label: t.styles.sachlich },
                    { value: 'freundlich', label: t.styles.freundlich },
                    { value: 'stichpunkte', label: t.styles.stichpunkte },
                  ]}
                />
              </div>
              <div>{t.sources}</div>
              <div>{t.alwaysShow}</div>
            </div>
          </div>
          <div className="card" style={{ marginBottom: 12 }}>
            <h5>{t.instructions}</h5>
            <textarea
              className="ta"
              rows={4}
              maxLength={4000}
              value={prefs.instructions}
              onChange={(e) => set('instructions', e.target.value)}
              placeholder={t.instructionsPlaceholder}
            />
            <div className="small muted" style={{ marginTop: 6 }}>
              {t.instructionsHint}
            </div>
          </div>
        </div>
        <div>
          <div className="card" style={{ marginBottom: 12 }}>
            <h5>{t.defaults}</h5>
            <div className="kv" style={{ alignItems: 'center' }}>
              <div>{t.workspace}</div>
              <div>
                <AppSelect
                  className="select"
                  value={prefs.defaultWorkspaceId ?? ''}
                  onChange={(v) => set('defaultWorkspaceId', v || null)}
                  options={[
                    { value: '', label: t.allWorkspaces },
                    ...me.workspaces.map((w) => ({ value: w.id, label: w.name })),
                  ]}
                />
              </div>
              <div>{t.startFilter}</div>
              <div>
                {(settings.data?.documentTypes ?? []).map((type) => (
                  <button
                    key={type}
                    type="button"
                    className={`chip ${prefs.defaultDocumentTypes.includes(type) ? 'on' : ''}`}
                    onClick={() => toggleType(type)}
                  >
                    {docType(type)}
                  </button>
                ))}
                {!prefs.defaultDocumentTypes.length ? <div className="small muted">{t.noRestriction}</div> : null}
              </div>
              <div>{t.model}</div>
              <div className="muted">{t.instanceDefault}</div>
              <div>{t.newAnswersAs}</div>
              <div>
                <AppSelect
                  className="select"
                  value={prefs.answerAsDocument ? 'doc' : 'text'}
                  onChange={(v) => set('answerAsDocument', v === 'doc')}
                  options={[
                    { value: 'text', label: t.asText },
                    { value: 'doc', label: t.asDocument },
                  ]}
                />
              </div>
            </div>
          </div>
          <div className="card" style={{ marginBottom: 12 }}>
            <h5>{t.historyData}</h5>
            <div className="kv">
              <div>{t.keepChats}</div>
              <div>{settings.data ? t.retention(settings.data.chatRetentionDays) : '–'}</div>
              <div>{t.drafts}</div>
              <div>{t.draftRetention}</div>
            </div>
            <div className="row" style={{ marginTop: 10 }}>
              <button type="button" className="btn" disabled={exporting} onClick={exportData}>
                {exporting ? <span className="spinner" /> : <Download className="i" />}
                {t.exportData}
              </button>
              <button type="button" className="btn danger" onClick={() => setConfirmDelete(true)}>
                <Trash2 className="i" />
                {t.deleteAllChats}
              </button>
            </div>
          </div>
          <div className="card">
            <h5>{t.appearance}</h5>
            <span className="seg">
              {(['light', 'dark', 'system'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  className={prefs.theme === k ? 'on' : ''}
                  onClick={() => {
                    applyTheme(k);
                    const next = { ...prefs, theme: k };
                    setPrefs(next);
                    void save(next);
                  }}
                >
                  {t.themes[k]}
                </button>
              ))}
            </span>
            <div className="row" style={{ marginTop: 12, alignItems: 'center' }}>
              <span>{t.uiLanguage}</span>
              <LanguageSwitch
                onChange={(l) => {
                  const next = { ...prefs, uiLanguage: l };
                  setPrefs(next);
                  void save(next);
                }}
              />
            </div>
          </div>
        </div>
      </div>
      {confirmDelete ? (
        <ConfirmDialog
          title={t.deleteAllTitle}
          text={t.deleteAllText}
          confirmLabel={t.deleteAll}
          onClose={() => setConfirmDelete(false)}
          onConfirm={async () => {
            const chats = await api<ChatSummary[]>('/api/chats');
            for (const c of chats) await api(`/api/chats/${c.id}`, { method: 'DELETE' });
            await qc.invalidateQueries({ queryKey: ['chats'] });
            toast.ok(t.chatsDeleted(chats.length));
          }}
        />
      ) : null}
    </div>
  );
}
