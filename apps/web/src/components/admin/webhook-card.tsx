import { useState } from 'react';
import { KeyRound, RefreshCw, Trash2, Webhook } from 'lucide-react';
import type { SourceWebhook } from '@yacrag/shared';
import { ConfirmDialog, CopyButton, ErrorBox, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import type { ConnectorDetail } from '@/lib/types';

const M = defineMessages({
  de: {
    title: 'Webhook',
    intro:
      'Ein Aufruf der Webhook-URL startet sofort einen Sync dieser Quelle, z. B. aus S3-Bucket-Benachrichtigungen (MinIO), einer CI-Pipeline oder n8n. Mehrere Aufrufe kurz hintereinander ergeben einen Lauf.',
    none: 'Kein Webhook eingerichtet.',
    create: 'Webhook anlegen',
    rotate: 'Token erneuern',
    remove: 'Entfernen',
    url: 'URL',
    token: 'Token',
    tokenOnce:
      'Das Token wird nur jetzt angezeigt. Es wird als Hash gespeichert; das bisherige Token gilt ab sofort nicht mehr.',
    example: 'Beispiel',
    removeTitle: 'Webhook entfernen?',
    removeText: 'Aufrufe mit dem bisherigen Token werden abgelehnt. Der Zeitplan der Quelle bleibt.',
    removed: 'Webhook entfernt',
    push: 'SharePoint-Benachrichtigungen',
    pushSubs: (n: number) => `${n} ${n === 1 ? 'Abo' : 'Abos'} aktiv`,
    pushUntil: 'läuft ab',
    pushChecked: 'geprüft',
    pushPending: 'Wird eingerichtet …',
  },
  en: {
    title: 'Webhook',
    intro:
      'Calling the webhook URL starts a sync of this source at once, e.g. from S3 bucket notifications (MinIO), a CI pipeline or n8n. Several calls in a short time make one run.',
    none: 'No webhook set up.',
    create: 'Create webhook',
    rotate: 'Rotate token',
    remove: 'Remove',
    url: 'URL',
    token: 'Token',
    tokenOnce: 'The token is shown only now. It is stored as a hash; the previous token stops working at once.',
    example: 'Example',
    removeTitle: 'Remove webhook?',
    removeText: 'Calls with the current token are refused. The schedule of the source stays.',
    removed: 'Webhook removed',
    push: 'SharePoint notifications',
    pushSubs: (n: number) => `${n} ${n === 1 ? 'subscription' : 'subscriptions'} active`,
    pushUntil: 'expires',
    pushChecked: 'checked',
    pushPending: 'Being set up …',
  },
});

/** Webhook of a source (token shown once) and, for SharePoint with push, the state of the Graph subscriptions. */
export function WebhookCard({ detail, onSaved }: { detail: ConnectorDetail; onSaved: () => Promise<void> }) {
  const t = useT(M);
  const toast = useToast();
  const [created, setCreated] = useState<SourceWebhook | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [removing, setRemoving] = useState(false);
  const path = `/api/admin/connectors/${encodeURIComponent(detail.id)}/webhook`;
  const wantsPush = detail.type === 'sharepoint' && (detail.config as { push?: boolean }).push === true;

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      setCreated(await api<SourceWebhook>(path, { method: 'POST' }));
      await onSaved();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const url = created?.url ?? detail.webhookUrl;
  return (
    <div className="card" style={{ marginTop: 12 }}>
      <h5 className="row" style={{ gap: 6 }}>
        <Webhook className="i" />
        {t.title}
      </h5>
      <p className="small muted" style={{ marginTop: 0 }}>
        {t.intro}
      </p>
      {url ? (
        <div className="kv">
          <div>{t.url}</div>
          <div className="row" style={{ gap: 6 }}>
            <span className="mono small" style={{ wordBreak: 'break-all' }}>
              {url}
            </span>
            <CopyButton text={url} iconOnly />
          </div>
        </div>
      ) : (
        <div className="small muted">{t.none}</div>
      )}
      {created ? (
        <div className="notice warn small" style={{ marginTop: 8 }}>
          <div style={{ marginBottom: 6 }}>{t.tokenOnce}</div>
          <div className="row" style={{ gap: 6 }}>
            <KeyRound className="i" />
            <span className="mono" style={{ wordBreak: 'break-all' }}>
              {created.token}
            </span>
            <CopyButton text={created.token} iconOnly />
          </div>
          <div style={{ marginTop: 6 }}>{t.example}:</div>
          <pre className="mono small" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: 0 }}>
            {`curl -X POST -H "Authorization: Bearer ${created.token}" ${created.url}`}
          </pre>
        </div>
      ) : null}
      {error ? <ErrorBox error={error} /> : null}
      <div className="row" style={{ gap: 6, marginTop: 8 }}>
        <button type="button" className="btn" disabled={busy} onClick={() => void create()}>
          {busy ? (
            <span className="spinner" />
          ) : detail.webhook ? (
            <RefreshCw className="i" />
          ) : (
            <Webhook className="i" />
          )}
          {detail.webhook ? t.rotate : t.create}
        </button>
        {detail.webhook ? (
          <button type="button" className="btn danger sm" onClick={() => setRemoving(true)}>
            <Trash2 className="i" />
            {t.remove}
          </button>
        ) : null}
      </div>

      {wantsPush || detail.push ? (
        <>
          <h5 style={{ marginTop: 16 }}>{t.push}</h5>
          {detail.push ? (
            <div className="small">
              {t.pushSubs(detail.push.subscriptions)}
              {detail.push.expiresAt ? ` · ${t.pushUntil} ${fmtDateTime(detail.push.expiresAt)}` : ''}
              {` · ${t.pushChecked} ${fmtDateTime(detail.push.checkedAt)}`}
              {detail.push.error ? (
                <div className="notice warn small" style={{ marginTop: 6 }}>
                  {detail.push.error}
                </div>
              ) : null}
            </div>
          ) : (
            <div className="small muted">{t.pushPending}</div>
          )}
        </>
      ) : null}

      {removing ? (
        <ConfirmDialog
          title={t.removeTitle}
          text={t.removeText}
          onClose={() => setRemoving(false)}
          onConfirm={async () => {
            await api(path, { method: 'DELETE' });
            setCreated(null);
            toast.ok(t.removed);
            await onSaved();
          }}
        />
      ) : null}
    </div>
  );
}
