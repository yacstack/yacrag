import type { LocationRewrite } from '@tanstack/react-router';

/**
 * The workspace sits in the path of every app URL: `/w/<workspace id>/chat` (or `/w/all/chat`). Inside the router
 * it is the search param `ws`, so routes and links stay free of it: `input` moves the path segment into `?ws=`,
 * `output` moves it back. URLs without the segment (old links, citations stored with `/document/<id>`) still work;
 * the workspace provider adds the workspace and the address bar shows the new form.
 */
const PREFIX = /^\/w\/([^/]+)(\/.*)?$/;
/** Paths outside the app layout never carry a workspace. */
const OUTSIDE = /^\/(login|api)(\/|$)|^\/web-config\.json$/;

/**
 * Where a workspace switch leads from `pathname` (router path, without `/w/<ws>`): detail pages show one thing of the
 * old workspace (a source, chat, document, wiki space or page), so the switch opens their list instead. `null` = stay.
 */
export function listPageOf(pathname: string): string | null {
  if (/^\/admin\/sources\/(?!new$)[^/]+$/.test(pathname)) return '/admin/sources';
  if (/^\/chat\/[^/]+$/.test(pathname)) return '/chat';
  if (/^\/document\/[^/]+$/.test(pathname)) return '/search';
  if (/^\/wiki\/[^/]+/.test(pathname)) return '/wiki';
  return null;
}

export function workspaceFromPath(url: URL): URL | undefined {
  const m = PREFIX.exec(url.pathname);
  if (!m) return undefined;
  url.pathname = m[2] || '/';
  url.searchParams.set('ws', decodeURIComponent(m[1]!));
  return url;
}

export function workspaceToPath(url: URL): URL | undefined {
  const ws = url.searchParams.get('ws');
  if (!ws || OUTSIDE.test(url.pathname)) return undefined;
  url.searchParams.delete('ws');
  url.pathname = `/w/${encodeURIComponent(ws)}${url.pathname === '/' ? '' : url.pathname}`;
  return url;
}

export const workspaceRewrite: LocationRewrite = {
  input: ({ url }) => workspaceFromPath(url),
  output: ({ url }) => workspaceToPath(url),
};
