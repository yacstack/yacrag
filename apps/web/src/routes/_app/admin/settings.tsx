import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Save } from 'lucide-react';
import type { ChunkingConfig } from '@yacrag/shared';
import {
  APPEARANCE_FONTS,
  HYBRID_DEFAULTS,
  PROMPT_DEFAULTS,
  isChatModel,
  promptsWithDefaults,
  type Appearance,
  type HybridSearch,
  type PromptKey,
  type Prompts,
} from '@yacrag/shared';
import { HybridFields, hybridValid } from '@/components/hybrid-search';
import { ChunkingEditor, cleanChunking } from '@/components/admin/connector-form';
import { MailCard } from '@/components/admin/mail-card';
import { AccentField } from '@/components/kb-branding';
import { AppSelect } from '@/components/app-select';
import { sameValues, useUnsaved } from '@/lib/unsaved';
import { strategyLabel } from '@/components/admin/chunking-info';
import { CONNECTOR_TYPES } from '@/lib/admin-connectors';
import { ErrorBox, Loading, PageHead, useToast } from '@/components/ui';
import { accessOf } from '@/lib/access';
import { api } from '@/lib/api';
import { defineMessages, useT } from '@/lib/i18n';
import { authConfigQuery, qk, useMe, useSettings } from '@/lib/queries';
import type { InstanceSettings } from '@/lib/types';
import { Checkbox } from '@/components/shadcn/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/shadcn/radio-group';

const TABS = ['general', 'chat', 'search', 'analytics', 'sources'] as const;
type Tab = (typeof TABS)[number];

export const Route = createFileRoute('/_app/admin/settings')({
  validateSearch: (s: Record<string, unknown>): { tab?: Tab } => ({
    tab: TABS.includes(s.tab as Tab) ? (s.tab as Tab) : undefined,
  }),
  component: SettingsPage,
});

const PROVIDER: Record<string, string> = { entra: 'Entra ID', keycloak: 'Keycloak' };

const M = defineMessages({
  de: {
    saved: 'Einstellungen gespeichert',
    title: 'Instanz-Einstellungen',
    tabs: {
      general: 'Allgemein',
      chat: 'Chat & KI',
      search: 'Suche & Index',
      analytics: 'Analytics',
      sources: 'Quellen',
    },
    tabsLabel: 'Bereiche',
    saveTab: (tab: string) => `${tab} speichern`,
    unsavedTab: 'Ungespeicherte Änderungen',
    noChanges: 'Keine Änderungen',
    save: 'Speichern',
    instance: 'Instanz',
    tenant: 'Name',
    nameHint:
      'Leer = INSTANCE_NAME aus der Umgebung. Erscheint oben links, auf der Anmeldung und als Name des MCP-Servers.',
    signIn: 'Anmeldung',
    noIdp: 'kein Identitätsanbieter',
    localAdmin: ' · lokaler Admin aktiv',
    localAccounts: ' · lokale Konten (E-Mail und Passwort)',
    envHint:
      'Datenbanken, Objektspeicher, Modelle und Anmeldung kommen aus Umgebungsvariablen und sind hier nur lesbar.',
    history: 'Verlauf',
    retention: 'Chats höchstens behalten (Tage, 1–3650)',
    draftsHint: 'Entwürfe und hochgeladene Dateien: fest 30 Tage nach der letzten Änderung.',
    defaultChunking: 'Standard-Chunking',
    autoHint: 'auto: die Strategie folgt dem Dateityp.',
    autoByType: 'auto (nach Dateityp)',
    chunkingDefault: '„Standard“ =',
    chunkingHint:
      ': Struktur für md/html/docx, Seiten für pdf/pptx, Tabellen für xlsx/csv, Zeit für Transkripte. Quellen und Regeln können abweichen.',
    typesAndMeta: 'Dokumentarten & Metadaten',
    appearance: 'Erscheinungsbild',
    appearanceHint:
      'Gilt für die ganze Instanz. Die Primärfarben einer Wissensbasis gehen vor, solange sie aktiv ist. Schriften werden nur genutzt, wenn sie auf dem Gerät installiert sind; die Plattform lädt keine Schriften von außen.',
    primary: 'Primärfarbe',
    links: 'Links',
    light: 'Hell',
    dark: 'Dunkel',
    font: 'Schrift',
    fonts: { standard: 'Standard (Systemschrift)', 'open-sans': 'Open Sans, sonst Arial', arial: 'Arial' } as Record<
      string,
      string
    >,
    corners: 'Ecken',
    rounded: 'Abgerundet',
    square: 'Eckig',
    analytics: 'Analytics',
    hybrid: 'Hybride Suche',
    hybridIntro:
      'Die Suche verbindet eine Vektor-Liste (Bedeutung) und eine BM25-Liste (Wortlaut) per Reciprocal Rank Fusion: Punkte je Treffer = Gewicht / (k + Rang). Gilt für Suche, Chat, Recherche und MCP. Auf der Suchseite lassen sich die Werte vorher ausprobieren.',
    hybridDefaults: 'Auf Standard zurücksetzen',
    hybridInvalid: 'Mindestens ein Gewicht muss größer als 0 sein.',
    analyticsEnabled: 'Analytics einschalten',
    analyticsEnabledHint:
      'Aus: keine Analytics. An: Workspace-Admins schalten sie für ihre Workspaces und Wissensbasen ein. Gezählt werden nur Fragen ab dem Einschalten, ohne Namen.',
    docTypes: 'Dokumentarten (eine je Zeile)',
    analyticsCategories: 'Analytics-Kategorien (eine je Zeile)',
    analyticsCategoriesHint:
      'Die KI ordnet jede Chat-Frage einer dieser Kategorien zu. Nach einer Änderung unter Analytics „Alle neu kategorisieren“.',
    excludedMeta: 'Ausgeschlossene Metadaten (eine je Zeile; EXIF ist immer ausgeschlossen)',
    adminsOnly: 'Ändern dürfen Mandanten-Admins.',
    domains: 'Quellen von Workspace-Admins',
    domainsHint:
      'Gilt für Webseite, Git, BookStack und S3, die Workspace-Admins anbinden. Ein Eintrag umfasst auch alle Subdomains (example.org gilt für www.example.org). Interne Adressen bleiben immer gesperrt.',
    domainAllow: 'Erlaubte Domains (eine je Zeile; leer = alle öffentlichen)',
    domainDeny: 'Gesperrte Domains (eine je Zeile; gehen vor)',
    superadminOnly: 'Ändern darf nur der Super-Admin.',
    sourceTypes: 'Quelltypen',
    sourceTypesHint:
      'Abgeschaltete Typen lassen sich nicht mehr anlegen oder ändern, bestehende Quellen dieser Typen synchronisieren nicht. Ihre Dokumente bleiben durchsuchbar; Einschalten setzt den Sync fort.',
    chatModels: 'Chat-Modelle',
    chatModelsHint:
      'Angehakte Modelle stehen im Chat zur Auswahl, das Standardmodell nutzt jeder neue Chat. Die Liste kommt vom Sprachmodell-Anbieter (LLM_BASE_URL); „Alle“ lässt Embedding-, Rerank-, Sprach- und Bildmodelle weg und nimmt neue Modelle des Anbieters automatisch auf. Schlagwörter, Zusammenfassungen und Analytics nutzen weiter LLM_MODEL.',
    allModels: 'Alle Chat-Modelle des Anbieters anbieten',
    noLlm: 'Kein Sprachmodell konfiguriert (LLM_PROVIDER=none).',
    envDefault: (m: string) => `Aus der Umgebung (${m})`,
    isDefault: 'Standard',
    offer: 'Im Chat anbieten',
    filterModels: 'Modelle filtern …',
    chatPrompt: 'Chat-Systemprompt',
    chatPromptHint:
      'Gilt für jeden Chat; die Anweisungen eines Workspace werden angehängt. Leer = kein Systemprompt. Die Quellen sind die Treffer der Suche, die das Modell als Werkzeug aufruft; wie es zitiert, steht in der Beschreibung der Suche unten.',
    prompts: 'Prompts',
    promptsHint:
      'Anweisungen an das Sprachmodell. Wo die Antwort ausgewertet wird (Schlagwörter, Dokumentart, Kategorien, Bilder), hängt das System das Antwortformat und die erlaubten Werte selbst an. Leer = Standard. Änderungen gelten für neu importierte Dokumente; vorhandene über die Neu-Verschlagwortung (Taxonomie).',
    promptReset: 'Standard',
    promptLabels: {
      keywords: 'Schlagwörter',
      summary: 'Zusammenfassung',
      documentType: 'Dokumentart',
      categorize: 'Analytics-Kategorien',
      ocr: 'Bilder (Text und Beschreibung)',
      research: 'Recherche',
      searchTool: 'Suche als Werkzeug (Beschreibung)',
      searchNoHits: 'Suche ohne Treffer (Antwort an das Modell)',
    } as Record<PromptKey, string>,
  },
  en: {
    saved: 'Settings saved',
    title: 'Instance settings',
    tabs: {
      general: 'General',
      chat: 'Chat & AI',
      search: 'Search & index',
      analytics: 'Analytics',
      sources: 'Sources',
    },
    tabsLabel: 'Sections',
    saveTab: (tab: string) => `Save ${tab.toLowerCase()}`,
    unsavedTab: 'Unsaved changes',
    noChanges: 'No changes',
    save: 'Save',
    instance: 'Instance',
    tenant: 'Name',
    nameHint:
      'Empty = INSTANCE_NAME from the environment. Shown top left, on the sign-in page and as the MCP server name.',
    signIn: 'Sign-in',
    noIdp: 'no identity provider',
    localAdmin: ' · local admin active',
    localAccounts: ' · local accounts (e-mail and password)',
    envHint: 'Databases, object storage, models and sign-in come from environment variables and are read-only here.',
    history: 'History',
    retention: 'Keep chats at most (days, 1–3650)',
    draftsHint: 'Drafts and uploaded files: fixed at 30 days after the last change.',
    defaultChunking: 'Default chunking',
    autoHint: 'auto: the strategy follows the file type.',
    autoByType: 'auto (by file type)',
    chunkingDefault: '“Default” =',
    chunkingHint:
      ': structure for md/html/docx, pages for pdf/pptx, tables for xlsx/csv, time for transcripts. Sources and rules can differ.',
    typesAndMeta: 'Document types & metadata',
    appearance: 'Appearance',
    appearanceHint:
      'Applies to the whole instance. The primary colours of a knowledge base go first while it is active. Fonts are only used when installed on the device; the platform loads no fonts from outside.',
    primary: 'Primary colour',
    links: 'Links',
    light: 'Light',
    dark: 'Dark',
    font: 'Font',
    fonts: { standard: 'Default (system font)', 'open-sans': 'Open Sans, else Arial', arial: 'Arial' } as Record<
      string,
      string
    >,
    corners: 'Corners',
    rounded: 'Rounded',
    square: 'Square',
    analytics: 'Analytics',
    hybrid: 'Hybrid search',
    hybridIntro:
      'Search fuses a vector list (meaning) and a BM25 list (wording) with Reciprocal Rank Fusion: points per hit = weight / (k + rank). Applies to search, chat, research and MCP. Try the values on the search page first.',
    hybridDefaults: 'Reset to defaults',
    hybridInvalid: 'At least one weight must be above 0.',
    analyticsEnabled: 'Switch analytics on',
    analyticsEnabledHint:
      'Off: no analytics. On: workspace admins switch it on for their workspaces and knowledge bases. Only questions from then on count, without names.',
    docTypes: 'Document types (one per line)',
    analyticsCategories: 'Analytics categories (one per line)',
    analyticsCategoriesHint:
      'The AI sorts every chat question into one of these categories. After a change, use “Categorize all again” under Analytics.',
    excludedMeta: 'Excluded metadata (one per line; EXIF is always excluded)',
    adminsOnly: 'Only tenant admins can make changes.',
    domains: 'Sources of workspace admins',
    domainsHint:
      'Applies to websites, Git, BookStack and S3 that workspace admins connect. An entry also covers every subdomain (example.org covers www.example.org). Internal addresses always stay blocked.',
    domainAllow: 'Allowed domains (one per line; empty = every public one)',
    domainDeny: 'Blocked domains (one per line; take precedence)',
    superadminOnly: 'Only the super admin can change these.',
    sourceTypes: 'Source types',
    sourceTypesHint:
      'Switched-off types can no longer be created or changed, and existing sources of these types do not sync. Their documents stay searchable; switching on resumes the sync.',
    chatModels: 'Chat models',
    chatModelsHint:
      'Ticked models can be chosen in the chat; every new chat starts with the default model. The list comes from the language model provider (LLM_BASE_URL); “All” leaves out embedding, rerank, speech and image models and takes in new models of the provider automatically. Keywords, summaries and analytics keep using LLM_MODEL.',
    allModels: 'Offer every chat model of the provider',
    noLlm: 'No language model configured (LLM_PROVIDER=none).',
    envDefault: (m: string) => `From the environment (${m})`,
    isDefault: 'Default',
    offer: 'Offer in chat',
    filterModels: 'Filter models …',
    chatPrompt: 'Chat system prompt',
    chatPromptHint:
      'Applies to every chat; the instructions of a workspace are appended. Empty = no system prompt. The sources are the hits of the search the model calls as a tool; how it cites them is set in the search description below.',
    prompts: 'Prompts',
    promptsHint:
      'Instructions to the language model. Where the answer is parsed (keywords, document type, categories, images), the system appends the answer format and the allowed values itself. Empty = default. Changes apply to newly imported documents; existing ones via re-tagging (Taxonomy).',
    promptReset: 'Default',
    promptLabels: {
      keywords: 'Keywords',
      summary: 'Summary',
      documentType: 'Document type',
      categorize: 'Analytics categories',
      ocr: 'Images (text and description)',
      research: 'Research',
      searchTool: 'Search tool (description)',
      searchNoHits: 'Search without hits (reply to the model)',
    } as Record<PromptKey, string>,
  },
});

const listOf = (s: string) =>
  s
    .split(/\n|,/)
    .map((x) => x.trim())
    .filter(Boolean);

/** Reads a stored default chunking back into the editor's shape, if it has one. */
function chunkingOf(v: Record<string, unknown> | null | undefined): ChunkingConfig | null {
  if (!v || typeof v.strategy !== 'string') return null;
  const num = (x: unknown) => (typeof x === 'number' ? x : undefined);
  return {
    strategy: v.strategy as ChunkingConfig['strategy'],
    size: num(v.size),
    overlap: num(v.overlap),
    unit: v.unit === 'tokens' ? 'tokens' : v.unit === 'chars' ? 'chars' : undefined,
    seconds: num(v.seconds),
    threshold: num(v.threshold),
  };
}

/** S22: instance facts (read-only, from the environment) and the settings the API stores. */
const DEFAULT_LOOK: Appearance = {
  accentLight: null,
  accentDark: null,
  linkLight: null,
  linkDark: null,
  font: 'standard',
  corners: 'rounded',
};

/** The form values as the stored settings give them; the page is dirty while the form differs. */
function formOf(s: InstanceSettings) {
  return {
    retention: s.chatRetentionDays,
    types: s.documentTypes.join('\n'),
    categories: (s.analyticsCategories ?? []).join('\n'),
    analyticsOn: Boolean(s.analyticsEnabled),
    blocklist: s.metatagBlocklist.join('\n'),
    chunking: chunkingOf(s.chunking),
    name: s.instanceName ?? '',
    allow: (s.sourceDomainAllow ?? []).join('\n'),
    deny: (s.sourceDomainDeny ?? []).join('\n'),
    typesOff: s.sourceTypesDisabled ?? [],
    look: { ...DEFAULT_LOOK, ...s.appearance },
    hybrid: { ...HYBRID_DEFAULTS, ...s.hybridSearch },
    chatModels: s.chatModels ?? null,
    defaultModel: s.defaultChatModel ?? null,
    chatPrompt: s.chatSystemPrompt ?? '',
    prompts: promptsWithDefaults(s.prompts),
  };
}

type Form = ReturnType<typeof formOf>;

/** Fields each tab saves; the other tabs keep their edits until they are saved themselves. */
const TAB_FIELDS: Record<Tab, (keyof Form)[]> = {
  general: ['name', 'retention', 'look'],
  chat: ['chatModels', 'defaultModel', 'chatPrompt', 'prompts'],
  search: ['hybrid', 'chunking', 'types', 'blocklist'],
  analytics: ['analyticsOn', 'categories'],
  sources: ['allow', 'deny', 'typesOff'],
};

interface LlmModels {
  provider: string;
  envModel: string;
  models: string[];
}

function SettingsPage() {
  const t = useT(M);
  const navigate = useNavigate();
  const tab: Tab = Route.useSearch().tab ?? 'general';
  const me = useMe();
  const canEdit = accessOf(me).tenantAdmin;
  const canEditDomains = accessOf(me).superadmin;
  const cfg = useQuery(authConfigQuery);
  const settings = useSettings();
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [retention, setRetention] = useState(30);
  const [types, setTypes] = useState('');
  const [categories, setCategories] = useState('');
  const [analyticsOn, setAnalyticsOn] = useState(false);
  const [blocklist, setBlocklist] = useState('');
  const [chunking, setChunking] = useState<ChunkingConfig | null>(null);
  const [allow, setAllow] = useState('');
  const [deny, setDeny] = useState('');
  const [typesOff, setTypesOff] = useState<string[]>([]);
  const [look, setLook] = useState<Appearance>(DEFAULT_LOOK);
  const [hybrid, setHybrid] = useState<HybridSearch>(HYBRID_DEFAULTS);
  const [chatModels, setChatModels] = useState<string[] | null>(null);
  const [defaultModel, setDefaultModel] = useState<string | null>(null);
  const [chatPrompt, setChatPrompt] = useState('');
  const [prompts, setPrompts] = useState<Prompts>(PROMPT_DEFAULTS);
  const [modelFilter, setModelFilter] = useState('');
  const llm = useQuery({
    queryKey: ['admin-llm-models'],
    queryFn: () => api<LlmModels>('/api/admin/llm-models'),
    enabled: canEdit,
    staleTime: 60_000,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const current = {
    name,
    retention,
    types,
    categories,
    analyticsOn,
    blocklist,
    chunking,
    allow,
    deny,
    typesOff,
    look,
    hybrid,
    chatModels,
    defaultModel,
    chatPrompt,
    prompts,
  };
  const stored = settings.data ? formOf(settings.data) : null;
  // Tabs share this state, so switching tabs keeps every edit; only leaving the page asks.
  const edited = stored && (Object.keys(stored) as (keyof Form)[]).some((k) => !sameValues(current[k], stored[k]));
  useUnsaved(Boolean(edited), { samePage: true });

  const setters: { [K in keyof Form]: (v: Form[K]) => void } = {
    name: setName,
    retention: setRetention,
    types: setTypes,
    categories: setCategories,
    analyticsOn: setAnalyticsOn,
    blocklist: setBlocklist,
    chunking: setChunking,
    allow: setAllow,
    deny: setDeny,
    typesOff: setTypesOff,
    look: setLook,
    hybrid: setHybrid,
    chatModels: setChatModels,
    defaultModel: setDefaultModel,
    chatPrompt: setChatPrompt,
    prompts: setPrompts,
  };
  // Stored values the form was last filled from, and the fields of the tab just saved.
  const loaded = useRef<Form | null>(null);
  const justSaved = useRef<(keyof Form)[]>([]);
  // New stored settings fill every field except those with unsaved edits on another tab.
  useEffect(() => {
    if (!settings.data) return;
    const next = formOf(settings.data);
    const prev = loaded.current;
    for (const k of Object.keys(next) as (keyof Form)[]) {
      const edited = prev && !sameValues(current[k], prev[k]);
      if (!edited || justSaved.current.includes(k)) (setters[k] as (v: unknown) => void)(next[k]);
    }
    loaded.current = next;
    justSaved.current = [];
  }, [settings.data]);

  const dirtyTab = (x: Tab) => Boolean(stored) && TAB_FIELDS[x].some((k) => !sameValues(current[k], stored![k]));
  const tabDirty = dirtyTab(tab);
  const tabValid =
    tab === 'search' ? listOf(types).length > 0 && hybridValid(hybrid) : tab === 'sources' ? canEditDomains : true;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const bodies: Record<Tab, Partial<InstanceSettings>> = {
        general: {
          chatRetentionDays: retention,
          appearance: look,
          // Only the super admin may change the name; others leave it out of the request.
          ...(canEditDomains ? { instanceName: name.trim() || null } : {}),
        },
        chat: { chatModels, defaultChatModel: defaultModel, chatSystemPrompt: chatPrompt.trim(), prompts },
        search: {
          hybridSearch: hybrid,
          chunking: (cleanChunking(chunking) as Record<string, unknown> | undefined) ?? null,
          documentTypes: listOf(types),
          metatagBlocklist: listOf(blocklist),
        },
        analytics: {
          analyticsEnabled: analyticsOn,
          analyticsCategories: [
            ...new Set(
              categories
                .split('\n')
                .map((x) => x.trim())
                .filter(Boolean),
            ),
          ],
        },
        sources: { sourceDomainAllow: listOf(allow), sourceDomainDeny: listOf(deny), sourceTypesDisabled: typesOff },
      };
      const body = bodies[tab];
      justSaved.current = TAB_FIELDS[tab];
      const next = await api<InstanceSettings>('/api/admin/settings', { method: 'PUT', body });
      qc.setQueryData(qk.settings, next);
      if (tab === 'general') await qc.invalidateQueries({ queryKey: qk.authConfig });
      await qc.invalidateQueries({ queryKey: qk.chatModels });
      toast.ok(t.saved, t.tabs[tab]);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="content">
      <PageHead title={t.title}>
        {canEdit ? (
          <button
            type="button"
            className="btn pri"
            disabled={busy || !settings.data || !tabDirty || !tabValid}
            onClick={save}
            title={tabDirty ? t.unsavedTab : t.noChanges}
          >
            {busy ? <span className="spinner" /> : <Save className="i" />}
            {t.saveTab(t.tabs[tab])}
          </button>
        ) : null}
      </PageHead>
      {error ? <ErrorBox error={error} /> : null}
      {settings.isPending ? <Loading /> : null}
      {settings.error ? <ErrorBox error={settings.error} /> : null}
      <div className="seg" role="tablist" aria-label={t.tabsLabel} style={{ marginBottom: 12 }}>
        {TABS.map((x) => (
          <button
            key={x}
            type="button"
            role="tab"
            aria-selected={tab === x}
            className={tab === x ? 'on' : ''}
            onClick={() => void navigate({ to: '/admin/settings', search: { tab: x }, replace: true })}
          >
            {t.tabs[x]}
            {dirtyTab(x) ? <span className="dirty-dot" title={t.unsavedTab} /> : null}
          </button>
        ))}
      </div>
      <div className="grid2">
        {tab === 'general' ? (
          <>
            <div className="card">
              <h5>{t.instance}</h5>
              <div className="kv">
                <label htmlFor="s-name">{t.tenant}</label>
                <div>
                  {canEditDomains ? (
                    <input
                      id="s-name"
                      className="input"
                      maxLength={100}
                      value={name}
                      placeholder={cfg.data?.instanceName}
                      onChange={(e) => setName(e.target.value)}
                    />
                  ) : (
                    (cfg.data?.instanceName ?? '–')
                  )}
                </div>
                <div>{t.signIn}</div>
                <div>
                  {cfg.data?.oidc ? (PROVIDER[cfg.data.oidc.provider] ?? cfg.data.oidc.provider) : t.noIdp}
                  {cfg.data?.accounts ? t.localAccounts : cfg.data?.password ? t.localAdmin : ''}
                </div>
              </div>
              <div className="small muted" style={{ marginTop: 6 }}>
                {canEditDomains ? `${t.nameHint} ` : ''}
                {t.envHint}
              </div>
            </div>
            {canEditDomains ? <MailCard /> : null}
            <div className="card">
              <h5>{t.appearance}</h5>
              <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }}>
                <div className="field">
                  <label>{t.primary}</label>
                  <AccentField
                    label={t.light}
                    value={look.accentLight}
                    onChange={(v) => setLook({ ...look, accentLight: v })}
                    fallback="#009394"
                    background="#ffffff"
                  />
                  <AccentField
                    label={t.dark}
                    value={look.accentDark}
                    onChange={(v) => setLook({ ...look, accentDark: v })}
                    fallback="#19a9aa"
                    background="#151c1b"
                  />
                </div>
                <div className="field">
                  <label>{t.links}</label>
                  <AccentField
                    kind="link"
                    label={t.light}
                    value={look.linkLight}
                    onChange={(v) => setLook({ ...look, linkLight: v })}
                    fallback="#00767a"
                    background="#ffffff"
                  />
                  <AccentField
                    kind="link"
                    label={t.dark}
                    value={look.linkDark}
                    onChange={(v) => setLook({ ...look, linkDark: v })}
                    fallback="#5cc9c9"
                    background="#151c1b"
                  />
                </div>
                <div className="row" style={{ gap: 12 }}>
                  <div className="field" style={{ flex: 1 }}>
                    <label htmlFor="s-font">{t.font}</label>
                    <AppSelect
                      id="s-font"
                      className="select"
                      value={look.font}
                      onChange={(v) => setLook({ ...look, font: v as Appearance['font'] })}
                      options={APPEARANCE_FONTS.map((f) => ({ value: f, label: t.fonts[f] }))}
                    />
                  </div>
                  <div className="field" style={{ flex: 1 }}>
                    <label htmlFor="s-corners">{t.corners}</label>
                    <AppSelect
                      id="s-corners"
                      className="select"
                      value={look.corners}
                      onChange={(v) => setLook({ ...look, corners: v as Appearance['corners'] })}
                      options={[
                        { value: 'rounded', label: t.rounded },
                        { value: 'square', label: t.square },
                      ]}
                    />
                  </div>
                </div>
              </fieldset>
              <div className="small muted">{t.appearanceHint}</div>
            </div>
            <div className="card">
              <h5>{t.history}</h5>
              <div className="field" style={{ maxWidth: 260 }}>
                <label htmlFor="s-ret">{t.retention}</label>
                <input
                  id="s-ret"
                  className="input"
                  type="number"
                  min={1}
                  max={3650}
                  value={retention}
                  onChange={(e) => setRetention(Number(e.target.value))}
                  disabled={!canEdit}
                />
              </div>
              <div className="small muted">{t.draftsHint}</div>
            </div>
          </>
        ) : null}
        {tab === 'chat' ? (
          <>
            {canEdit ? (
              <div className="card">
                <h5>{t.chatModels}</h5>
                {llm.error ? <ErrorBox error={llm.error} /> : null}
                {llm.isPending ? <Loading /> : null}
                {llm.data?.provider === 'none' ? <div className="small">{t.noLlm}</div> : null}
                {llm.data && llm.data.provider !== 'none' ? (
                  <ModelList
                    envModel={llm.data.envModel}
                    // Models released earlier stay visible even if the provider no longer lists them.
                    models={[
                      ...new Set([...llm.data.models, ...(chatModels ?? []), ...(defaultModel ? [defaultModel] : [])]),
                    ].sort((a, b) => a.localeCompare(b))}
                    offered={chatModels}
                    defaultModel={defaultModel}
                    filter={modelFilter}
                    onFilter={setModelFilter}
                    onOffered={setChatModels}
                    onDefault={setDefaultModel}
                  />
                ) : null}
                <div className="small muted" style={{ marginTop: 8 }}>
                  {t.chatModelsHint}
                </div>
              </div>
            ) : null}
            <div className="card">
              <h5>{t.chatPrompt}</h5>
              <div className="field">
                <textarea
                  id="s-chat-prompt"
                  aria-label={t.chatPrompt}
                  className="ta"
                  rows={12}
                  maxLength={20_000}
                  value={chatPrompt}
                  onChange={(e) => setChatPrompt(e.target.value)}
                  disabled={!canEdit}
                />
                <div className="small muted">{t.chatPromptHint}</div>
              </div>
            </div>
            <div className="card">
              <h5>{t.prompts}</h5>
              <div className="small muted">{t.promptsHint}</div>
              {(Object.keys(PROMPT_DEFAULTS) as PromptKey[]).map((k) => (
                <div className="field" key={k} style={{ marginTop: 12 }}>
                  <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                    <label htmlFor={`s-prompt-${k}`}>{t.promptLabels[k]}</label>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={!canEdit || prompts[k] === PROMPT_DEFAULTS[k]}
                      onClick={() => setPrompts({ ...prompts, [k]: PROMPT_DEFAULTS[k] })}
                    >
                      {t.promptReset}
                    </button>
                  </div>
                  <textarea
                    id={`s-prompt-${k}`}
                    className="ta"
                    rows={k === 'searchNoHits' || k === 'documentType' || k === 'categorize' ? 2 : 4}
                    maxLength={20_000}
                    value={prompts[k]}
                    placeholder={PROMPT_DEFAULTS[k]}
                    onChange={(e) => setPrompts({ ...prompts, [k]: e.target.value })}
                    disabled={!canEdit}
                  />
                </div>
              ))}
            </div>
          </>
        ) : null}
        {tab === 'search' ? (
          <>
            <div className="card">
              <h5>{t.hybrid}</h5>
              <div className="small muted" style={{ marginBottom: 8 }}>
                {t.hybridIntro}
              </div>
              <HybridFields value={hybrid} onChange={setHybrid} disabled={!canEdit} />
              {!hybridValid(hybrid) ? (
                <div className="small" style={{ color: 'var(--err)' }}>
                  {t.hybridInvalid}
                </div>
              ) : null}
              {canEdit ? (
                <button
                  type="button"
                  className="btn sm"
                  style={{ marginTop: 6 }}
                  onClick={() => setHybrid(HYBRID_DEFAULTS)}
                >
                  {t.hybridDefaults}
                </button>
              ) : null}
            </div>
            <div className="card">
              <h5>{t.defaultChunking}</h5>
              {canEdit ? (
                <ChunkingEditor value={chunking} onChange={setChunking} defaultHint={t.autoHint} />
              ) : (
                <div className="small">{chunking ? strategyLabel(chunking.strategy) : t.autoByType}</div>
              )}
              <div className="small muted" style={{ marginTop: 6 }}>
                {t.chunkingDefault} <code>auto</code>
                {t.chunkingHint}
              </div>
            </div>
            <div className="card">
              <h5>{t.typesAndMeta}</h5>
              <div className="field">
                <label htmlFor="s-types">{t.docTypes}</label>
                <textarea
                  id="s-types"
                  className="ta"
                  rows={6}
                  value={types}
                  onChange={(e) => setTypes(e.target.value)}
                  disabled={!canEdit}
                />
              </div>
              <div className="field">
                <label htmlFor="s-block">{t.excludedMeta}</label>
                <textarea
                  id="s-block"
                  className="ta"
                  rows={3}
                  value={blocklist}
                  onChange={(e) => setBlocklist(e.target.value)}
                  disabled={!canEdit}
                />
              </div>
            </div>
          </>
        ) : null}
        {tab === 'analytics' ? (
          <>
            <div className="card">
              <h5>{t.analytics}</h5>
              <div className="field">
                <label className="row" style={{ gap: 6, alignItems: 'center' }}>
                  <Checkbox
                    checked={analyticsOn}
                    onCheckedChange={(checked) => setAnalyticsOn(checked === true)}
                    disabled={!canEdit}
                  />
                  {t.analyticsEnabled}
                </label>
                <div className="small muted">{t.analyticsEnabledHint}</div>
              </div>
              <div className="field">
                <label htmlFor="s-cats">{t.analyticsCategories}</label>
                <textarea
                  id="s-cats"
                  className="ta"
                  rows={6}
                  value={categories}
                  onChange={(e) => setCategories(e.target.value)}
                  disabled={!canEdit}
                />
                <div className="small muted">{t.analyticsCategoriesHint}</div>
              </div>
            </div>
          </>
        ) : null}
        {tab === 'sources' ? (
          <>
            <div className="card">
              <h5>{t.sourceTypes}</h5>
              {CONNECTOR_TYPES.filter((ct) => !(settings.data?.sourceTypesMissing ?? []).includes(ct.type)).map(
                (ct) => (
                  <label key={ct.type} className="row" style={{ gap: 8, alignItems: 'center' }}>
                    <Checkbox
                      checked={!typesOff.includes(ct.type)}
                      disabled={!canEditDomains}
                      onCheckedChange={(checked) =>
                        setTypesOff(checked === true ? typesOff.filter((x) => x !== ct.type) : [...typesOff, ct.type])
                      }
                    />
                    {ct.label}
                  </label>
                ),
              )}
              <div className="small muted" style={{ marginTop: 8 }}>
                {t.sourceTypesHint}
                {canEditDomains ? '' : ` ${t.superadminOnly}`}
              </div>
            </div>
            <div className="card">
              <h5>{t.domains}</h5>
              <div className="field">
                <label htmlFor="s-allow">{t.domainAllow}</label>
                <textarea
                  id="s-allow"
                  className="ta"
                  rows={4}
                  placeholder="example.org"
                  value={allow}
                  onChange={(e) => setAllow(e.target.value)}
                  disabled={!canEditDomains}
                />
              </div>
              <div className="field">
                <label htmlFor="s-deny">{t.domainDeny}</label>
                <textarea
                  id="s-deny"
                  className="ta"
                  rows={4}
                  placeholder="example.com"
                  value={deny}
                  onChange={(e) => setDeny(e.target.value)}
                  disabled={!canEditDomains}
                />
              </div>
              <div className="small muted">
                {t.domainsHint}
                {canEditDomains ? '' : ` ${t.superadminOnly}`}
              </div>
            </div>
          </>
        ) : null}
      </div>
      {!canEdit ? (
        <div className="small muted" style={{ marginTop: 8 }}>
          {t.adminsOnly}
        </div>
      ) : null}
    </div>
  );
}

/** Models of the provider: radio = default for new chats, checkbox = offered in the chat (the default always is). */
function ModelList(props: {
  envModel: string;
  models: string[];
  /** null = every chat model of the provider. */
  offered: string[] | null;
  defaultModel: string | null;
  filter: string;
  onFilter: (v: string) => void;
  onOffered: (v: string[] | null) => void;
  onDefault: (v: string | null) => void;
}) {
  const t = useT(M);
  const effectiveDefault = props.defaultModel ?? props.envModel;
  const f = props.filter.trim().toLowerCase();
  const shown = f ? props.models.filter((m) => m.toLowerCase().includes(f)) : props.models;
  const all = props.offered === null;
  const offered = props.offered ?? props.models.filter(isChatModel);
  return (
    <>
      <label className="row" style={{ gap: 8, alignItems: 'center', marginBottom: 8 }}>
        <Checkbox
          checked={all}
          // Switching "all" off starts from the models offered now, to untick the unwanted ones.
          onCheckedChange={(checked) => props.onOffered(checked === true ? null : offered)}
        />
        {t.allModels}
      </label>
      {props.models.length > 8 ? (
        <input
          className="input"
          style={{ marginBottom: 8, width: '100%' }}
          placeholder={t.filterModels}
          value={props.filter}
          onChange={(e) => props.onFilter(e.target.value)}
        />
      ) : null}
      <RadioGroup
        className="block"
        value={props.defaultModel ?? ''}
        onValueChange={(v) => props.onDefault(v || null)}
        aria-label={t.isDefault}
      >
        <label className="row" style={{ gap: 8, alignItems: 'center' }}>
          <RadioGroupItem value="" />
          {t.envDefault(props.envModel)}
        </label>
        <div style={{ maxHeight: 280, overflowY: 'auto', marginTop: 4 }}>
          {shown.map((m) => {
            const isDefault = m === effectiveDefault;
            return (
              <div key={m} className="row" style={{ gap: 8, alignItems: 'center' }}>
                <RadioGroupItem value={m} title={t.isDefault} aria-label={`${t.isDefault}: ${m}`} />
                <Checkbox
                  title={t.offer}
                  aria-label={`${t.offer}: ${m}`}
                  checked={isDefault || offered.includes(m)}
                  disabled={isDefault || all}
                  onCheckedChange={(checked) =>
                    props.onOffered(checked === true ? [...offered, m] : offered.filter((x) => x !== m))
                  }
                />
                <span className="small">{m}</span>
                {isDefault ? <span className="small muted">· {t.isDefault}</span> : null}
              </div>
            );
          })}
        </div>
      </RadioGroup>
    </>
  );
}
