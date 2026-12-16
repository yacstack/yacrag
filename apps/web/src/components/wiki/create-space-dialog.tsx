import { useState, type FormEvent } from 'react';
import type { WikiSpace } from '@yacrag/shared';
import { AppSelect } from '@/components/app-select';
import { ErrorBox, Modal } from '@/components/ui';
import { api } from '@/lib/api';
import { defineMessages, useT } from '@/lib/i18n';

const M = defineMessages({
  de: {
    title: 'Bereich anlegen',
    workspace: 'Workspace',
    name: 'Name',
    slug: 'Kürzel (Kleinbuchstaben, Ziffern, Bindestriche)',
    invalidSlug: 'Ungültiges Kürzel.',
    membersNote: 'Alle Mitglieder des Workspaces lesen und bearbeiten die Seiten dieses Bereichs.',
    cancel: 'Abbrechen',
    create: 'Anlegen',
  },
  en: {
    title: 'Create wiki space',
    workspace: 'Workspace',
    name: 'Name',
    slug: 'Short name (lowercase letters, digits, hyphens)',
    invalidSlug: 'Invalid short name.',
    membersNote: 'All members of the workspace can read and edit the pages of this space.',
    cancel: 'Cancel',
    create: 'Create',
  },
});

/** Lower-case slug from a name: umlauts transliterated, everything else to dashes. */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}

const SLUG = /^[a-z0-9][a-z0-9-]*$/;

/** S05.2: a new wiki space; only workspace admins see this. */
export function CreateSpaceDialog({
  workspaces,
  defaultWorkspaceId,
  onClose,
  onCreated,
}: {
  workspaces: { id: string; name: string }[];
  defaultWorkspaceId?: string | null;
  onClose: () => void;
  onCreated: (s: WikiSpace) => Promise<void> | void;
}) {
  const t = useT(M);
  const [workspaceId, setWorkspaceId] = useState(
    defaultWorkspaceId && workspaces.some((w) => w.id === defaultWorkspaceId)
      ? defaultWorkspaceId
      : (workspaces[0]?.id ?? ''),
  );
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const effectiveSlug = slugTouched ? slug : slugify(name);
  const slugOk = SLUG.test(effectiveSlug);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const s = await api<WikiSpace>('/api/wiki/spaces', {
        method: 'POST',
        body: { workspaceId, name: name.trim(), slug: effectiveSlug },
      });
      await onCreated(s);
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t.title} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="field">
          <label htmlFor="sp-ws">{t.workspace}</label>
          <AppSelect
            id="sp-ws"
            className="select"
            value={workspaceId}
            onChange={(v) => setWorkspaceId(v)}
            required
            options={workspaces.map((w) => ({ value: w.id, label: w.name }))}
          />
        </div>
        <div className="field">
          <label htmlFor="sp-name">{t.name}</label>
          <input
            id="sp-name"
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={200}
            autoFocus
          />
        </div>
        <div className="field">
          <label htmlFor="sp-slug">{t.slug}</label>
          <input
            id="sp-slug"
            className="input mono"
            value={effectiveSlug}
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(e.target.value);
            }}
            required
            maxLength={100}
          />
          {effectiveSlug && !slugOk ? (
            <div className="small" style={{ color: 'var(--err)' }}>
              {t.invalidSlug}
            </div>
          ) : null}
        </div>
        <div className="notice info small">{t.membersNote}</div>
        {error ? <ErrorBox error={error} /> : null}
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose}>
            {t.cancel}
          </button>
          <button type="submit" className="btn pri" disabled={busy || !name.trim() || !slugOk || !workspaceId}>
            {busy ? <span className="spinner" /> : null}
            {t.create}
          </button>
        </div>
      </form>
    </Modal>
  );
}
