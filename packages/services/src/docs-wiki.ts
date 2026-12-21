import { readdir, readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import type { Principal } from '@yacrag/auth';
import { log, parseFrontmatter, wikilinks, withFrontmatter, type Config } from '@yacrag/core';
import { WIKI_HOME_PATH, wikiSlug, type WikiPageInput } from '@yacrag/shared';
import type { Runtime } from './runtime.ts';
import { WikiService, etagOf } from './wiki.ts';

/** Author of every version the import writes; pages last saved by someone else are left alone. */
export const DOCS_IMPORT_AUTHOR = 'Plattform-Doku (Deploy)';

/** Where the doc files live in the repository; relative links into the code are resolved against it. */
const REPO_DOCS_DIR = 'docs/kb';

export interface DocFile {
  file: string;
  text: string;
}

export interface DocsImportResult {
  spaceId: string;
  created: number;
  updated: number;
  unchanged: number;
  kept: number;
  deleted: number;
}

/** `01-overview.md` → `01-overview`; `README.md` is the index and becomes the space's start page. */
const pathOf = (file: string) => (/^readme\.md$/i.test(file) ? WIKI_HOME_PATH : file.replace(/\.md$/i, ''));

/**
 * Turns the repo's Markdown links into wiki links: links to another doc file become `[[Title|text]]` (plain
 * `[[Title]]` in table rows, where `|` would split the cell), links into the code point to the repository, or
 * become plain text without `repoUrl`. Fenced code blocks stay as they are.
 */
export function rewriteLinks(body: string, titles: Map<string, string>, repoUrl?: string | null): string {
  let fence = false;
  return body
    .split('\n')
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) fence = !fence;
      if (fence) return line;
      const inTable = /^\s*\|/.test(line);
      return line.replace(/(?<!!)\[([^\]]+)\]\(([^)\s]+)\)/g, (all, text: string, target: string) => {
        if (/^([a-z]+:|#)/i.test(target)) return all;
        const [file, anchor] = target.split('#', 2) as [string, string | undefined];
        const title = !file.includes('/') ? titles.get(file) : undefined;
        if (title) {
          const label = text.replace(/[|\]]/g, ' ').trim();
          return inTable || label === title ? `[[${title}]]` : `[[${title}|${label}]]`;
        }
        const repoPath = posix.normalize(posix.join(REPO_DOCS_DIR, file));
        if (!repoUrl || repoPath.startsWith('..')) return text;
        return `[${text}](${repoUrl.replace(/\/+$/, '')}/${repoPath}${anchor ? `#${anchor}` : ''})`;
      });
    })
    .join('\n');
}

/** The wiki pages for a set of doc files: path, title, rewritten body and the remaining frontmatter as attributes. */
export function docPages(files: DocFile[], repoUrl?: string | null): WikiPageInput[] {
  const parsed = files.map((f) => ({ ...f, ...parseFrontmatter(f.text) }));
  const titles = new Map(parsed.map((p) => [p.file, String(p.data.title ?? p.file.replace(/\.md$/i, ''))]));
  return parsed.map((p) => {
    const { title: _t, ...attributes } = p.data;
    return {
      path: pathOf(p.file),
      title: titles.get(p.file)!,
      content: rewriteLinks(p.body, titles, repoUrl).trim() + '\n',
      attributes,
    };
  });
}

/** The Markdown of the page's current version is in S3; a page whose file got lost is written again by the import. */
async function fileStored(rt: Runtime, pageId: string): Promise<boolean> {
  const key = await rt.app.wiki.currentKey(pageId);
  return Boolean(key && (await rt.storage.head(key)));
}

async function readDocs(dir: string): Promise<DocFile[]> {
  const names = (await readdir(dir)).filter((n) => n.toLowerCase().endsWith('.md')).sort();
  return Promise.all(names.map(async (file) => ({ file, text: await readFile(join(dir, file), 'utf8') })));
}

/**
 * Imports the platform documentation into a wiki space at API start, so every instance documents itself. Runs on
 * each start and only writes what changed: an unchanged page gets no new version and no ingest job, and the
 * indexer reuses stored embeddings for unchanged chunks of a changed page. Pages someone edited by hand are kept;
 * pages of the import whose file is gone are deleted.
 */
export async function importDocsToWiki(
  rt: Runtime,
  c: Pick<
    Config,
    'DOCS_WIKI_DIR' | 'DOCS_WIKI_SPACE' | 'DOCS_WIKI_WORKSPACE' | 'DEFAULT_WORKSPACE' | 'DOCS_WIKI_REPO_URL'
  >,
): Promise<DocsImportResult | null> {
  if (!c.DOCS_WIKI_DIR) return null;
  const wsName = (c.DOCS_WIKI_WORKSPACE ?? c.DEFAULT_WORKSPACE).trim();
  const ws = (await rt.app.workspaces.list()).find((w) => w.name === wsName);
  if (!ws) {
    log('warn', 'docs-wiki.no_workspace', { workspace: wsName });
    return null;
  }
  const pages = docPages(await readDocs(c.DOCS_WIKI_DIR), c.DOCS_WIKI_REPO_URL);
  if (!pages.length) return null;

  const p: Principal = {
    kind: 'user',
    id: 'system:docs-import',
    name: DOCS_IMPORT_AUTHOR,
    tenantRoles: ['tenant_admin'],
    workspaces: [{ id: ws.id, name: ws.name, role: 'admin' }],
    scopes: null,
    actorType: 'system',
  };
  const wiki = new WikiService(rt);
  const slug = wikiSlug(c.DOCS_WIKI_SPACE);
  const space =
    (await rt.app.wiki.spaces([ws.id])).find((s) => s.slug === slug) ??
    (await wiki.createSpace(p, { workspaceId: ws.id, name: c.DOCS_WIKI_SPACE, slug }));

  const res: DocsImportResult = { spaceId: space.id, created: 0, updated: 0, unchanged: 0, kept: 0, deleted: 0 };
  const existing = new Map((await rt.app.wiki.pages(space.id)).map((r) => [r.path, r]));
  for (const page of pages) {
    const cur = existing.get(page.path);
    existing.delete(page.path);
    try {
      if (!cur) {
        await wiki.save(p, space.id, null, page, null);
        res.created++;
      } else if (
        cur.etag ===
          etagOf(`${page.path}\n${withFrontmatter({ title: page.title, ...page.attributes }, page.content)}`) &&
        (await fileStored(rt, cur.id))
      ) {
        res.unchanged++;
      } else if (cur.updatedBy !== DOCS_IMPORT_AUTHOR) {
        res.kept++;
        log('info', 'docs-wiki.kept', { path: page.path, updatedBy: cur.updatedBy });
      } else {
        await wiki.save(p, space.id, cur.id, page, cur.etag);
        res.updated++;
      }
    } catch (e) {
      // Another API instance may import at the same time; the next start catches up.
      log('warn', 'docs-wiki.page_failed', { path: page.path, error: e as Error });
    }
  }
  // Links are resolved when a page is saved, so links to pages created or renamed later in this run are resolved again.
  if (res.created || res.updated) {
    const ids = new Map((await rt.app.wiki.pages(space.id)).map((r) => [r.path, r.id]));
    for (const page of pages) {
      const id = ids.get(page.path);
      if (id) await rt.app.wiki.setLinks(id, space.id, wikilinks(page.content));
    }
  }
  for (const cur of existing.values()) {
    if (cur.path === WIKI_HOME_PATH || cur.updatedBy !== DOCS_IMPORT_AUTHOR) continue;
    await wiki.remove(p, cur.id, cur.etag).then(
      () => res.deleted++,
      (e: unknown) => log('warn', 'docs-wiki.delete_failed', { path: cur.path, error: e as Error }),
    );
  }
  log('info', 'docs-wiki.imported', { workspace: ws.name, space: space.name, ...res });
  return res;
}
