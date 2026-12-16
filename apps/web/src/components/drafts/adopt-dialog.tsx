import { useEffect, useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookPlus, Users } from 'lucide-react';
import type { Draft, WikiPage } from '@yacrag/shared';
import { AppSelect } from '@/components/app-select';
import { ErrorBox, Modal, useToast } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { defineMessages, useT } from '@/lib/i18n';
import { qk, useMe, useSpaces } from '@/lib/queries';
import { useWorkspace } from '@/lib/workspace';
import type { AdminWorkspace } from '@/lib/types';
import { wikiHref } from '@/lib/wiki-links';
import { RadioGroup, RadioGroupItem } from '@/components/shadcn/radio-group';

const M = defineMessages({
  de: {
    pageUpdated: 'Seite aktualisiert',
    pageCreated: 'Seite angelegt',
    version: (v: number) => `Version ${v}`,
    openPage: 'Seite öffnen',
    title: 'Ins Wiki übernehmen',
    cancel: 'Abbrechen',
    publish: 'Im Wiki veröffentlichen',
    noSpaceIn: (ws: string) =>
      `Workspace ${ws} hat noch keinen Wiki-Bereich. Ein Workspace-Admin legt ihn unter „Wiki“ an.`,
    noSpace: 'Es gibt noch keinen Wiki-Bereich. Ein Workspace-Admin legt ihn unter „Wiki“ an.',
    workspace: 'Workspace',
    space: 'Bereich',
    target: 'Ziel',
    newPage: (title: string) => `Neue Seite „${title}“`,
    path: 'Pfad',
    pathPlaceholder: 'ordner/seitenname',
    replaceLinked: 'Verbundene Seite als neue Version ersetzen:',
    linkedVersion: (title: string, v: number) => `${title} (Version ${v})`,
    onlyLinkedSpace: 'Nur im Bereich der verbundenen Seite möglich.',
    access: (members: number | undefined, ws: string) =>
      `Nach dem Übernehmen lesen und bearbeiten ${members !== undefined ? `alle ${members} Mitglieder` : 'alle Mitglieder'} des Workspaces ${ws} diese Seite.`,
    stayLinked: 'Der Entwurf bleibt mit der Wiki-Seite verbunden; spätere Änderungen lassen sich erneut übernehmen.',
    conflictTitle: 'Seite wurde inzwischen geändert.',
    conflictText: (title: string) => `„${title}“ hat eine neuere Version. Unterschiede prüfen, bevor du ersetzt:`,
    viewVersions: 'Versionen ansehen',
  },
  en: {
    pageUpdated: 'Page updated',
    pageCreated: 'Page created',
    version: (v: number) => `version ${v}`,
    openPage: 'Open page',
    title: 'Add to wiki',
    cancel: 'Cancel',
    publish: 'Publish in wiki',
    noSpaceIn: (ws: string) => `Workspace ${ws} has no wiki space yet. A workspace admin can create one under "Wiki".`,
    noSpace: 'There is no wiki space yet. A workspace admin can create one under "Wiki".',
    workspace: 'Workspace',
    space: 'Space',
    target: 'Target',
    newPage: (title: string) => `New page "${title}"`,
    path: 'Path',
    pathPlaceholder: 'folder/page-name',
    replaceLinked: 'Replace the linked page with a new version:',
    linkedVersion: (title: string, v: number) => `${title} (version ${v})`,
    onlyLinkedSpace: 'Only possible in the space of the linked page.',
    access: (members: number | undefined, ws: string) =>
      `Once added, ${members !== undefined ? `all ${members} members` : 'all members'} of workspace ${ws} can read and edit this page.`,
    stayLinked: 'The draft stays linked to the wiki page; later changes can be applied again.',
    conflictTitle: 'The page has changed in the meantime.',
    conflictText: (title: string) => `"${title}" has a newer version. Check the differences before you replace it:`,
    viewVersions: 'View versions',
  },
});

/** Turns a title into a page path segment (`Angebotsprozess für Neue` → `angebotsprozess-fuer-neue`). */
export function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .replace(/ß/g, 'ss')
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9/]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 120) || 'seite'
  );
}

/**
 * "Ins Wiki übernehmen" (S24): target workspace and space, new page or a new version of the linked page.
 * The API writes through the wiki service with If-Match, so a page changed in between answers 412 (FR-WIK-09).
 */
export function AdoptDialog({ draft, onClose }: { draft: Draft; onClose: () => void }) {
  const t = useT(M);
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const spaces = useSpaces();
  const linked = useQuery({
    queryKey: ['wiki-page', draft.wikiPageId],
    queryFn: () => api<WikiPage>(`/api/wiki/pages/${draft.wikiPageId}`),
    enabled: Boolean(draft.wikiPageId),
    retry: false,
  });
  // Member counts are only visible to admins; everyone else gets the general wording.
  const adminWs = useQuery({
    queryKey: ['admin-workspaces'],
    queryFn: () => api<AdminWorkspace[]>('/api/admin/workspaces'),
    retry: false,
  });

  // A draft of a workspace only goes into a wiki of that workspace.
  const allowed = useMemo(
    () => (spaces.data ?? []).filter((s) => !draft.workspaceId || s.workspaceId === draft.workspaceId),
    [spaces.data, draft.workspaceId],
  );
  const workspacesWithSpaces = useMemo(() => {
    const ids = new Set(allowed.map((s) => s.workspaceId));
    return me.workspaces.filter((w) => ids.has(w.id));
  }, [allowed, me.workspaces]);

  const [workspaceId, setWorkspaceId] = useState('');
  const [spaceId, setSpaceId] = useState('');
  const [mode, setMode] = useState<'new' | 'linked'>('new');
  const [path, setPath] = useState(slugify(draft.title));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [conflict, setConflict] = useState(false);

  // Default target: the linked page's space, else the first space of the workspace chosen at the top, else the first.
  const top = useWorkspace().workspaceId;
  useEffect(() => {
    if (spaceId || !allowed.length) return;
    const target =
      (linked.data && allowed.find((s) => s.id === linked.data.spaceId)) ??
      allowed.find((s) => s.workspaceId === top) ??
      allowed[0]!;
    setWorkspaceId(target.workspaceId);
    setSpaceId(target.id);
    if (linked.data) {
      setMode('linked');
      setPath(linked.data.path);
    }
  }, [allowed, linked.data, spaceId, top]);

  const spacesOfWs = allowed.filter((s) => s.workspaceId === workspaceId);
  const ws = me.workspaces.find((w) => w.id === workspaceId);
  const members = adminWs.data?.find((w) => w.id === workspaceId)?.members;
  const linkedHere = linked.data && linked.data.spaceId === spaceId;

  const submit = async () => {
    setBusy(true);
    setError(null);
    setConflict(false);
    try {
      const page = await api<WikiPage>(`/api/drafts/${draft.id}/adopt`, {
        method: 'POST',
        body: { spaceId, path: mode === 'linked' && linked.data ? linked.data.path : path.trim() },
      });
      await Promise.all([
        qc.invalidateQueries({ queryKey: qk.drafts }),
        qc.invalidateQueries({ queryKey: ['draft', draft.id] }),
        qc.invalidateQueries({ queryKey: qk.pages(spaceId) }),
      ]);
      const space = spaces.data?.find((s) => s.id === spaceId);
      toast.ok(
        mode === 'linked' ? t.pageUpdated : t.pageCreated,
        <>
          {space?.name} / {page.path} · {t.version(page.version)}{' '}
          <Link to="/wiki/$spaceId" params={{ spaceId }} search={{ path: page.path }}>
            {t.openPage}
          </Link>
        </>,
      );
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.status === 412) setConflict(true);
      else setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={t.title}
      size="wide"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t.cancel}
          </button>
          <button
            type="button"
            className="btn pri"
            disabled={busy || !spaceId || (mode === 'new' && !path.trim())}
            onClick={submit}
          >
            {busy ? <span className="spinner" /> : <BookPlus className="i" />}
            {t.publish}
          </button>
        </>
      }
    >
      {spaces.data && !allowed.length ? (
        <div className="notice warn">
          {draft.workspaceId
            ? t.noSpaceIn(me.workspaces.find((w) => w.id === draft.workspaceId)?.name ?? '')
            : t.noSpace}
        </div>
      ) : null}
      <div className="grid2" style={{ gap: 10 }}>
        <div className="field">
          <label htmlFor="adopt-ws">{t.workspace}</label>
          <AppSelect
            id="adopt-ws"
            className="select"
            value={workspaceId}
            onChange={(v) => {
              setWorkspaceId(v);
              setSpaceId(allowed.find((s) => s.workspaceId === v)?.id ?? '');
            }}
            options={workspacesWithSpaces.map((w) => ({ value: w.id, label: w.name }))}
          />
        </div>
        <div className="field">
          <label htmlFor="adopt-space">{t.space}</label>
          <AppSelect
            id="adopt-space"
            className="select"
            value={spaceId}
            onChange={(v) => setSpaceId(v)}
            options={spacesOfWs.map((s) => ({ value: s.id, label: s.name }))}
          />
        </div>
      </div>
      <div className="field">
        <div className="label">{t.target}</div>
        <RadioGroup className="block" value={mode} onValueChange={(v) => setMode(v as 'new' | 'linked')}>
          <label className={`opt ${mode === 'new' ? 'on' : ''}`}>
            <RadioGroupItem value="new" className="mr-1.5 inline-flex align-middle" /> {t.newPage(draft.title)}
            {mode === 'new' ? (
              <div className="row" style={{ marginTop: 6, gap: 6 }}>
                <span className="small muted">{t.path}</span>
                <input
                  className="input wide mono"
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                  placeholder={t.pathPlaceholder}
                />
              </div>
            ) : null}
          </label>
          {linked.data ? (
            <label className={`opt ${mode === 'linked' ? 'on' : ''}`} style={{ opacity: linkedHere ? 1 : 0.5 }}>
              <RadioGroupItem value="linked" disabled={!linkedHere} className="mr-1.5 inline-flex align-middle" />{' '}
              {t.replaceLinked} <span className="muted">{t.linkedVersion(linked.data.title, linked.data.version)}</span>
              {!linkedHere ? <div className="small muted">{t.onlyLinkedSpace}</div> : null}
            </label>
          ) : null}
        </RadioGroup>
      </div>
      <div className="notice info">
        <Users className="i" /> {t.access(members, ws?.name ?? '')}
      </div>
      <div className="small muted">{t.stayLinked}</div>
      {conflict && linked.data ? (
        <div className="notice warn">
          <b>{t.conflictTitle}</b> {t.conflictText(linked.data.title)}{' '}
          <a href={`${wikiHref(linked.data.spaceId, linked.data.path)}&mode=versions`}>{t.viewVersions}</a>
        </div>
      ) : null}
      {error ? <ErrorBox error={error} /> : null}
    </Modal>
  );
}
