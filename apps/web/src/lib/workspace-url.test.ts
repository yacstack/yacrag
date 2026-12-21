import { describe, expect, it } from 'vitest';
import { listPageOf, workspaceFromPath, workspaceToPath } from './workspace-url';

const WS = '1fe03260-2ec6-4143-a610-761d1c3d8c17';
const href = (u: URL | undefined) => (u ? u.pathname + u.search : undefined);

describe('workspace in the path', () => {
  it('moves the path segment into ?ws= for the router', () => {
    expect(href(workspaceFromPath(new URL(`https://kb.test/w/${WS}/chat?kb=x`)))).toBe(`/chat?kb=x&ws=${WS}`);
    expect(href(workspaceFromPath(new URL(`https://kb.test/w/all/wiki/s1?path=a`)))).toBe('/wiki/s1?path=a&ws=all');
    expect(href(workspaceFromPath(new URL(`https://kb.test/w/${WS}`)))).toBe(`/?ws=${WS}`);
  });

  it('leaves URLs without the segment alone', () => {
    expect(workspaceFromPath(new URL('https://kb.test/chat?ws=all'))).toBeUndefined();
    expect(workspaceFromPath(new URL('https://kb.test/wiki/s1'))).toBeUndefined();
  });

  it('moves ?ws= back into the path for the address bar', () => {
    expect(href(workspaceToPath(new URL(`https://kb.test/chat?ws=${WS}&kb=x`)))).toBe(`/w/${WS}/chat?kb=x`);
    expect(href(workspaceToPath(new URL('https://kb.test/?ws=all')))).toBe('/w/all');
  });

  it('keeps login and API URLs as they are', () => {
    expect(workspaceToPath(new URL('https://kb.test/login?ws=all'))).toBeUndefined();
    expect(workspaceToPath(new URL('https://kb.test/api/me?ws=all'))).toBeUndefined();
    expect(workspaceToPath(new URL('https://kb.test/chat'))).toBeUndefined();
  });

  it('round-trips', () => {
    const out = workspaceToPath(new URL(`https://kb.test/document/abc?ws=${WS}`))!;
    expect(href(workspaceFromPath(out))).toBe(`/document/abc?ws=${WS}`);
  });
});

describe('workspace switch', () => {
  it('leaves detail pages for their list', () => {
    expect(listPageOf('/admin/sources/ea1c40b0-7bc8-4227-a497-d7b6dd5cd6e4')).toBe('/admin/sources');
    expect(listPageOf('/chat/c1')).toBe('/chat');
    expect(listPageOf('/document/d1')).toBe('/search');
    expect(listPageOf('/wiki/s1')).toBe('/wiki');
    expect(listPageOf('/wiki/s1/p1')).toBe('/wiki');
  });

  it('stays on lists, the wizard and other pages', () => {
    for (const p of [
      '/',
      '/chat',
      '/admin/sources',
      '/admin/sources/new',
      '/wiki',
      '/search',
      '/media',
      '/admin/settings',
    ])
      expect(listPageOf(p), p).toBeNull();
  });
});
