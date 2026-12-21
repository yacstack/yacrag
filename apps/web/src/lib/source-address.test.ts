import { describe, expect, it } from 'vitest';
import { sourceAddress } from './admin-connectors';

describe('sourceAddress', () => {
  it('names where each source type reads from', () => {
    expect(sourceAddress('web', { startUrl: 'https://example.org/sitemap.xml', mode: 'sitemap' })).toBe(
      'https://example.org/sitemap.xml',
    );
    expect(sourceAddress('git', { url: 'https://git.example.org/a.git' })).toBe('https://git.example.org/a.git');
    expect(sourceAddress('bookstack', { baseUrl: 'https://wiki.example.org' })).toBe('https://wiki.example.org');
    expect(sourceAddress('folder', { path: '/data/docs' })).toBe('/data/docs');
    expect(sourceAddress('sharepoint', { site: 'contoso.sharepoint.com:/sites/a' })).toBe(
      'contoso.sharepoint.com:/sites/a',
    );
    expect(sourceAddress('s3', { bucket: 'b', prefix: '/docs/' })).toBe('s3://b/docs/');
    expect(sourceAddress('s3', { bucket: 'b' })).toBe('s3://b');
    expect(
      sourceAddress('webdav', { baseUrl: 'https://cloud.example.org/remote.php/dav/files/svc/', path: 'Lehre' }),
    ).toBe('https://cloud.example.org/remote.php/dav/files/svc/Lehre');
  });

  it('is null for built-ins and empty configs', () => {
    expect(sourceAddress('wiki', {})).toBeNull();
    expect(sourceAddress('upload', {})).toBeNull();
    expect(sourceAddress('web', { startUrl: '' })).toBeNull();
  });
});
