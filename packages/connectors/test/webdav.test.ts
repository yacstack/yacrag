import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SourceUnreachableError, type ChangeEvent } from '@yacrag/core';
import { WebdavConnector, parseMultistatus, type WebdavConfig } from '../src/webdav.ts';

/* A small WebDAV server: a tree of folders and files below a prefix, in Nextcloud style (oc:fileid, folder ETags
   change with anything below) or in generic style (Apache/ILIAS: `lp1:` prefix, no file IDs, folder ETags fixed). */

interface Node {
  dir: boolean;
  etag: string;
  body?: string;
  fileid: number;
  mtime: string;
}

const USER = 'svc';
const PASS = 'app-pass-123';
let server: Server;
let origin = '';
let style: 'nextcloud' | 'generic' = 'nextcloud';
let prefix = '/remote.php/dav/files/svc';
let tree = new Map<string, Node>();
let nextId = 100;
let tick = 0;
const calls: { method: string; path: string; auth?: string }[] = [];
/** Overrides for one path: a status (e.g. 301, 401) instead of the normal answer. */
const special = new Map<string, { status: number; headers?: Record<string, string>; body?: string }>();

const enc = (path: string) => path.split('/').map(encodeURIComponent).join('/');
const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

function touch(path: string) {
  tick++;
  const n = tree.get(path);
  if (n) n.etag = `e${tick}`;
  if (style === 'nextcloud' && path !== '') touch(parentOf(path));
}
function mkdir(path: string) {
  tree.set(path, {
    dir: true,
    etag: `e${++tick}`,
    fileid: nextId++,
    mtime: new Date(Date.UTC(2026, 0, 1)).toUTCString(),
  });
  if (path !== '') touch(parentOf(path));
}
function put(path: string, body: string) {
  const old = tree.get(path);
  tree.set(path, {
    dir: false,
    etag: `e${++tick}`,
    body,
    fileid: old?.fileid ?? nextId++,
    mtime: new Date(Date.UTC(2026, 0, 2)).toUTCString(),
  });
  touch(parentOf(path));
}
function remove(path: string) {
  for (const k of [...tree.keys()]) if (k === path || k.startsWith(`${path}/`)) tree.delete(k);
  touch(parentOf(path));
}

function propXml(path: string, n: Node) {
  const href = `${prefix}/${path ? enc(path) : ''}${n.dir && path ? '/' : ''}`;
  if (style === 'nextcloud') {
    return `<d:response><d:href>${href}</d:href><d:propstat><d:prop>
      <d:resourcetype>${n.dir ? '<d:collection/>' : ''}</d:resourcetype><d:getetag>&quot;${n.etag}&quot;</d:getetag>
      <d:getlastmodified>${n.mtime}</d:getlastmodified>${n.dir ? '' : `<d:getcontentlength>${Buffer.byteLength(n.body ?? '')}</d:getcontentlength><d:getcontenttype>text/markdown</d:getcontenttype>`}
      <oc:fileid>${n.fileid}</oc:fileid><oc:owner-display-name>Ada Lovelace</oc:owner-display-name>
      </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
      <d:propstat><d:prop><d:creationdate/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response>`;
  }
  return `<D:response xmlns:lp1="DAV:"><D:href>${href}</D:href><D:propstat><D:prop>
    <lp1:resourcetype>${n.dir ? '<D:collection/>' : ''}</lp1:resourcetype><lp1:getetag>"${n.etag}"</lp1:getetag>
    <lp1:getlastmodified>${n.mtime}</lp1:getlastmodified>${n.dir ? '' : `<lp1:getcontentlength>${Buffer.byteLength(n.body ?? '')}</lp1:getcontentlength>`}
    </D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
}

function multistatus(inner: string) {
  return style === 'nextcloud'
    ? `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:s="http://sabredav.org/ns">${inner}</d:multistatus>`
    : `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${inner}</D:multistatus>`;
}

function handle(req: IncomingMessage, res: import('node:http').ServerResponse) {
  const url = new URL(req.url ?? '/', origin);
  calls.push({ method: req.method ?? '', path: decodeURIComponent(url.pathname), auth: req.headers.authorization });
  const sp = special.get(decodeURIComponent(url.pathname));
  if (sp) {
    res.writeHead(sp.status, sp.headers);
    res.end(sp.body ?? '');
    return;
  }
  if (req.headers.authorization !== `Basic ${Buffer.from(`${USER}:${PASS}`).toString('base64')}`) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' });
    res.end();
    return;
  }
  if (!url.pathname.startsWith(`${prefix}/`) && url.pathname !== prefix) {
    res.writeHead(404);
    res.end();
    return;
  }
  // Names compared byte for byte, as most servers do: an NFC address does not find an NFD name.
  const path = decodeURIComponent(url.pathname.slice(prefix.length)).replace(/^\/|\/$/g, '');
  const n = tree.get(path);
  if (!n) {
    res.writeHead(404);
    res.end();
    return;
  }
  if (req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/markdown' });
    res.end(n.body ?? '');
    return;
  }
  if (req.method === 'PROPFIND') {
    let inner = propXml(path, n);
    if (n.dir && req.headers.depth === '1') {
      for (const [k, c] of tree) if (k !== path && parentOf(k) === path) inner += propXml(k, c);
    }
    res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(multistatus(inner));
    return;
  }
  res.writeHead(405);
  res.end();
}

function setup(s: 'nextcloud' | 'generic') {
  style = s;
  prefix = s === 'nextcloud' ? '/remote.php/dav/files/svc' : '/webdav.php/client/ref_1';
  tree = new Map();
  tick = 0;
  calls.length = 0;
  special.clear();
  tree.set('', { dir: true, etag: 'e0', fileid: 1, mtime: new Date(0).toUTCString() });
  mkdir('Lehre');
  mkdir('Lehre/Kurs A');
  put('Lehre/Kurs A/skript.md', '# Skript A');
  put('Lehre/Kurs A/notizen.tmp', 'x');
  mkdir('Lehre/Kurs B');
  put('Lehre/Kurs B/plan.md', '# Plan B');
  mkdir('Lehre/Archiv');
  put('Lehre/Archiv/alt.md', '# Alt');
  put('Lehre/readme.md', '# Lehre');
  mkdir('Verwaltung');
  put('Verwaltung/geheim.md', '# nicht im Startordner');
}

const cfg = (extra: Partial<WebdavConfig> = {}): WebdavConfig => ({
  baseUrl: `${origin}${prefix}/`,
  path: 'Lehre',
  exclude: ['**/Archiv/**', '**/*.tmp'],
  ...extra,
});
const connector = (extra: Partial<WebdavConfig> = {}, secrets = { username: USER, password: PASS }) =>
  new WebdavConnector('c1', cfg(extra), secrets);

async function run(conn: WebdavConnector, cursor: string | null, full = false) {
  const events: ChangeEvent[] = [];
  for await (const ev of conn.listChanges(cursor, { full })) events.push(ev);
  const next = events.find((e) => e.op === 'cursor') as { cursor: string } | undefined;
  const ids = (op: string) =>
    events
      .filter((e) => e.op === op)
      .map((e) => (e as { ref: { externalId: string } }).ref.externalId)
      .sort();
  return { events, cursor: next?.cursor ?? null, upserts: ids('upsert'), deletes: ids('delete') };
}
const propfinds = () => calls.filter((c) => c.method === 'PROPFIND').map((c) => c.path.slice(prefix.length));

beforeAll(async () => {
  server = createServer(handle);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('parseMultistatus', () => {
  it('reads any prefix, entities, CDATA and skips 404 propstats and entries without a 2xx propstat', () => {
    const xml = `<?xml version="1.0"?><!-- c --><multistatus xmlns="DAV:" xmlns:z="DAV:">
      <response><href>/dav/a%20%26%20b.pdf</href><propstat><prop><z:getetag>W/"abc"</z:getetag>
        <getcontentlength>12</getcontentlength><resourcetype/><displayname><![CDATA[a & b]]></displayname></prop>
        <status>HTTP/1.1 200 OK</status></propstat></response>
      <response><href>/dav/gone/</href><status>HTTP/1.1 404 Not Found</status></response>
      <response><href>/dav/dir/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>
    </multistatus>`;
    expect(parseMultistatus(xml)).toEqual([
      {
        href: '/dav/a%20%26%20b.pdf',
        collection: false,
        etag: 'abc',
        size: 12,
        lastModified: undefined,
        created: undefined,
        contentType: undefined,
        fileId: undefined,
        owner: undefined,
      },
      {
        href: '/dav/dir/',
        collection: true,
        etag: undefined,
        size: undefined,
        lastModified: undefined,
        created: undefined,
        contentType: undefined,
        fileId: undefined,
        owner: undefined,
      },
    ]);
  });

  it('refuses a DOCTYPE and an answer without multistatus', () => {
    expect(() => parseMultistatus('<!DOCTYPE x [<!ENTITY a "b">]><multistatus xmlns="DAV:"/>')).toThrow('DOCTYPE');
    expect(() => parseMultistatus('<html><body>Login</body></html>')).toThrow('multistatus');
  });
});

describe('WebdavConnector (Nextcloud style)', () => {
  beforeEach(() => setup('nextcloud'));

  it('lists the start folder recursively with filters, prunes excluded folders, sends Basic auth', async () => {
    const r = await run(connector(), null);
    expect(r.upserts).toEqual(['Kurs A/skript.md', 'Kurs B/plan.md', 'readme.md']);
    expect(r.deletes).toEqual([]);
    expect(propfinds()).not.toContain('/Lehre/Archiv/');
    expect(propfinds().some((p) => p.startsWith('/Verwaltung'))).toBe(false);
    expect(calls.every((c) => c.auth?.startsWith('Basic '))).toBe(true);
    expect(r.cursor).toMatch(/^z1:/);
  });

  it('skips everything when the start folder ETag is unchanged', async () => {
    const first = await run(connector(), null);
    calls.length = 0;
    const second = await run(connector(), first.cursor);
    expect(second.upserts).toEqual([]);
    expect(second.deletes).toEqual([]);
    expect(propfinds()).toEqual(['/Lehre/']);
  });

  it('reads only changed folders and reports deleted files and folders itself', async () => {
    const first = await run(connector(), null);
    put('Lehre/Kurs A/neu.md', '# Neu');
    remove('Lehre/Kurs B');
    calls.length = 0;
    const second = await run(connector(), first.cursor);
    // Kurs A changed: listed again (the worker skips unchanged versions); Kurs B is gone.
    expect(second.upserts).toEqual(['Kurs A/neu.md', 'Kurs A/skript.md', 'readme.md']);
    expect(second.deletes).toEqual(['Kurs B/plan.md']);
    expect(propfinds().sort()).toEqual(['/Lehre/', '/Lehre/Kurs A/']);

    // An untouched folder stays skipped, and its files are not deleted.
    put('Lehre/readme.md', '# Lehre 2');
    calls.length = 0;
    const third = await run(connector(), second.cursor);
    expect(third.upserts).toEqual(['readme.md']);
    expect(third.deletes).toEqual([]);
    expect(propfinds()).toEqual(['/Lehre/']);
  });

  it('lists everything again when the settings change and deletes what is now excluded', async () => {
    const first = await run(connector(), null);
    const second = await run(connector({ exclude: ['**/Archiv/**', '**/*.tmp', 'Kurs B/**'] }), first.cursor);
    expect(second.upserts).toEqual(['Kurs A/skript.md', 'readme.md']);
    expect(second.deletes).toEqual(['Kurs B/plan.md']);
  });

  it('a full run lists everything and reports no deletions (the worker sweeps)', async () => {
    const first = await run(connector(), null);
    remove('Lehre/Kurs B');
    const full = await run(connector(), first.cursor, true);
    expect(full.upserts).toEqual(['Kurs A/skript.md', 'readme.md']);
    expect(full.deletes).toEqual([]);
  });

  it('fetches a file with its metadata and a Nextcloud link', async () => {
    const conn = connector();
    const r = await run(conn, null);
    const ev = r.events.find((e) => e.op === 'upsert' && e.ref.externalId === 'Kurs A/skript.md') as Extract<
      ChangeEvent,
      { op: 'upsert' }
    >;
    const doc = await conn.fetchDocument(ev.ref);
    expect(doc.body.toString()).toBe('# Skript A');
    expect(doc.name).toBe('skript.md');
    expect(doc.path).toBe('Kurs A/skript.md');
    expect(doc.uri).toBe(`${origin}/index.php/f/${tree.get('Lehre/Kurs A/skript.md')!.fileid}`);
    expect(doc.author).toEqual([{ name: 'Ada Lovelace' }]);
    expect(doc.version).toBe(ev.version);
    expect(doc.timestamp).toBe('2026-01-02T00:00:00.000Z');
    // Without a hint: PROPFIND Depth 0 first.
    const again = await conn.fetchDocument({ externalId: 'Kurs A/skript.md' });
    expect(again.body.toString()).toBe('# Skript A');
  });

  it('keeps the server spelling of decomposed (NFD) names and uses NFC IDs', async () => {
    const nfd = 'Lehre/U\u0308bung.md';
    tree.set(nfd, { dir: false, etag: 'eu', body: '# Übung', fileid: 999, mtime: new Date(0).toUTCString() });
    const conn = connector();
    const r = await run(conn, null);
    const ev = r.events.find((e) => e.op === 'upsert' && e.ref.externalId === 'Übung.md'.normalize('NFC')) as Extract<
      ChangeEvent,
      { op: 'upsert' }
    >;
    expect(ev).toBeDefined();
    expect((await conn.fetchDocument(ev.ref)).body.toString()).toBe('# Übung');
  });

  it('refuses redirects without following them (the password stays here)', async () => {
    special.set(`${prefix}/Lehre/`, { status: 301, headers: { Location: 'https://elsewhere.example/dav/' } });
    await expect(run(connector(), null)).rejects.toThrow('Weiterleitung');
    expect(calls.length).toBe(1);
  });

  it('wrong password: unreachable with re-auth, never an empty listing', async () => {
    const err = await run(connector({}, { username: USER, password: 'wrong' }), null).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceUnreachableError);
    expect((err as SourceUnreachableError).reauth).toBe(true);
  });

  it('an answer about another path (wrong user in the address) is an error, not an empty folder', async () => {
    special.set(`${prefix}/Lehre/`, {
      status: 207,
      body: '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/remote.php/dav/files/other/Lehre/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>',
    });
    await expect(run(connector(), null)).rejects.toThrow('passt nicht');
  });

  it('ignores hrefs outside the start folder and on other hosts', async () => {
    special.set(`${prefix}/Lehre/`, {
      status: 207,
      body: `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">
        <d:response><d:href>${prefix}/Lehre/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
        <d:response><d:href>${prefix}/Verwaltung/geheim.md</d:href><d:propstat><d:prop><d:getetag>x</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
        <d:response><d:href>https://evil.example${prefix}/Lehre/x.md</d:href><d:propstat><d:prop><d:getetag>x</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
        <d:response><d:href>${prefix}/Lehre/%2E%2E/Verwaltung/geheim.md</d:href><d:propstat><d:prop><d:getetag>x</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
        <d:response><d:href>${prefix}/Lehre/ok.md</d:href><d:propstat><d:prop><d:getetag>x</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
      </d:multistatus>`,
    });
    const r = await run(connector(), null);
    expect(r.upserts).toEqual(['ok.md']);
  });

  it('test() reports the start folder and the Nextcloud mode', async () => {
    const t = await connector().test();
    expect(t.ok).toBe(true);
    expect(t.message).toContain('Nextcloud');
    expect((await connector({ path: 'Fehlt' }).test()).ok).toBe(false);
  });
});

describe('WebdavConnector (generic server, e.g. ILIAS or Apache)', () => {
  beforeEach(() => setup('generic'));

  it('reads every folder each run (no ETag propagation) and still reports deletions', async () => {
    const first = await run(connector(), null);
    expect(first.upserts).toEqual(['Kurs A/skript.md', 'Kurs B/plan.md', 'readme.md']);
    remove('Lehre/Kurs B/plan.md');
    calls.length = 0;
    const second = await run(connector(), first.cursor);
    expect(propfinds().sort()).toEqual(['/Lehre/', '/Lehre/Kurs A/', '/Lehre/Kurs B/']);
    expect(second.deletes).toEqual(['Kurs B/plan.md']);
  });

  it('links to uriBase + path, else to the WebDAV address', async () => {
    const withBase = connector({ uriBase: 'https://files.example/lehre/' });
    const doc = await withBase.fetchDocument({ externalId: 'Kurs A/skript.md' });
    expect(doc.uri).toBe('https://files.example/lehre/Kurs%20A/skript.md');
    const plain = await connector().fetchDocument({ externalId: 'Kurs A/skript.md' });
    expect(plain.uri).toBe(`${origin}${prefix}/Lehre/Kurs%20A/skript.md`);
    expect(plain.author).toEqual([]);
  });
});
