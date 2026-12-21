import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Pause, Play, Plug, RefreshCw, RotateCcw, Square } from 'lucide-react';
import { useToast } from '@/components/ui';
import { isSyncQueued, markSyncRequested } from '@/lib/admin-connectors';
import { api } from '@/lib/api';
import { defineMessages, useT } from '@/lib/i18n';
import type { ConnectorTestResult, ConnectorWithSync } from '@/lib/types';

const M = defineMessages({
  de: {
    actions: {
      sync: 'Sync',
      full: 'Vollständiger Sync',
      test: 'Test',
      resume: 'Fortsetzen',
      pause: 'Pausieren',
      cancel: 'Abbrechen',
    },
    cancelBtn: 'Abbrechen',
    cancelTitle: 'Lauf nach dem aktuellen Dokument beenden; nichts wird gelöscht',
    cancelRequested: 'Abbruch angefordert',
    failed: (name: string, what: string) => `${name}: ${what} fehlgeschlagen`,
    fullStarted: 'Vollständiger Sync angestoßen',
    syncStarted: 'Sync angestoßen',
    syncing: (name: string) => `${name} wird synchronisiert.`,
    connectionOk: 'Verbindung ok',
    connectionFailed: 'Verbindung fehlgeschlagen',
    resumed: 'Quelle fortgesetzt',
    paused: 'Quelle pausiert',
    runActive: 'Ein Lauf ist aktiv',
    syncNow: 'Jetzt synchronisieren',
    fullTitle: 'Alle Dokumente neu einlesen',
    fullShort: 'Voll',
    fullLong: 'Vollständig neu',
    testBtn: 'Testen',
  },
  en: {
    actions: { sync: 'Sync', full: 'Full sync', test: 'Test', resume: 'Resume', pause: 'Pause', cancel: 'Cancel' },
    cancelBtn: 'Cancel',
    cancelTitle: 'Stop the run after the current document; nothing is deleted',
    cancelRequested: 'Cancel requested',
    failed: (name: string, what: string) => `${name}: ${what} failed`,
    fullStarted: 'Full sync started',
    syncStarted: 'Sync started',
    syncing: (name: string) => `${name} is being synced.`,
    connectionOk: 'Connection ok',
    connectionFailed: 'Connection failed',
    resumed: 'Source resumed',
    paused: 'Source paused',
    runActive: 'A run is active',
    syncNow: 'Sync now',
    fullTitle: 'Re-read all documents',
    fullShort: 'Full',
    fullLong: 'Full resync',
    testBtn: 'Test',
  },
});

const BUILTIN = new Set(['wiki', 'api', 'upload']);

type Action = 'sync' | 'full' | 'test' | 'resume' | 'pause' | 'cancel';

/** Sync, full sync, test and pause for one source (S10, S13). */
export function ConnectorActions({ connector, compact = false }: { connector: ConnectorWithSync; compact?: boolean }) {
  const t = useT(M);
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<Action | null>(null);
  const builtin = BUILTIN.has(connector.type);
  const running = connector.sync.status === 'running';
  // A requested run waits in the queue: no second request until it has started.
  const queued = isSyncQueued(connector);

  const run = async (what: Action, fn: () => Promise<void>) => {
    setBusy(what);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['admin-connectors'] });
      await qc.invalidateQueries({ queryKey: ['admin-connector', connector.id] });
    } catch (e) {
      toast.error(e, t.failed(connector.name, t.actions[what]));
    } finally {
      setBusy(null);
    }
  };

  const sync = (full: boolean) =>
    run(full ? 'full' : 'sync', async () => {
      await api(`/api/admin/connectors/${encodeURIComponent(connector.id)}/sync`, {
        method: 'POST',
        query: { full: full ? 'true' : 'false' },
      });
      markSyncRequested(connector.id, connector.sync.startedAt);
      toast.ok(full ? t.fullStarted : t.syncStarted, t.syncing(connector.name));
    });
  const cancel = () =>
    run('cancel', async () => {
      await api(`/api/admin/connectors/${encodeURIComponent(connector.id)}/sync/cancel`, { method: 'POST' });
      toast.ok(t.cancelRequested, connector.name);
    });
  const test = () =>
    run('test', async () => {
      const r = await api<ConnectorTestResult>(`/api/admin/connectors/${encodeURIComponent(connector.id)}/test`, {
        method: 'POST',
      });
      if (r.ok) toast.ok(t.connectionOk, r.message);
      else toast.error(new Error(r.message), t.connectionFailed);
    });
  const pause = () =>
    run(connector.paused ? 'resume' : 'pause', async () => {
      await api(`/api/admin/connectors/${encodeURIComponent(connector.id)}`, {
        method: 'PATCH',
        // The API resets an omitted scheduleMinutes to its default, so it is sent along.
        body: { paused: !connector.paused, scheduleMinutes: connector.scheduleMinutes },
      });
      toast.ok(connector.paused ? t.resumed : t.paused, connector.name);
    });

  const spin = (what: Action) => (busy === what ? <span className="spinner" /> : null);
  return (
    <span className="row" style={{ gap: 4, flexWrap: compact ? 'nowrap' : 'wrap' }}>
      {!builtin ? (
        <button
          type="button"
          className="btn sm"
          disabled={running || queued || busy !== null}
          onClick={() => sync(false)}
          title={running ? t.runActive : undefined}
        >
          {spin('sync') ?? <RefreshCw className="i" />}
          {t.syncNow}
        </button>
      ) : null}
      <button
        type="button"
        className="btn sm"
        disabled={running || queued || busy !== null}
        onClick={() => sync(true)}
        title={t.fullTitle}
      >
        {spin('full') ?? <RotateCcw className="i" />}
        {compact ? t.fullShort : t.fullLong}
      </button>
      {running ? (
        <button type="button" className="btn sm" disabled={busy !== null} onClick={cancel} title={t.cancelTitle}>
          {spin('cancel') ?? <Square className="i" />}
          {t.cancelBtn}
        </button>
      ) : null}
      {!builtin ? (
        <button type="button" className="btn sm" disabled={busy !== null} onClick={test}>
          {spin('test') ?? <Plug className="i" />}
          {t.testBtn}
        </button>
      ) : null}
      {!builtin ? (
        <button type="button" className="btn sm" disabled={busy !== null} onClick={pause}>
          {connector.paused ? <Play className="i" /> : <Pause className="i" />}
          {connector.paused ? t.actions.resume : t.actions.pause}
        </button>
      ) : null}
    </span>
  );
}
