import { createHash } from 'node:crypto';
import type { Connector as ConnectorDef } from '@yacrag/shared';
import type { Connector, Storage } from '@yacrag/core';
import { BookstackAdapter, WikiAdapterConnector } from './bookstack.ts';
import { FolderConnector, type FolderConfig } from './folder.ts';
import { GitConnector, type GitConfig } from './git.ts';
import { MoodleConnector, type MoodleConfig } from './moodle.ts';
import { S3Connector, type S3SourceConfig } from './s3.ts';
import { StoragePrefixConnector, encodeId } from './storage-prefix.ts';
import { WebConnector, type WebConfig } from './web.ts';
import { WebdavConnector, type WebdavConfig } from './webdav.ts';

export * from './folder.ts';
export * from './git.ts';
export * from './s3.ts';
export * from './storage-prefix.ts';
export * from './bookstack.ts';
export * from './moodle.ts';
export * from './web.ts';
export * from './webdav.ts';
export * from './push.ts';
export * from './http.ts';
export * from './limits.ts';
export * from './net-guard.ts';
import type { ConnectorLimits } from './limits.ts';
import type { DomainRules } from './net-guard.ts';

/** Fixed connector IDs of the built-in sources per workspace. */
export const wikiConnectorId = (workspaceId: string) => `wiki-${workspaceId}`;
export const apiConnectorId = (workspaceId: string) => `api-${workspaceId}`;
export const pushPrefix = (workspaceId: string) => `api/${workspaceId}`;
export const agentPrefix = (connectorId: string) => `agent/${connectorId}`;
/** Files people upload in the UI (media page): one built-in source and one S3 folder per workspace. */
export const uploadConnectorId = (workspaceId: string) => `upload-${workspaceId}`;
export const uploadPrefix = (workspaceId: string) => `uploads/${workspaceId}`;
/** Copies of a source's originals (`keepCopy`): `<prefix>/<segment>/file` and `meta.json`. */
export const copyPrefix = (connectorId: string) => `copies/${connectorId}`;

/** Longest base64url segment; longer IDs (long URLs) would push the key past S3's 1024 bytes. */
const COPY_SEGMENT_MAX = 600;

/**
 * Keys of one copy. The segment is the base64url external ID, or `=` + its SHA-256 when that is too long (`=` is
 * not in the base64url alphabet, so the two never collide). `meta.json` holds the external ID either way.
 */
export const copyKeys = (connectorId: string, externalId: string) => {
  const enc = encodeId(externalId);
  const segment = enc.length <= COPY_SEGMENT_MAX ? enc : `=${createHash('sha256').update(externalId).digest('hex')}`;
  const base = `${copyPrefix(connectorId)}/${segment}`;
  return { segment, file: `${base}/file`, meta: `${base}/meta.json` };
};

export interface ConnectorDeps {
  storage: Storage;
  workDir: string;
  publicUrl: string;
  /** Stores rotated secrets (e.g. a refresh token). */
  saveSecrets: (connectorId: string, secrets: Record<string, string>) => Promise<void>;
  /** Largest document a source may deliver; default 25 MB (`DEFAULT_MAX_DOCUMENT_BYTES`). */
  maxDocumentBytes?: number;
  /** The platform's own S3 access, for S3 sources with `platformCredentials`. */
  platformS3?: PlatformS3;
  /** Domain lists of the super admin for sources of workspace admins (`publicOnly`). */
  domains?: () => Promise<DomainRules>;
  /** Source types that come from outside the core, by type (`Extensions` of the runtime). */
  factories?: Record<string, ConnectorFactory>;
}

/** Builds the connector of a source type that is not part of the core. */
export type ConnectorFactory = (
  def: ConnectorDef,
  secrets: Record<string, string>,
  deps: ConnectorDeps,
  limits: ConnectorLimits,
) => Connector;

export interface PlatformS3 {
  endpoint?: string;
  region: string;
  forcePathStyle: boolean;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/**
 * Config and keys of an S3 source: its own keys, or with `platformCredentials` the platform's keys with the
 * platform's endpoint, region and path style as defaults. The platform bucket (wiki originals, uploads, other
 * instances' prefixes) is never a source with the platform's keys.
 */
export function resolveS3Source(
  cfg: S3SourceConfig & { platformCredentials?: boolean },
  secrets: Record<string, string>,
  platform: PlatformS3 | undefined,
): { cfg: S3SourceConfig; creds: { accessKeyId: string; secretAccessKey: string } } {
  if (!cfg.platformCredentials) {
    return { cfg, creds: { accessKeyId: secrets.accessKeyId ?? '', secretAccessKey: secrets.secretAccessKey ?? '' } };
  }
  if (!platform) throw new Error('Kein Plattform-S3 konfiguriert');
  const endpoint = cfg.endpoint ?? platform.endpoint;
  // By name, whatever the endpoint: spellings like `:443`, `/.`, an IP or an AWS region host reach the same bucket.
  if (cfg.bucket.toLowerCase() === platform.bucket.toLowerCase()) {
    throw new Error('Der Plattform-Bucket kann keine Quelle sein');
  }
  return {
    cfg: {
      ...cfg,
      endpoint,
      region: cfg.region ?? platform.region,
      forcePathStyle: cfg.forcePathStyle ?? platform.forcePathStyle,
    },
    creds: { accessKeyId: platform.accessKeyId, secretAccessKey: platform.secretAccessKey },
  };
}

/** Builds the connector of a configured source (FR-CON-01: the core knows no source specifics). */
export function buildConnector(def: ConnectorDef, secrets: Record<string, string>, deps: ConnectorDeps): Connector {
  const c = def.config as Record<string, unknown>;
  const publicOnly = Boolean(def.publicOnly);
  const limits = { maxDocumentBytes: deps.maxDocumentBytes, publicOnly, domains: deps.domains };
  switch (def.type) {
    case 'folder':
      // Server folders read the server's own disk: never for sources of workspace admins.
      if (publicOnly) throw new Error('Server-Ordner können nur Mandanten-Admins anbinden');
      return new FolderConnector(def.id, c as unknown as FolderConfig, limits);
    case 'git':
      return new GitConnector(def.id, c as unknown as GitConfig, deps.workDir, secrets.token, limits);
    case 's3': {
      if (publicOnly && c.platformCredentials)
        throw new Error('Plattform-Zugangsdaten können nur Mandanten-Admins verwenden');
      const s3 = resolveS3Source(c as unknown as S3SourceConfig, secrets, deps.platformS3);
      return new S3Connector(def.id, s3.cfg, s3.creds, limits);
    }
    case 'bookstack':
      return new WikiAdapterConnector(
        def.id,
        new BookstackAdapter(
          c as { baseUrl: string; books?: string[] },
          secrets.tokenId ?? '',
          secrets.tokenSecret ?? '',
          deps.maxDocumentBytes,
          publicOnly,
          deps.domains,
        ),
      );
    case 'moodle':
      return new MoodleConnector(def.id, c as unknown as MoodleConfig, secrets.token ?? '', limits);
    case 'web':
      return new WebConnector(def.id, c as unknown as WebConfig, limits);
    case 'webdav':
      return new WebdavConnector(
        def.id,
        c as unknown as WebdavConfig,
        { username: secrets.username, password: secrets.password },
        limits,
      );
    case 'agent':
      return new StoragePrefixConnector(
        def.id,
        'agent',
        deps.storage,
        agentPrefix(def.id),
        (id) => `agent://${def.id}/${id}`,
      );
    default: {
      const factory = deps.factories && Object.hasOwn(deps.factories, def.type) ? deps.factories[def.type] : undefined;
      if (!factory) throw new Error(`Der Quelltyp „${def.type}“ ist in diesem Build nicht enthalten`);
      return factory(def, secrets, deps, limits);
    }
  }
}
