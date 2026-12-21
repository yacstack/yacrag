import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  DocumentTooLargeError,
  SourceUnreachableError,
  collectLimited,
  detectFiletype,
  globMatch,
  isImage,
  parseFrontmatter,
  type ChangeEvent,
  type Connector,
  type RawDocument,
  type SourceRef,
} from '@yacrag/core';
import type { ConnectorLimits } from './limits.ts';
import { assertPublicUrl, publicLookup, rulesOnce, type DomainRules } from './net-guard.ts';

export interface S3SourceConfig {
  bucket: string;
  prefix?: string;
  endpoint?: string;
  region?: string;
  forcePathStyle?: boolean;
  include?: string[];
  exclude?: string[];
  /** Public base URL for citations, else `s3://bucket/key`. */
  uriBase?: string;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;
const isSidecarKey = (k: string) => /\.(png|jpe?g|gif|webp|mp3|mp4)\.md$/i.test(k);

/**
 * S3 source (FR-CON-06): Bucket + prefix, changes by ETag. Images get an OCR sidecar `<key>.md` next to them
 * (FR-MED-01); a sidecar is not a document of its own but the text of its image (FR-MED-03), so a changed
 * sidecar re-indexes the image.
 */
/** Port of an S3 endpoint (AWS without endpoint: the web port of the protocol). */
const s3Port = (endpoint: string | undefined, fallback: number) =>
  endpoint ? Number(new URL(endpoint).port) || fallback : fallback;

export class S3Connector implements Connector {
  readonly type = 's3' as const;
  readonly mode = 'snapshot' as const;
  private readonly client: S3Client;
  private readonly maxBytes: number;

  constructor(
    readonly id: string,
    private readonly cfg: S3SourceConfig,
    creds: { accessKeyId: string; secretAccessKey: string },
    limits: ConnectorLimits = {},
  ) {
    this.maxBytes = limits.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
    this.publicOnly = Boolean(limits.publicOnly);
    this.domains = rulesOnce(limits.domains);
    if (limits.publicOnly && cfg.endpoint && !/^https?:\/\//i.test(cfg.endpoint))
      throw new Error('Endpoint muss mit http:// oder https:// beginnen');
    this.client = new S3Client({
      region: cfg.region ?? 'us-east-1',
      endpoint: cfg.endpoint,
      forcePathStyle: cfg.forcePathStyle ?? Boolean(cfg.endpoint),
      credentials: creds,
      // Sources of workspace admins: every connection resolves through a lookup that refuses internal addresses.
      ...(limits.publicOnly
        ? {
            requestHandler: {
              httpAgent: new HttpAgent({ lookup: publicLookup(s3Port(cfg.endpoint, 80)) }),
              httpsAgent: new HttpsAgent({ lookup: publicLookup(s3Port(cfg.endpoint, 443)) }),
            },
          }
        : {}),
    });
  }

  private readonly publicOnly: boolean;
  private readonly domains: () => Promise<DomainRules>;
  private checked: Promise<unknown> | null = null;

  /** Sources of workspace admins: the endpoint must be public (an IP literal skips the agents' DNS lookup). */
  private async guard() {
    if (this.publicOnly && this.cfg.endpoint)
      await (this.checked ??= this.domains().then((r) => assertPublicUrl(this.cfg.endpoint!, undefined, r)));
  }

  private ok(key: string) {
    const rel = key.slice((this.cfg.prefix ?? '').length);
    return (
      (!this.cfg.include?.length || this.cfg.include.some((g) => globMatch(g, rel))) &&
      !(this.cfg.exclude ?? []).some((g) => globMatch(g, rel))
    );
  }

  async *listChanges(): AsyncIterable<ChangeEvent> {
    const objects = new Map<string, string>();
    let token: string | undefined;
    try {
      do {
        await this.guard();
        const res = await this.client.send(
          new ListObjectsV2Command({ Bucket: this.cfg.bucket, Prefix: this.cfg.prefix, ContinuationToken: token }),
        );
        for (const o of res.Contents ?? [])
          if (o.Key && !o.Key.endsWith('/')) objects.set(o.Key, (o.ETag ?? '').replace(/"/g, ''));
        token = res.IsTruncated ? res.NextContinuationToken : undefined;
      } while (token);
    } catch (e) {
      const status = (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      throw new SourceUnreachableError(
        `S3 nicht erreichbar: ${(e as Error).name} ${status ?? ''}`.trim(),
        status === 403,
      );
    }
    for (const [key, etag] of objects) {
      if (!this.ok(key)) continue;
      if (isSidecarKey(key)) continue;
      // Version of an image includes its sidecar, so a corrected sidecar triggers a re-index.
      const side = IMAGE_EXT.test(key) ? objects.get(`${key}.md`) : undefined;
      yield { op: 'upsert', ref: { externalId: key, hint: { etag } }, version: side ? `${etag}+${side}` : etag };
    }
  }

  /** Reads an object up to the size limit: refused on `ContentLength`, and the stream stops at the limit. */
  private async get(key: string) {
    await this.guard();
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.cfg.bucket, Key: key }));
    const stream = res.Body as (AsyncIterable<Uint8Array> & { destroy?: () => void }) | undefined;
    if (res.ContentLength !== undefined && res.ContentLength > this.maxBytes) {
      stream?.destroy?.();
      throw new DocumentTooLargeError(key, res.ContentLength, this.maxBytes);
    }
    return {
      body: stream ? await collectLimited(stream, this.maxBytes, key) : Buffer.alloc(0),
      etag: (res.ETag ?? '').replace(/"/g, ''),
      lastModified: res.LastModified,
      contentType: res.ContentType,
      meta: res.Metadata ?? {},
    };
  }

  async fetchDocument(ref: SourceRef): Promise<RawDocument & { sidecar?: string | null }> {
    const o = await this.get(ref.externalId);
    let sidecar: string | null = null;
    if (isImage(detectFiletype(o.body, ref.externalId))) {
      sidecar = await this.get(`${ref.externalId}.md`).then(
        (s) => s.body.toString('utf8'),
        () => null,
      );
    }
    const rel = ref.externalId.slice((this.cfg.prefix ?? '').length);
    return {
      externalId: ref.externalId,
      uri: this.cfg.uriBase
        ? `${this.cfg.uriBase.replace(/\/$/, '')}/${rel}`
        : `s3://${this.cfg.bucket}/${ref.externalId}`,
      path: rel,
      name: ref.externalId.split('/').pop()!,
      body: o.body,
      mimeType: o.contentType,
      version: o.etag,
      timestamp: o.lastModified?.toISOString(),
      // User metadata of the object, no EXIF (FR-ATT-09).
      metatags: o.meta,
      sidecar,
    };
  }

  /** Writes the sidecar next to the image (the only write into a source, 2.3 Nicht-Ziele). */
  async writeSidecar(imageKey: string, markdown: string) {
    const existing = await this.get(`${imageKey}.md`).then(
      (s) => s.body.toString('utf8'),
      () => null,
    );
    // A sidecar corrected by hand is not overwritten; the new OCR goes next to it (5.9 "Offen", proposal).
    const key =
      existing && parseFrontmatter(existing).data.edited === true ? `${imageKey}.ocr-neu.md` : `${imageKey}.md`;
    await this.guard();
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.cfg.bucket,
        Key: key,
        Body: markdown,
        ContentType: 'text/markdown; charset=utf-8',
      }),
    );
  }

  async test() {
    try {
      await this.guard();
      await this.client.send(
        new ListObjectsV2Command({ Bucket: this.cfg.bucket, Prefix: this.cfg.prefix, MaxKeys: 1 }),
      );
      return { ok: true, message: 'Bucket erreichbar' };
    } catch (e) {
      return { ok: false, message: `${(e as Error).name}: ${(e as Error).message}`.slice(0, 300) };
    }
  }
}
