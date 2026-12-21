import type { ChangeEvent, Connector, RawDocument, SourceRef } from '@yacrag/core';
import { ensureOk, fetchWithRetry, readJsonLimited } from './http.ts';
import { rulesOnce, type DomainRules } from './net-guard.ts';

export interface BookstackConfig {
  baseUrl: string;
  /** Only these books (slugs); empty = all the token may read. */
  books?: string[];
}

interface BsPage {
  id: number;
  name: string;
  slug: string;
  book_id: number;
  chapter_id: number;
  updated_at: string;
  created_at: string;
  revision_count: number;
  draft: boolean;
}

/**
 * Wiki interface (FR-CON-04: `listBooks → listPages(since) → getPage`) with BookStack as the first adapter,
 * over its REST API. Further wiki adapters implement the same three steps (FR-CON-13).
 */
export interface WikiAdapter {
  listBooks(): Promise<{ id: string; slug: string; name: string }[]>;
  listPages(): Promise<{ id: string; bookId: string; version: string }[]>;
  getPage(id: string): Promise<RawDocument>;
}

export class BookstackAdapter implements WikiAdapter {
  private books: Map<number, { slug: string; name: string }> | null = null;
  private chapters = new Map<number, string>();

  constructor(
    private readonly cfg: BookstackConfig,
    private readonly tokenId: string,
    private readonly tokenSecret: string,
    /** API answers carry page content: same limit as a document. */
    private readonly maxBytes?: number,
    private readonly publicOnly = false,
    domains?: () => Promise<DomainRules>,
  ) {
    this.domains = rulesOnce(domains);
  }

  private readonly domains: () => Promise<DomainRules>;

  private async api<T>(path: string): Promise<T> {
    const res = await fetchWithRetry(
      `${this.cfg.baseUrl.replace(/\/$/, '')}/api/${path}`,
      {
        headers: { Authorization: `Token ${this.tokenId}:${this.tokenSecret}`, Accept: 'application/json' },
      },
      { label: 'BookStack', publicOnly: this.publicOnly, domains: this.domains },
    );
    await ensureOk(res, 'BookStack');
    return readJsonLimited<T>(res, 'BookStack', this.maxBytes);
  }

  private async all<T>(path: string): Promise<T[]> {
    const out: T[] = [];
    for (let offset = 0; ; offset += 500) {
      const r = await this.api<{ data: T[]; total: number }>(
        `${path}${path.includes('?') ? '&' : '?'}count=500&offset=${offset}`,
      );
      out.push(...r.data);
      if (out.length >= r.total || !r.data.length) break;
    }
    return out;
  }

  async listBooks() {
    const books = await this.all<{ id: number; slug: string; name: string }>('books');
    this.books = new Map(books.map((b) => [b.id, { slug: b.slug, name: b.name }]));
    return books.map((b) => ({ id: String(b.id), slug: b.slug, name: b.name }));
  }

  async listPages() {
    if (!this.books) await this.listBooks();
    const wanted = new Set(this.cfg.books ?? []);
    const pages = await this.all<BsPage>('pages');
    return pages
      .filter((p) => !p.draft && (!wanted.size || wanted.has(this.books!.get(p.book_id)?.slug ?? '')))
      .map((p) => ({ id: String(p.id), bookId: String(p.book_id), version: `${p.updated_at}#${p.revision_count}` }));
  }

  async getPage(id: string): Promise<RawDocument> {
    if (!this.books) await this.listBooks();
    const p = await this.api<
      BsPage & {
        html: string;
        markdown: string;
        tags: { name: string; value: string }[];
        created_by: { name: string };
        updated_by: { name: string };
        owned_by?: { name: string };
      }
    >(`pages/${id}`);
    const book = this.books!.get(p.book_id);
    let chapter = p.chapter_id ? this.chapters.get(p.chapter_id) : undefined;
    if (p.chapter_id && !chapter) {
      chapter = (await this.api<{ name: string }>(`chapters/${p.chapter_id}`).catch(() => ({ name: '' }))).name;
      this.chapters.set(p.chapter_id, chapter);
    }
    const md = p.markdown?.trim() ? p.markdown : null;
    const metatags: Record<string, string> = {};
    for (const t of p.tags ?? []) metatags[t.name] = t.value ?? '';
    return {
      externalId: String(p.id),
      uri: `${this.cfg.baseUrl.replace(/\/$/, '')}/books/${book?.slug ?? p.book_id}/page/${p.slug}`,
      path: [book?.name, chapter, p.name].filter(Boolean).join('/'),
      name: md ? `${p.slug}.md` : `${p.slug}.html`,
      body: Buffer.from(md ?? `<html><head><title>${p.name}</title></head><body><main>${p.html}</main></body></html>`),
      title: p.name,
      version: `${p.updated_at}#${p.revision_count}`,
      timestamp: new Date(p.updated_at).toISOString(),
      createdAt: new Date(p.created_at).toISOString(),
      author: p.created_by?.name ? [{ name: p.created_by.name }] : [],
      modifiedBy: p.updated_by?.name,
      sourceTags: (p.tags ?? [])
        .map((t) => (t.value ? `${t.name}: ${t.value}` : t.name))
        .concat((p.tags ?? []).map((t) => t.value || t.name)),
      metatags: { ...metatags, ...(p.owned_by?.name ? { owner: p.owned_by.name } : {}) },
    };
  }
}

/** Any WikiAdapter as a connector. */
export class WikiAdapterConnector implements Connector {
  readonly type = 'bookstack' as const;
  readonly mode = 'snapshot' as const;
  constructor(
    readonly id: string,
    private readonly adapter: WikiAdapter,
  ) {}

  async *listChanges(): AsyncIterable<ChangeEvent> {
    for (const p of await this.adapter.listPages())
      yield { op: 'upsert', ref: { externalId: p.id }, version: p.version };
  }

  fetchDocument(ref: SourceRef) {
    return this.adapter.getPage(ref.externalId);
  }

  async test() {
    try {
      const books = await this.adapter.listBooks();
      return { ok: true, message: `${books.length} Bücher sichtbar` };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }
}
