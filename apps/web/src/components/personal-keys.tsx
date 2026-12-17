import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Plus, Trash2 } from 'lucide-react';
import type { PersonalKey, PersonalKeyCreated } from '@yacrag/shared';
import { AppSelect } from '@/components/app-select';
import { ConfirmDialog, CopyButton, ErrorBox, Loading, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { fmtDate, fmtRelative, neverLabel } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { TablePager, usePagination } from '@/components/table-pager';

const M = defineMessages({
  de: {
    lifetime: (days: number) => (days === 365 ? '1 Jahr' : `${days} Tage`),
    revoked: 'widerrufen',
    expired: 'abgelaufen',
    namePlaceholder: 'Name, z. B. „Claude privat“',
    keyName: 'Name des Schlüssels',
    validity: 'Gültigkeit',
    createKey: 'Schlüssel erzeugen',
    created: (name: string) => `Schlüssel „${name}“ erzeugt.`,
    createdHint:
      'Er wird nur jetzt angezeigt; kopieren Sie ihn in Ihren KI-Client. Wer den Schlüssel hat, sieht in der KI alles, was Sie sehen.',
    copyKey: 'Schlüssel kopieren',
    noKeys: 'Noch keine Schlüssel.',
    name: 'Name',
    validUntil: 'Gültig bis',
    lastUsed: 'Zuletzt genutzt',
    revoke: 'Widerrufen',
    revokeTitle: 'Schlüssel widerrufen?',
    revokeText: (name: string) => `„${name}“ funktioniert danach in keinem KI-Client mehr.`,
  },
  en: {
    lifetime: (days: number) => (days === 365 ? '1 year' : `${days} days`),
    revoked: 'revoked',
    expired: 'expired',
    namePlaceholder: 'Name, e.g. "Claude personal"',
    keyName: 'Key name',
    validity: 'Validity',
    createKey: 'Create key',
    created: (name: string) => `Key "${name}" created.`,
    createdHint:
      'It is shown only now; copy it into your AI client. Anyone who has the key sees everything you see in the AI.',
    copyKey: 'Copy key',
    noKeys: 'No keys yet.',
    name: 'Name',
    validUntil: 'Valid until',
    lastUsed: 'Last used',
    revoke: 'Revoke',
    revokeTitle: 'Revoke key?',
    revokeText: (name: string) => `"${name}" will no longer work in any AI client.`,
  },
});

const LIFETIMES = [30, 90, 180, 365];

const state = (k: PersonalKey) => (k.revokedAt ? 'revoked' : new Date(k.expiresAt) <= new Date() ? 'expired' : null);

/**
 * Personal MCP keys (S09): a person creates keys for their AI clients. A key acts with the person's current rights,
 * only at the MCP server. The plain key is shown once, right after creation.
 */
export function PersonalKeys({ onCreated }: { onCreated: (key: string) => void }) {
  const t = useT(M);
  const stateLabel = (k: PersonalKey) => {
    const st = state(k);
    return st ? t[st] : null;
  };
  const qc = useQueryClient();
  const toast = useToast();
  const keys = useQuery({ queryKey: ['personal-keys'], queryFn: () => api<PersonalKey[]>('/api/me/keys') });
  const [name, setName] = useState('');
  const [days, setDays] = useState(90);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<PersonalKeyCreated | null>(null);
  const [revoke, setRevoke] = useState<PersonalKey | null>(null);

  const create = async () => {
    setBusy(true);
    try {
      const expiresAt = new Date(Date.now() + days * 86400_000).toISOString();
      const res = await api<PersonalKeyCreated>('/api/me/keys', {
        method: 'POST',
        body: { name: name.trim(), expiresAt },
      });
      setCreated(res);
      setName('');
      onCreated(res.key);
      await qc.invalidateQueries({ queryKey: ['personal-keys'] });
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  const active = keys.data?.filter((k) => !state(k)) ?? [];
  const inactive = keys.data?.filter((k) => state(k)) ?? [];
  const { pageItems, pager } = usePagination([...active, ...inactive]);

  return (
    <div className="pkeys">
      <form
        className="row"
        style={{ gap: 6, flexWrap: 'wrap' }}
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && !busy) void create();
        }}
      >
        <input
          className="input"
          style={{ flex: '1 1 160px' }}
          placeholder={t.namePlaceholder}
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-label={t.keyName}
        />
        <AppSelect
          className="input"
          value={String(days)}
          onChange={(v) => setDays(Number(v))}
          aria-label={t.validity}
          options={LIFETIMES.map((d) => ({ value: String(d), label: t.lifetime(d) }))}
        />
        <button type="submit" className="btn pri" disabled={!name.trim() || busy}>
          <Plus className="i" />
          {t.createKey}
        </button>
      </form>

      {created ? (
        <div className="notice ok small" style={{ marginTop: 8 }}>
          <b>{t.created(created.name)}</b> {t.createdHint}
          <div className="mcp-value">
            <code className="mono">{created.key}</code>
            <CopyButton text={created.key} iconOnly label={t.copyKey} />
          </div>
        </div>
      ) : null}

      {keys.isPending ? <Loading /> : null}
      {keys.error ? <ErrorBox error={keys.error} /> : null}
      {keys.data && !keys.data.length ? (
        <div className="small muted" style={{ marginTop: 8 }}>
          {t.noKeys}
        </div>
      ) : null}
      {active.length || inactive.length ? (
        <table className="t" style={{ marginTop: 8 }}>
          <thead>
            <tr>
              <th>{t.name}</th>
              <th>{t.validUntil}</th>
              <th>{t.lastUsed}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {pageItems.map((k) => (
              <tr key={k.id} className={state(k) ? 'muted' : ''}>
                <td>
                  <KeyRound className="i" /> {k.name}
                  <div className="small muted mono">{k.prefix}…</div>
                </td>
                <td className="small">{stateLabel(k) ?? fmtDate(k.expiresAt)}</td>
                <td className="small muted">{k.lastUsedAt ? fmtRelative(k.lastUsedAt) : neverLabel()}</td>
                <td>
                  {!state(k) ? (
                    <button type="button" className="btn sm danger" onClick={() => setRevoke(k)}>
                      <Trash2 className="i" />
                      {t.revoke}
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <TablePager {...pager} />

      {revoke ? (
        <ConfirmDialog
          title={t.revokeTitle}
          text={t.revokeText(revoke.name)}
          confirmLabel={t.revoke}
          onClose={() => setRevoke(null)}
          onConfirm={async () => {
            await api(`/api/me/keys/${revoke.id}`, { method: 'DELETE' });
            if (created?.id === revoke.id) setCreated(null);
            await qc.invalidateQueries({ queryKey: ['personal-keys'] });
          }}
        />
      ) : null}
    </div>
  );
}
