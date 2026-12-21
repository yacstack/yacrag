import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Check, Plus, Save, Trash2 } from 'lucide-react';
import { FILETYPES, type ChunkingConfig, type ChunkingRule, type ConnectorInput, type Filetype } from '@yacrag/shared';
import { ConnectorActions } from '@/components/admin/connector-actions';
import { AppSelect } from '@/components/app-select';
import { ExperimentalBadge } from '@/components/admin/experimental-badge';
import {
  ScheduleField,
  scheduleRules,
  scheduleValid,
  useScheduleText,
  type Schedule,
} from '@/components/admin/schedule-field';
import { SourceColorField } from '@/components/admin/source-color';
import { SourceDocumentsCard, SourceTagsCard } from '@/components/admin/source-documents';
import { DOCUMENT_ACCEPT } from '@/components/upload-bar';
import { KbUploadBar } from '@/components/kb-upload-bar';
import { SyncRunDetailsButton } from '@/components/admin/sync-run-details';
import { WebhookCard } from '@/components/admin/webhook-card';
import { ChunkingEditor, ConnectorFields, WorkspaceConfirm, cleanChunking } from '@/components/admin/connector-form';
import { DeleteSourceDialog } from '@/components/admin/delete-source-dialog';
import { ConfirmDialog, ErrorBox, Loading, PageHead, SyncStatusBadge, useToast } from '@/components/ui';
import { accessOf } from '@/lib/access';
import { api } from '@/lib/api';
import {
  CONNECTOR_FIELDS,
  TENANT_ONLY_FIELDS,
  buildConfig,
  canKeepCopy,
  chunkingLabel,
  invalidFields,
  markSyncRequested,
  missingFields,
  shownSyncStatus,
  sourceAddress,
  syncPollMs,
  typeLabel,
  useAdminWorkspaces,
  valuesOf,
  type CreatableType,
  type FieldValues,
} from '@/lib/admin-connectors';
import { fmtDateTime, fmtDuration, fmtNumber } from '@/lib/format';
import { defineMessages, msg, useT } from '@/lib/i18n';
import { useMe, useSettings } from '@/lib/queries';
import type { ConnectorDetail } from '@/lib/types';
import { sameValues, useUnsaved } from '@/lib/unsaved';
import { Checkbox } from '@/components/shadcn/checkbox';
import { TablePager, usePagination } from '@/components/table-pager';

export const Route = createFileRoute('/_app/admin/sources/$id')({
  component: SourceDetailPage,
});

const M = defineMessages({
  de: {
    delete: 'Löschen',
    unreachable: 'Nicht erreichbar – nichts gelöscht. ',
    reauth: 'Anmeldung erneuern: ',
    overview: 'Übersicht',
    id: 'ID',
    workspaces: 'Workspaces',
    schedule: 'Zeitplan',
    onSave: 'beim Speichern',
    chunking: 'Chunking',
    rulesCount: (n: number) => ` · ${n} Regeln`,
    address: 'Adresse',
    credentials: 'Zugangsdaten',
    storedEncrypted: 'gespeichert (verschlüsselt)',
    created: 'Angelegt',
    lastRun: 'Letzter Lauf',
    documents: 'Dokumente',
    started: 'Gestartet',
    duration: 'Dauer',
    addedUpdatedDeleted: 'Neu / geändert / gelöscht',
    errors: 'Fehler',
    skippedRuns: 'Übersprungene Termine',
    message: 'Meldung',
    builtinHint:
      'Eingebaute Quelle: wird beim Speichern indexiert und mit dem Workspace gelöscht. Außer der Farbe sind die Einstellungen nicht änderbar.',
    colorSaved: 'Farbe gespeichert',
    appearance: 'Darstellung',
    saveColor: 'Farbe speichern',
    connectionSaved: 'Verbindung gespeichert',
    connectionScope: 'Verbindung & Umfang',
    name: 'Name',
    tenantAdminOnly: 'Server-Ordner ändern nur Mandanten-Admins.',
    uploadDocs: 'Dokumente hochladen',
    uploadDocsHint:
      'PDF, Word, Excel, PowerPoint, Text, Markdown, CSV, HTML bis 25 MB je Datei. Eine Datei mit gleichem Namen wird ersetzt; Bilder, Audio und Video unter Medien.',
    typeMissing:
      'Dieser Quelltyp ist in diesem Build nicht enthalten: Die Quelle synchronisiert nicht, ihre Dokumente bleiben durchsuchbar.',
    typeDisabled:
      'Dieser Quelltyp ist abgeschaltet (Einstellungen, Super-Admin): Die Quelle synchronisiert nicht, ihre Dokumente bleiben durchsuchbar.',
    publicOnlyHint: 'Nur öffentliche Adressen, keine internen Server oder Netze.',
    network: 'Netz',
    publicOnly: 'nur öffentliche Adressen',
    keepCopy: 'Kopie im System speichern',
    keepCopyHint:
      'Legt jedes Original zusätzlich im Plattformspeicher ab (copies/<Quelle>/). Die Kopie folgt Änderungen und wird mit dem Dokument gelöscht; Ausschalten löscht alle Kopien. Abruf über GET /api/documents/<id>/file.',
    missing: (list: string) => `Fehlt: ${list}`,
    save: 'Speichern',
    workspaceRights: 'Workspace & Rechte',
    reassignHint: 'Eine Änderung ordnet alle Dokumente dieser Quelle neu zu (läuft als Job).',
    workspacesChanged: 'Workspaces geändert',
    saveWorkspaces: 'Workspaces speichern',
    ruleFiletype: (v: string) => `Dateityp = ${v}`,
    rulePath: (v: string) => `Pfad = ${v}`,
    ruleAnd: ' und ',
    chunkingFor: (name: string) => `Chunking für „${name}“`,
    sourceStrategy: 'Strategie der Quelle',
    rulesOverride: 'Regeln (überschreiben die Quelle)',
    when: 'Wenn',
    then: 'Dann',
    removeRule: 'Regel entfernen',
    noRules: 'Keine Regeln',
    filetype: 'Dateityp',
    filetypeAll: 'Dateityp: alle',
    pathPlaceholder: 'Pfad, z. B. Präsentationen/**',
    addRule: 'Regel hinzufügen',
    order: 'Reihenfolge: Instanz → Quelle → Regel → Dokument',
    affectsBefore: 'Die Änderung betrifft ',
    affectsDocs: (n: string) => `${n} Dokumente`,
    affectsAfter:
      '. Sie wirkt beim nächsten Einlesen; „Übernehmen und neu indexieren“ startet dafür einen vollständigen Sync (nicht parallel zu einem laufenden Sync).',
    discard: 'Verwerfen',
    chunkingSaved: 'Chunking gespeichert',
    saveOnly: 'Nur speichern',
    applyReindex: 'Übernehmen und neu indexieren',
    reindexTitle: 'Neu indexieren?',
    reindexBefore: 'Alle ',
    reindexAfter: (name: string) =>
      ` Dokumente von „${name}“ werden neu zerlegt und neu eingebettet. Das läuft als Sync im Hintergrund.`,
    reindexStarted: 'Chunking übernommen, Neu-Indexierung gestartet',
    runs: 'Läufe',
    time: 'Zeit',
    added: 'Neu',
    updated: 'Geändert',
    removed: 'Gelöscht',
    result: 'Ergebnis',
    noRuns: 'Noch keine Läufe.',
    processingLog: 'Verarbeitungsprotokoll',
    levelError: (n: number) => `Fehler ${n}`,
    levelWarn: (n: number) => `Warnungen ${n}`,
    levelInfo: (n: number) => `Info ${n}`,
    levelAll: (n: number) => `Alle ${n}`,
    noEntries: 'Keine Einträge.',
    logHint: 'Die letzten 100 Einträge. Fehlerhafte Dokumente werden beim nächsten Sync erneut versucht.',
  },
  en: {
    delete: 'Delete',
    unreachable: 'Unreachable – nothing deleted. ',
    reauth: 'Renew sign-in: ',
    overview: 'Overview',
    id: 'ID',
    workspaces: 'Workspaces',
    schedule: 'Schedule',
    onSave: 'on save',
    chunking: 'Chunking',
    rulesCount: (n: number) => (n === 1 ? ' · 1 rule' : ` · ${n} rules`),
    address: 'Address',
    credentials: 'Credentials',
    storedEncrypted: 'stored (encrypted)',
    created: 'Created',
    lastRun: 'Last run',
    documents: 'Documents',
    started: 'Started',
    duration: 'Duration',
    addedUpdatedDeleted: 'Added / changed / deleted',
    errors: 'Errors',
    skippedRuns: 'Skipped runs',
    message: 'Message',
    builtinHint:
      'Built-in source: indexed on save and deleted with the workspace. Apart from the color, its settings cannot be changed.',
    colorSaved: 'Color saved',
    appearance: 'Appearance',
    saveColor: 'Save color',
    connectionSaved: 'Connection saved',
    connectionScope: 'Connection & scope',
    name: 'Name',
    tenantAdminOnly: 'Only tenant admins can change server folders.',
    uploadDocs: 'Upload documents',
    uploadDocsHint:
      'PDF, Word, Excel, PowerPoint, text, Markdown, CSV, HTML up to 25 MB per file. A file with the same name is replaced; pictures, audio and video under Media.',
    typeMissing: 'This source type is not part of this build: the source does not sync, its documents stay searchable.',
    typeDisabled:
      'This source type is switched off (settings, super admin): the source does not sync, its documents stay searchable.',
    publicOnlyHint: 'Public addresses only, no internal servers or networks.',
    network: 'Network',
    publicOnly: 'public addresses only',
    keepCopy: 'Keep a copy in the system',
    keepCopyHint:
      'Also stores every original in the platform storage (copies/<source>/). The copy follows changes and is deleted with the document; switching it off deletes all copies. Fetch it with GET /api/documents/<id>/file.',
    missing: (list: string) => `Missing: ${list}`,
    save: 'Save',
    workspaceRights: 'Workspace & permissions',
    reassignHint: 'A change reassigns all documents of this source (runs as a job).',
    workspacesChanged: 'Workspaces changed',
    saveWorkspaces: 'Save workspaces',
    ruleFiletype: (v: string) => `File type = ${v}`,
    rulePath: (v: string) => `Path = ${v}`,
    ruleAnd: ' and ',
    chunkingFor: (name: string) => `Chunking for “${name}”`,
    sourceStrategy: 'Source strategy',
    rulesOverride: 'Rules (override the source)',
    when: 'If',
    then: 'Then',
    removeRule: 'Remove rule',
    noRules: 'No rules',
    filetype: 'File type',
    filetypeAll: 'File type: all',
    pathPlaceholder: 'Path, e.g. Presentations/**',
    addRule: 'Add rule',
    order: 'Order: instance → source → rule → document',
    affectsBefore: 'The change affects ',
    affectsDocs: (n: string) => `${n} documents`,
    affectsAfter:
      '. It takes effect on the next ingest; “Apply and reindex” starts a full sync for it (not in parallel with a running sync).',
    discard: 'Discard',
    chunkingSaved: 'Chunking saved',
    saveOnly: 'Save only',
    applyReindex: 'Apply and reindex',
    reindexTitle: 'Reindex?',
    reindexBefore: 'All ',
    reindexAfter: (name: string) =>
      ` documents of “${name}” will be split and embedded again. This runs as a sync in the background.`,
    reindexStarted: 'Chunking applied, reindexing started',
    runs: 'Runs',
    time: 'Time',
    added: 'Added',
    updated: 'Changed',
    removed: 'Deleted',
    result: 'Result',
    noRuns: 'No runs yet.',
    processingLog: 'Processing log',
    levelError: (n: number) => `Errors ${n}`,
    levelWarn: (n: number) => `Warnings ${n}`,
    levelInfo: (n: number) => `Info ${n}`,
    levelAll: (n: number) => `All ${n}`,
    noEntries: 'No entries.',
    logHint: 'The last 100 entries. Failed documents are retried on the next sync.',
  },
});

const BUILTIN = new Set(['wiki', 'api', 'upload']);

function SourceDetailPage() {
  const t = useT(M);
  const scheduleText = useScheduleText();
  const { id } = Route.useParams();
  const me = useMe();
  const access = accessOf(me);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const workspaces = useAdminWorkspaces();
  const detail = useQuery({
    queryKey: ['admin-connector', id],
    queryFn: () => api<ConnectorDetail>(`/api/admin/connectors/${encodeURIComponent(id)}`),
    refetchInterval: (q) => syncPollMs(q.state.data ? [q.state.data] : undefined),
  });
  const [del, setDel] = useState(false);
  const settings = useSettings();

  if (detail.isPending)
    return (
      <div className="content">
        <Loading />
      </div>
    );
  if (detail.error || !detail.data)
    return (
      <div className="content">
        <ErrorBox error={detail.error} />
      </div>
    );
  const c = detail.data;
  const builtin = BUILTIN.has(c.type);
  const wsName = new Map((workspaces.data ?? me.workspaces).map((w) => [w.id, w.name]));
  const address = sourceAddress(c.type, c.config);
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['admin-connector', id] });
    await qc.invalidateQueries({ queryKey: ['admin-connectors'] });
  };

  return (
    <div className="content">
      <PageHead
        back="/admin/sources"
        pageTitle={c.name}
        title={
          <span className="row" style={{ gap: 8 }}>
            {c.name}
            <span className="chip">{typeLabel(c.type)}</span>
            <ExperimentalBadge type={c.type} />
            <SyncStatusBadge status={shownSyncStatus(c)} message={c.sync.message} />
          </span>
        }
      >
        <ConnectorActions connector={c} />
        {(!builtin || c.type === 'api') && (access.tenantAdmin || c.type !== 'folder') ? (
          <button type="button" className="btn danger sm" onClick={() => setDel(true)}>
            <Trash2 className="i" />
            {t.delete}
          </button>
        ) : null}
      </PageHead>

      {(settings.data?.sourceTypesMissing ?? []).includes(c.type) ? (
        <div className="notice warn">{t.typeMissing}</div>
      ) : (settings.data?.sourceTypesDisabled ?? []).includes(c.type) ? (
        <div className="notice warn">{t.typeDisabled}</div>
      ) : null}
      {c.sync.message && ['error', 'unreachable', 'reauth_required'].includes(c.sync.status) ? (
        <div className={`notice ${c.sync.status === 'error' ? 'err' : 'warn'}`}>
          {c.sync.status === 'unreachable' ? t.unreachable : c.sync.status === 'reauth_required' ? t.reauth : ''}
          {c.sync.message}
        </div>
      ) : null}

      <div className="grid2">
        <div className="card">
          <h5>{t.overview}</h5>
          <div className="kv">
            <div>{t.id}</div>
            <div className="mono">{c.id}</div>
            {address ? (
              <>
                <div>{t.address}</div>
                <div className="mono" style={{ overflowWrap: 'anywhere' }}>
                  {/^https?:\/\//.test(address) ? (
                    <a href={address} target="_blank" rel="noreferrer">
                      {address}
                    </a>
                  ) : (
                    address
                  )}
                </div>
              </>
            ) : null}
            <div>{t.workspaces}</div>
            <div>{c.workspaceIds.map((w) => wsName.get(w) ?? w).join(', ')}</div>
            <div>{t.schedule}</div>
            <div>{builtin ? t.onSave : scheduleText({ minutes: c.scheduleMinutes, cron: c.scheduleCron })}</div>
            <div>{t.chunking}</div>
            <div>
              {chunkingLabel(c.chunking)}
              {c.chunkingRules.length ? t.rulesCount(c.chunkingRules.length) : ''}
            </div>
            {c.publicOnly ? (
              <>
                <div>{t.network}</div>
                <div>{t.publicOnly}</div>
              </>
            ) : null}
            <div>{t.credentials}</div>
            <div>{c.hasSecrets ? t.storedEncrypted : '–'}</div>
            <div>{t.created}</div>
            <div>{fmtDateTime(c.createdAt)}</div>
          </div>
        </div>
        <div className="card">
          <h5>{t.lastRun}</h5>
          <div className="kv">
            <div>{t.documents}</div>
            <div>{fmtNumber(c.sync.documents)}</div>
            <div>{t.started}</div>
            <div>{fmtDateTime(c.sync.startedAt)}</div>
            <div>{t.duration}</div>
            <div>{fmtDuration(c.sync.startedAt, c.sync.finishedAt)}</div>
            <div>{t.addedUpdatedDeleted}</div>
            <div>
              {c.sync.added} / {c.sync.updated} / {c.sync.deleted}
            </div>
            <div>{t.errors}</div>
            <div style={{ color: c.sync.failed ? 'var(--err)' : undefined }}>{c.sync.failed}</div>
            <div>{t.skippedRuns}</div>
            <div>{c.sync.skippedRuns}</div>
            <div>{t.message}</div>
            <div>{c.sync.message ?? '–'}</div>
          </div>
        </div>
      </div>

      <ColorCard detail={c} onSaved={refresh} />

      {!builtin ? (
        <>
          <div className="grid2" style={{ marginTop: 12 }}>
            <ConnectionCard
              detail={c}
              onSaved={refresh}
              canConfigure={access.tenantAdmin || c.type !== 'folder'}
              tenantAdmin={access.tenantAdmin}
            />
            <WorkspaceCard detail={c} onSaved={refresh} isAdmin={access.isWorkspaceAdmin} />
          </div>
          <ChunkingCard detail={c} onSaved={refresh} />
          <WebhookCard detail={c} onSaved={refresh} />
        </>
      ) : (
        <div className="notice info small" style={{ marginTop: 12 }}>
          {t.builtinHint}
        </div>
      )}

      {c.type === 'upload' && c.workspaceIds[0] ? (
        <div style={{ marginTop: 12 }}>
          <KbUploadBar
            workspaceId={c.workspaceIds[0]}
            accept={DOCUMENT_ACCEPT}
            label={t.uploadDocs}
            hint={t.uploadDocsHint}
            onDone={() => void refresh()}
          />
        </div>
      ) : null}
      <SourceTagsCard connectorId={c.id} />
      <SourceDocumentsCard connectorId={c.id} />
      <RunsCard detail={c} />
      <LogCard detail={c} />

      {del ? (
        <DeleteSourceDialog
          source={{ id: c.id, name: c.name, documents: c.sync.documents }}
          onClose={() => setDel(false)}
          onDeleted={() => navigate({ to: '/admin/sources' })}
        />
      ) : null}
    </div>
  );
}

/** Colour only, so it also works for built-in sources (no schedule or pause fields in the PATCH). */
function ColorCard({ detail, onSaved }: { detail: ConnectorDetail; onSaved: () => Promise<void> }) {
  const t = useT(M);
  const toast = useToast();
  const [color, setColor] = useState<string | null>(detail.color);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => setColor(detail.color), [detail.color]);
  useUnsaved(color !== detail.color);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/admin/connectors/${encodeURIComponent(detail.id)}`, { method: 'PATCH', body: { color } });
      toast.ok(t.colorSaved);
      await onSaved();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card" style={{ marginTop: 12 }}>
      <h5>{t.appearance}</h5>
      <SourceColorField value={color} onChange={setColor} name={detail.name} />
      {error ? <ErrorBox error={error} /> : null}
      <button type="button" className="btn pri" disabled={busy || color === detail.color} onClick={() => void save()}>
        {busy ? <span className="spinner" /> : <Save className="i" />}
        {t.saveColor}
      </button>
    </div>
  );
}

type Patch = Partial<ConnectorInput> & { confirmReadableByAll?: true };

/**
 * The API fills `scheduleMinutes` and `paused` with their defaults when a PATCH leaves them out, so every PATCH
 * repeats the current values.
 */
function usePatch(detail: ConnectorDetail, onSaved: () => Promise<void>) {
  const id = detail.id;
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const patch = async (body: Patch, okText: string, after?: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/admin/connectors/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: { scheduleMinutes: detail.scheduleMinutes, paused: detail.paused, ...body },
      });
      if (after) await after();
      toast.ok(okText);
      await onSaved();
      return true;
    } catch (e) {
      setError(e);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { patch, busy, error };
}

function ConnectionCard({
  detail,
  onSaved,
  canConfigure,
  tenantAdmin,
}: {
  detail: ConnectorDetail;
  onSaved: () => Promise<void>;
  /** Connection settings and credentials: workspace admins too, except server folders. */
  canConfigure: boolean;
  /** Workspace admins reach public addresses only and never set the platform's S3 keys. */
  tenantAdmin: boolean;
}) {
  const t = useT(M);
  const type = detail.type as CreatableType;
  const initial = useMemo(() => valuesOf(type, detail.config), [type, detail.config]);
  const [values, setValues] = useState<FieldValues>(initial);
  const [name, setName] = useState(detail.name);
  const [schedule, setSchedule] = useState<Schedule>({ minutes: detail.scheduleMinutes, cron: detail.scheduleCron });
  const [keepCopy, setKeepCopy] = useState(detail.keepCopy);
  const { patch, busy, error } = usePatch(detail, onSaved);
  useEffect(() => setValues(initial), [initial]);
  useUnsaved(
    !sameValues(values, initial) ||
      name !== detail.name ||
      schedule.minutes !== detail.scheduleMinutes ||
      schedule.cron !== detail.scheduleCron ||
      keepCopy !== detail.keepCopy,
  );

  // Secrets are never sent back by the API, so they are only required when none are stored.
  const superadmin = accessOf(useMe()).superadmin;
  const missing = canConfigure ? missingFields(type, values, undefined, detail.hasSecrets) : [];
  const invalid = canConfigure ? invalidFields(type, values, { superadmin, initial }) : [];
  const save = () => {
    const { config, secrets } = buildConfig(type, values);
    const connection = canConfigure ? { config, ...(Object.keys(secrets).length ? { secrets } : {}) } : {};
    const copy = canKeepCopy(type) ? { keepCopy } : {};
    void patch(
      { name: name.trim(), scheduleMinutes: schedule.minutes, scheduleCron: schedule.cron, ...copy, ...connection },
      t.connectionSaved,
    ).then((ok) => {
      // Typed secrets are stored now; clear them from the form.
      if (ok)
        setValues((v) =>
          Object.fromEntries(
            Object.entries(v).filter(([k]) => !CONNECTOR_FIELDS[type].some((f) => f.secret && f.key === k)),
          ),
        );
    });
  };

  return (
    <div className="card">
      <h5>{t.connectionScope}</h5>
      <div className="field">
        <label htmlFor="cname">{t.name}</label>
        <input id="cname" className="input" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      {canConfigure ? (
        <>
          <ConnectorFields
            type={type}
            values={values}
            onChange={setValues}
            secretsOptional={detail.hasSecrets}
            hide={tenantAdmin ? undefined : TENANT_ONLY_FIELDS}
            initial={initial}
          />
          {!tenantAdmin && type !== 'agent' ? <div className="notice info small">{t.publicOnlyHint}</div> : null}
        </>
      ) : (
        <div className="notice info small">{t.tenantAdminOnly}</div>
      )}
      <div className="field">
        <div className="label">{t.schedule}</div>
        <ScheduleField id="csched" value={schedule} onChange={setSchedule} type={type} />
      </div>
      {canKeepCopy(type) ? (
        <div className="field">
          <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <Checkbox checked={keepCopy} onCheckedChange={(checked) => setKeepCopy(checked === true)} />
            {t.keepCopy}
          </label>
          <div className="small muted" style={{ marginTop: 3 }}>
            {t.keepCopyHint}
          </div>
        </div>
      ) : null}
      {error ? <ErrorBox error={error} /> : null}
      {missing.length ? <div className="small muted">{t.missing(missing.join(', '))}</div> : null}
      <button
        type="button"
        className="btn pri"
        disabled={
          busy ||
          !name.trim() ||
          missing.length > 0 ||
          invalid.length > 0 ||
          !scheduleValid(schedule, scheduleRules(type), { minutes: detail.scheduleMinutes, cron: detail.scheduleCron })
        }
        onClick={save}
      >
        {busy ? <span className="spinner" /> : <Save className="i" />}
        {t.save}
      </button>
    </div>
  );
}

function WorkspaceCard({
  detail,
  onSaved,
  isAdmin,
}: {
  detail: ConnectorDetail;
  onSaved: () => Promise<void>;
  isAdmin: (id: string) => boolean;
}) {
  const t = useT(M);
  const all = useAdminWorkspaces();
  const [selected, setSelected] = useState<string[]>(detail.workspaceIds);
  const [confirmed, setConfirmed] = useState(false);
  const { patch, busy, error } = usePatch(detail, onSaved);
  const workspaces = (all.data ?? []).filter((w) => isAdmin(w.id) || detail.workspaceIds.includes(w.id));
  const changed = [...selected].sort().join() !== [...detail.workspaceIds].sort().join();
  useUnsaved(changed);
  return (
    <div className="card">
      <h5>{t.workspaceRights}</h5>
      {all.error ? <ErrorBox error={all.error} /> : null}
      <WorkspaceConfirm
        workspaces={workspaces}
        selected={selected}
        onSelected={setSelected}
        confirmed={confirmed}
        onConfirmed={setConfirmed}
        saved={!changed}
      />
      <div className="small muted" style={{ margin: '8px 0' }}>
        {t.reassignHint}
      </div>
      {error ? <ErrorBox error={error} /> : null}
      <button
        type="button"
        className="btn pri"
        disabled={busy || !changed || !selected.length || !confirmed}
        onClick={() =>
          void patch({ workspaceIds: selected, confirmReadableByAll: true }, t.workspacesChanged).then(
            (ok) => ok && setConfirmed(false),
          )
        }
      >
        {busy ? <span className="spinner" /> : <Save className="i" />}
        {t.saveWorkspaces}
      </button>
    </div>
  );
}

const ruleLabel = (r: ChunkingRule) => {
  const t = msg(M);
  return [
    r.match.filetype ? t.ruleFiletype(r.match.filetype) : null,
    r.match.pathGlob ? t.rulePath(r.match.pathGlob) : null,
  ]
    .filter(Boolean)
    .join(t.ruleAnd);
};

/** S12: strategy of the source and rules by file type or path. */
function ChunkingCard({ detail, onSaved }: { detail: ConnectorDetail; onSaved: () => Promise<void> }) {
  const t = useT(M);
  const [chunking, setChunking] = useState<ChunkingConfig | null>(detail.chunking);
  const [rules, setRules] = useState<ChunkingRule[]>(detail.chunkingRules);
  const [ruleType, setRuleType] = useState<Filetype | ''>('');
  const [ruleGlob, setRuleGlob] = useState('');
  const [ruleChunking, setRuleChunking] = useState<ChunkingConfig | null>({ strategy: 'table' });
  const [confirm, setConfirm] = useState(false);
  const { patch, busy, error } = usePatch(detail, onSaved);
  const changed =
    JSON.stringify(chunking) !== JSON.stringify(detail.chunking) ||
    JSON.stringify(rules) !== JSON.stringify(detail.chunkingRules);
  useUnsaved(changed);

  const addRule = () => {
    const c = cleanChunking(ruleChunking);
    if (!c || (!ruleType && !ruleGlob.trim())) return;
    setRules((r) => [
      ...r,
      {
        match: {
          ...(ruleType ? { filetype: ruleType } : {}),
          ...(ruleGlob.trim() ? { pathGlob: ruleGlob.trim() } : {}),
        },
        chunking: c,
      },
    ]);
    setRuleGlob('');
    setRuleType('');
  };
  const body = (): Patch => ({ ...(chunking ? { chunking: cleanChunking(chunking) } : {}), chunkingRules: rules });

  return (
    <div className="card" style={{ marginTop: 12 }}>
      <h5>{t.chunkingFor(detail.name)}</h5>
      <div className="grid2">
        <div>
          <div className="small muted" style={{ marginBottom: 6 }}>
            {t.sourceStrategy}
          </div>
          {/* The API cannot reset a stored strategy to the instance default, so "Standard" is only offered while none is set. */}
          <ChunkingEditor value={chunking} onChange={setChunking} allowDefault={detail.chunking === null} />
        </div>
        <div>
          <div className="small muted" style={{ marginBottom: 6 }}>
            {t.rulesOverride}
          </div>
          <table className="t">
            <thead>
              <tr>
                <th>{t.when}</th>
                <th>{t.then}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rules.map((r, i) => (
                <tr key={i}>
                  <td>{ruleLabel(r)}</td>
                  <td>{chunkingLabel(r.chunking)}</td>
                  <td>
                    <button
                      type="button"
                      className="ib"
                      title={t.removeRule}
                      onClick={() => setRules((xs) => xs.filter((_, j) => j !== i))}
                    >
                      <Trash2 className="i" />
                    </button>
                  </td>
                </tr>
              ))}
              {!rules.length ? (
                <tr>
                  <td colSpan={3} className="small muted">
                    {t.noRules}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
          <div className="row small" style={{ marginTop: 8, gap: 6 }}>
            <AppSelect
              className="select"
              value={ruleType}
              onChange={(v) => setRuleType(v as Filetype | '')}
              aria-label={t.filetype}
              options={[{ value: '', label: t.filetypeAll }, ...FILETYPES.map((f) => ({ value: f, label: f }))]}
            />
            <input
              className="input"
              placeholder={t.pathPlaceholder}
              value={ruleGlob}
              onChange={(e) => setRuleGlob(e.target.value)}
            />
          </div>
          <div style={{ marginTop: 6 }}>
            <ChunkingEditor value={ruleChunking} onChange={setRuleChunking} allowDefault={false} />
          </div>
          <button
            type="button"
            className="btn sm"
            style={{ marginTop: 6 }}
            disabled={!ruleType && !ruleGlob.trim()}
            onClick={addRule}
          >
            <Plus className="i" />
            {t.addRule}
          </button>
          <div className="small muted" style={{ marginTop: 6 }}>
            {t.order}
          </div>
        </div>
      </div>
      {changed ? (
        <div className="notice warn">
          {t.affectsBefore}
          <b>{t.affectsDocs(fmtNumber(detail.sync.documents))}</b>
          {t.affectsAfter}
        </div>
      ) : null}
      {error ? <ErrorBox error={error} /> : null}
      <div className="row" style={{ marginTop: 8 }}>
        <button
          type="button"
          className="btn"
          disabled={!changed || busy}
          onClick={() => {
            setChunking(detail.chunking);
            setRules(detail.chunkingRules);
          }}
        >
          {t.discard}
        </button>
        <button
          type="button"
          className="btn"
          disabled={!changed || busy}
          onClick={() => void patch(body(), t.chunkingSaved)}
        >
          <Save className="i" />
          {t.saveOnly}
        </button>
        <button
          type="button"
          className="btn pri"
          disabled={!changed || busy || detail.sync.status === 'running'}
          onClick={() => setConfirm(true)}
        >
          <Check className="i" />
          {t.applyReindex}
        </button>
      </div>
      {confirm ? (
        <ConfirmDialog
          title={t.reindexTitle}
          danger={false}
          confirmLabel={t.applyReindex}
          text={
            <>
              {t.reindexBefore}
              <b>{fmtNumber(detail.sync.documents)}</b>
              {t.reindexAfter(detail.name)}
            </>
          }
          onClose={() => setConfirm(false)}
          onConfirm={async () => {
            await patch(body(), t.reindexStarted, async () => {
              await api(`/api/admin/connectors/${encodeURIComponent(detail.id)}/sync`, {
                method: 'POST',
                query: { full: 'true', reindex: 'true' },
              });
              markSyncRequested(detail.id, detail.sync.startedAt);
            });
          }}
        />
      ) : null}
    </div>
  );
}

function RunsCard({ detail }: { detail: ConnectorDetail }) {
  const t = useT(M);
  const { pageItems, pager } = usePagination(detail.runs);
  return (
    <div className="card" style={{ marginTop: 12 }}>
      <h5>{t.runs}</h5>
      {detail.runs.length ? (
        <table className="t">
          <thead>
            <tr>
              <th>{t.time}</th>
              <th>{t.duration}</th>
              <th>{t.added}</th>
              <th>{t.updated}</th>
              <th>{t.removed}</th>
              <th>{t.errors}</th>
              <th>{t.result}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {pageItems.map((r) => (
              <tr key={String(r.id)}>
                <td>{fmtDateTime(r.started_at)}</td>
                <td>{fmtDuration(r.started_at, r.finished_at)}</td>
                <td>{r.added}</td>
                <td>{r.updated}</td>
                <td>{r.deleted}</td>
                <td style={{ color: r.failed ? 'var(--err)' : undefined }}>{r.failed}</td>
                <td>
                  <SyncStatusBadge status={r.status} message={r.message} />
                  {r.message ? <div className="small muted">{r.message}</div> : null}
                </td>
                <td>
                  <SyncRunDetailsButton connectorId={detail.id} name={detail.name} runId={String(r.id)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="small muted">{t.noRuns}</div>
      )}
      <TablePager {...pager} />
    </div>
  );
}

function LogCard({ detail }: { detail: ConnectorDetail }) {
  const t = useT(M);
  const [level, setLevel] = useState<'all' | 'error' | 'warn' | 'info'>('error');
  const rows = detail.log.filter((l) => level === 'all' || l.level === level);
  const { pageItems, pager } = usePagination(rows, level);
  const count = (lv: string) => detail.log.filter((l) => l.level === lv).length;
  return (
    <div className="card" style={{ marginTop: 12 }}>
      <div className="row" style={{ marginBottom: 8 }}>
        <h5 style={{ margin: 0 }}>{t.processingLog}</h5>
        <span style={{ flex: 1 }} />
        {(
          [
            ['error', t.levelError(count('error'))],
            ['warn', t.levelWarn(count('warn'))],
            ['info', t.levelInfo(count('info'))],
            ['all', t.levelAll(detail.log.length)],
          ] as const
        ).map(([k, label]) => (
          <button key={k} type="button" className={`chip ${level === k ? 'on' : ''}`} onClick={() => setLevel(k)}>
            {label}
          </button>
        ))}
      </div>
      {rows.length ? (
        <table className="t">
          <tbody>
            {pageItems.map((l, i) => (
              <tr key={i}>
                <td className="small muted" style={{ whiteSpace: 'nowrap' }}>
                  {fmtDateTime(l.at)}
                </td>
                <td>
                  <span className={`st ${l.level === 'error' ? 'err' : l.level === 'warn' ? 'warn' : 'info'}`}>
                    {l.level}
                  </span>
                </td>
                <td className="mono small" style={{ overflowWrap: 'anywhere' }}>
                  {l.external_id ?? '–'}
                </td>
                <td>{l.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="small muted">{t.noEntries}</div>
      )}
      <TablePager {...pager} />
      <div className="small muted" style={{ marginTop: 6 }}>
        {t.logHint}
      </div>
    </div>
  );
}
