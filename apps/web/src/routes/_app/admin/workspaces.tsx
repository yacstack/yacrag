import { Link, createFileRoute } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useGuardedClose } from '@/lib/unsaved';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import type { GroupMapping } from '@yacrag/shared';
import { AccountChoice, InviteOutcome, useAccountChoice } from '@/components/admin/invites';
import { ConfirmDialog, Empty, ErrorBox, Loading, Modal, PageHead, useToast } from '@/components/ui';
import { accessOf } from '@/lib/access';
import { api } from '@/lib/api';
import { defineMessages, useT } from '@/lib/i18n';
import { useAdminWorkspaces, useConnectors } from '@/lib/admin-connectors';
import { authConfigQuery, qk, useMe, useSettings } from '@/lib/queries';
import { useWorkspace } from '@/lib/workspace';
import type { AdminWorkspace, InviteResult } from '@/lib/types';
import { Checkbox } from '@/components/shadcn/checkbox';
import { TablePager, usePagination } from '@/components/table-pager';

export const Route = createFileRoute('/_app/admin/workspaces')({
  component: WorkspacesPage,
});

const PROVIDER: Record<string, string> = { entra: 'Entra', keycloak: 'Keycloak' };

const M = defineMessages({
  de: {
    title: 'Workspaces',
    workspace: 'Workspace',
    empty: 'Noch keine Workspaces.',
    shownHint: 'Gezeigt: der oben gewählte Workspace. Alle Workspaces bei „Workspace: alle“.',
    membersCol: 'Mitglieder (Lesen + Wiki schreiben)',
    adminsCol: 'Workspace-Admins',
    sources: 'Quellen',
    people: 'Personen',
    instructionsShort: (text: string) => `Anweisungen: ${text}`,
    edit: 'Bearbeiten',
    delete: 'Löschen',
    usersHint: 'Gruppen-Zuordnungen, Einladungen und Rollen:',
    usersLink: 'Verwaltung → Benutzer',
    member: 'Mitglied',
    workspaceAdmin: 'Workspace-Admin',
    deleteTitle: 'Workspace löschen',
    deleteText: (name: string) =>
      `„${name}“ wird gelöscht – mit Wiki-Bereichen und allen Dokumenten seiner Quellen im Index. Quellen, die nur zu diesem Workspace gehören, werden entfernt; Service-Keys, die nur an ihn gebunden sind, werden widerrufen. Das lässt sich nicht rückgängig machen.`,
    deleted: 'Workspace gelöscht',
    saved: 'Workspace gespeichert',
    analytics: 'Analytics für diesen Workspace',
    analyticsHint:
      'Fragen und Antworten aus Chats dieses Workspace erscheinen ohne Namen unter Analytics, ab dem Einschalten.',
    analyticsOff: 'Analytics ist zentral ausgeschaltet (Einstellungen).',
    created: 'Workspace angelegt',
    editTitle: 'Workspace bearbeiten',
    createTitle: 'Workspace anlegen',
    name: 'Name',
    description: 'Beschreibung (optional)',
    instructions: 'Anweisungen (optional)',
    instructionsPlaceholder:
      'z. B. „Antworte in Stichpunkten. Sprich die Leser mit Sie an. Nenne bei Fristen immer das Datum.“',
    instructionsHint:
      'Gelten als Systemprompt für jeden Chat in diesem Workspace: Ton, Sprache, Länge und Form der Antworten. Die Regeln zu Quellen und Belegen bleiben bestehen.',
    permissionUnit: 'Der Workspace ist die Rechte-Einheit: Alle Mitglieder lesen alle Inhalte seiner Quellen.',
    adminEmail: 'Workspace-Admin einladen (E-Mail, optional)',
    adminEmailHint: 'Sie selbst werden automatisch Admin des neuen Workspace.',
    close: 'Schließen',
    cancel: 'Abbrechen',
    save: 'Speichern',
    create: 'Anlegen',
  },
  en: {
    title: 'Workspaces',
    workspace: 'Workspace',
    empty: 'No workspaces yet.',
    shownHint: 'Shown: the workspace chosen at the top. All workspaces under “Workspace: all”.',
    membersCol: 'Members (read + write wiki)',
    adminsCol: 'Workspace admins',
    sources: 'Sources',
    people: 'People',
    instructionsShort: (text: string) => `Instructions: ${text}`,
    edit: 'Edit',
    delete: 'Delete',
    usersHint: 'Group mappings, invitations and roles:',
    usersLink: 'Administration → Users',
    member: 'Member',
    workspaceAdmin: 'Workspace admin',
    deleteTitle: 'Delete workspace',
    deleteText: (name: string) =>
      `“${name}” will be deleted, along with its wiki spaces and all documents of its sources in the index. Sources that belong only to this workspace are removed; service keys bound only to it are revoked. This cannot be undone.`,
    deleted: 'Workspace deleted',
    saved: 'Workspace saved',
    analytics: 'Analytics for this workspace',
    analyticsHint:
      'Questions and answers from chats in this workspace appear under Analytics without names, from the moment it is switched on.',
    analyticsOff: 'Analytics is switched off for the instance (settings).',
    created: 'Workspace created',
    editTitle: 'Edit workspace',
    createTitle: 'Create workspace',
    name: 'Name',
    description: 'Description (optional)',
    instructions: 'Instructions (optional)',
    instructionsPlaceholder:
      'e.g. “Answer in bullet points. Address readers formally. Always give the date for deadlines.”',
    instructionsHint:
      'Used as the system prompt for every chat in this workspace: tone, language, length and form of the answers. The rules on sources and citations still apply.',
    permissionUnit: 'The workspace is the unit of permissions: all members read all content of its sources.',
    adminEmail: 'Invite workspace admin (e-mail, optional)',
    adminEmailHint: 'You become an admin of the new workspace automatically.',
    close: 'Close',
    cancel: 'Cancel',
    save: 'Save',
    create: 'Create',
  },
});

/** S14: workspaces (the permission unit, C3) and which IdP groups grant which role. */
function WorkspacesPage() {
  const t = useT(M);
  const me = useMe();
  const access = accessOf(me);
  const qc = useQueryClient();
  const toast = useToast();
  const cfg = useQuery(authConfigQuery);
  const workspaces = useAdminWorkspaces();
  const connectors = useConnectors();
  const mappings = useQuery({
    queryKey: ['admin-mappings'],
    queryFn: () => api<GroupMapping[]>('/api/admin/mappings'),
    enabled: access.tenantAdmin,
  });
  // With a workspace chosen at the top, only it shows.
  const { workspaceId } = useWorkspace();
  const shown = (workspaces.data ?? []).filter((w) => !workspaceId || w.id === workspaceId);
  const { pageItems, pager } = usePagination(shown, workspaceId ?? '');
  const [edit, setEdit] = useState<AdminWorkspace | 'new' | null>(null);
  const [del, setDel] = useState<AdminWorkspace | null>(null);
  const idp = PROVIDER[cfg.data?.oidc?.provider ?? ''] ?? 'IdP';

  const groupChips = (wsId: string, role: 'member' | 'admin') =>
    (mappings.data ?? [])
      .filter((m) => m.workspaceId === wsId && m.workspaceRole === role)
      .map((m) => (
        <span className="chip" key={m.id}>
          {idp}: {m.idpGroup}
        </span>
      ));
  const sourceCount = (wsId: string) =>
    (connectors.data ?? []).filter((c) => c.workspaceIds.includes(wsId) && !['wiki', 'api', 'upload'].includes(c.type))
      .length;
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['admin-workspaces'] });
    await qc.invalidateQueries({ queryKey: ['admin-mappings'] });
    await qc.invalidateQueries({ queryKey: qk.me });
    // A new workspace brings its standard knowledge base, a deleted one takes its knowledge bases (sidebar, chat).
    await qc.invalidateQueries({ queryKey: qk.kbs });
  };

  return (
    <div className="content">
      <PageHead title={t.title}>
        {access.workspaceCreator ? (
          <button type="button" className="btn pri" onClick={() => setEdit('new')}>
            <Plus className="i" />
            {t.workspace}
          </button>
        ) : null}
      </PageHead>
      {workspaces.isPending ? <Loading /> : null}
      {workspaces.error ? <ErrorBox error={workspaces.error} /> : null}
      {workspaces.data && !workspaces.data.length ? <Empty>{t.empty}</Empty> : null}
      {workspaceId && workspaces.data ? (
        <div className="small muted" style={{ marginBottom: 8 }}>
          {t.shownHint}
        </div>
      ) : null}
      {shown.length ? (
        <table className="t">
          <thead>
            <tr>
              <th>{t.workspace}</th>
              {access.tenantAdmin ? (
                <>
                  <th>{t.membersCol}</th>
                  <th>{t.adminsCol}</th>
                </>
              ) : null}
              <th>{t.sources}</th>
              <th>{t.people}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {pageItems.map((w) => (
              <tr key={w.id}>
                <td>
                  <b>{w.name}</b>
                  {w.description ? <div className="small muted">{w.description}</div> : null}
                  {w.instructions ? (
                    <div className="small muted" title={w.instructions}>
                      {t.instructionsShort(
                        w.instructions.length > 80 ? `${w.instructions.slice(0, 80)}…` : w.instructions,
                      )}
                    </div>
                  ) : null}
                </td>
                {access.tenantAdmin ? (
                  <>
                    <td>{groupChips(w.id, 'member')}</td>
                    <td>{groupChips(w.id, 'admin')}</td>
                  </>
                ) : null}
                <td>{sourceCount(w.id)}</td>
                <td>{w.members}</td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button type="button" className="ib" title={t.edit} onClick={() => setEdit(w)}>
                    <Pencil className="i" />
                  </button>
                  {access.tenantAdmin ? (
                    <button type="button" className="ib" title={t.delete} onClick={() => setDel(w)}>
                      <Trash2 className="i" />
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <TablePager {...pager} />

      <div className="notice info small" style={{ marginTop: 12 }}>
        {t.usersHint}{' '}
        <Link to="/admin/users" search={{ tab: access.tenantAdmin ? 'groups' : 'invites' }}>
          {t.usersLink}
        </Link>
      </div>

      {edit ? (
        <WorkspaceDialog workspace={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={refresh} />
      ) : null}
      {del ? (
        <ConfirmDialog
          title={t.deleteTitle}
          text={t.deleteText(del.name)}
          onClose={() => setDel(null)}
          onConfirm={async () => {
            await api(`/api/admin/workspaces/${del.id}`, { method: 'DELETE' });
            toast.ok(t.deleted, del.name);
            await refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function WorkspaceDialog({
  workspace,
  onClose,
  onSaved,
}: {
  workspace: AdminWorkspace | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const t = useT(M);
  const toast = useToast();
  const access = accessOf(useMe());
  const [name, setName] = useState(workspace?.name ?? '');
  const [description, setDescription] = useState(workspace?.description ?? '');
  const [instructions, setInstructions] = useState(workspace?.instructions ?? '');
  const [analytics, setAnalytics] = useState(Boolean(workspace?.analytics));
  const settings = useSettings();
  const analyticsOn = Boolean(settings.data?.analyticsEnabled);
  const [adminEmail, setAdminEmail] = useState('');
  const choice = useAccountChoice();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // After creating with an invitation, the dialog stays open and tells what happened to the account.
  const [invite, setInvite] = useState<InviteResult | null>(null);
  const dirty =
    !invite &&
    (name !== (workspace?.name ?? '') ||
      description !== (workspace?.description ?? '') ||
      instructions !== (workspace?.instructions ?? '') ||
      analytics !== Boolean(workspace?.analytics) ||
      adminEmail !== '');
  const guard = useGuardedClose(dirty);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = {
        name: name.trim(),
        description: description.trim() || null,
        instructions: instructions.trim() || null,
        ...(workspace ? { analytics } : {}),
      };
      if (workspace) {
        await api(`/api/admin/workspaces/${workspace.id}`, { method: 'PUT', body });
        toast.ok(t.saved, body.name);
        guard.release();
        await onSaved();
        onClose();
        return;
      }
      const email = adminEmail.trim();
      const created = await api<AdminWorkspace & { invite: InviteResult | null }>('/api/admin/workspaces', {
        method: 'POST',
        body: email ? { ...body, adminEmail: email, adminAccount: choice.kind } : body,
      });
      toast.ok(t.created, body.name);
      guard.release();
      await onSaved();
      if (created.invite) setInvite(created.invite);
      else onClose();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  if (invite)
    return (
      <Modal
        title={t.createTitle}
        onClose={onClose}
        footer={
          <button type="button" className="btn pri" onClick={onClose}>
            {t.close}
          </button>
        }
      >
        <InviteOutcome result={invite} />
      </Modal>
    );
  return (
    <Modal title={workspace ? t.editTitle : t.createTitle} onClose={() => guard.close(onClose)}>
      {guard.dialog}
      <form onSubmit={submit}>
        <div className="field">
          <label htmlFor="ws-name">{t.name}</label>
          <input
            id="ws-name"
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={200}
            required
            autoFocus
          />
        </div>
        <div className="field">
          <label htmlFor="ws-desc">{t.description}</label>
          <textarea
            id="ws-desc"
            className="ta"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={2000}
          />
        </div>
        <div className="field">
          <label htmlFor="ws-instr">{t.instructions}</label>
          <textarea
            id="ws-instr"
            className="ta"
            rows={8}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            maxLength={10000}
            placeholder={t.instructionsPlaceholder}
          />
          <div className="small muted">{t.instructionsHint}</div>
        </div>
        {workspace ? (
          <div className="field">
            <label className="row" style={{ gap: 6, alignItems: 'center' }}>
              <Checkbox
                checked={analytics}
                onCheckedChange={(checked) => setAnalytics(checked === true)}
                disabled={!analyticsOn && !analytics}
              />
              {t.analytics}
            </label>
            <div className="small muted">{analyticsOn ? t.analyticsHint : t.analyticsOff}</div>
          </div>
        ) : null}
        {!workspace ? (
          <div className="field">
            <label htmlFor="ws-admin">{t.adminEmail}</label>
            <input
              id="ws-admin"
              type="email"
              className="input"
              value={adminEmail}
              onChange={(e) => setAdminEmail(e.target.value)}
              maxLength={320}
              placeholder="name@example.org"
            />
            {adminEmail ? <AccountChoice id="ws-admin-account" choice={choice} /> : null}
            {!access.tenantAdmin ? <div className="small muted">{t.adminEmailHint}</div> : null}
          </div>
        ) : null}
        {!workspace ? <div className="small muted">{t.permissionUnit}</div> : null}
        {error ? <ErrorBox error={error} /> : null}
        <div className="modal-foot">
          <button type="button" className="btn" onClick={() => guard.close(onClose)}>
            {t.cancel}
          </button>
          <button type="submit" className="btn pri" disabled={busy || !name.trim()}>
            {busy ? <span className="spinner" /> : null}
            {workspace ? t.save : t.create}
          </button>
        </div>
      </form>
    </Modal>
  );
}
