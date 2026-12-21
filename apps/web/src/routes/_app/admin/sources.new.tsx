import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Plug } from 'lucide-react';
import type { ChunkingConfig, Connector, ConnectorCreate } from '@yacrag/shared';
import { ExperimentalBadge } from '@/components/admin/experimental-badge';
import {
  ScheduleField,
  defaultSchedule,
  scheduleRules,
  scheduleValid,
  type Schedule,
} from '@/components/admin/schedule-field';
import { SourceColorField } from '@/components/admin/source-color';
import { ChunkingEditor, ConnectorFields, WorkspaceConfirm, cleanChunking } from '@/components/admin/connector-form';
import { ErrorBox, Loading, PageHead, useToast } from '@/components/ui';
import { UploadTarget } from '@/components/kb-upload-bar';
import { accessOf } from '@/lib/access';
import { api } from '@/lib/api';
import {
  CONNECTOR_TYPES,
  TENANT_ONLY_FIELDS,
  buildConfig,
  canKeepCopy,
  defaultValues,
  invalidFields,
  markSyncRequested,
  experimentalText,
  isExperimental,
  missingFields,
  useAdminWorkspaces,
  type CreatableType,
  type FieldValues,
} from '@/lib/admin-connectors';
import { defineMessages, useT } from '@/lib/i18n';
import { validateKbSearch } from '@/lib/kb-scope';
import { qk, useKbs, useMe, useSettings } from '@/lib/queries';
import type { ConnectorTestResult } from '@/lib/types';
import { useWorkspace } from '@/lib/workspace';
import { useUnsaved } from '@/lib/unsaved';
import { Checkbox } from '@/components/shadcn/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/shadcn/radio-group';

export const Route = createFileRoute('/_app/admin/sources/new')({
  // `?kb=`: opened from a knowledge base, which the new source then goes into.
  validateSearch: validateKbSearch,
  component: NewSourcePage,
});

const M = defineMessages({
  de: {
    steps: ['Typ', 'Verbindung', 'Umfang', 'Workspace & Rechte', 'Chunking', 'Zeitplan'],
    missing: (label: string) => `${label} fehlt`,
    nameMissing: 'Name fehlt',
    pickWorkspace: 'Mindestens einen Workspace wählen',
    confirmMissing: 'Bestätigung fehlt',
    created: 'Quelle angelegt',
    createdPaused: (name: string) => `${name} ist pausiert.`,
    createdSyncing: (name: string) => `${name} wird jetzt synchronisiert.`,
    notAllowed: 'Quellen anlegen dürfen nur Workspace- und Mandanten-Admins.',
    title: 'Quelle anlegen',
    type: 'Typ',
    serverSideHint:
      'Externe Quellen dürfen nur öffentliche Adressen nutzen, keine internen Server oder Netze. Server-Ordner legen Mandanten-Admins an.',
    connection: (type: string) => `Verbindung · ${type}`,
    name: 'Name *',
    namePlaceholder: 'z. B. Vertrieb-Site',
    delegatedHint:
      'Delegated: Der Sync sieht nur, was das angemeldete Konto sehen darf. Läuft das Token ab, zeigt die Quelle „Anmeldung erneuern“.',
    agentHintBefore: 'Der Sync-Agent lädt Dateien mit einem Service-Key (Scope ',
    agentHintAfter: ') hoch. Nach dem Anlegen die Quellen-ID im Agenten eintragen.',
    scope: 'Umfang',
    workspaceRights: 'Workspace & Rechte',
    chunking: 'Chunking',
    chunkingHint:
      'Regeln nach Dateityp oder Pfad lassen sich nach dem Anlegen in der Quelle festlegen. Reihenfolge: Instanz → Quelle → Regel → Dokument.',
    schedule: 'Zeitplan',
    scheduleInvalid: 'Zeitplan ungültig',
    createPaused: 'Pausiert anlegen (kein erster Sync)',
    keepCopy: 'Kopie im System speichern',
    keepCopyHint:
      'Legt jedes Original zusätzlich im Plattformspeicher ab (copies/<Quelle>/). Die Kopie folgt Änderungen und wird mit dem Dokument gelöscht; Ausschalten löscht alle Kopien. Abruf über GET /api/documents/<id>/file.',
    stillOpen: (list: string) => `Noch offen: ${list}`,
    testOk: 'Verbindung ok: ',
    testFailed: 'Verbindung fehlgeschlagen: ',
    back: 'Zurück',
    testConnection: 'Verbindung testen',
    next: 'Weiter',
    kbs: 'In welche Wissensbasis?',
    kbsHint:
      'Die Quelle landet sofort in den gewählten Wissensbasen; jede Seite ist dort zu finden, sobald sie indexiert ist. „Alle Inhalte“ enthält jede Quelle ohnehin.',
    kbNone: 'Keine – nur „Alle Inhalte“',
    kbNoneHint:
      'Die Quelle kommt in keine Wissensbasis, nur in „Alle Inhalte“. Später geht das mit dem Stift an der Wissensbasis.',
    kbMissing: 'Wissensbasis wählen (oder „Keine“)',
  },
  en: {
    steps: ['Type', 'Connection', 'Scope', 'Workspace & permissions', 'Chunking', 'Schedule'],
    missing: (label: string) => `${label} is missing`,
    nameMissing: 'Name is missing',
    pickWorkspace: 'Choose at least one workspace',
    confirmMissing: 'Confirmation is missing',
    created: 'Source added',
    createdPaused: (name: string) => `${name} is paused.`,
    createdSyncing: (name: string) => `${name} is syncing now.`,
    notAllowed: 'Only workspace admins and tenant admins can add sources.',
    title: 'Add source',
    type: 'Type',
    serverSideHint:
      'External sources may only use public addresses, no internal servers or networks. Server folders are added by tenant admins.',
    connection: (type: string) => `Connection · ${type}`,
    name: 'Name *',
    namePlaceholder: 'e.g. Sales site',
    delegatedHint:
      'Delegated: the sync only sees what the signed-in account may see. When the token expires, the source shows “Renew sign-in”.',
    agentHintBefore: 'The sync agent uploads files with a service key (scope ',
    agentHintAfter: '). After adding the source, enter its source ID in the agent.',
    scope: 'Scope',
    workspaceRights: 'Workspace & permissions',
    chunking: 'Chunking',
    chunkingHint:
      'Rules by file type or path can be set in the source after adding it. Order: instance → source → rule → document.',
    schedule: 'Schedule',
    scheduleInvalid: 'Schedule invalid',
    createPaused: 'Add as paused (no first sync)',
    keepCopy: 'Keep a copy in the system',
    keepCopyHint:
      'Also stores every original in the platform storage (copies/<source>/). The copy follows changes and is deleted with the document; switching it off deletes all copies. Fetch it with GET /api/documents/<id>/file.',
    stillOpen: (list: string) => `Still open: ${list}`,
    testOk: 'Connection ok: ',
    testFailed: 'Connection failed: ',
    back: 'Back',
    testConnection: 'Test connection',
    next: 'Next',
    kbs: 'Which knowledge base?',
    kbsHint:
      'The source goes into the chosen knowledge bases right away; each page can be found there as soon as it is indexed. “All content” holds every source anyway.',
    kbNone: 'None – only “All content”',
    kbNoneHint:
      'The source goes into no knowledge base, only into “All content”. You can add it later with the pencil on the knowledge base.',
    kbMissing: 'Choose a knowledge base (or “None”)',
  },
});

const STEP_COUNT = 6;

function NewSourcePage() {
  const t = useT(M);
  const me = useMe();
  const access = accessOf(me);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const allWorkspaces = useAdminWorkspaces();
  const { workspaceId } = useWorkspace();
  const settings = useSettings();

  const [step, setStep] = useState(0);
  // Connection settings are the tenant admin's (FR-IAM-05); workspace admins only create Sync-Agent sources.
  const types = useMemo(
    () =>
      CONNECTOR_TYPES.filter(
        (t) =>
          (access.tenantAdmin || t.type !== 'folder') &&
          (access.superadmin || !isExperimental(t.type)) &&
          !(settings.data?.sourceTypesDisabled ?? []).includes(t.type) &&
          !(settings.data?.sourceTypesMissing ?? []).includes(t.type),
      ),
    [access.tenantAdmin, access.superadmin, settings.data],
  );
  const [type, setType] = useState<CreatableType>(types[0]!.type);
  const [name, setName] = useState('');
  const [values, setValues] = useState<FieldValues>(() => defaultValues(types[0]!.type));
  const [selected, setSelected] = useState<string[]>(() =>
    workspaceId && access.isWorkspaceAdmin(workspaceId) ? [workspaceId] : [],
  );
  const [confirmed, setConfirmed] = useState(false);
  const { kb: fromKb } = Route.useSearch();
  const [kbIds, setKbIds] = useState<string[]>(() => (fromKb ? [fromKb] : []));
  const [kbNone, setKbNone] = useState(false);
  const kbs = useKbs();
  const [chunking, setChunking] = useState<ChunkingConfig | null>(null);
  const [schedule, setSchedule] = useState<Schedule>(() => defaultSchedule(types[0]!.type));
  const [paused, setPaused] = useState(false);
  const [keepCopy, setKeepCopy] = useState(false);
  const [color, setColor] = useState<string | null>(null);
  const [test, setTest] = useState<ConnectorTestResult | null>(null);
  const [busy, setBusy] = useState<'test' | 'create' | null>(null);
  const [error, setError] = useState<unknown>(null);

  // Only workspaces this person administers can receive a source.
  const workspaces = useMemo(
    () => (allWorkspaces.data ?? []).filter((w) => access.isWorkspaceAdmin(w.id)),
    [allWorkspaces.data, access],
  );
  // Knowledge bases of the chosen workspaces the source can go into; the standard one holds every source already.
  const kbChoices = useMemo(
    () => (kbs.data ?? []).filter((k) => !k.isDefault && selected.includes(k.workspaceId)),
    [kbs.data, selected],
  );
  const chosenKbs = kbIds.filter((id) => kbChoices.some((k) => k.id === id));

  const chooseType = (t: CreatableType) => {
    setType(t);
    setValues(defaultValues(t));
    setSchedule(defaultSchedule(t));
    setTest(null);
  };
  // The settings arrive after the first render and may take the preselected type away.
  useEffect(() => {
    if (types.length && !types.some((t) => t.type === type)) chooseType(types[0]!.type);
  }, [types, type]);

  /** What blocks moving past a step, as text. */
  const problems = (i: number): string[] => {
    if (i === 1) {
      const p = [
        ...missingFields(type, values, 'connection').map(t.missing),
        ...invalidFields(type, values, { step: 'connection', superadmin: access.superadmin }),
      ];
      if (!name.trim()) p.unshift(t.nameMissing);
      return p;
    }
    if (i === 2)
      return [
        ...missingFields(type, values, 'scope').map(t.missing),
        ...invalidFields(type, values, { step: 'scope', superadmin: access.superadmin }),
      ];
    if (i === 3) {
      if (!selected.length) return [t.pickWorkspace];
      if (!confirmed) return [t.confirmMissing];
      // Where the source goes must be chosen on purpose, so it is not forgotten.
      if (kbChoices.length && !chosenKbs.length && !kbNone) return [t.kbMissing];
    }
    if (i === 5 && !scheduleValid(schedule, scheduleRules(type))) return [t.scheduleInvalid];
    return [];
  };
  const allProblems = [1, 2, 3, 5].flatMap(problems);

  const input = (forTest = false): ConnectorCreate => {
    const { config, secrets } = buildConfig(type, values);
    // The test only needs a workspace the caller administers; it stores nothing.
    const workspaceIds = selected.length || !forTest ? selected : workspaces.slice(0, 1).map((w) => w.id);
    return {
      name: name.trim(),
      type,
      config,
      secrets: Object.keys(secrets).length ? secrets : undefined,
      workspaceIds,
      confirmReadableByAll: true,
      scheduleMinutes: schedule.minutes,
      scheduleCron: schedule.cron,
      chunking: cleanChunking(chunking),
      paused,
      color,
      keepCopy: keepCopy && canKeepCopy(type),
      kbIds: forTest ? [] : chosenKbs,
    };
  };

  const runTest = async () => {
    setBusy('test');
    setTest(null);
    setError(null);
    try {
      setTest(await api<ConnectorTestResult>('/api/admin/connectors/test', { method: 'POST', body: input(true) }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  // Anything entered or chosen beyond the first step counts as unsaved until the source is created.
  const guard = useUnsaved(step > 0 || name.trim() !== '');

  const create = async () => {
    setBusy('create');
    setError(null);
    try {
      const c = await api<Connector>('/api/admin/connectors', { method: 'POST', body: input() });
      // A new source syncs at once unless paused: show it as waiting until the worker starts the run.
      if (!paused) markSyncRequested(c.id, null);
      await qc.invalidateQueries({ queryKey: ['admin-connectors'] });
      // The standard knowledge base holds every source, the chosen ones got it: refresh them (sidebar, chat).
      await qc.invalidateQueries({ queryKey: qk.kbs });
      await qc.invalidateQueries({ queryKey: ['sources'] });
      toast.ok(t.created, paused ? t.createdPaused(c.name) : t.createdSyncing(c.name));
      guard.release();
      await navigate({ to: '/admin/sources/$id', params: { id: c.id } });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  if (!access.workspaceAdmin)
    return (
      <div className="content">
        <div className="notice err">{t.notAllowed}</div>
      </div>
    );

  const typeInfo = CONNECTOR_TYPES.find((t) => t.type === type)!;
  const stepProblems = problems(step);

  return (
    <div className="content" style={{ maxWidth: 860 }}>
      <PageHead title={t.title} back="/admin/sources" />
      <div className="steps">
        {t.steps.map((s, i) => (
          <button key={i} type="button" className={i === step ? 'on' : ''} onClick={() => setStep(i)}>
            {i + 1} {s}
          </button>
        ))}
      </div>

      <div className="card">
        {step === 0 ? (
          <>
            <h5>{t.type}</h5>
            {!access.tenantAdmin ? <div className="notice info small">{t.serverSideHint}</div> : null}
            <RadioGroup className="block" value={type} onValueChange={(v) => chooseType(v as CreatableType)}>
              {types.map((t) => (
                <label key={t.type} className={`opt ${type === t.type ? 'on' : ''}`}>
                  <RadioGroupItem value={t.type} className="mr-2 inline-flex align-middle" />
                  <b>{t.label}</b>
                  <ExperimentalBadge type={t.type} /> <span className="small muted">· {t.hint}</span>
                  {type === t.type && t.about ? (
                    <div className="small" style={{ marginTop: 6, lineHeight: 1.5 }}>
                      {t.about}
                    </div>
                  ) : null}
                </label>
              ))}
            </RadioGroup>
          </>
        ) : null}

        {step === 1 ? (
          <>
            <h5>{t.connection(typeInfo.label)}</h5>
            {typeInfo.about ? <div className="notice info small">{typeInfo.about}</div> : null}
            <div className="field">
              <label htmlFor="name">{t.name}</label>
              <input
                id="name"
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t.namePlaceholder}
              />
            </div>
            <SourceColorField value={color} onChange={setColor} name={name} />
            <ConnectorFields
              type={type}
              values={values}
              onChange={(v) => {
                setValues(v);
                setTest(null);
              }}
              step="connection"
              hide={access.tenantAdmin ? undefined : TENANT_ONLY_FIELDS}
            />
            {isExperimental(type) ? <div className="notice info small">{experimentalText().hint}</div> : null}
            {type === 'sharepoint' && values.auth === 'delegated' ? (
              <div className="notice info small">{t.delegatedHint}</div>
            ) : null}
            {type === 'agent' ? (
              <div className="notice info small">
                {t.agentHintBefore}
                <code>ingest:write</code>
                {t.agentHintAfter}
              </div>
            ) : null}
          </>
        ) : null}

        {step === 2 ? (
          <>
            <h5>{t.scope}</h5>
            <ConnectorFields type={type} values={values} onChange={setValues} step="scope" />
          </>
        ) : null}

        {step === 3 ? (
          <>
            <h5>{t.workspaceRights}</h5>
            {allWorkspaces.isPending ? <Loading /> : null}
            {allWorkspaces.error ? <ErrorBox error={allWorkspaces.error} /> : null}
            <WorkspaceConfirm
              workspaces={workspaces}
              selected={selected}
              onSelected={setSelected}
              confirmed={confirmed}
              onConfirmed={setConfirmed}
            />
            {kbChoices.length ? (
              <div style={{ marginTop: 12 }}>
                <UploadTarget
                  chosen={chosenKbs.length > 0 || kbNone}
                  label={t.kbs}
                  note={chosenKbs.length ? t.kbsHint : kbNone ? t.kbNoneHint : t.kbMissing}
                >
                  <div>
                    {kbChoices.map((k) => (
                      <button
                        key={k.id}
                        type="button"
                        className={`chip ${chosenKbs.includes(k.id) ? 'on' : ''}`}
                        aria-pressed={chosenKbs.includes(k.id)}
                        onClick={() => {
                          setKbNone(false);
                          setKbIds(
                            chosenKbs.includes(k.id) ? chosenKbs.filter((x) => x !== k.id) : [...chosenKbs, k.id],
                          );
                        }}
                      >
                        {k.name}
                      </button>
                    ))}
                    <button
                      type="button"
                      className={`chip ${kbNone ? 'on' : ''}`}
                      aria-pressed={kbNone}
                      onClick={() => {
                        setKbIds([]);
                        setKbNone(!kbNone);
                      }}
                    >
                      {t.kbNone}
                    </button>
                  </div>
                </UploadTarget>
              </div>
            ) : null}
          </>
        ) : null}

        {step === 4 ? (
          <>
            <h5>{t.chunking}</h5>
            <ChunkingEditor value={chunking} onChange={setChunking} />
            <div className="small muted" style={{ marginTop: 8 }}>
              {t.chunkingHint}
            </div>
          </>
        ) : null}

        {step === 5 ? (
          <>
            <h5>{t.schedule}</h5>
            <ScheduleField value={schedule} onChange={setSchedule} type={type} />
            <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 10 }}>
              <Checkbox checked={paused} onCheckedChange={(checked) => setPaused(checked === true)} />
              {t.createPaused}
            </label>
            {canKeepCopy(type) ? (
              <>
                <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 10 }}>
                  <Checkbox checked={keepCopy} onCheckedChange={(checked) => setKeepCopy(checked === true)} />
                  {t.keepCopy}
                </label>
                <div className="small muted">{t.keepCopyHint}</div>
              </>
            ) : null}
            {allProblems.length ? (
              <div className="notice warn small" style={{ marginTop: 12 }}>
                {t.stillOpen(allProblems.join(' · '))}
              </div>
            ) : null}
          </>
        ) : null}

        {test ? (
          <div className={`notice ${test.ok ? 'ok' : 'err'}`}>
            {test.ok ? t.testOk : t.testFailed}
            {test.message}
          </div>
        ) : null}
        {error ? <ErrorBox error={error} /> : null}
        {step > 0 && step < 5 && stepProblems.length ? (
          <div className="small muted" style={{ marginTop: 8 }}>
            {stepProblems.join(' · ')}
          </div>
        ) : null}

        <div className="row" style={{ marginTop: 14 }}>
          <button type="button" className="btn" disabled={step === 0} onClick={() => setStep((s) => s - 1)}>
            <ArrowLeft className="i" />
            {t.back}
          </button>
          {step >= 1 && type !== 'agent' ? (
            <button
              type="button"
              className="btn"
              onClick={runTest}
              disabled={busy !== null || !workspaces.length || problems(1).length > 0}
            >
              {busy === 'test' ? <span className="spinner" /> : <Plug className="i" />}
              {t.testConnection}
            </button>
          ) : null}
          <span style={{ flex: 1 }} />
          {step < STEP_COUNT - 1 ? (
            <button
              type="button"
              className="btn pri"
              disabled={stepProblems.length > 0}
              onClick={() => setStep((s) => s + 1)}
            >
              {t.next}
              <ArrowRight className="i" />
            </button>
          ) : (
            <button
              type="button"
              className="btn pri"
              disabled={allProblems.length > 0 || busy !== null}
              onClick={create}
            >
              {busy === 'create' ? <span className="spinner" /> : <Check className="i" />}
              {t.title}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
