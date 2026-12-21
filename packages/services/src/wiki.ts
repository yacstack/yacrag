import { canRead, hasScope, isWorkspaceAdmin, workspaceIds, type Principal } from '@yacrag/auth';
import { wikiConnectorId } from '@yacrag/connectors';
import { parseFrontmatter, sha256, wikilinks, withFrontmatter } from '@yacrag/core';
import type { WikiPageRow } from '@yacrag/db-app';
import { QUEUES, type IngestJob } from '@yacrag/db-rag';
import {
  WIKI_HOME_PATH,
  trimChars,
  type WikiMoveInput,
  type WikiPage,
  type WikiPageInput,
  type WikiPageSummary,
  type WikiSpace,
  type WikiSpaceInput,
  type WikiVersion,
} from '@yacrag/shared';
import { ServiceError, forbidden, notFound } from './errors.ts';
import type { Runtime } from './runtime.ts';

/**
 * The platform's own wiki (FR-WIK): pages are Markdown with frontmatter in S3, one object per version
 * (`wiki/<space>/<page>/v<n>.md`); the app database holds the index. Every save is indexed right away through
 * the `ingest` queue, like any other source (FR-WIK-06). Optimistic locking with ETag / If-Match (FR-WIK-08).
 */
const keyOf = (spaceId: string, pageId: string, v: number) => `wiki/${spaceId}/${pageId}/v${v}.md`;
const fileKey = (spaceId: string, name: string) => `wiki/${spaceId}/files/${name}`;

/** Images a wiki page may embed, recognised by their first bytes (the browser's MIME type is not trusted). */
const IMAGE_TYPES: { ext: string; mime: string; test: (b: Buffer) => boolean }[] = [
  {
    ext: 'png',
    mime: 'image/png',
    test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  { ext: 'jpg', mime: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'gif', mime: 'image/gif', test: (b) => /^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1')) },
  {
    ext: 'webp',
    mime: 'image/webp',
    test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  },
];
export const WIKI_FILE_MAX_BYTES = 10 * 1024 * 1024;

/** `Mein Bild (1).PNG` → `Mein-Bild-1.png`: letters, digits, `.`, `_`, `-`; the extension follows the real type. */
function fileName(original: string, ext: string): string {
  const base = (original.split(/[\\/]/).pop() ?? '')
    .replace(/\.[^.]*$/, '')
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-');
  return `${trimChars(base, '-').slice(0, 80) || 'bild'}.${ext}`;
}
/** `a/b/c` → [`a`, `a/b`]: the folders a path lies in. */
const parentsOf = (path: string) => {
  const parts = path.split('/');
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
};
const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);
export const etagOf = (text: string) => `"${sha256(text).slice(0, 32)}"`;

function mayRead(p: Principal, ws: string) {
  // `mcp` alone is not enough (FR-IAM-14): MCP tools act within the key's other scopes.
  if (!hasScope(p, 'wiki:read') && !hasScope(p, 'wiki:write')) return false;
  return canRead(p, ws);
}

function mayWrite(p: Principal, ws: string) {
  if (p.kind === 'service_key') return hasScope(p, 'wiki:write') && canRead(p, ws);
  return canRead(p, ws);
}

const summary = (r: WikiPageRow): WikiPageSummary => ({
  id: r.id,
  spaceId: r.spaceId,
  path: r.path,
  title: r.title,
  version: r.version,
  updatedAt: r.updatedAt,
  updatedBy: r.updatedBy,
});

export class WikiService {
  constructor(private readonly rt: Runtime) {}

  async spaces(p: Principal): Promise<WikiSpace[]> {
    const ws = workspaceIds(p).filter((w) => mayRead(p, w));
    return ws.length ? this.rt.app.wiki.spaces(ws) : [];
  }

  async space(p: Principal, id: string): Promise<WikiSpace> {
    const s = await this.rt.app.wiki.getSpace(id);
    if (!s || !mayRead(p, s.workspaceId)) throw notFound('Bereich nicht gefunden');
    return s;
  }

  async createSpace(p: Principal, input: WikiSpaceInput): Promise<WikiSpace> {
    if (p.kind === 'service_key' || !isWorkspaceAdmin(p, input.workspaceId)) throw forbidden();
    try {
      const s = await this.rt.app.wiki.createSpace(input);
      await this.rt.app.connectors.ensureBuiltin(wikiConnectorId(input.workspaceId), 'wiki', 'Wiki', input.workspaceId);
      await this.audit(p, 'wiki.space.create', s.id, { name: s.name });
      await this.ensureHome(p, s);
      return s;
    } catch (e) {
      if (/duplicate|unique/i.test((e as Error).message))
        throw new ServiceError(409, 'exists', 'Bereich existiert bereits');
      throw e;
    }
  }

  async deleteSpace(p: Principal, id: string) {
    const s = await this.space(p, id);
    if (p.kind === 'service_key' || !isWorkspaceAdmin(p, s.workspaceId)) throw forbidden();
    const pages = await this.rt.app.wiki.pages(id, true);
    await this.rt.app.wiki.deleteSpace(id);
    for (const pg of pages) await this.enqueue(s.workspaceId, pg.id, 'delete');
    // Every version and file of the space lives under its prefix.
    for await (const o of this.rt.storage.list(`wiki/${id}/`))
      await this.rt.storage.delete(o.key).catch(() => undefined);
    await this.audit(p, 'wiki.space.delete', id, { pages: pages.length });
  }

  async pages(p: Principal, spaceId: string): Promise<WikiPageSummary[]> {
    const s = await this.space(p, spaceId);
    let rows = await this.rt.app.wiki.pages(spaceId);
    // Spaces from before start pages existed get theirs on first visit by someone who may write.
    if (!rows.some((r) => r.path === WIKI_HOME_PATH) && mayWrite(p, s.workspaceId) && (await this.ensureHome(p, s)))
      rows = await this.rt.app.wiki.pages(spaceId);
    return rows.map(summary);
  }

  /** Creates the start page of a space if it has none; true if one was created. */
  private async ensureHome(p: Principal, s: WikiSpace): Promise<boolean> {
    const cur = await this.rt.app.wiki.pageByPath(s.id, WIKI_HOME_PATH);
    if (cur && !cur.deletedAt) return false;
    const content = `Startseite des Bereichs **${s.name}**.\n\nHier steht, worum es in diesem Bereich geht und wo man anfängt.\n`;
    try {
      await this.save(p, s.id, null, { path: WIKI_HOME_PATH, title: s.name, content, attributes: {} }, null);
      return true;
    } catch (e) {
      // Created concurrently, or a deleted page still holds the path: not worth failing the request for.
      if (e instanceof ServiceError && e.status === 409) return false;
      throw e;
    }
  }

  private async pageRow(p: Principal, pageId: string, write = false): Promise<WikiPageRow> {
    const r = /^[0-9a-f-]{36}$/i.test(pageId) ? await this.rt.app.wiki.getPage(pageId) : null;
    if (!r || r.deletedAt || !mayRead(p, r.workspaceId)) throw notFound('Seite nicht gefunden');
    if (write && !mayWrite(p, r.workspaceId))
      throw forbidden(p.kind === 'service_key' ? 'scope_required' : 'forbidden');
    return r;
  }

  async page(p: Principal, pageId: string): Promise<WikiPage> {
    const r = await this.pageRow(p, pageId);
    const key = await this.rt.app.wiki.currentKey(r.id);
    const stored = key ? await this.rt.storage.getText(key) : null;
    const { data, body } = parseFrontmatter(stored ?? '');
    const { title: _t, ...attributes } = data;
    const backlinks = await this.rt.app.wiki.backlinks(r.id);
    return { ...summary(r), content: body, attributes, etag: r.etag, backlinks, fileMissing: stored === null };
  }

  async pageByPath(p: Principal, spaceId: string, path: string): Promise<WikiPage> {
    await this.space(p, spaceId);
    const r = await this.rt.app.wiki.pageByPath(spaceId, path);
    if (!r || r.deletedAt) throw notFound('Seite nicht gefunden');
    return this.page(p, r.id);
  }

  /**
   * Creates (pageId null) or updates a page. Updates need the ETag the caller last saw: a different one means
   * someone else saved in between (412), a missing one is refused (428), so no change is lost silently.
   */
  async save(
    p: Principal,
    spaceId: string,
    pageId: string | null,
    input: WikiPageInput,
    ifMatch: string | null,
    opts: { pushId?: string } = {},
  ): Promise<WikiPage> {
    const s = await this.space(p, spaceId);
    if (!mayWrite(p, s.workspaceId)) throw forbidden(p.kind === 'service_key' ? 'scope_required' : 'forbidden');
    if (pageId) {
      const cur = await this.pageRow(p, pageId, true);
      if (cur.spaceId !== spaceId) throw notFound('Seite nicht gefunden');
      if (!ifMatch) throw new ServiceError(428, 'precondition_required', 'If-Match mit dem ETag der Seite fehlt');
      if (cur.path === WIKI_HOME_PATH && input.path !== WIKI_HOME_PATH)
        throw new ServiceError(409, 'home_page', 'Die Startseite eines Bereichs lässt sich nicht verschieben');
    }
    const text = withFrontmatter({ title: input.title, ...(input.attributes ?? {}) }, input.content);
    const etag = etagOf(`${input.path}\n${text}`);
    const res = await this.rt.app.wiki.writeVersion({
      pageId,
      spaceId,
      path: input.path,
      title: input.title,
      author: p.name,
      s3Key: (v, id) => keyOf(spaceId, id, v),
      etag,
      expectEtag: pageId ? ifMatch : null,
    });
    if (!res.ok) {
      if (res.reason === 'conflict')
        throw new ServiceError(412, 'precondition_failed', 'Die Seite wurde inzwischen geändert');
      if (res.reason === 'exists') throw new ServiceError(409, 'exists', 'Unter diesem Pfad gibt es schon eine Seite');
      throw notFound('Seite nicht gefunden');
    }
    await this.rt.storage.put(keyOf(spaceId, res.pageId, res.version), text, 'text/markdown; charset=utf-8');
    await this.rt.app.wiki.setLinks(res.pageId, spaceId, wikilinks(input.content));
    // Folders stay when their last page goes, as in Obsidian.
    await this.rt.app.wiki.addFolders(spaceId, parentsOf(input.path), p.name);
    await this.rt.app.connectors.ensureBuiltin(wikiConnectorId(s.workspaceId), 'wiki', 'Wiki', s.workspaceId);
    await this.enqueue(s.workspaceId, res.pageId, 'upsert', opts.pushId);
    await this.audit(p, pageId ? 'wiki.page.update' : 'wiki.page.create', res.pageId, {
      version: res.version,
      path: input.path,
    });
    return this.page(p, res.pageId);
  }

  async remove(p: Principal, pageId: string, ifMatch: string | null, opts: { pushId?: string } = {}) {
    const r = await this.pageRow(p, pageId, true);
    if (r.path === WIKI_HOME_PATH)
      throw new ServiceError(409, 'home_page', 'Die Startseite eines Bereichs lässt sich nicht löschen');
    if (!ifMatch) throw new ServiceError(428, 'precondition_required', 'If-Match mit dem ETag der Seite fehlt');
    const key = await this.rt.app.wiki.currentKey(r.id);
    const res = await this.rt.app.wiki.writeVersion({
      pageId: r.id,
      spaceId: r.spaceId,
      path: r.path,
      title: r.title,
      author: p.name,
      s3Key: () => key ?? '',
      etag: r.etag,
      expectEtag: ifMatch,
      deleted: true,
    });
    if (!res.ok) throw new ServiceError(412, 'precondition_failed', 'Die Seite wurde inzwischen geändert');
    await this.enqueue(r.workspaceId, r.id, 'delete', opts.pushId);
    await this.audit(p, 'wiki.page.delete', r.id, { path: r.path });
  }

  /** Folder paths of a space, including those that only exist because pages lie in them. */
  async folders(p: Principal, spaceId: string): Promise<string[]> {
    await this.space(p, spaceId);
    const all = new Set(await this.rt.app.wiki.folders(spaceId));
    for (const r of await this.rt.app.wiki.pages(spaceId)) for (const f of parentsOf(r.path)) all.add(f);
    return [...all].sort((a, b) => a.localeCompare(b, 'de'));
  }

  async createFolder(p: Principal, spaceId: string, path: string): Promise<string[]> {
    const s = await this.writable(p, spaceId);
    if (under(path, WIKI_HOME_PATH))
      throw new ServiceError(409, 'home_page', 'Unter der Startseite lassen sich keine Ordner anlegen');
    if ((await this.folders(p, spaceId)).includes(path))
      throw new ServiceError(409, 'exists', 'Den Ordner gibt es schon');
    await this.rt.app.wiki.addFolders(spaceId, [...parentsOf(path), path], p.name);
    await this.audit(p, 'wiki.folder.create', s.id, { path });
    return this.folders(p, spaceId);
  }

  /**
   * Moves or renames a page or folder together with everything below it (`a` moves `a`, `a/x`, `a/x/y` …).
   * Each moved page gets a new version with the same content; nothing moves if any target path is taken.
   */
  async move(p: Principal, spaceId: string, input: WikiMoveInput): Promise<{ path: string; moved: number }> {
    const s = await this.writable(p, spaceId);
    const { from, to } = input;
    if (under(WIKI_HOME_PATH, from))
      throw new ServiceError(409, 'home_page', 'Die Startseite eines Bereichs lässt sich nicht verschieben');
    if (under(to, from) && to !== from)
      throw new ServiceError(409, 'into_itself', 'Ein Ordner lässt sich nicht in sich selbst verschieben');
    const pages = await this.rt.app.wiki.pages(spaceId);
    const moving = pages.filter((r) => under(r.path, from));
    const folders = await this.folders(p, spaceId);
    if (!moving.length && !folders.includes(from)) throw notFound('Seite oder Ordner nicht gefunden');
    const target = (path: string) => to + path.slice(from.length);
    if (to !== from) {
      const taken = new Set(pages.filter((r) => !under(r.path, from)).map((r) => r.path));
      const clash = moving.map((r) => target(r.path)).find((x) => taken.has(x));
      if (clash) throw new ServiceError(409, 'exists', `Unter „${clash}“ gibt es schon eine Seite`);
      if (!moving.some((r) => r.path === from) && folders.includes(to))
        throw new ServiceError(409, 'exists', `Den Ordner „${to}“ gibt es schon`);
    }
    for (const r of moving) {
      const cur = await this.page(p, r.id);
      const title = r.path === from && input.title ? input.title : cur.title;
      if (target(r.path) === r.path && title === cur.title) continue;
      await this.save(
        p,
        spaceId,
        r.id,
        { path: target(r.path), title, content: cur.content, attributes: cur.attributes },
        cur.etag,
      );
    }
    if (to !== from) {
      await this.rt.app.wiki.moveFolders(spaceId, from, to, p.name);
      await this.rt.app.wiki.addFolders(spaceId, parentsOf(to), p.name);
    }
    await this.audit(p, 'wiki.move', s.id, { from, to, pages: moving.length });
    return { path: to, moved: moving.length };
  }

  /** Deletes a folder with every page in it; the pages' versions stay in the history (FR-WIK-04). */
  async deleteFolder(p: Principal, spaceId: string, path: string): Promise<{ deleted: number }> {
    const s = await this.writable(p, spaceId);
    if (under(WIKI_HOME_PATH, path))
      throw new ServiceError(409, 'home_page', 'Die Startseite eines Bereichs lässt sich nicht löschen');
    const pages = (await this.rt.app.wiki.pages(spaceId)).filter((r) => r.path.startsWith(`${path}/`));
    for (const r of pages) await this.remove(p, r.id, r.etag);
    await this.rt.app.wiki.deleteFolders(spaceId, path);
    await this.audit(p, 'wiki.folder.delete', s.id, { path, pages: pages.length });
    return { deleted: pages.length };
  }

  private async writable(p: Principal, spaceId: string): Promise<WikiSpace> {
    const s = await this.space(p, spaceId);
    if (!mayWrite(p, s.workspaceId)) throw forbidden(p.kind === 'service_key' ? 'scope_required' : 'forbidden');
    return s;
  }

  async versions(p: Principal, pageId: string): Promise<WikiVersion[]> {
    const r = await this.pageRow(p, pageId);
    return (await this.rt.app.wiki.versions(r.id)).map((v) => ({
      version: v.version,
      author: v.author,
      createdAt: v.createdAt,
      title: v.title,
      deleted: v.deleted,
    }));
  }

  async versionText(p: Principal, pageId: string, version: number) {
    const r = await this.pageRow(p, pageId);
    const v = (await this.rt.app.wiki.versions(r.id)).find((x) => x.version === version);
    if (!v) throw notFound('Version nicht gefunden');
    const text = (await this.rt.storage.getText(v.s3Key)) ?? '';
    const { data, body } = parseFrontmatter(text);
    return { version: v.version, path: v.path, title: v.title, content: body, attributes: data };
  }

  /** Restoring writes the old content as a new version; history stays complete (FR-WIK-04). */
  async restore(p: Principal, pageId: string, version: number, ifMatch: string | null) {
    const r = await this.pageRow(p, pageId, true);
    const old = await this.versionText(p, pageId, version);
    const { title: _t, ...attributes } = old.attributes;
    return this.save(
      p,
      r.spaceId,
      r.id,
      { path: old.path, title: old.title, content: old.content, attributes },
      ifMatch,
    );
  }

  /**
   * Stores an image of a space (PNG, JPEG, GIF, WebP, at most 10 MB). The name is kept readable and made unique,
   * so pages can embed it as `![](url)` or Obsidian-style `![[name]]`.
   */
  async uploadFile(
    p: Principal,
    spaceId: string,
    original: string,
    body: Buffer,
  ): Promise<{ name: string; url: string }> {
    const s = await this.space(p, spaceId);
    if (!mayWrite(p, s.workspaceId)) throw forbidden(p.kind === 'service_key' ? 'scope_required' : 'forbidden');
    if (body.length > WIKI_FILE_MAX_BYTES) throw new ServiceError(413, 'too_large', 'Bild größer als 10 MB');
    const type = IMAGE_TYPES.find((t) => t.test(body));
    if (!type)
      throw new ServiceError(422, 'unsupported_type', 'Nur Bilder (PNG, JPEG, GIF, WebP) lassen sich hochladen');
    let name = fileName(original, type.ext);
    for (let i = 1; await this.rt.storage.head(fileKey(spaceId, name)); i++)
      name = fileName(`${original.replace(/\.[^.]*$/, '')}-${i}`, type.ext);
    await this.rt.storage.put(fileKey(spaceId, name), body, type.mime);
    await this.audit(p, 'wiki.file.upload', spaceId, { name, bytes: body.length });
    return { name, url: `/api/wiki/spaces/${spaceId}/files/${encodeURIComponent(name)}` };
  }

  /** An image of a space, for anyone who may read the space. */
  async file(p: Principal, spaceId: string, name: string) {
    await this.space(p, spaceId);
    if (!/^[^/\\]+$/.test(name) || name.startsWith('.')) throw notFound('Datei nicht gefunden');
    const f = await this.rt.storage.get(fileKey(spaceId, name));
    const type = f && IMAGE_TYPES.find((t) => t.test(f.body));
    if (!f || !type) throw notFound('Datei nicht gefunden');
    return { body: f.body, contentType: type.mime, etag: f.etag };
  }

  private async enqueue(workspaceId: string, pageId: string, op: IngestJob['op'], pushId?: string) {
    const job: IngestJob = {
      connectorId: wikiConnectorId(workspaceId),
      externalId: pageId,
      op,
      ...(pushId ? { pushId } : {}),
    };
    await this.rt.jobs.send(QUEUES.ingest, job, { singletonKey: `${job.connectorId}:${pageId}` });
  }

  private audit(p: Principal, action: string, target: string, details: Record<string, unknown>) {
    return this.rt.app.audit.add({ actor: p.id, actorType: p.actorType, action, target, details });
  }
}
