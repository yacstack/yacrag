import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BlockedAddressError,
  GitConnector,
  S3Connector,
  WebConnector,
  assertPublicUrl,
  buildConnector,
  checkDomain,
  configureNetGuard,
  DomainNotAllowedError,
  isPrivateAddress,
  normalizeDomain,
  publicFetch,
  publicLookup,
} from '../src/index.ts';

describe('isPrivateAddress', () => {
  it('blocks loopback, private, link-local, CGNAT and metadata addresses', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
    ])
      expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ['::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe'])
      expect(isPrivateAddress(ip), ip).toBe(true);
  });

  it('lets public addresses through', () => {
    for (const ip of ['1.1.1.1', '93.184.215.14', '172.32.0.1', '2606:4700:4700::1111'])
      expect(isPrivateAddress(ip), ip).toBe(false);
  });
});

describe('assertPublicUrl', () => {
  it('refuses internal hosts and other protocols', async () => {
    for (const url of [
      'http://127.0.0.1/',
      'http://localhost:3000/',
      'http://[::1]/',
      'http://169.254.169.254/latest/',
      'http://postgres:5432/',
      'http://app.localhost/',
    ])
      await expect(assertPublicUrl(url), url).rejects.toBeInstanceOf(BlockedAddressError);
    await expect(assertPublicUrl('file:///etc/passwd')).rejects.toThrow(/Protokoll/);
    await expect(assertPublicUrl('http://1.1.1.1/', ['https:'])).rejects.toThrow(/Protokoll/);
  });

  it('accepts a public IP', async () => {
    expect(await assertPublicUrl('https://1.1.1.1/')).toEqual(['1.1.1.1']);
  });
});

describe('sources of workspace admins (publicOnly)', () => {
  let server: Server;
  let site: string;
  beforeAll(async () => {
    server = createServer((_req, res) =>
      res.writeHead(200, { 'content-type': 'text/html' }).end('<html><main>intern</main></html>'),
    );
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const a = server.address();
    site = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('a web source cannot read the internal network; without the rule it can', async () => {
    await expect(publicFetch(`${site}/`)).rejects.toBeInstanceOf(BlockedAddressError);
    const blocked = new WebConnector('w', { startUrl: `${site}/`, mode: 'crawl', delayMs: 0 }, { publicOnly: true });
    await expect(blocked.fetchDocument({ externalId: `${site}/` })).rejects.toBeInstanceOf(BlockedAddressError);
    const open = new WebConnector('w', { startUrl: `${site}/`, mode: 'crawl', delayMs: 0 });
    expect((await open.fetchDocument({ externalId: `${site}/` })).body.toString()).toContain('intern');
  });

  it('git: https only, no internal hosts', async () => {
    const http = new GitConnector('g', { url: `${site}/repo.git` }, '/tmp/kb-net-guard', undefined, {
      publicOnly: true,
    });
    expect((await http.test()).message).toMatch(/Protokoll/);
    const local = new GitConnector('g', { url: 'https://127.0.0.1/repo.git' }, '/tmp/kb-net-guard', undefined, {
      publicOnly: true,
    });
    expect((await local.test()).message).toMatch(/interne Adresse/);
    // Node reads `\` as `/` (host 1.1.1.1), curl reads `1.1.1.1\` as user info (host 127.0.0.1): refused before git runs.
    const split = new GitConnector(
      'g',
      { url: 'https://1.1.1.1\\@127.0.0.1:9/repo.git' },
      '/tmp/kb-net-guard',
      undefined,
      { publicOnly: true },
    );
    expect((await split.test()).message).toMatch(/nur als https:\/\/host\/pfad/);
  });

  it('s3: no internal endpoint', async () => {
    const s3 = new S3Connector(
      's',
      { bucket: 'b', endpoint: site },
      { accessKeyId: 'a', secretAccessKey: 'b' },
      { publicOnly: true },
    );
    const r = await s3.test();
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/interne Adresse/);
  });

  it('never a server folder, never the platform S3 keys', () => {
    const base = {
      id: 'x',
      name: 'x',
      hasSecrets: false,
      workspaceIds: [],
      scheduleMinutes: 15,
      chunking: null,
      chunkingRules: [],
      paused: false,
      color: null,
      keepCopy: false,
      webhook: false,
      publicOnly: true,
      createdAt: '',
    };
    const deps = { storage: {} as never, workDir: '/tmp', publicUrl: 'http://x', saveSecrets: async () => undefined };
    expect(() => buildConnector({ ...base, type: 'folder', config: { path: '/etc' } }, {}, deps)).toThrow(
      /Mandanten-Admins/,
    );
    expect(() =>
      buildConnector({ ...base, type: 's3', config: { bucket: 'b', platformCredentials: true } }, {}, deps),
    ).toThrow(/Mandanten-Admins/);
  });
});

describe('the platform server itself', () => {
  afterAll(() => configureNetGuard({}));

  it('only on ports 80 and 443, by host name or extra address', async () => {
    configureNetGuard({ hosts: ['1.1.1.1'], addresses: ['9.9.9.0/24'] });
    expect(await assertPublicUrl('https://1.1.1.1/')).toEqual(['1.1.1.1']);
    expect(await assertPublicUrl('http://1.1.1.1/')).toEqual(['1.1.1.1']);
    await expect(assertPublicUrl('http://1.1.1.1:8000/')).rejects.toThrow(/Plattform-Server, dort nur Port 80 und 443/);
    await expect(assertPublicUrl('https://9.9.9.9:5432/')).rejects.toThrow(/Plattform-Server/);
    expect(await assertPublicUrl('https://8.8.8.8:8443/')).toEqual(['8.8.8.8']);
  });
});

describe('connect-time check (DNS rebinding)', () => {
  it('the lookup of the sockets refuses internal addresses', async () => {
    const err = await new Promise<Error | null>((r) => publicLookup(443)('localhost', {}, (e) => r(e)));
    expect(err).toBeInstanceOf(BlockedAddressError);
  });
});

describe('domain lists of the super admin', () => {
  it('normalizes entries', () => {
    expect(normalizeDomain(' https://WWW.Example.org/pfad ')).toBe('www.example.org');
    expect(normalizeDomain('*.example.org')).toBe('example.org');
    expect(normalizeDomain('example.org:8443')).toBe('example.org');
    expect(normalizeDomain('  ')).toBeNull();
  });

  it('deny wins, allow covers subdomains, nothing else passes an allow list', async () => {
    const rules = { allow: ['example.org', '1.1.1.1'], deny: ['intern.example.org'] };
    expect(() => checkDomain('www.example.org', rules)).not.toThrow();
    expect(() => checkDomain('example.org.', rules)).not.toThrow();
    expect(() => checkDomain('intern.example.org', rules)).toThrow(/gesperrt/);
    expect(() => checkDomain('a.intern.example.org', rules)).toThrow(/gesperrt/);
    expect(() => checkDomain('badexample.org', rules)).toThrow(/nicht freigegeben/);
    await expect(assertPublicUrl('https://8.8.8.8/', undefined, rules)).rejects.toBeInstanceOf(DomainNotAllowedError);
    expect(await assertPublicUrl('https://1.1.1.1/', undefined, rules)).toEqual(['1.1.1.1']);
    // An allow list never opens internal addresses.
    await expect(
      assertPublicUrl('http://127.0.0.1/', undefined, { allow: ['127.0.0.1'], deny: [] }),
    ).rejects.toBeInstanceOf(BlockedAddressError);
  });
});
