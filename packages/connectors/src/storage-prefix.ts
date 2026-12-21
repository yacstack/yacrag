import {
  SourceUnreachableError,
  type ChangeEvent,
  type Connector,
  type RawDocument,
  type SourceRef,
  type Storage,
} from '@yacrag/core';
import type { PushMetadata, SourceType } from '@yacrag/shared';

/** Encodes an external ID into one S3 key segment (any characters, no slashes). */
export const encodeId = (id: string) => Buffer.from(id, 'utf8').toString('base64url');
export const decodeId = (seg: string) => Buffer.from(seg, 'base64url').toString('utf8');

/** S3 layout of a pushed document: `<prefix>/<encoded externalId>/file` + `meta.json`. */
export const pushKeys = (prefix: string, externalId: string) => {
  const base = `${prefix.replace(/\/$/, '')}/${encodeId(externalId)}`;
  return { file: `${base}/file`, meta: `${base}/meta.json` };
};

export interface StoredMeta extends PushMetadata {
  name: string;
  contentType?: string;
  /** Who stored the file (person or service key); may replace or delete it. Older uploads keep it in `owner`. */
  uploadedBy?: string;
}

/**
 * Documents the platform keeps in its own S3 for a source that pushes: the push API (FR-CON-16, `api`) and the
 * sync agent on users' machines (G1, `agent`). Both deliver over the same connector interface (FR-CON-07).
 */
export class StoragePrefixConnector implements Connector {
  readonly mode = 'snapshot' as const;
  constructor(
    readonly id: string,
    readonly type: Extract<SourceType, 'api' | 'agent' | 'upload'>,
    private readonly storage: Storage,
    private readonly prefix: string,
    private readonly uriFor: (externalId: string, meta: StoredMeta) => string,
  ) {}

  async *listChanges(): AsyncIterable<ChangeEvent> {
    try {
      for await (const o of this.storage.list(`${this.prefix.replace(/\/$/, '')}/`)) {
        const m = /\/([^/]+)\/file$/.exec(o.key);
        if (!m) continue;
        yield { op: 'upsert', ref: { externalId: decodeId(m[1]!) }, version: o.etag };
      }
    } catch (e) {
      throw new SourceUnreachableError(`Speicher nicht erreichbar: ${(e as Error).message}`);
    }
  }

  async fetchDocument(ref: SourceRef): Promise<RawDocument> {
    const keys = pushKeys(this.prefix, ref.externalId);
    const [file, metaText] = await Promise.all([this.storage.get(keys.file), this.storage.getText(keys.meta)]);
    if (!file) throw new Error(`Not found: ${ref.externalId}`);
    const meta: StoredMeta = metaText
      ? JSON.parse(metaText)
      : { name: ref.externalId.split('/').pop() ?? ref.externalId };
    return {
      externalId: ref.externalId,
      uri: meta.uri ?? this.uriFor(ref.externalId, meta),
      path: meta.path ?? ref.externalId,
      name: meta.name,
      body: file.body,
      mimeType: meta.contentType,
      title: meta.title,
      version: meta.version ?? file.etag,
      timestamp: meta.timestamp ?? file.lastModified?.toISOString(),
      author: meta.author,
      sourceTags: meta.tags,
      metatags: {
        ...(meta.metatags ?? {}),
        ...(meta.owner ? { owner: meta.owner } : {}),
        ...(meta.documentType ? { documentType: meta.documentType } : {}),
        ...(meta.validUntil ? { validUntil: meta.validUntil } : {}),
        ...(meta.keywords?.length ? { keywords: meta.keywords.join(', ') } : {}),
      },
    };
  }
}

/** The platform's own wiki as a source (FR-WIK-06): same connector interface as every other source. */
export interface WikiPageRef {
  id: string;
  spaceId: string;
  version: number;
  path: string;
  title: string;
  updatedAt: string;
  updatedBy: string;
}

export class WikiConnector implements Connector {
  readonly type = 'wiki' as const;
  readonly mode = 'snapshot' as const;
  constructor(
    readonly id: string,
    private readonly storage: Storage,
    private readonly pages: () => Promise<WikiPageRef[]>,
    private readonly currentKey: (pageId: string) => Promise<string | null>,
    private readonly publicUrl: string,
  ) {}

  async *listChanges(): AsyncIterable<ChangeEvent> {
    for (const p of await this.pages()) yield { op: 'upsert', ref: { externalId: p.id }, version: String(p.version) };
  }

  async fetchDocument(ref: SourceRef): Promise<RawDocument> {
    const page = (await this.pages()).find((p) => p.id === ref.externalId);
    const key = await this.currentKey(ref.externalId);
    const text = key ? await this.storage.get(key) : null;
    if (!page || !text) throw new Error(`Wiki page not found: ${ref.externalId}`);
    return {
      externalId: page.id,
      uri: `${this.publicUrl.replace(/\/$/, '')}/wiki/${page.spaceId}/${page.id}`,
      path: page.path,
      name: `${page.path.split('/').pop()}.md`,
      body: text.body,
      mimeType: 'text/markdown',
      title: page.title,
      version: String(page.version),
      timestamp: page.updatedAt,
      author: [{ name: page.updatedBy }],
      modifiedBy: page.updatedBy,
    };
  }
}
