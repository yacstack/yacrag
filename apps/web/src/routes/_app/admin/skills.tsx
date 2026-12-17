import { createFileRoute } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Pencil, Plus, Save, Trash2 } from 'lucide-react';
import { SKILL_NAME_PATTERN, STANDARD_SKILL_NAMES, TENANT_SKILL_LIMITS, type TenantSkill } from '@yacrag/shared';
import { ConfirmDialog, Empty, ErrorBox, Loading, Modal, PageHead, useToast } from '@/components/ui';
import { accessOf } from '@/lib/access';
import { api } from '@/lib/api';
import { fmtDate } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { useMe } from '@/lib/queries';
import { TablePager, usePagination } from '@/components/table-pager';

export const Route = createFileRoute('/_app/admin/skills')({
  component: SkillsPage,
});

const M = defineMessages({
  de: {
    title: 'MCP-Skills',
    onlyTenantAdmins: 'MCP-Skills verwalten nur Mandanten-Admins.',
    intro:
      'Skills sind Anleitungen für KI-Clients (Claude, ChatGPT, Copilot …), die über den MCP-Server verbunden sind: wann welches Tool, wie gute Suchanfragen aussehen, welche Begriffe Ihr Haus verwendet. Ein Skill ist nur Text; er sieht keine Daten und führt nichts aus. Clients laden ihn über die Skills-Erweiterung.',
    standard: 'Standard-Skills der Plattform',
    standardHint: 'Immer dabei, nicht änderbar. Ihre Namen sind reserviert.',
    custom: 'Eigene Skills',
    add: 'Skill anlegen',
    none: 'Noch keine eigenen Skills.',
    name: 'Name',
    description: 'Beschreibung',
    updated: 'Geändert',
    edit: 'Bearbeiten',
    remove: 'Löschen',
    limit: (n: number, max: number) => `${n} von ${max} Skills`,
    createTitle: 'Skill anlegen',
    editTitle: (name: string) => `Skill „${name}“ bearbeiten`,
    nameHint: 'Kleinbuchstaben, Ziffern und Bindestriche, z. B. support-tickets. Lässt sich später nicht ändern.',
    nameInvalid: 'Nur Kleinbuchstaben, Ziffern und einzelne Bindestriche',
    nameReserved: 'Name eines Standard-Skills',
    descriptionHint: 'Eine Zeile: wofür der Skill da ist. Danach entscheidet der Client, wann er ihn lädt.',
    body: 'Anleitung (Markdown)',
    bodyHint: 'Ohne Frontmatter: Name und Beschreibung setzt die Plattform selbst.',
    bodyPlaceholder: '# Support-Tickets\n\n1. Mit der Ticketnummer suchen, z. B. „TCK-1234“.\n2. …',
    chars: (n: number, max: number) => `${n.toLocaleString('de-DE')} / ${max.toLocaleString('de-DE')} Zeichen`,
    cancel: 'Abbrechen',
    save: 'Speichern',
    saved: 'Skill gespeichert',
    deleted: 'Skill gelöscht',
    deleteTitle: 'Skill löschen',
    deleteText: (name: string) => `„${name}“ steht KI-Clients danach nicht mehr zur Verfügung.`,
  },
  en: {
    title: 'MCP skills',
    onlyTenantAdmins: 'Only tenant admins can manage MCP skills.',
    intro:
      'Skills are instructions for AI clients (Claude, ChatGPT, Copilot …) connected through the MCP server: which tool to use when, what good search queries look like, which terms your organisation uses. A skill is text only; it sees no data and runs nothing. Clients load it through the skills extension.',
    standard: 'Standard skills of the platform',
    standardHint: 'Always included, cannot be changed. Their names are reserved.',
    custom: 'Own skills',
    add: 'Add skill',
    none: 'No own skills yet.',
    name: 'Name',
    description: 'Description',
    updated: 'Changed',
    edit: 'Edit',
    remove: 'Delete',
    limit: (n: number, max: number) => `${n} of ${max} skills`,
    createTitle: 'Add skill',
    editTitle: (name: string) => `Edit skill “${name}”`,
    nameHint: 'Lowercase letters, digits and hyphens, e.g. support-tickets. Cannot be changed later.',
    nameInvalid: 'Only lowercase letters, digits and single hyphens',
    nameReserved: 'Name of a standard skill',
    descriptionHint: 'One line: what the skill is for. The client decides from it when to load the skill.',
    body: 'Instructions (Markdown)',
    bodyHint: 'No frontmatter: the platform sets name and description itself.',
    bodyPlaceholder: '# Support tickets\n\n1. Search with the ticket number, e.g. “TCK-1234”.\n2. …',
    chars: (n: number, max: number) => `${n.toLocaleString('en-GB')} / ${max.toLocaleString('en-GB')} characters`,
    cancel: 'Cancel',
    save: 'Save',
    saved: 'Skill saved',
    deleted: 'Skill deleted',
    deleteTitle: 'Delete skill',
    deleteText: (name: string) => `“${name}” is no longer available to AI clients.`,
  },
});

const QK = ['admin-skills'];

/** Skills of the tenant for AI clients (FR-MCP-07), next to the standard skills of the MCP server. */
function SkillsPage() {
  const t = useT(M);
  const access = accessOf(useMe());
  const qc = useQueryClient();
  const toast = useToast();
  const skills = useQuery({
    queryKey: QK,
    queryFn: () => api<TenantSkill[]>('/api/admin/skills'),
    enabled: access.tenantAdmin,
  });
  const [editing, setEditing] = useState<TenantSkill | 'new' | null>(null);
  const [removing, setRemoving] = useState<TenantSkill | null>(null);
  const { pageItems, pager } = usePagination(skills.data);

  if (!access.tenantAdmin)
    return (
      <div className="content">
        <div className="notice err">{t.onlyTenantAdmins}</div>
      </div>
    );

  const list = skills.data ?? [];
  const full = list.length >= TENANT_SKILL_LIMITS.skills;

  return (
    <div className="content">
      <PageHead title={t.title}>
        <button type="button" className="btn pri" disabled={full || !skills.data} onClick={() => setEditing('new')}>
          <Plus className="i" />
          {t.add}
        </button>
      </PageHead>
      <div className="notice info">{t.intro}</div>

      <div className="card" style={{ marginTop: 10 }}>
        <h5>{t.standard}</h5>
        <div className="small muted" style={{ marginBottom: 8 }}>
          {t.standardHint}
        </div>
        {STANDARD_SKILL_NAMES.map((n) => (
          <span className="chip" key={n}>
            {n}
          </span>
        ))}
      </div>

      <div className="card" style={{ marginTop: 10 }}>
        <div className="row" style={{ marginBottom: 8 }}>
          <h5 style={{ margin: 0 }}>{t.custom}</h5>
          <span style={{ flex: 1 }} />
          <span className="small muted">{t.limit(list.length, TENANT_SKILL_LIMITS.skills)}</span>
        </div>
        {skills.isPending ? <Loading /> : null}
        {skills.error ? <ErrorBox error={skills.error} /> : null}
        {skills.data && !list.length ? <Empty>{t.none}</Empty> : null}
        {list.length ? (
          <table className="t">
            <thead>
              <tr>
                <th>{t.name}</th>
                <th>{t.description}</th>
                <th>{t.updated}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {pageItems.map((s) => (
                <tr key={s.name}>
                  <td className="mono">
                    <b>{s.name}</b>
                  </td>
                  <td className="small">{s.description}</td>
                  <td className="small">
                    {fmtDate(s.updatedAt)}
                    <div className="muted">{s.updatedBy}</div>
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <button type="button" className="btn sm" onClick={() => setEditing(s)}>
                      <Pencil className="i" />
                      {t.edit}
                    </button>{' '}
                    <button type="button" className="btn danger sm" onClick={() => setRemoving(s)}>
                      <Trash2 className="i" />
                      {t.remove}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        <TablePager {...pager} />
      </div>

      {editing ? (
        <SkillDialog
          skill={editing === 'new' ? null : editing}
          taken={list.map((s) => s.name)}
          onClose={() => setEditing(null)}
          onSaved={async (s) => {
            setEditing(null);
            toast.ok(t.saved, s.name);
            await qc.invalidateQueries({ queryKey: QK });
          }}
        />
      ) : null}
      {removing ? (
        <ConfirmDialog
          title={t.deleteTitle}
          confirmLabel={t.remove}
          text={t.deleteText(removing.name)}
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            await api(`/api/admin/skills/${encodeURIComponent(removing.name)}`, { method: 'DELETE' });
            toast.ok(t.deleted, removing.name);
            await qc.invalidateQueries({ queryKey: QK });
          }}
        />
      ) : null}
    </div>
  );
}

function SkillDialog({
  skill,
  taken,
  onClose,
  onSaved,
}: {
  skill: TenantSkill | null;
  taken: string[];
  onClose: () => void;
  onSaved: (s: TenantSkill) => Promise<void>;
}) {
  const t = useT(M);
  const [name, setName] = useState(skill?.name ?? '');
  const [description, setDescription] = useState(skill?.description ?? '');
  const [body, setBody] = useState(skill?.body ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const n = name.trim();
  const reserved = (STANDARD_SKILL_NAMES as readonly string[]).includes(n);
  const nameError = !skill && n && (!SKILL_NAME_PATTERN.test(n) ? t.nameInvalid : reserved ? t.nameReserved : null);
  const valid =
    n &&
    !nameError &&
    (skill || !taken.includes(n)) &&
    description.trim() &&
    !/[\r\n]/.test(description) &&
    body.trim() &&
    body.length <= TENANT_SKILL_LIMITS.body &&
    !body.trim().startsWith('---');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const saved = await api<TenantSkill>(`/api/admin/skills/${encodeURIComponent(n)}`, {
        method: 'PUT',
        body: { description: description.trim(), body },
      });
      await onSaved(saved);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={skill ? t.editTitle(skill.name) : t.createTitle} onClose={onClose} size="xwide">
      <form onSubmit={submit}>
        <div className="field">
          <label htmlFor="s-name">{t.name}</label>
          <input
            id="s-name"
            className="input mono"
            value={name}
            onChange={(e) => setName(e.target.value.toLowerCase())}
            maxLength={TENANT_SKILL_LIMITS.name}
            disabled={Boolean(skill)}
            required
            autoFocus={!skill}
          />
          <div className={nameError ? 'small' : 'small muted'} style={nameError ? { color: 'var(--err)' } : undefined}>
            {nameError || t.nameHint}
          </div>
        </div>
        <div className="field">
          <label htmlFor="s-desc">{t.description}</label>
          <input
            id="s-desc"
            className="input"
            value={description}
            onChange={(e) => setDescription(e.target.value.replace(/[\r\n]+/g, ' '))}
            maxLength={TENANT_SKILL_LIMITS.description}
            required
            autoFocus={Boolean(skill)}
          />
          <div className="small muted">{t.descriptionHint}</div>
        </div>
        <div className="field">
          <label htmlFor="s-body">{t.body}</label>
          <textarea
            id="s-body"
            className="input mono"
            rows={16}
            value={body}
            placeholder={t.bodyPlaceholder}
            onChange={(e) => setBody(e.target.value)}
            maxLength={TENANT_SKILL_LIMITS.body}
            required
          />
          <div className="row small muted">
            <span>{t.bodyHint}</span>
            <span style={{ flex: 1 }} />
            <span>{t.chars(body.length, TENANT_SKILL_LIMITS.body)}</span>
          </div>
        </div>
        {error ? <ErrorBox error={error} /> : null}
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose}>
            {t.cancel}
          </button>
          <button type="submit" className="btn pri" disabled={busy || !valid}>
            {busy ? <span className="spinner" /> : <Save className="i" />}
            {t.save}
          </button>
        </div>
      </form>
    </Modal>
  );
}
