import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { Config } from './config.ts';

export interface StoredObject {
  key: string;
  etag: string;
  size: number;
  lastModified: Date;
}

/**
 * The platform storage: wiki originals, sidecars, drafts, uploads, pushed files, skills. Keys are relative to the
 * tenant's root (S3: S3_PREFIX). Code outside core only uses this interface; the backend comes from STORAGE_DRIVER
 * (today `s3`; a local folder follows for yacRag Local).
 */
export interface Storage {
  /** Creates the bucket or folder if it is missing (development, S3_CREATE_BUCKET). */
  prepare(): Promise<void>;
  put(
    key: string,
    body: Buffer | string,
    contentType?: string,
    meta?: Record<string, string>,
  ): Promise<{ etag: string }>;
  get(key: string): Promise<{
    body: Buffer;
    etag: string;
    contentType: string | undefined;
    lastModified?: Date;
    meta: Record<string, string>;
  } | null>;
  getText(key: string): Promise<string | null>;
  head(key: string): Promise<{ etag: string; size: number; lastModified?: Date } | null>;
  delete(key: string): Promise<void>;
  /** Lists every object under a prefix (relative keys). */
  list(prefix: string): AsyncIterable<StoredObject>;
}

/** The platform storage named by STORAGE_DRIVER. */
export function createStorage(c: Config): Storage {
  switch (c.STORAGE_DRIVER) {
    case 's3':
      return S3Storage.fromConfig(c);
  }
}

/** The tenant's S3 bucket/prefix. Keys passed in and returned are relative to S3_PREFIX. */
export class S3Storage implements Storage {
  readonly client: S3Client;
  constructor(
    readonly bucket: string,
    private readonly prefix: string,
    client: S3Client,
  ) {
    this.client = client;
  }

  /** The storage to copy from when the platform storage moves (`S3_MIGRATE_FROM_*`), else null. */
  static migrationSource(c: Config): S3Storage | null {
    if (!c.S3_MIGRATE_FROM_BUCKET) return null;
    if (!c.S3_MIGRATE_FROM_ACCESS_KEY || !c.S3_MIGRATE_FROM_SECRET_KEY) {
      throw new Error('S3_MIGRATE_FROM_ACCESS_KEY und S3_MIGRATE_FROM_SECRET_KEY fehlen');
    }
    return new S3Storage(
      c.S3_MIGRATE_FROM_BUCKET,
      c.S3_MIGRATE_FROM_PREFIX,
      new S3Client({
        region: c.S3_MIGRATE_FROM_REGION,
        endpoint: c.S3_MIGRATE_FROM_ENDPOINT,
        forcePathStyle: c.S3_MIGRATE_FROM_FORCE_PATH_STYLE,
        credentials: { accessKeyId: c.S3_MIGRATE_FROM_ACCESS_KEY, secretAccessKey: c.S3_MIGRATE_FROM_SECRET_KEY },
      }),
    );
  }

  static fromConfig(c: Config): S3Storage {
    return new S3Storage(
      c.S3_BUCKET,
      c.S3_PREFIX,
      new S3Client({
        region: c.S3_REGION,
        endpoint: c.S3_ENDPOINT,
        forcePathStyle: c.S3_FORCE_PATH_STYLE,
        credentials: { accessKeyId: c.S3_ACCESS_KEY, secretAccessKey: c.S3_SECRET_KEY },
      }),
    );
  }

  private full(key: string) {
    return this.prefix ? `${this.prefix.replace(/\/$/, '')}/${key}` : key;
  }

  private rel(key: string) {
    const p = this.prefix ? `${this.prefix.replace(/\/$/, '')}/` : '';
    return key.startsWith(p) ? key.slice(p.length) : key;
  }

  /** Creates the bucket if it does not exist. */
  async prepare(): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch {
      await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
    }
  }

  async put(
    key: string,
    body: Buffer | string,
    contentType = 'application/octet-stream',
    meta?: Record<string, string>,
  ) {
    const res = await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: this.full(key),
        Body: body,
        ContentType: contentType,
        Metadata: meta,
      }),
    );
    return { etag: (res.ETag ?? '').replace(/"/g, '') };
  }

  async get(key: string): Promise<{
    body: Buffer;
    etag: string;
    contentType: string | undefined;
    lastModified?: Date;
    meta: Record<string, string>;
  } | null> {
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.full(key) }));
      const bytes = await res.Body!.transformToByteArray();
      return {
        body: Buffer.from(bytes),
        etag: (res.ETag ?? '').replace(/"/g, ''),
        contentType: res.ContentType,
        lastModified: res.LastModified,
        meta: res.Metadata ?? {},
      };
    } catch (e) {
      if (
        (e as { name?: string }).name === 'NoSuchKey' ||
        (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404
      )
        return null;
      throw e;
    }
  }

  async getText(key: string): Promise<string | null> {
    return (await this.get(key))?.body.toString('utf8') ?? null;
  }

  async head(key: string): Promise<{ etag: string; size: number; lastModified?: Date } | null> {
    try {
      const res = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: this.full(key) }));
      return { etag: (res.ETag ?? '').replace(/"/g, ''), size: res.ContentLength ?? 0, lastModified: res.LastModified };
    } catch {
      return null;
    }
  }

  async delete(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: this.full(key) }));
  }

  /** Lists every object under a prefix (relative keys). */
  async *list(prefix: string, bucket = this.bucket, absolute = false): AsyncIterable<StoredObject> {
    let token: string | undefined;
    do {
      const res = await this.client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: absolute ? prefix : this.full(prefix),
          ContinuationToken: token,
        }),
      );
      for (const o of res.Contents ?? []) {
        if (!o.Key) continue;
        yield {
          key: absolute ? o.Key : this.rel(o.Key),
          etag: (o.ETag ?? '').replace(/"/g, ''),
          size: o.Size ?? 0,
          lastModified: o.LastModified ?? new Date(0),
        };
      }
      token = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (token);
  }
}

/**
 * Copies every object of one storage into another under the same relative key (platform storage moving, e.g.
 * from Hetzner to SeaweedFS). Objects already in the target with the same size are skipped, so a second run only
 * copies what is missing. The source is never changed.
 */
export async function copyStorage(
  from: Storage,
  to: Storage,
  onProgress: (p: { copied: number; skipped: number; bytes: number }) => void = () => undefined,
): Promise<{ copied: number; skipped: number; bytes: number }> {
  const stats = { copied: 0, skipped: 0, bytes: 0 };
  for await (const o of from.list('')) {
    if (o.key.endsWith('/')) continue;
    const there = await to.head(o.key);
    if (there && there.size === o.size) {
      stats.skipped++;
    } else {
      const obj = await from.get(o.key);
      if (!obj) continue; // deleted meanwhile
      await to.put(
        o.key,
        obj.body,
        obj.contentType ?? 'application/octet-stream',
        Object.keys(obj.meta).length ? obj.meta : undefined,
      );
      stats.copied++;
      stats.bytes += obj.body.length;
    }
    if ((stats.copied + stats.skipped) % 200 === 0) onProgress(stats);
  }
  return stats;
}
