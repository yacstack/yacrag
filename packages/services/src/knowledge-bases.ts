import { isWorkspaceAdmin, workspaceIds, type Principal } from '@yacrag/auth';
import { apiConnectorId, uploadConnectorId, wikiConnectorId } from '@yacrag/connectors';
import type { AppDb } from '@yacrag/db-app';
import type { RetrieveScope } from '@yacrag/db-rag';
import { DEFAULT_KB_NAME, type KnowledgeBase, type KnowledgeBaseInput } from '@yacrag/shared';
import { badRequest, forbidden, notFound } from './errors.ts';
import type { Runtime } from './runtime.ts';

/**
 * Knowledge bases: named parts of a workspace (some of its sources and wiki spaces). Members see them and switch
 * them on and off in the chat; workspace admins manage them. They only narrow a search, never widen it.
 */
export class KnowledgeBaseService {
  constructor(private readonly rt: Runtime) {}

  /** Knowledge bases of the caller's workspaces, or of one of them. */
  async list(p: Principal, workspaceId?: string): Promise<KnowledgeBase[]> {
    const mine = workspaceIds(p);
    return this.rt.app.kbs.list(workspaceId ? mine.filter((w) => w === workspaceId) : mine);
  }

  async create(p: Principal, input: KnowledgeBaseInput): Promise<KnowledgeBase> {
    this.admin(p, input.workspaceId);
    await this.check(input);
    const kb = await this.rt.app.kbs.create(input);
    await this.audit(p, 'kb.create', kb.id, { workspaceId: kb.workspaceId, name: kb.name });
    return kb;
  }

  async update(p: Principal, id: string, input: KnowledgeBaseInput): Promise<KnowledgeBase> {
    const cur = await this.existing(p, id);
    if (input.workspaceId !== cur.workspaceId)
      throw badRequest('Der Workspace einer Wissensbasis lässt sich nicht ändern');
    if (cur.isDefault) {
      // The standard knowledge base always holds the whole workspace: only name, colours and title change.
      const look = {
        color: input.color,
        title: input.title,
        accentLight: input.accentLight,
        accentDark: input.accentDark,
      };
      await this.rt.app.kbs.update(id, {
        name: input.name,
        sourceIds: [],
        wikiSpaceIds: [],
        folders: [],
        analytics: false,
        ...look,
      });
      await this.audit(p, 'kb.update', id, { name: input.name });
      return { ...cur, name: input.name, ...look };
    }
    await this.check(input);
    await this.rt.app.kbs.update(id, input);
    await this.audit(p, 'kb.update', id, { name: input.name, analytics: input.analytics });
    return {
      ...cur,
      name: input.name,
      sourceIds: input.sourceIds,
      wikiSpaceIds: input.wikiSpaceIds,
      folders: input.folders,
      color: input.color,
      analytics: input.analytics,
      title: input.title,
      accentLight: input.accentLight,
      accentDark: input.accentDark,
    };
  }

  /** Folders of a workspace source as indexed, to pick some for a knowledge base. */
  async folders(p: Principal, workspaceId: string, sourceId: string): Promise<{ path: string; documents: number }[]> {
    this.admin(p, workspaceId);
    const c = await this.rt.app.connectors.get(sourceId);
    if (!c || c.type === 'wiki' || !c.workspaceIds.includes(workspaceId)) throw notFound('Quelle nicht gefunden');
    return this.rt.docs.folders(sourceId);
  }

  async delete(p: Principal, id: string): Promise<void> {
    const cur = await this.existing(p, id);
    if (cur.isDefault) throw badRequest('Die Standard-Wissensbasis eines Workspace lässt sich nicht löschen');
    await this.rt.app.kbs.delete(id);
    await this.audit(p, 'kb.delete', id, { workspaceId: cur.workspaceId, name: cur.name });
  }

  private admin(p: Principal, workspaceId: string) {
    if (p.kind === 'service_key') throw forbidden('user_required', 'Nur für angemeldete Personen');
    if (!isWorkspaceAdmin(p, workspaceId)) throw forbidden();
  }

  private async existing(p: Principal, id: string) {
    const cur = await this.rt.app.kbs.get(id);
    if (!cur) throw notFound('Wissensbasis nicht gefunden');
    this.admin(p, cur.workspaceId);
    return cur;
  }

  /** Sources and wiki spaces must belong to the knowledge base's workspace; the built-in wiki goes in by space. */
  private async check(input: KnowledgeBaseInput) {
    const connectors = await this.rt.app.connectors.list();
    const allowed = new Set(
      connectors.filter((c) => c.type !== 'wiki' && c.workspaceIds.includes(input.workspaceId)).map((c) => c.id),
    );
    // Push API and uploads of this workspace count before their first document creates the source.
    allowed.add(apiConnectorId(input.workspaceId)).add(uploadConnectorId(input.workspaceId));
    const badSource = [...input.sourceIds, ...input.folders.map((f) => f.sourceId)].find((s) => !allowed.has(s));
    if (badSource) throw badRequest(`Quelle ${badSource} gehört nicht zu diesem Workspace`);
    const spaces = new Set((await this.rt.app.wiki.spaces([input.workspaceId])).map((s) => s.id));
    const badSpace = input.wikiSpaceIds.find((s) => !spaces.has(s));
    if (badSpace) throw badRequest(`Wiki-Bereich ${badSpace} gehört nicht zu diesem Workspace`);
  }

  private audit(p: Principal, action: string, target: string, details: Record<string, unknown>) {
    return this.rt.app.audit.add({ actor: p.id, actorType: p.actorType, action, target, details });
  }
}

/** Every workspace gets its standard knowledge base (API start, new workspace). */
export async function ensureDefaultKbs(app: Pick<AppDb, 'workspaces' | 'kbs'>, workspaceIds?: string[]): Promise<void> {
  for (const id of workspaceIds ?? (await app.workspaces.allIds())) await app.kbs.ensureDefault(id, DEFAULT_KB_NAME);
}

/**
 * What `filters.kbIds` searches: the sources and source folders of the knowledge bases plus the current pages of
 * their wiki spaces.
 * Knowledge bases outside the readable workspaces count as empty, so the result can only shrink.
 */
export async function kbScope(rt: Runtime, readable: string[], kbIds: string[]): Promise<RetrieveScope> {
  const kbs = (await rt.app.kbs.getMany([...new Set(kbIds)])).filter((k) => readable.includes(k.workspaceId));
  // A standard knowledge base stands for every source of its workspace, built-in wiki, push API and uploads included.
  const defaults = kbs.filter((k) => k.isDefault).map((k) => k.workspaceId);
  const everything = defaults.length
    ? [
        ...(await rt.app.connectors.list())
          .filter((c) => c.workspaceIds.some((w) => defaults.includes(w)))
          .map((c) => c.id),
        ...defaults.flatMap((w) => [wikiConnectorId(w), apiConnectorId(w), uploadConnectorId(w)]),
      ]
    : [];
  const sourceIds = [...new Set([...kbs.flatMap((k) => k.sourceIds), ...everything])];
  const pages = new Map<string, Set<string>>();
  for (const k of kbs) {
    for (const spaceId of k.wikiSpaceIds) {
      const space = await rt.app.wiki.getSpace(spaceId);
      if (!space || space.workspaceId !== k.workspaceId) continue;
      const src = wikiConnectorId(space.workspaceId);
      const set = pages.get(src) ?? new Set<string>();
      for (const page of await rt.app.wiki.pages(spaceId)) set.add(page.id);
      pages.set(src, set);
    }
  }
  const whole = new Set(sourceIds);
  const folders = kbs.flatMap((k) => k.folders).filter((f) => !whole.has(f.sourceId));
  return { sourceIds, documents: [...pages].map(([sourceId, ids]) => ({ sourceId, externalIds: [...ids] })), folders };
}
