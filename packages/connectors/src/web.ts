import { createHash } from 'node:crypto';
import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  SourceUnreachableError,
  elementTexts,
  firstElement,
  firstText,
  globMatch,
  startTags,
  type ChangeEvent,
  type Connector,
  type RawDocument,
  type SourceRef,
} from '@yacrag/core';
import { ensureOk, fetchWithRetry, readBodyLimited } from './http.ts';
import { publicFetch, rulesOnce, type DomainRules } from './net-guard.ts';
import type { ConnectorLimits } from './limits.ts';

export interface WebConfig {
  /** Start address; with `sitemap` the sitemap URL, or the site root (then the sitemap from robots.txt or the usual names). */
  startUrl: string;
  mode?: 'sitemap' | 'crawl';
  depth?: number;
  maxPages?: number;
  include?: string[];
  exclude?: string[];
  /**
   * Paths that are read for their links but not indexed, e.g. news overview pages with `?start=` paging (crawl mode).
   * They count as included.
   */
  followOnly?: string[];
  /** Delay between requests in ms (politeness). */
  delayMs?: number;
}

const UA = 'yacRag-Crawler/1.0 (+yacRag)';
/** robots.txt agent tokens we obey: the current one and the one from before the rename, so existing rules still apply. */
const ROBOTS_AGENTS = ['yacrag-crawler', 'kb-crawler'];

/** robots.txt limits: Google reads the first 500 KiB; rules beyond these caps are ignored. */
export const ROBOTS_MAX_BYTES = 500 * 1024;
export const ROBOTS_MAX_RULES = 500;
export const ROBOTS_MAX_RULE_LENGTH = 512;

/**
 * Does a robots.txt rule match a path? Google semantics: prefix match, `*` = any sequence, a trailing `$` anchors
 * the end. No regex: the parts between `*` are found left to right with indexOf (leftmost is always safe), so a
 * rule like `/*a*a*a*…*b` costs O(path × rule) at worst instead of exponential backtracking.
 */
export function robotsRuleMatches(rule: string, path: string): boolean {
  const anchored = rule.endsWith('$');
  const parts = (anchored ? rule.slice(0, -1) : rule).split('*');
  const first = parts[0]!;
  if (!path.startsWith(first)) return false;
  if (parts.length === 1) return !anchored || path.length === first.length;
  let pos = first.length;
  const last = parts.length - 1;
  for (let i = 1; i < last; i++) {
    const seg = parts[i]!;
    if (!seg) continue;
    const at = path.indexOf(seg, pos);
    if (at < 0) return false;
    pos = at + seg.length;
  }
  const tail = parts[last]!;
  if (!anchored) return !tail || path.indexOf(tail, pos) >= 0;
  return path.length - tail.length >= pos && path.endsWith(tail);
}

/** robots.txt rules for `*` and our agent (FR-CON-05). */
export function parseRobots(input: string): (path: string) => boolean {
  const txt = input.slice(0, ROBOTS_MAX_BYTES);
  const groups: { agents: string[]; dis: string[]; allow: string[] }[] = [];
  let cur: (typeof groups)[number] | null = null;
  for (const raw of txt.split('\n')) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const [k, v] = [m[1]!.toLowerCase(), m[2]!.trim()];
    if (k === 'user-agent') {
      if (!cur || cur.dis.length || cur.allow.length) groups.push((cur = { agents: [], dis: [], allow: [] }));
      cur.agents.push(v.toLowerCase());
      continue;
    }
    if (!cur || !v || v.length > ROBOTS_MAX_RULE_LENGTH || cur.dis.length + cur.allow.length >= ROBOTS_MAX_RULES)
      continue;
    if (k === 'disallow') cur.dis.push(v);
    else if (k === 'allow') cur.allow.push(v);
  }
  const g =
    groups.find((x) => x.agents.some((a) => a !== '*' && ROBOTS_AGENTS.some((t) => t.startsWith(a)))) ??
    groups.find((x) => x.agents.includes('*'));
  if (!g) return () => true;
  const longest = (rules: string[], path: string) =>
    rules.reduce((n, r) => (r.length > n && robotsRuleMatches(r, path) ? r.length : n), -1);
  return (path) => {
    const d = longest(g.dis, path);
    return d < 0 || longest(g.allow, path) >= d;
  };
}

/** `Sitemap:` lines of a robots.txt (valid for every agent), in their order. */
export function robotsSitemaps(input: string): string[] {
  const out: string[] = [];
  for (const raw of input.slice(0, ROBOTS_MAX_BYTES).split('\n')) {
    const m = /^\s*sitemap\s*:\s*(\S+)/i.exec(raw.replace(/#.*/, ''));
    if (m && /^https?:\/\//i.test(m[1]!) && !out.includes(m[1]!)) out.push(m[1]!);
  }
  return out.slice(0, 10);
}

/** Usual sitemap names when robots.txt names none (WordPress, Yoast, Astro and others). */
const SITEMAP_NAMES = ['sitemap.xml', 'sitemap-index.xml', 'sitemap_index.xml'];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The server says the page does not exist (404/410): the crawl leaves it out, so a full run deletes it. */
export class PageGoneError extends SourceUnreachableError {
  constructor(
    url: string,
    readonly status: number,
  ) {
    super(`${url}: HTTP ${status}`);
    this.name = 'PageGoneError';
  }
}

/** The page's main content (`<main>`, else `<article>`, else the whole page); what the extractor reads too. */
function mainOf(html: string): string {
  return firstElement(html, 'main') ?? firstElement(html, 'article') ?? html;
}

const validDate = (v: string | undefined) =>
  v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : undefined;

/**
 * Date the page gives itself: Open Graph / schema.org meta (modified before published), else the first
 * `<time datetime>` in the main content. CMS pages often send `Last-Modified: now`, which says nothing.
 */
export function pageDate(html: string): string | undefined {
  const metas = [...startTags(html, 'meta')];
  const meta = (attr: string) => {
    const want = attr.toLowerCase();
    return metas.find((t) => [t.property, t.name, t.itemprop].some((v) => v?.toLowerCase() === want))?.content;
  };
  for (const a of ['article:modified_time', 'dateModified', 'article:published_time', 'datePublished']) {
    const d = validDate(meta(a));
    if (d) return d;
  }
  for (const t of startTags(mainOf(html), 'time')) if (t.datetime) return validDate(t.datetime);
  return undefined;
}

/** Sitemap limits: sub-sitemaps fetched per run, in parallel at most, and URLs collected per run. */
export const SITEMAP_MAX_SUBSITEMAPS = 50;
export const SITEMAP_CONCURRENCY = 4;
export const SITEMAP_MAX_URLS = 50_000;

/** Maps with at most `limit` calls in flight. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return out;
}

/** `Last-Modified` is useless when it is (about) the time of the response: the page is generated per request. */
function trustedLastModified(lastModified: string | undefined, date: string | null): string | undefined {
  if (!lastModified) return undefined;
  const lm = Date.parse(lastModified);
  if (Number.isNaN(lm)) return undefined;
  const at = date ? Date.parse(date) : Date.now();
  return Math.abs((Number.isNaN(at) ? Date.now() : at) - lm) < 120_000 ? undefined : lastModified;
}

/**
 * Version of a fetched page: ETag, a trustworthy Last-Modified, else a hash of the main content (HTML) or the
 * whole body; the main content leaves out tokens and teasers that change on every request.
 */
function versionOf(page: { body: Buffer; type: string; lastModified?: string; etag?: string }): string {
  if (page.etag) return page.etag;
  if (page.lastModified) return page.lastModified;
  const basis = page.type.includes('html') ? mainOf(page.body.toString('utf8')) : page.body;
  return createHash('sha1').update(basis).digest('hex');
}

/**
 * Web pages by sitemap or crawl (FR-CON-05): start address, depth, include/exclude, robots.txt; changes by
 * ETag/Last-Modified/content hash. Pages fetched while crawling are kept for the run, so nothing is loaded twice.
 * A page that fails to load while crawling is reported as `keep` (only 404/410 count as deleted).
 */
export class WebConnector implements Connector {
  readonly type = 'web' as const;
  readonly mode = 'snapshot' as const;
  private cache = new Map<string, { body: Buffer; type: string; lastModified?: string; etag?: string }>();
  private allowed: (path: string) => boolean = () => true;
  /** Sitemaps robots.txt names for this site. */
  private robotsSitemaps: string[] = [];
  private readonly maxBytes: number;
  private readonly publicOnly: boolean;
  private readonly domains: () => Promise<DomainRules>;

  constructor(
    readonly id: string,
    private readonly cfg: WebConfig,
    limits: ConnectorLimits = {},
  ) {
    this.maxBytes = limits.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
    this.publicOnly = Boolean(limits.publicOnly);
    this.domains = rulesOnce(limits.domains);
  }

  private followOnly(url: string) {
    const path = new URL(url).pathname;
    return (this.cfg.followOnly ?? []).some((g) => globMatch(g, path));
  }

  /** Same host, allowed by robots.txt, not excluded. */
  private onSite(url: string) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return false;
    }
    if (!/^https?:$/.test(u.protocol) || u.host !== new URL(this.cfg.startUrl).host) return false;
    if (!this.allowed(u.pathname)) return false;
    return !(this.cfg.exclude ?? []).some((g) => globMatch(g, u.pathname));
  }

  private ok(url: string) {
    if (!this.onSite(url)) return false;
    if (this.followOnly(url)) return true;
    const path = new URL(url).pathname;
    return !this.cfg.include?.length || this.cfg.include.some((g) => globMatch(g, path));
  }

  private async get(url: string) {
    await sleep(this.cfg.delayMs ?? 300);
    const res = await fetchWithRetry(
      url,
      { headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/pdf,*/*' } },
      { label: 'Webseite', publicOnly: this.publicOnly, domains: this.domains },
    );
    if (res.status === 404 || res.status === 410) {
      await res.body?.cancel().catch(() => undefined);
      throw new PageGoneError(url, res.status);
    }
    await ensureOk(res, url);
    return {
      body: await readBodyLimited(res, this.maxBytes, url),
      type: res.headers.get('content-type') ?? '',
      lastModified: trustedLastModified(res.headers.get('last-modified') ?? undefined, res.headers.get('date')),
      etag: res.headers.get('etag') ?? undefined,
    };
  }

  private async loadRobots() {
    const origin = new URL(this.cfg.startUrl).origin;
    try {
      const init = { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15_000) };
      const res = this.publicOnly
        ? await publicFetch(`${origin}/robots.txt`, init, await this.domains())
        : await fetch(`${origin}/robots.txt`, init);
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        this.allowed = () => true;
        this.robotsSitemaps = [];
        return;
      }
      const txt = (await readBodyLimited(res, ROBOTS_MAX_BYTES, 'robots.txt', { truncate: true })).toString('utf8');
      this.allowed = parseRobots(txt);
      this.robotsSitemaps = robotsSitemaps(txt).filter((u) => this.onSite(u));
    } catch {
      this.allowed = () => true;
      this.robotsSitemaps = [];
    }
  }

  /**
   * The sitemap of a site given by its address: what robots.txt names (`Sitemap:`), else the usual names. The
   * first one that answers wins; the error names every address tried.
   */
  private async siteSitemapUrls(): Promise<{ loc: string; lastmod?: string }[]> {
    const origin = new URL(this.cfg.startUrl).origin;
    const tried = [...new Set([...this.robotsSitemaps, ...SITEMAP_NAMES.map((n) => `${origin}/${n}`)])];
    const errors: string[] = [];
    for (const url of tried) {
      try {
        return await this.sitemapUrls(url);
      } catch (e) {
        errors.push((e as Error).message);
      }
    }
    throw new SourceUnreachableError(
      `Keine Sitemap gefunden (${errors.join('; ')}). Sitemap-URL direkt angeben oder Modus „Crawl“ wählen.`,
    );
  }

  /**
   * URLs of a sitemap. A sitemap index is followed to sub-sitemaps on the same site (host, robots.txt, exclude;
   * `include` is for pages, not sitemaps), at most SITEMAP_MAX_SUBSITEMAPS per run, SITEMAP_CONCURRENCY at a time.
   */
  private async sitemapUrls(
    url: string,
    budget = { sitemaps: SITEMAP_MAX_SUBSITEMAPS, urls: SITEMAP_MAX_URLS },
    depth = 0,
  ): Promise<{ loc: string; lastmod?: string }[]> {
    const { body } = await this.get(url);
    const xml = body.toString('utf8');
    if (/<sitemapindex/i.test(xml) && depth < 3) {
      const subs = [...elementTexts(xml, 'loc')]
        .map((s) => s.trim())
        .filter((s) => s && !s.includes('<') && this.onSite(s));
      const take = subs.slice(0, Math.max(0, budget.sitemaps));
      budget.sitemaps -= take.length;
      return (await mapLimit(take, SITEMAP_CONCURRENCY, (s) => this.sitemapUrls(s, budget, depth + 1))).flat();
    }
    const out: { loc: string; lastmod?: string }[] = [];
    for (const block of elementTexts(xml, 'url')) {
      if (budget.urls <= 0) break;
      const loc = firstText(block, 'loc')?.trim();
      if (!loc || loc.includes('<')) continue;
      budget.urls--;
      const lastmod = firstText(block, 'lastmod')?.trim();
      out.push({ loc, lastmod: lastmod && !lastmod.includes('<') ? lastmod : undefined });
    }
    return out;
  }

  async *listChanges(): AsyncIterable<ChangeEvent> {
    this.cache.clear();
    await this.loadRobots();
    const max = this.cfg.maxPages ?? 500;
    if ((this.cfg.mode ?? 'crawl') === 'sitemap') {
      const urls = /\.xml($|\?)/.test(this.cfg.startUrl)
        ? await this.sitemapUrls(this.cfg.startUrl)
        : await this.siteSitemapUrls();
      let n = 0;
      for (const u of urls) {
        if (!this.ok(u.loc) || this.followOnly(u.loc)) continue;
        if (++n > max) break;
        yield { op: 'upsert', ref: { externalId: u.loc }, version: u.lastmod };
      }
      return;
    }
    // Crawl: breadth-first from the start address up to `depth` link hops. Follow-only pages don't count to `max`.
    const seen = new Set<string>();
    let indexed = 0;
    const queue: [string, number][] = [[this.cfg.startUrl.split('#')[0]!, 0]];
    while (queue.length && indexed < max) {
      const [url, d] = queue.shift()!;
      if (seen.has(url) || !this.ok(url)) continue;
      seen.add(url);
      let page;
      try {
        page = await this.get(url);
      } catch (e) {
        if (url === this.cfg.startUrl) throw e;
        // Gone (404/410): not listed, so the run deletes it. Anything else (timeout, 5xx, too large) is
        // temporary or not a deletion: keep what is indexed. Its links are not followed in this run.
        if (!(e instanceof PageGoneError) && !this.followOnly(url)) yield { op: 'keep', ref: { externalId: url } };
        continue;
      }
      if (!this.followOnly(url)) {
        this.cache.set(url, page);
        indexed++;
        yield { op: 'upsert', ref: { externalId: url }, version: versionOf(page) };
        // The sync fetched (or skipped) the page before asking for the next event: keep at most one page in memory.
        this.cache.delete(url);
      }
      if (d >= (this.cfg.depth ?? 2) || !page.type.includes('html')) continue;
      const html = page.body.toString('utf8');
      for (const a of startTags(html, 'a')) {
        const href = a.href?.split('#')[0]?.trim();
        if (!href) continue;
        try {
          const next = new URL(href, url).toString().split('#')[0]!;
          if (!seen.has(next) && /^https?:/.test(next)) queue.push([next, d + 1]);
        } catch {
          /* bad link */
        }
      }
    }
  }

  async fetchDocument(ref: SourceRef): Promise<RawDocument> {
    const page = this.cache.get(ref.externalId) ?? (await this.get(ref.externalId));
    const u = new URL(ref.externalId);
    const isPdf = page.type.includes('pdf');
    const last = u.pathname.split('/').filter(Boolean).pop() ?? 'index';
    return {
      externalId: ref.externalId,
      uri: ref.externalId,
      path: u.pathname,
      name: isPdf ? (last.endsWith('.pdf') ? last : `${last}.pdf`) : `${last.replace(/\.(html?|aspx?|php)$/, '')}.html`,
      body: page.body,
      mimeType: page.type.split(';')[0],
      version: versionOf(page),
      timestamp:
        (!isPdf && page.type.includes('html') ? pageDate(page.body.toString('utf8')) : undefined) ??
        (page.lastModified ? new Date(page.lastModified).toISOString() : undefined),
    };
  }

  async test() {
    try {
      await this.loadRobots();
      await this.get(this.cfg.startUrl);
      return { ok: true, message: 'Startadresse erreichbar' };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }
}
