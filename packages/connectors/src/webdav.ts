import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  SourceUnreachableError,
  globMatch,
  type ChangeEvent,
  type Connector,
  type RawDocument,
  type SourceRef,
} from '@yacrag/core';
import { withoutTrailingSlashes } from '@yacrag/shared';
import { DEFAULT_EXCLUDE, included } from './folder.ts';
import { ensureOk, fetchWithRetry, readBodyLimited } from './http.ts';
import type { ConnectorLimits } from './limits.ts';
import { rulesOnce, type DomainRules } from './net-guard.ts';

export interface WebdavConfig {
  /** WebDAV address of the account, e.g. `https://cloud.example.org/remote.php/dav/files/<user>/`. */
  baseUrl: string;
  /** Start folder below `baseUrl`; empty = all of it. */
  path?: string;
  include?: string[];
  exclude?: string[];
  /** Base for citation links when the server has no own file view (not Nextcloud/ownCloud). */
  uriBase?: string;
}

export interface WebdavSecrets {
  username?: string;
  /** App password (Nextcloud, ownCloud) or the account's password (ILIAS). */
  password?: string;
}

/** One entry of a PROPFIND answer, with the properties of its 2xx propstat blocks. */
export interface DavEntry {
  href: string;
  collection: boolean;
  etag?: string;
  lastModified?: string;
  created?: string;
  size?: number;
  contentType?: string;
  /** `oc:fileid`: only Nextcloud and ownCloud (and Sciebo) send it. */
  fileId?: string;
  /** `oc:owner-display-name` (Nextcloud, ownCloud). */
  owner?: string;
}

/* ------------------------------------------------------------- XML ---- */

interface XmlNode {
  /** Local name; the prefix is dropped (`d:`, `D:`, `lp1:` all mean `DAV:` depending on the server). */
  name: string;
  children: XmlNode[];
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeEntities = (s: string) =>
  s.replace(/&(#[xX][0-9a-fA-F]+|#\d+|\w+);/g, (m, e: string) => {
    if (e.startsWith('#')) {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return ENTITIES[e] ?? m;
  });

const MAX_XML_DEPTH = 64;

/**
 * A small XML reader for PROPFIND answers: elements by local name, text, CDATA and the five built-in entities.
 * A DOCTYPE is refused, so no entity of the server is ever expanded.
 */
export function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: '#root', children: [], text: '' };
  const stack = [root];
  // A scanner with indexOf instead of one big regex: the answer comes from a remote server, and lazy patterns like
  // `<!\[CDATA\[[\s\S]*?\]\]>` retried at every `<` of an unterminated section are quadratic (ReDoS).
  const n = xml.length;
  const endOf = (marker: string, from: number) => {
    const at = xml.indexOf(marker, from);
    return at < 0 ? n : at;
  };
  let i = 0;
  while (i < n) {
    const top = stack[stack.length - 1]!;
    if (xml[i] !== '<') {
      const end = endOf('<', i);
      top.text += decodeEntities(xml.slice(i, end));
      i = end;
    } else if (xml.startsWith('<![CDATA[', i)) {
      const end = endOf(']]>', i + 9);
      top.text += xml.slice(i + 9, end);
      i = end + 3;
    } else if (xml.startsWith('<!--', i)) {
      i = endOf('-->', i + 4) + 3;
    } else if (xml.startsWith('<?', i)) {
      i = endOf('?>', i + 2) + 2;
    } else if (xml.startsWith('<!', i)) {
      throw new Error('DOCTYPE in der Antwort ist nicht erlaubt');
    } else {
      // Tag: up to the first `>` outside quoted attribute values.
      let end = i + 1;
      let quote = '';
      for (; end < n; end++) {
        const c = xml[end]!;
        if (quote) {
          if (c === quote) quote = '';
        } else if (c === '"' || c === "'") quote = c;
        else if (c === '>') break;
      }
      if (end >= n) break; // unterminated tag: nothing well-formed follows
      const inner = xml.slice(i + 1, end);
      i = end + 1; // every character is read once, also for a malformed tag
      const m = /^(\/?)(?:[A-Za-z_][\w.-]*:)?([A-Za-z_][\w.-]*)/.exec(inner);
      if (!m) continue; // not an element (e.g. `<1>`): skipped
      if (m[1]) {
        if (stack.length > 1) stack.pop();
        continue;
      }
      const node: XmlNode = { name: m[2]!, children: [], text: '' };
      top.children.push(node);
      if (!inner.endsWith('/')) {
        if (stack.length > MAX_XML_DEPTH) throw new Error('Antwort zu tief verschachtelt');
        stack.push(node);
      }
    }
  }
  return root;
}

const child = (n: XmlNode | undefined, name: string) => n?.children.find((c) => c.name === name);
const kids = (n: XmlNode | undefined, name: string) => n?.children.filter((c) => c.name === name) ?? [];
const normEtag = (e: string | undefined) => e?.replace(/^W\//, '').replace(/^"|"$/g, '') || undefined;

/** The entries of a `207 Multi-Status` answer. Entries without a 2xx propstat (404 for every property) are left out. */
export function parseMultistatus(xml: string): DavEntry[] {
  const ms = child(parseXml(xml), 'multistatus');
  if (!ms) throw new Error('keine WebDAV-Antwort (multistatus fehlt)');
  const out: DavEntry[] = [];
  for (const r of kids(ms, 'response')) {
    const href = child(r, 'href')?.text.trim();
    if (!href) continue;
    const props = new Map<string, XmlNode>();
    for (const ps of kids(r, 'propstat')) {
      if (!/\s2\d\d\b/.test(child(ps, 'status')?.text ?? '')) continue;
      for (const p of kids(ps, 'prop')) for (const c of p.children) props.set(c.name, c);
    }
    if (!props.size) continue;
    const t = (k: string) => props.get(k)?.text.trim() || undefined;
    const size = Number(t('getcontentlength'));
    out.push({
      href,
      collection: Boolean(child(props.get('resourcetype'), 'collection')),
      etag: normEtag(t('getetag')),
      lastModified: t('getlastmodified'),
      created: t('creationdate'),
      size: t('getcontentlength') !== undefined && Number.isFinite(size) ? size : undefined,
      contentType: t('getcontenttype'),
      fileId: t('fileid'),
      owner: t('owner-display-name'),
    });
  }
  return out;
}

/* ---------------------------------------------------------- Cursor ---- */

/** What one folder held at the last run: its ETag, the files that were handed on, its subfolders. */
interface DirState {
  e?: string;
  f: string[];
  d: string[];
}

interface DavCursor {
  v: 1;
  /** Hash of the settings that decide what is listed; another value means: list everything again. */
  cfg: string;
  /** The server changes a folder's ETag when anything below it changes (Nextcloud, ownCloud). */
  prop: boolean;
  /** Last run that read every folder (ms). */
  at: number;
  /** Folder path relative to the start folder ('' = start folder) → state. */
  dirs: Record<string, DirState>;
}

const encodeCursor = (c: DavCursor) => `z1:${gzipSync(JSON.stringify(c)).toString('base64')}`;
function decodeCursor(s: string | null): DavCursor | null {
  if (!s?.startsWith('z1:')) return null;
  try {
    const c = JSON.parse(gunzipSync(Buffer.from(s.slice(3), 'base64')).toString('utf8')) as DavCursor;
    return c?.v === 1 && c.dirs && typeof c.dirs === 'object' ? c : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------- Connector ---- */

const PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop>' +
  '<d:resourcetype/><d:getetag/><d:getlastmodified/><d:creationdate/><d:getcontentlength/><d:getcontenttype/>' +
  '<oc:fileid/><oc:owner-display-name/>' +
  '</d:prop></d:propfind>';

/** A folder listing may be larger than a document (thousands of entries). */
const MAX_LISTING_BYTES = 64 * 1024 * 1024;
/** Deepest folder level read below the start folder. */
const MAX_DIR_DEPTH = 50;
/** Even on servers with ETag propagation every folder is read again once a day. */
const RECHECK_MS = 24 * 60 * 60 * 1000;

class DavNotFoundError extends SourceUnreachableError {}

interface Listing {
  self: DavEntry;
  children: { entry: DavEntry; segs: string[] }[];
}

const iso = (d: string | undefined) => {
  const t = d ? Date.parse(d) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
};
const versionOf = (e: DavEntry) => e.etag ?? `${e.lastModified ?? ''}-${e.size ?? ''}`;
const sameSegs = (a: string[], b: string[]) => a.length === b.length && a.every((s, i) => s === b[i]);
const startsWith = (a: string[], prefix: string[]) => prefix.every((s, i) => a[i] === s);

/** Decoded, NFC-normalised path segments; null if a segment is not valid (bad escape, `.`/`..`, `/` or NUL inside). */
function decodeSegs(pathname: string): string[] | null {
  const out: string[] = [];
  for (const raw of pathname.split('/')) {
    if (!raw) continue;
    let s: string;
    try {
      s = decodeURIComponent(raw).normalize('NFC');
    } catch {
      return null;
    }
    if (s === '.' || s === '..' || s.includes('/') || s.includes('\0')) return null;
    out.push(s);
  }
  return out;
}

/**
 * Files from a WebDAV server: Nextcloud, ownCloud, Sciebo, ILIAS (`webdav.php`) and any other server that answers
 * PROPFIND. Lists the start folder with `Depth: 1` per folder and fetches files with GET; Basic auth with an app
 * password. On Nextcloud and ownCloud a folder whose ETag is unchanged since the last run is skipped with everything
 * below it. Mode `delta`: the cursor remembers per folder what was there, so the connector reports deletions itself;
 * a full run (cursor null) lists everything and the worker removes what was not listed.
 */
export class WebdavConnector implements Connector {
  readonly type = 'webdav' as const;
  readonly mode = 'delta' as const;
  private readonly origin: string;
  /** Path of the start folder (encoded, ending in `/`). */
  private readonly rootPath: string;
  /** Decoded segments of the start folder; every href must lie below them. */
  private readonly rootSegs: string[];
  private readonly auth: string;
  private readonly domains: () => Promise<DomainRules>;

  constructor(
    readonly id: string,
    private readonly cfg: WebdavConfig,
    secrets: WebdavSecrets,
    private readonly opts: ConnectorLimits = {},
  ) {
    let base: URL;
    try {
      base = new URL(cfg.baseUrl);
    } catch {
      throw new Error(`Ungültige WebDAV-Adresse: ${cfg.baseUrl}`);
    }
    const baseSegs = decodeSegs(base.pathname);
    const startSegs = decodeSegs((cfg.path ?? '').split('/').map(encodeURIComponent).join('/'));
    if (!baseSegs || !startSegs) throw new Error('Ungültiger WebDAV-Pfad');
    this.origin = base.origin;
    this.rootSegs = [...baseSegs, ...startSegs];
    this.rootPath = `/${this.rootSegs.map(encodeURIComponent).join('/')}${this.rootSegs.length ? '/' : ''}`;
    this.auth = `Basic ${Buffer.from(`${secrets.username ?? ''}:${secrets.password ?? ''}`).toString('base64')}`;
    this.domains = rulesOnce(opts.domains);
  }

  /** URL of a path relative to the start folder; folders end in `/`. */
  private url(rel: string[], dir: boolean) {
    return `${this.origin}${this.rootPath}${rel.map(encodeURIComponent).join('/')}${dir && rel.length ? '/' : ''}`;
  }

  /** Segments of an href relative to the start folder, or null if it lies elsewhere (other host, outside the folder). */
  private rel(href: string): string[] | null {
    let u: URL;
    try {
      u = new URL(href, `${this.origin}${this.rootPath}`);
    } catch {
      return null;
    }
    if (u.origin !== this.origin) return null;
    const segs = decodeSegs(u.pathname);
    if (!segs || segs.length < this.rootSegs.length || !startsWith(segs, this.rootSegs)) return null;
    return segs.slice(this.rootSegs.length);
  }

  /** Request with Basic auth; redirects are refused, so the password never goes to another address. */
  private async request(url: string, init: RequestInit): Promise<Response> {
    const res = await fetchWithRetry(
      url,
      {
        ...init,
        redirect: 'manual',
        headers: { Authorization: this.auth, ...(init.headers as Record<string, string>) },
      },
      { label: 'WebDAV', publicOnly: this.opts.publicOnly, domains: this.domains },
    );
    if ((res.status >= 300 && res.status < 400) || res.type === 'opaqueredirect') {
      await res.body?.cancel().catch(() => undefined);
      throw new SourceUnreachableError(
        `WebDAV: Weiterleitung${res.headers.get('location') ? ` nach ${res.headers.get('location')}` : ''} – bitte die WebDAV-Adresse direkt eintragen`,
      );
    }
    return res;
  }

  async propfind(url: string, depth: 0 | 1): Promise<DavEntry[]> {
    const res = await this.request(url, {
      method: 'PROPFIND',
      headers: { Depth: String(depth), 'Content-Type': 'application/xml; charset=utf-8' },
      body: PROPFIND_BODY,
    });
    if (res.status === 404) {
      await res.body?.cancel().catch(() => undefined);
      throw new DavNotFoundError(`WebDAV: nicht gefunden: ${decodeURI(new URL(url).pathname)}`);
    }
    await ensureOk(res, 'WebDAV');
    const xml = (await readBodyLimited(res, MAX_LISTING_BYTES, 'WebDAV-Ordnerliste')).toString('utf8');
    try {
      return parseMultistatus(xml);
    } catch (e) {
      throw new SourceUnreachableError(`WebDAV: ${(e as Error).message}`);
    }
  }

  /** A folder's listing split into itself and its direct children; refuses an answer that does not name the folder. */
  private async listDir(rel: string[], pre?: DavEntry[]): Promise<Listing> {
    const entries = pre ?? (await this.propfind(this.url(rel, true), 1));
    let self: DavEntry | undefined;
    const children: Listing['children'] = [];
    for (const entry of entries) {
      const segs = this.rel(entry.href);
      if (!segs) continue;
      if (sameSegs(segs, rel)) self = entry;
      else if (segs.length === rel.length + 1 && startsWith(segs, rel)) children.push({ entry, segs });
    }
    // Without its own entry the answer is about some other path (wrong user name in the address, a proxy page):
    // reading it as "empty" would delete every document.
    if (!self)
      throw new SourceUnreachableError(`WebDAV: Antwort passt nicht zur Adresse ${decodeURI(this.url(rel, true))}`);
    return { self, children };
  }

  /** A folder that an exclude pattern ending in `/**` covers as a whole is not read at all. */
  private pruned(path: string) {
    return [...DEFAULT_EXCLUDE, ...(this.cfg.exclude ?? [])].some(
      (g) => g.endsWith('/**') && globMatch(g, `${path}/\u0000`),
    );
  }

  private configHash() {
    const { baseUrl, path, include, exclude } = this.cfg;
    return createHash('sha1')
      .update(JSON.stringify([baseUrl, path ?? '', include ?? [], exclude ?? []]))
      .digest('hex')
      .slice(0, 16);
  }

  async *listChanges(cursor: string | null, opts: { full: boolean; signal?: AbortSignal }): AsyncIterable<ChangeEvent> {
    const old = opts.full ? null : decodeCursor(cursor);
    const cfg = this.configHash();
    const now = Date.now();
    const root = await this.listDir([]);
    const prop = Boolean(root.self.fileId);
    // Skipping needs: an earlier run with the same settings on a server that propagates ETags, read in full today.
    const skip = Boolean(old && old.cfg === cfg && old.prop && prop && now - old.at < RECHECK_MS);
    const dirs: Record<string, DirState> = {};
    const carry = (key: string) => {
      for (const [k, v] of Object.entries(old!.dirs))
        if (key === '' || k === key || k.startsWith(`${key}/`)) dirs[k] = v;
    };

    if (skip && root.self.etag && old!.dirs['']?.e === root.self.etag) {
      carry('');
    } else {
      const queue: { rel: string[]; pre?: Listing }[] = [{ rel: [], pre: root }];
      while (queue.length) {
        if (opts.signal?.aborted) throw new Error('Zeitlimit erreicht');
        const { rel, pre } = queue.pop()!;
        const key = rel.join('/');
        let listing = pre;
        if (!listing) {
          try {
            listing = await this.listDir(rel);
          } catch (e) {
            // Gone since its parent was read: keep what the last run knew, the next run sees the parent's change.
            if (e instanceof DavNotFoundError && old) {
              carry(key);
              continue;
            }
            throw e;
          }
        }
        const state: DirState = { f: [], d: [], ...(listing.self.etag ? { e: listing.self.etag } : {}) };
        for (const { entry, segs } of listing.children) {
          const name = segs[segs.length - 1]!;
          const path = segs.join('/');
          if (entry.collection) {
            if (this.pruned(path)) continue;
            state.d.push(name);
            if (skip && entry.etag && old!.dirs[path]?.e === entry.etag) carry(path);
            else if (segs.length <= MAX_DIR_DEPTH) queue.push({ rel: segs });
            continue;
          }
          if (!included(path, this.cfg.include, this.cfg.exclude)) continue;
          state.f.push(name);
          yield {
            op: 'upsert',
            ref: { externalId: path, hint: { href: new URL(entry.href, this.url(rel, true)).toString(), entry } },
            version: versionOf(entry),
          };
        }
        dirs[key] = state;
      }
    }

    // Deletions: every file the last run handed on that is not in any folder now.
    if (old) {
      const ids = (d: Record<string, DirState>) =>
        Object.entries(d).flatMap(([k, v]) => v.f.map((f) => (k ? `${k}/${f}` : f)));
      const present = new Set(ids(dirs));
      for (const id of ids(old.dirs)) if (!present.has(id)) yield { op: 'delete', ref: { externalId: id } };
    }
    yield { op: 'cursor', cursor: encodeCursor({ v: 1, cfg, prop, at: skip ? old!.at : now, dirs }) };
  }

  async fetchDocument(ref: SourceRef): Promise<RawDocument> {
    const segs = decodeSegs(ref.externalId.split('/').map(encodeURIComponent).join('/'));
    if (!segs?.length) throw new Error(`WebDAV: ungültige Dokument-ID ${ref.externalId}`);
    const hint = ref.hint as { href?: string; entry?: DavEntry } | undefined;
    // The listing's href keeps the server's own spelling of the name (NFD from macOS clients); it must name this file.
    const url = hint?.href && sameSegs(this.rel(hint.href) ?? [], segs) ? hint.href : this.url(segs, false);
    let entry = hint?.entry;
    if (!entry) {
      entry = (await this.propfind(url, 0)).find((e) => sameSegs(this.rel(e.href) ?? [], segs));
      if (!entry || entry.collection) throw new Error(`WebDAV: ${ref.externalId} ist keine Datei`);
    }
    const res = await this.request(url, { method: 'GET' });
    await ensureOk(res, 'WebDAV');
    const body = await readBodyLimited(res, this.opts.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES, 'WebDAV');
    const folder = segs.slice(0, -1).join('/');
    return {
      externalId: ref.externalId,
      uri: this.citationUri(segs, url, entry),
      path: ref.externalId,
      name: segs[segs.length - 1]!,
      body,
      mimeType: entry.contentType || res.headers.get('content-type') || undefined,
      version: versionOf(entry),
      timestamp: iso(entry.lastModified),
      createdAt: iso(entry.created),
      author: entry.owner ? [{ name: entry.owner }] : [],
      ...(folder ? { metatags: { folder } } : {}),
    };
  }

  /**
   * Link for citations (A08): Nextcloud/ownCloud open the file in their own view (`index.php/f/<fileid>`, works with
   * and without pretty URLs); else `uriBase` + path; else the WebDAV address itself (the browser asks for a login).
   */
  private citationUri(segs: string[], url: string, entry: DavEntry) {
    const remote = this.rootPath.indexOf('/remote.php/');
    if (entry.fileId && remote >= 0 && /^\d+$/.test(entry.fileId))
      return `${this.origin}${this.rootPath.slice(0, remote)}/index.php/f/${entry.fileId}`;
    if (this.cfg.uriBase)
      return `${withoutTrailingSlashes(this.cfg.uriBase)}/${segs.map(encodeURIComponent).join('/')}`;
    return url;
  }

  async test() {
    try {
      const { self, children } = await this.listDir([]);
      const folders = children.filter((c) => c.entry.collection).length;
      const files = children.length - folders;
      const nc = self.fileId ? ' Nextcloud/ownCloud erkannt: unveränderte Ordner werden beim Sync übersprungen.' : '';
      return { ok: true, message: `Startordner erreichbar: ${folders} Ordner, ${files} Dateien direkt darin.${nc}` };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }
}
