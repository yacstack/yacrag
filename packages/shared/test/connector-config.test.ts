import { describe, expect, it } from 'vitest';
import { KnowledgeBaseInput } from '../src/api.ts';
import { parseConnectorConfig, sharepointSite } from '../src/connector-config.ts';

const ok = (type: string, config: unknown) => parseConnectorConfig(type, config).ok;

describe('parseConnectorConfig', () => {
  it('accepts valid configs and drops unknown keys', () => {
    const r = parseConnectorConfig('git', {
      url: 'https://git.example/team/vault.git',
      branch: 'release/2.1',
      extra: 1,
    });
    expect(r).toEqual({ ok: true, config: { url: 'https://git.example/team/vault.git', branch: 'release/2.1' } });
    expect(ok('git', { url: 'git@github.com:team/vault.git' })).toBe(true);
    expect(ok('git', { url: 'ssh://git@host:22/team/vault.git' })).toBe(true);
    expect(ok('folder', { path: '/mnt/share/handbuch', obsidian: true })).toBe(true);
    expect(ok('web', { startUrl: 'https://www.example.de/sitemap.xml', mode: 'crawl', depth: 2 })).toBe(true);
    expect(ok('s3', { bucket: 'kb-dev', endpoint: 'http://127.0.0.1:8333', forcePathStyle: true })).toBe(true);
    expect(
      ok('sharepoint', {
        tenantId: 'contoso.onmicrosoft.com',
        site: 'contoso.sharepoint.com:/sites/hr',
        auth: 'application',
      }),
    ).toBe(true);
    expect(ok('agent', {})).toBe(true);
  });

  it('rejects git option injection and local transports', () => {
    expect(ok('git', { url: 'https://h/r.git', branch: '--upload-pack=touch /tmp/x' })).toBe(false);
    expect(ok('git', { url: 'https://h/r.git', branch: '-x' })).toBe(false);
    expect(ok('git', { url: 'https://h/r.git', branch: 'a..b' })).toBe(false);
    expect(ok('git', { url: 'file:///tmp/yacrag-work/x' })).toBe(false);
    expect(ok('git', { url: '/tmp/yacrag-work/x' })).toBe(false);
    expect(ok('git', { url: 'ext::sh -c touch% /tmp/pwned' })).toBe(false);
    expect(ok('git', { url: '--upload-pack=x' })).toBe(false);
    expect(ok('git', { url: 'http://h/r.git' })).toBe(false);
  });

  it('rejects https git addresses that curl reads differently from the address check', () => {
    expect(ok('git', { url: 'https://example.com\\@127.0.0.1:9/repo.git' })).toBe(false);
    expect(ok('git', { url: 'https://user@example.com/repo.git' })).toBe(false);
    expect(ok('git', { url: 'https://user:pw@example.com/repo.git' })).toBe(false);
    expect(ok('git', { url: 'https://ex%61mple.com/repo.git' })).toBe(false);
    expect(ok('git', { url: 'https://example.com:8443/team/repo.git?x=1' })).toBe(true);
  });

  it('reads Moodle course and category IDs from text and refuses bad ones', () => {
    expect(
      parseConnectorConfig('moodle', { baseUrl: 'https://moodle.example.de', courses: ['42', 57], forums: true }),
    ).toEqual({
      ok: true,
      config: { baseUrl: 'https://moodle.example.de', courses: [42, 57], forums: true },
    });
    expect(ok('moodle', { baseUrl: 'https://moodle.example.de', courses: ['abc'] })).toBe(false);
    expect(ok('moodle', { baseUrl: 'https://moodle.example.de', categories: ['-1'] })).toBe(false);
    expect(ok('moodle', { baseUrl: 'ftp://moodle.example.de' })).toBe(false);
  });

  it('accepts WebDAV addresses with https only and a clean start folder', () => {
    const baseUrl = 'https://cloud.example.org/remote.php/dav/files/svc-kb/';
    expect(parseConnectorConfig('webdav', { baseUrl, path: '/Abteilungen/Lehre/', exclude: ['**/Archiv/**'] })).toEqual(
      {
        ok: true,
        config: { baseUrl, path: 'Abteilungen/Lehre', exclude: ['**/Archiv/**'] },
      },
    );
    expect(ok('webdav', { baseUrl: 'https://ilias.example.org/webdav.php/client/ref_123/' })).toBe(true);
    expect(ok('webdav', { baseUrl: 'http://cloud.example.org/remote.php/dav/files/svc/' })).toBe(false);
    expect(ok('webdav', { baseUrl: 'https://svc:pw@cloud.example.org/dav/' })).toBe(false);
    expect(ok('webdav', { baseUrl, path: 'a/../b' })).toBe(false);
    expect(ok('webdav', { baseUrl, path: 'a//b' })).toBe(false);
    expect(ok('webdav', { baseUrl, path: 'a\\b' })).toBe(false);
  });

  it('rejects relative paths, traversal and non-http URLs', () => {
    expect(ok('folder', { path: 'data/kb' })).toBe(false);
    expect(ok('folder', { path: '/mnt/share/../../etc' })).toBe(false);
    expect(ok('web', { startUrl: 'file:///etc/passwd' })).toBe(false);
    expect(ok('web', { startUrl: 'gopher://x' })).toBe(false);
    expect(ok('bookstack', { baseUrl: 'javascript:alert(1)' })).toBe(false);
    expect(ok('s3', { bucket: 'kb', endpoint: 'file:///x' })).toBe(false);
  });

  it('rejects missing required fields, wrong types and unknown source types', () => {
    expect(ok('web', {})).toBe(false);
    expect(ok('web', { startUrl: 'https://x.de', depth: 'deep' })).toBe(false);
    expect(ok('sharepoint', { tenantId: 't', site: 's', auth: 'other' })).toBe(false);
    expect(parseConnectorConfig('wiki', {})).toEqual({ ok: false, error: 'Unbekannter Quellentyp: wiki' });
  });
});

describe('SharePoint push and knowledge base folders', () => {
  it('keeps the push switch of a SharePoint source', () => {
    const r = parseConnectorConfig('sharepoint', {
      tenantId: 't1',
      site: 'contoso.sharepoint.com:/sites/hr',
      auth: 'application',
      push: true,
    });
    expect(r).toMatchObject({ ok: true, config: { push: true } });
  });

  it('normalises folder paths and accepts a knowledge base made of folders only', () => {
    const kb = KnowledgeBaseInput.parse({
      workspaceId: '0b6f5a4e-1c1d-4d2e-9f3a-5b6c7d8e9f00',
      name: 'Verträge',
      folders: [{ sourceId: 's3-1', path: ' /Verträge/2026/ ' }],
    });
    expect(kb.folders).toEqual([{ sourceId: 's3-1', path: 'Verträge/2026' }]);
    expect(kb.sourceIds).toEqual([]);
  });

  it('refuses an empty folder path; an empty knowledge base is refused by the service (the standard one has no lists)', () => {
    const ws = '0b6f5a4e-1c1d-4d2e-9f3a-5b6c7d8e9f00';
    expect(
      KnowledgeBaseInput.safeParse({ workspaceId: ws, name: 'x', folders: [{ sourceId: 's', path: '/' }] }).success,
    ).toBe(false);
    expect(KnowledgeBaseInput.safeParse({ workspaceId: ws, name: 'x' }).success).toBe(true);
  });
});

describe('sharepointSite', () => {
  it('turns a pasted address into the Graph form', () => {
    const want = 'firma.sharepoint.com:/sites/Knowledge';
    expect(sharepointSite('https://firma.sharepoint.com/sites/Knowledge')).toBe(want);
    expect(
      sharepointSite(' https://Firma.sharepoint.com/sites/Knowledge/Freigegebene%20Dokumente/Forms/AllItems.aspx '),
    ).toBe(want);
    expect(sharepointSite('firma.sharepoint.com/sites/Knowledge/')).toBe(want);
    expect(sharepointSite(want)).toBe(want);
    expect(sharepointSite('https://firma.sharepoint.com/teams/Projekt%20A')).toBe(
      'firma.sharepoint.com:/teams/Projekt A',
    );
    expect(sharepointSite('https://firma.sharepoint.com/')).toBe('firma.sharepoint.com');
  });

  it('leaves site ids alone', () => {
    const id = 'firma.sharepoint.com,1234abcd-0000-0000-0000-000000000000,5678abcd-0000-0000-0000-000000000000';
    expect(sharepointSite(id)).toBe(id);
  });
});
