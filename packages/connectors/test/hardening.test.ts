import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DocumentTooLargeError, type ChangeEvent } from '@yacrag/core';
import {
  FolderConnector,
  GitConnector,
  S3Connector,
  WebConnector,
  pageDate,
  parseRobots,
  robotsRuleMatches,
} from '../src/index.ts';

const collect = async (it: AsyncIterable<ChangeEvent>) => {
  const out: ChangeEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
};
const ids = (evs: ChangeEvent[]) => evs.flatMap((e) => (e.op === 'upsert' ? [e.ref.externalId] : [])).sort();

describe('robots.txt matching (ReDoS)', () => {
  it('the pathological rule finishes at once', () => {
    const rule = `/${'*a'.repeat(12)}*b`;
    const t = performance.now();
    expect(robotsRuleMatches(rule, `/${'a'.repeat(40)}`)).toBe(false);
    expect(parseRobots(`User-agent: *\nDisallow: ${rule}`)(`/${'a'.repeat(4000)}`)).toBe(true);
    expect(performance.now() - t).toBeLessThan(50);
  });

  it('matches like the old regex translation', () => {
    const old = (rule: string, path: string) =>
      new RegExp(
        `^${rule
          .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
          .replace(/\*/g, '.*')
          .replace(/\\\$$/, '$')}`,
      ).test(path);
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    const pick = (abc: string, max: number) => Array.from({ length: rnd(max) }, () => abc[rnd(abc.length)]).join('');
    for (let i = 0; i < 20_000; i++) {
      const rule = `/${pick('ab*$.', 6)}`;
      const path = `/${pick('ab$.', 8)}`;
      expect(robotsRuleMatches(rule, path), `${rule} ${path}`).toBe(old(rule, path));
    }
    expect(robotsRuleMatches('/*.pdf$', '/a/b.pdf')).toBe(true);
    expect(robotsRuleMatches('/*.pdf$', '/a/b.pdf?x')).toBe(false);
    expect(robotsRuleMatches('/fish*', '/fish.html')).toBe(true);
  });

  it('caps rule length and count', () => {
    const many = Array.from({ length: 600 }, (_, i) => `Disallow: /r${i}/`).join('\n');
    const allowed = parseRobots(`User-agent: *\n${many}\nDisallow: /${'x'.repeat(600)}`);
    expect(allowed('/r0/')).toBe(false);
    expect(allowed('/r599/')).toBe(true); // beyond the cap of 500 rules
    expect(allowed(`/${'x'.repeat(600)}`)).toBe(true); // rule too long, ignored
  });
});

describe('HTML scanning in the web connector (ReDoS)', () => {
  it('pageDate stays fast on crafted HTML', () => {
    const t = performance.now();
    expect(pageDate('<meta '.repeat(40_000))).toBeUndefined();
    expect(pageDate(`<meta property="x"${' '.repeat(240_000)}`)).toBeUndefined();
    expect(pageDate('<main'.repeat(48_000))).toBeUndefined();
    expect(pageDate('<time '.repeat(40_000))).toBeUndefined();
    expect(performance.now() - t).toBeLessThan(500);
    expect(pageDate('<meta itemprop="dateModified" content="2024-05-01">')).toBe('2024-05-01T00:00:00.000Z');
  });
});

describe('web connector limits', () => {
  let server: Server;
  let base: string;
  let inFlight = 0;
  let maxInFlight = 0;
  let subFetches = 0;
  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = req.url ?? '';
      if (url === '/robots.txt') return res.writeHead(404).end();
      if (url === '/big-declared')
        return res.writeHead(200, { 'content-type': 'text/html', 'content-length': '5000' }).end('x'.repeat(5000));
      if (url === '/big-chunked') {
        // No Content-Length: the limit has to stop the stream itself.
        res.writeHead(200, { 'content-type': 'text/html' });
        let n = 0;
        const iv = setInterval(() => {
          if (n++ > 100 || res.destroyed) return (clearInterval(iv), res.end());
          res.write('y'.repeat(500));
        }, 1);
        return;
      }
      if (url === '/small')
        return res.writeHead(200, { 'content-type': 'text/html' }).end('<html><body>klein</body></html>');
      if (url === '/sitemap.xml') {
        const subs = Array.from({ length: 80 }, (_, i) => `<sitemap><loc>${base}/sm-${i}.xml</loc></sitemap>`).join('');
        return res
          .writeHead(200, { 'content-type': 'application/xml' })
          .end(`<sitemapindex>${subs}<sitemap><loc>https://evil.example/x.xml</loc></sitemap></sitemapindex>`);
      }
      if (url.startsWith('/sm-')) {
        subFetches++;
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        return setTimeout(() => {
          inFlight--;
          res
            .writeHead(200, { 'content-type': 'application/xml' })
            .end(`<urlset><url><loc>${base}/p${url}</loc></url></urlset>`);
        }, 5);
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('refuses a page over the limit by Content-Length and by streamed size', async () => {
    const c = new WebConnector('w', { startUrl: `${base}/small`, delayMs: 0 }, { maxDocumentBytes: 1000 });
    await expect(c.fetchDocument({ externalId: `${base}/big-declared` })).rejects.toBeInstanceOf(DocumentTooLargeError);
    await expect(c.fetchDocument({ externalId: `${base}/big-chunked` })).rejects.toThrow(/zu groß/);
    expect((await c.fetchDocument({ externalId: `${base}/small` })).body.toString()).toContain('klein');
  });

  it('fetches sub-sitemaps with bounded parallelism, capped, same host only', async () => {
    const c = new WebConnector('s', { startUrl: `${base}/sitemap.xml`, mode: 'sitemap', delayMs: 0, maxPages: 1000 });
    const found = ids(await collect(c.listChanges(null, { full: true })));
    expect(subFetches).toBe(50);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(found).toHaveLength(50);
  });
});

describe('folder connector size limit', () => {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'kb-folder-limit-'));
    await writeFile(join(root, 'big.txt'), Buffer.alloc(2000, 'a'));
    await writeFile(join(root, 'ok.txt'), 'ok');
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  it('lists the big file but refuses to read it; other files are fine', async () => {
    const c = new FolderConnector('f', { path: root }, { maxDocumentBytes: 1000 });
    expect(ids(await collect(c.listChanges(null, { full: true })))).toEqual(['big.txt', 'ok.txt']);
    await expect(c.fetchDocument({ externalId: 'big.txt' })).rejects.toBeInstanceOf(DocumentTooLargeError);
    expect((await c.fetchDocument({ externalId: 'ok.txt' })).body.toString()).toBe('ok');
  });
});

describe('git connector hardening', () => {
  let tmp: string;
  let src: string;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'init.defaultBranch=main', ...args], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).toString();
  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'kb-git-'));
    src = join(tmp, 'src');
    await mkdir(src);
    git(src, 'init', '-q');
    await writeFile(join(src, '--stdin'), 'harmlos');
    await writeFile(join(src, 'a.md'), '# A');
    await writeFile(join(src, 'big.md'), Buffer.alloc(3000, 'b'));
    await symlink('/etc/hosts', join(src, 'notes.md'));
    git(src, 'add', '--', '--stdin', 'a.md', 'big.md', 'notes.md');
    // A submodule entry (gitlink) without a .gitmodules file is enough for ls-files.
    git(src, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},sub`);
    git(src, 'commit', '-qm', 'init');
  });
  afterAll(() => rm(tmp, { recursive: true, force: true }));

  it('lists regular files only and reads them without hash-object', async () => {
    const c = new GitConnector('g1', { url: `file://${src}` }, join(tmp, 'work'), undefined, {
      maxDocumentBytes: 1000,
    });
    const evs = await collect(c.listChanges(null, { full: true }));
    expect(ids(evs)).toEqual(['--stdin', 'a.md', 'big.md']);
    const ev = evs.find((e) => e.op === 'upsert' && e.ref.externalId === '--stdin');
    const t = performance.now();
    const doc = await c.fetchDocument(ev!.op === 'upsert' ? ev!.ref : { externalId: '--stdin' });
    expect(performance.now() - t).toBeLessThan(5000);
    expect(doc.body.toString()).toBe('harmlos');
    expect(doc.version).toBe(ev!.op === 'upsert' ? ev!.version : '');
    // Without a hint the SHA comes from the index too.
    expect((await c.fetchDocument({ externalId: '--stdin' })).version).toBe(doc.version);
    await expect(c.fetchDocument({ externalId: 'notes.md' })).rejects.toThrow();
    await expect(c.fetchDocument({ externalId: 'big.md' })).rejects.toBeInstanceOf(DocumentTooLargeError);
  }, 30_000);
});

describe('S3 connector size limit', () => {
  const s3 = (res: () => unknown) => {
    const c = new S3Connector(
      's3',
      { bucket: 'b' },
      { accessKeyId: 'a', secretAccessKey: 'b' },
      { maxDocumentBytes: 1000 },
    );
    (c as unknown as { client: { send: () => Promise<unknown> } }).client = { send: async () => res() };
    return c;
  };

  it('refuses by ContentLength and by streamed size', async () => {
    let destroyed = false;
    const declared = s3(() => ({
      ContentLength: 5000,
      Body: Object.assign(Readable.from([Buffer.alloc(10)]), { destroy: () => (destroyed = true) }),
    }));
    await expect(declared.fetchDocument({ externalId: 'a.pdf' })).rejects.toBeInstanceOf(DocumentTooLargeError);
    expect(destroyed).toBe(true);
    const streamed = s3(() => ({ Body: Readable.from(Array.from({ length: 10 }, () => Buffer.alloc(300))) }));
    await expect(streamed.fetchDocument({ externalId: 'a.pdf' })).rejects.toThrow(/zu groß/);
    const ok = s3(() => ({ ContentLength: 3, ETag: '"e"', Body: Readable.from([Buffer.from('abc')]) }));
    expect((await ok.fetchDocument({ externalId: 'a.txt' })).body.toString()).toBe('abc');
  });
});
