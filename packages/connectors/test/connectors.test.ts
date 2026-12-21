import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChangeEvent, Storage } from '@yacrag/core';
import {
  FolderConnector,
  StoragePrefixConnector,
  WebConnector,
  copyKeys,
  decodeId,
  encodeId,
  included,
  pageDate,
  parseRobots,
  pushKeys,
} from '../src/index.ts';

const collect = async (it: AsyncIterable<ChangeEvent>) => {
  const out: ChangeEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
};
const ids = (evs: ChangeEvent[]) => evs.flatMap((e) => (e.op === 'upsert' ? [e.ref.externalId] : [])).sort();

describe('folder connector (G2, Obsidian)', () => {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'kb-folder-'));
    await mkdir(join(root, 'notes'), { recursive: true });
    await mkdir(join(root, '.obsidian'), { recursive: true });
    await writeFile(join(root, 'notes', 'a.md'), '# A\n\nText');
    await writeFile(join(root, 'b.txt'), 'B');
    await writeFile(join(root, '.obsidian', 'workspace.json'), '{}');
    await writeFile(join(root, '~$lock.docx'), 'x');
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  it('lists files, skips vault config and lock files', async () => {
    const c = new FolderConnector('f1', { path: root, obsidian: true });
    expect(ids(await collect(c.listChanges(null, { full: true })))).toEqual(['b.txt', 'notes/a.md']);
  });

  it('respects include patterns and reads documents', async () => {
    const c = new FolderConnector('f1', { path: root, include: ['**/*.md'] });
    const evs = await collect(c.listChanges(null, { full: true }));
    expect(ids(evs)).toEqual(['notes/a.md']);
    const doc = await c.fetchDocument({ externalId: 'notes/a.md' });
    expect(doc.body.toString()).toContain('# A');
    expect(doc.version).toBeTruthy();
    expect(included('x/y.md', ['**/*.md'], ['x/**'])).toBe(false);
  });

  it('refuses paths outside the root', async () => {
    const c = new FolderConnector('f1', { path: root });
    await expect(c.fetchDocument({ externalId: '../../etc/passwd' })).rejects.toThrow();
  });
});

describe('push storage layout (FR-CON-16)', () => {
  it('encodes any external ID into one key segment', () => {
    for (const id of ['a/b/c.pdf', 'ä ö ü?#', 'x'.repeat(300)]) expect(decodeId(encodeId(id))).toBe(id);
    expect(pushKeys('api/ws1', 'a/b.pdf').file).toMatch(/^api\/ws1\/[A-Za-z0-9_-]+\/file$/);
  });

  it('keeps copies under copies/<id>/, hashing IDs too long for an S3 key', () => {
    const short = copyKeys('c1', 'https://example.org/a?b=1');
    expect(decodeId(short.segment)).toBe('https://example.org/a?b=1');
    expect(short.file).toBe(`copies/c1/${short.segment}/file`);
    expect(short.meta).toBe(`copies/c1/${short.segment}/meta.json`);
    const long = copyKeys('c1', `https://example.org/${'x'.repeat(2000)}`);
    expect(long.segment).toMatch(/^=[0-9a-f]{64}$/);
    expect(Buffer.byteLength(long.file)).toBeLessThan(1024);
  });

  it('lists and reads pushed documents with metadata', async () => {
    const keys = pushKeys('api/ws1', 'hr/urlaub.md');
    const objects = new Map<string, { body: Buffer; etag: string }>([
      [keys.file, { body: Buffer.from('# Urlaub'), etag: 'e1' }],
      [
        keys.meta,
        {
          body: Buffer.from(JSON.stringify({ name: 'urlaub.md', title: 'Urlaub', tags: ['HR'], owner: 'HR' })),
          etag: 'm1',
        },
      ],
    ]);
    const fake = {
      async *list(prefix: string) {
        for (const [key, o] of objects) if (key.startsWith(prefix)) yield { key, etag: o.etag, size: o.body.length };
      },
      async get(key: string) {
        const o = objects.get(key);
        return o ? { body: o.body, etag: o.etag, contentType: undefined } : null;
      },
      async getText(key: string) {
        return objects.get(key)?.body.toString('utf8') ?? null;
      },
    } as unknown as Storage;
    const c = new StoragePrefixConnector('api-ws1', 'api', fake, 'api/ws1', (id) => `api://ws1/${id}`);
    const evs = await collect(c.listChanges(null, { full: true }));
    expect(ids(evs)).toEqual(['hr/urlaub.md']);
    const doc = await c.fetchDocument({ externalId: 'hr/urlaub.md' });
    expect(doc).toMatchObject({ title: 'Urlaub', uri: 'api://ws1/hr/urlaub.md', sourceTags: ['HR'] });
    expect(doc.metatags).toMatchObject({ owner: 'HR' });
  });
});

describe('web connector (FR-CON-05)', () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    server = createServer((req, res) => {
      const pages: Record<string, [string, string]> = {
        '/robots.txt': ['text/plain', 'User-agent: *\nDisallow: /intern/\n'],
        '/': [
          'text/html',
          '<html><head><title>Start</title></head><body><a href="/a">A</a> <a href="/intern/x">X</a> <a href="https://other.example/">ext</a></body></html>',
        ],
        '/a': [
          'text/html',
          '<html><head><title>Seite A</title></head><body><p>Inhalt A</p><a href="/b">B</a></body></html>',
        ],
        '/b': ['text/html', '<html><head><title>Seite B</title></head><body>Inhalt B</body></html>'],
        '/intern/x': ['text/html', '<html><body>geheim</body></html>'],
        '/news': [
          'text/html',
          '<html><body><main><a href="/news/eins">1</a> <a href="/news?start=1">weiter</a></main></body></html>',
        ],
        '/news?start=1': ['text/html', '<html><body><main><a href="/news/zwei">2</a></main></body></html>'],
        '/news/eins': [
          'text/html',
          '<html><body><main><time datetime="2026-11-25T12:58:03+01:00">25. November</time>Eins</main></body></html>',
        ],
        '/news/zwei': ['text/html', '<html><body><main>Zwei</main></body></html>'],
        '/flaky': [
          'text/html',
          '<html><body><a href="/a">A</a> <a href="/err">E</a> <a href="/gone">G</a></body></html>',
        ],
      };
      if (req.url === '/err') return res.writeHead(500).end('kaputt');
      // Like example.com: no /sitemap.xml, robots.txt names a sitemap index.
      const host = `http://${req.headers.host}`;
      if (req.url === '/robots.txt')
        return res
          .writeHead(200, { 'content-type': 'text/plain' })
          .end(`User-agent: *\nDisallow: /intern/\nSitemap: ${host}/sitemap-index.xml\n`);
      if (req.url === '/sitemap-index.xml')
        return res
          .writeHead(200, { 'content-type': 'application/xml' })
          .end(`<sitemapindex><sitemap><loc>${host}/sitemap-0.xml</loc></sitemap></sitemapindex>`);
      if (req.url === '/sitemap-0.xml')
        return res
          .writeHead(200, { 'content-type': 'application/xml' })
          .end(
            `<urlset><url><loc>${host}/a</loc></url><url><loc>${host}/b</loc></url><url><loc>${host}/intern/x</loc></url></urlset>`,
          );
      const p = pages[req.url ?? ''];
      if (!p) return res.writeHead(404).end();
      res.writeHead(200, { 'content-type': p[0] }).end(p[1]);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('crawls within the site, honours robots.txt', async () => {
    const c = new WebConnector('w1', { startUrl: `${base}/`, mode: 'crawl', depth: 3, maxPages: 20, delayMs: 0 });
    const found = ids(await collect(c.listChanges(null, { full: true })));
    expect(found).toEqual([`${base}/`, `${base}/a`, `${base}/b`].sort());
    const doc = await c.fetchDocument({ externalId: `${base}/a` });
    expect(doc.body.toString()).toContain('Inhalt A');
  });

  it('follows overview pages without indexing them, dates pages by their own markup', async () => {
    const c = new WebConnector('w2', {
      startUrl: `${base}/news`,
      mode: 'crawl',
      depth: 3,
      delayMs: 0,
      include: ['/news/**'],
      followOnly: ['/news'],
    });
    const found = ids(await collect(c.listChanges(null, { full: true })));
    expect(found).toEqual([`${base}/news/eins`, `${base}/news/zwei`]);
    const doc = await c.fetchDocument({ externalId: `${base}/news/eins` });
    expect(doc.timestamp).toBe('2026-11-25T11:58:03.000Z');
  });

  it('keeps pages that fail to load, drops pages that are gone', async () => {
    const c = new WebConnector('w3', { startUrl: `${base}/flaky`, mode: 'crawl', depth: 1, delayMs: 0 });
    const evs = await collect(c.listChanges(null, { full: true }));
    expect(ids(evs)).toEqual([`${base}/a`, `${base}/flaky`]);
    // 500 → keep (the sync must not delete it); 404 → not listed (a full run deletes it).
    expect(evs.filter((e) => e.op === 'keep').map((e) => (e.op === 'keep' ? e.ref.externalId : ''))).toEqual([
      `${base}/err`,
    ]);
  });

  it('finds the sitemap of a site through robots.txt when /sitemap.xml is missing', async () => {
    const c = new WebConnector('w4', { startUrl: `${base}/`, mode: 'sitemap', delayMs: 0 });
    expect(ids(await collect(c.listChanges(null, { full: true })))).toEqual([`${base}/a`, `${base}/b`]);
  });

  it('reads the page date from meta tags before <time>', () => {
    expect(
      pageDate(
        '<meta property="article:published_time" content="2025-01-02T10:00:00Z"><main><time datetime="2020-01-01">x</time></main>',
      ),
    ).toBe('2025-01-02T10:00:00.000Z');
    expect(pageDate('<main>ohne Datum</main>')).toBeUndefined();
  });

  it('parses robots groups', () => {
    const allowed = parseRobots(
      'User-agent: other\nDisallow: /\n\nUser-agent: *\nDisallow: /private\nAllow: /private/ok',
    );
    expect(allowed('/public')).toBe(true);
    expect(allowed('/private/x')).toBe(false);
    expect(allowed('/private/ok')).toBe(true);
  });

  it('obeys robots groups for the current and the old crawler name', () => {
    for (const agent of ['yacRag-Crawler', 'KB-Crawler']) {
      const allowed = parseRobots(`User-agent: ${agent}\nDisallow: /\n\nUser-agent: *\nAllow: /`);
      expect(allowed('/page')).toBe(false);
    }
  });
});
