import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Ban, ExternalLink, Plus } from 'lucide-react';
import { SERVICE_KEY_SCOPES, type ServiceKey, type ServiceKeyCreated, type ServiceKeyScope } from '@yacrag/shared';
import { ConfirmDialog, CopyButton, Empty, ErrorBox, Loading, Modal, PageHead, useToast } from '@/components/ui';
import { accessOf } from '@/lib/access';
import { api } from '@/lib/api';
import { useWorkspace } from '@/lib/workspace';
import { useAdminWorkspaces } from '@/lib/admin-connectors';
import { fmtDate, fmtRelative, neverLabel } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { useMe } from '@/lib/queries';
import { Checkbox } from '@/components/shadcn/checkbox';
import { TablePager, usePagination } from '@/components/table-pager';

export const Route = createFileRoute('/_app/admin/api')({
  component: ApiPage,
});

const M = defineMessages({
  de: {
    scopeHints: {
      'search:read': 'Suchen und Dokumente lesen',
      'wiki:read': 'Wiki-Seiten lesen',
      'wiki:write': 'Wiki-Seiten anlegen und ändern',
      'ingest:write': 'Dokumente über die Push-API oder den Sync-Agenten liefern',
      mcp: 'MCP-Server nutzen',
    } as Record<ServiceKeyScope, string>,
    onlyTenantAdmins: 'Service-Keys verwalten nur Mandanten-Admins.',
    title: 'API & Service-Keys',
    serviceKeys: 'Service-Keys',
    showRevoked: 'Widerrufene zeigen',
    key: 'Key',
    noKeys: 'Keine Service-Keys.',
    name: 'Name',
    workspace: 'Workspace',
    workspaces: 'Workspaces',
    scopes: 'Scopes',
    expires: 'Läuft ab',
    lastUsed: 'Zuletzt genutzt',
    allIncludingFuture: 'alle (auch künftige)',
    expired: 'abgelaufen',
    revokedOn: (date: string) => `widerrufen ${date}`,
    revoke: 'Widerrufen',
    hashOnly: 'Gespeichert wird nur ein Hash. Jede Nutzung steht im Audit-Log.',
    webhooks: 'Webhooks',
    webhooksText:
      'Eingehende Webhooks richten Sie je Quelle ein: Quelle öffnen → „Webhook“ erzeugt einen Token. Ein externes System startet damit einen Sync über',
    webhooksPush:
      'SharePoint-Quellen können stattdessen Push (Microsoft Graph) nutzen. Ausgehende Webhooks (Benachrichtigungen an andere Systeme) gibt es noch nicht.',
    toSources: 'Zu den Quellen',
    apiDocs: 'API-Dokumentation',
    interactiveDocs: 'Interaktive Doku',
    callWith: 'Aufruf mit',
    createdTitle: (name: string) => `Service-Key „${name}“ angelegt`,
    savedIt: 'Ich habe den Key gespeichert',
    onlyNow: 'Nur jetzt sichtbar',
    onlyNowText:
      '– der Schlüssel wird nicht gespeichert und kann später nicht mehr angezeigt werden. Kopieren Sie ihn jetzt in einen Passwort-Manager oder die Konfiguration des Systems.',
    copyKey: 'Key kopieren',
    revokeTitle: 'Service-Key widerrufen',
    revokeText: (name: string) =>
      `„${name}“ funktioniert danach sofort nicht mehr. Systeme, die ihn nutzen, brauchen einen neuen Key.`,
    keyRevoked: 'Key widerrufen',
    createTitle: 'Service-Key anlegen',
    namePlaceholder: 'z. B. crm-sync',
    allWorkspaces: 'Alle Workspaces (auch künftige)',
    allWarning: 'Ein Key für alle Workspaces liest auch Workspaces, die später angelegt werden. Scopes knapp wählen.',
    expiresOn: 'Läuft ab am',
    cancel: 'Abbrechen',
    create: 'Anlegen',
  },
  en: {
    scopeHints: {
      'search:read': 'Search and read documents',
      'wiki:read': 'Read wiki pages',
      'wiki:write': 'Create and edit wiki pages',
      'ingest:write': 'Deliver documents via the push API or the sync agent',
      mcp: 'Use the MCP server',
    },
    onlyTenantAdmins: 'Only tenant admins can manage service keys.',
    title: 'API & service keys',
    serviceKeys: 'Service keys',
    showRevoked: 'Show revoked',
    key: 'Key',
    noKeys: 'No service keys.',
    name: 'Name',
    workspace: 'Workspace',
    workspaces: 'Workspaces',
    scopes: 'Scopes',
    expires: 'Expires',
    lastUsed: 'Last used',
    allIncludingFuture: 'all (including future)',
    expired: 'expired',
    revokedOn: (date: string) => `revoked ${date}`,
    revoke: 'Revoke',
    hashOnly: 'Only a hash is stored. Every use is recorded in the audit log.',
    webhooks: 'Webhooks',
    webhooksText:
      'Incoming webhooks are set up per source: open a source → “Webhook” creates a token. An external system then starts a sync with',
    webhooksPush:
      'SharePoint sources can use push (Microsoft Graph) instead. Outgoing webhooks (notifications to other systems) do not exist yet.',
    toSources: 'Go to sources',
    apiDocs: 'API documentation',
    interactiveDocs: 'Interactive docs',
    callWith: 'Call with',
    createdTitle: (name: string) => `Service key “${name}” created`,
    savedIt: 'I have saved the key',
    onlyNow: 'Visible only now',
    onlyNowText:
      '– the key is not stored and cannot be shown again later. Copy it now into a password manager or the configuration of the system.',
    copyKey: 'Copy key',
    revokeTitle: 'Revoke service key',
    revokeText: (name: string) => `“${name}” stops working immediately. Systems that use it need a new key.`,
    keyRevoked: 'Key revoked',
    createTitle: 'Create service key',
    namePlaceholder: 'e.g. crm-sync',
    allWorkspaces: 'All workspaces (including future ones)',
    allWarning: 'A key for all workspaces also reads workspaces created later. Keep the scopes narrow.',
    expiresOn: 'Expires on',
    cancel: 'Cancel',
    create: 'Create',
  },
});

/** S19: service keys (FR-IAM-14), webhooks and API description. */
function ApiPage() {
  const t = useT(M);
  const me = useMe();
  const access = accessOf(me);
  const qc = useQueryClient();
  const toast = useToast();
  const keys = useQuery({
    queryKey: ['admin-keys'],
    queryFn: () => api<ServiceKey[]>('/api/admin/keys'),
    enabled: access.tenantAdmin,
  });
  const workspaces = useAdminWorkspaces();
  const [create, setCreate] = useState(false);
  const [created, setCreated] = useState<ServiceKeyCreated | null>(null);
  const [revoke, setRevoke] = useState<ServiceKey | null>(null);
  const [showRevoked, setShowRevoked] = useState(false);
  const wsName = new Map((workspaces.data ?? []).map((w) => [w.id, w.name]));
  const now = Date.now();
  // With a workspace chosen at the top, only keys that reach it (including keys for all workspaces).
  const { workspaceId } = useWorkspace();
  const list = (keys.data ?? []).filter(
    (k) => (showRevoked || !k.revokedAt) && (!workspaceId || k.allWorkspaces || k.workspaceIds.includes(workspaceId)),
  );
  const { pageItems, pager } = usePagination(list, `${workspaceId ?? ''}|${showRevoked}`);

  if (!access.tenantAdmin)
    return (
      <div className="content">
        <div className="notice err">{t.onlyTenantAdmins}</div>
      </div>
    );

  return (
    <div className="content">
      <PageHead title={t.title} />
      <div className="card">
        <div className="row" style={{ marginBottom: 8 }}>
          <h5 style={{ margin: 0 }}>{t.serviceKeys}</h5>
          <span style={{ flex: 1 }} />
          <label className="small muted" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <Checkbox checked={showRevoked} onCheckedChange={(checked) => setShowRevoked(checked === true)} />
            {t.showRevoked}
          </label>
          <button type="button" className="btn pri" onClick={() => setCreate(true)}>
            <Plus className="i" />
            {t.key}
          </button>
        </div>
        {keys.isPending ? <Loading /> : null}
        {keys.error ? <ErrorBox error={keys.error} /> : null}
        {keys.data && !list.length ? <Empty>{t.noKeys}</Empty> : null}
        {list.length ? (
          <table className="t">
            <thead>
              <tr>
                <th>{t.name}</th>
                <th>{t.workspace}</th>
                <th>{t.scopes}</th>
                <th>{t.expires}</th>
                <th>{t.lastUsed}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {pageItems.map((k) => {
                const expired = new Date(k.expiresAt).getTime() < now;
                return (
                  <tr key={k.id}>
                    <td>
                      <b>{k.name}</b>
                      <div className="small muted mono">{k.prefix}…</div>
                    </td>
                    <td className="small">
                      {k.allWorkspaces ? (
                        <span className="st info">{t.allIncludingFuture}</span>
                      ) : (
                        k.workspaceIds.map((w) => wsName.get(w) ?? w.slice(0, 8)).join(', ')
                      )}
                    </td>
                    <td>
                      {k.scopes.map((s) => (
                        <span className="chip" key={s}>
                          {s}
                        </span>
                      ))}
                    </td>
                    <td className="small">
                      {fmtDate(k.expiresAt)}
                      {expired ? (
                        <div>
                          <span className="st warn">{t.expired}</span>
                        </div>
                      ) : null}
                    </td>
                    <td className="small">{k.lastUsedAt ? fmtRelative(k.lastUsedAt) : neverLabel()}</td>
                    <td>
                      {k.revokedAt ? (
                        <span className="st err">{t.revokedOn(fmtDate(k.revokedAt))}</span>
                      ) : (
                        <button type="button" className="btn danger sm" onClick={() => setRevoke(k)}>
                          <Ban className="i" />
                          {t.revoke}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : null}
        <TablePager {...pager} />
        <div className="small muted" style={{ marginTop: 6 }}>
          {t.hashOnly}
        </div>
      </div>
      <div className="grid2" style={{ marginTop: 12 }}>
        <div className="card">
          <h5>{t.webhooks}</h5>
          <div className="small" style={{ lineHeight: 1.5 }}>
            {t.webhooksText} <code>POST /api/hooks/sources/&lt;id&gt;</code>.
          </div>
          <div className="small muted" style={{ marginTop: 6 }}>
            {t.webhooksPush}
          </div>
          <Link to="/admin/sources" className="btn sm" style={{ marginTop: 10 }}>
            {t.toSources}
          </Link>
        </div>
        <div className="card">
          <h5>{t.apiDocs}</h5>
          <div className="small">
            OpenAPI 3.1 ·{' '}
            <a href="/api/openapi.json" target="_blank" rel="noreferrer">
              /api/openapi.json
            </a>{' '}
            ·{' '}
            <a href="/api/docs" target="_blank" rel="noreferrer">
              {t.interactiveDocs} <ExternalLink className="i" style={{ width: 12, height: 12 }} />
            </a>
          </div>
          <div className="small muted" style={{ marginTop: 6 }}>
            {t.callWith} <code>Authorization: Bearer &lt;Key&gt;</code>.
          </div>
        </div>
      </div>

      {create ? (
        <CreateKeyDialog
          workspaces={(workspaces.data ?? []).map((w) => ({ id: w.id, name: w.name }))}
          onClose={() => setCreate(false)}
          onCreated={async (k) => {
            setCreate(false);
            setCreated(k);
            await qc.invalidateQueries({ queryKey: ['admin-keys'] });
          }}
        />
      ) : null}
      {created ? (
        <Modal
          title={t.createdTitle(created.name)}
          onClose={() => setCreated(null)}
          size="wide"
          footer={
            <button type="button" className="btn pri" onClick={() => setCreated(null)}>
              {t.savedIt}
            </button>
          }
        >
          <div className="notice warn">
            <b>{t.onlyNow}</b> {t.onlyNowText}
          </div>
          <div className="secret" style={{ margin: '10px 0' }}>
            {created.key}
          </div>
          <CopyButton text={created.key} label={t.copyKey} />
          <div className="kv" style={{ marginTop: 12 }}>
            <div>{t.scopes}</div>
            <div>{created.scopes.join(', ')}</div>
            <div>{t.workspaces}</div>
            <div>
              {created.allWorkspaces
                ? t.allIncludingFuture
                : created.workspaceIds.map((w) => wsName.get(w) ?? w).join(', ')}
            </div>
            <div>{t.expires}</div>
            <div>{fmtDate(created.expiresAt)}</div>
          </div>
        </Modal>
      ) : null}
      {revoke ? (
        <ConfirmDialog
          title={t.revokeTitle}
          confirmLabel={t.revoke}
          text={t.revokeText(revoke.name)}
          onClose={() => setRevoke(null)}
          onConfirm={async () => {
            await api(`/api/admin/keys/${revoke.id}`, { method: 'DELETE' });
            toast.ok(t.keyRevoked, revoke.name);
            await qc.invalidateQueries({ queryKey: ['admin-keys'] });
          }}
        />
      ) : null}
    </div>
  );
}

/** Keys live at most 365 days (FR-IAM-15, `MAX_KEY_DAYS` in @yacrag/auth). */
const MAX_KEY_DAYS = 365;

function inDays(days: number): string {
  const d = new Date(Date.now() + days * 86400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function CreateKeyDialog({
  workspaces,
  onClose,
  onCreated,
}: {
  workspaces: { id: string; name: string }[];
  onClose: () => void;
  onCreated: (k: ServiceKeyCreated) => Promise<void>;
}) {
  const t = useT(M);
  const [name, setName] = useState('');
  const [all, setAll] = useState(false);
  // Preselects the workspace chosen at the top.
  const top = useWorkspace().workspaceId;
  const [selected, setSelected] = useState<string[]>(() => (top && workspaces.some((w) => w.id === top) ? [top] : []));
  const [scopes, setScopes] = useState<ServiceKeyScope[]>(['search:read']);
  const [expires, setExpires] = useState(inDays(MAX_KEY_DAYS));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const today = new Date().toISOString().slice(0, 10);
  const valid = name.trim() && scopes.length && (all || selected.length) && expires > today;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // End of the chosen day in local time, but never beyond the maximum lifetime the API accepts.
      const latest = Date.now() + MAX_KEY_DAYS * 86400_000 - 60_000;
      const expiresAt = new Date(Math.min(new Date(`${expires}T23:59:59`).getTime(), latest)).toISOString();
      const k = await api<ServiceKeyCreated>('/api/admin/keys', {
        method: 'POST',
        body: { name: name.trim(), allWorkspaces: all, workspaceIds: all ? [] : selected, scopes, expiresAt },
      });
      await onCreated(k);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  const toggle = <T,>(xs: T[], x: T) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);

  return (
    <Modal title={t.createTitle} onClose={onClose} size="wide">
      <form onSubmit={submit}>
        <div className="field">
          <label htmlFor="k-name">{t.name}</label>
          <input
            id="k-name"
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t.namePlaceholder}
            maxLength={200}
            required
            autoFocus
          />
        </div>
        <div className="field">
          <div className="label">{t.workspaces}</div>
          <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 }}>
            <Checkbox checked={all} onCheckedChange={(checked) => setAll(checked === true)} />
            {t.allWorkspaces}
          </label>
          {!all ? (
            <div>
              {workspaces.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  className={`chip ${selected.includes(w.id) ? 'on' : ''}`}
                  onClick={() => setSelected(toggle(selected, w.id))}
                >
                  {w.name}
                </button>
              ))}
            </div>
          ) : (
            <div className="notice warn small">{t.allWarning}</div>
          )}
        </div>
        <div className="field">
          <div className="label">{t.scopes}</div>
          {SERVICE_KEY_SCOPES.map((s) => (
            <label key={s} className="small" style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 3 }}>
              <Checkbox checked={scopes.includes(s)} onCheckedChange={() => setScopes(toggle(scopes, s))} />
              <code>{s}</code> <span className="muted">{t.scopeHints[s]}</span>
            </label>
          ))}
        </div>
        <div className="field" style={{ maxWidth: 220 }}>
          <label htmlFor="k-exp">{t.expiresOn}</label>
          <input
            id="k-exp"
            className="input"
            type="date"
            min={today}
            max={inDays(MAX_KEY_DAYS)}
            value={expires}
            onChange={(e) => setExpires(e.target.value)}
            required
          />
        </div>
        {error ? <ErrorBox error={error} /> : null}
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose}>
            {t.cancel}
          </button>
          <button type="submit" className="btn pri" disabled={busy || !valid}>
            {busy ? <span className="spinner" /> : <Plus className="i" />}
            {t.create}
          </button>
        </div>
      </form>
    </Modal>
  );
}
