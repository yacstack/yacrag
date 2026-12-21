import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  StoragePrefixConnector,
  WikiConnector,
  apiConnectorId,
  buildConnector,
  copyKeys,
  copyPrefix,
  pushPrefix,
  uploadConnectorId,
  uploadPrefix,
  wikiConnectorId,
  type WikiPageRef,
} from '@yacrag/connectors';
import {
  KeywordTagger,
  encryptSecret,
  log,
  processDocument,
  validateFile,
  type Connector,
  type PipelineContext,
  type RawDocument,
  type SourceRef,
} from '@yacrag/core';
import type { StoredChunk } from '@yacrag/db-rag';
import {
  KEEP_COPY_TYPES,
  promptsWithDefaults,
  type Connector as ConnectorDef,
  type ChunkPosition,
} from '@yacrag/shared';
import { AdminService, platformS3, type Runtime } from '@yacrag/services';

/** Limits and the extraction runner for every document (see app.ts). */
export interface IndexerOptions {
  extract?: PipelineContext['extract'];
  validate?: PipelineContext['validate'];
  maxDocumentBytes?: number;
}

export type IndexOutcome =
  | { kind: 'added' | 'updated' | 'skipped'; documentId: string }
  | { kind: 'blocked'; documentId: string; message: string }
  | { kind: 'failed'; message: string };

/** Builds connectors and pipeline contexts and indexes single documents; shared by sync and ingest jobs. */
export class Indexer {
  private readonly admin: AdminService;
  private readonly tagger: KeywordTagger;

  constructor(
    private readonly rt: Runtime,
    private readonly opts: IndexerOptions = {},
  ) {
    this.admin = new AdminService(rt);
    this.tagger = new KeywordTagger(rt.llm.available ? rt.llm : undefined, async (ws) =>
      ws.length ? (await rt.docs.tagCounts(ws)).map((t) => t.concept) : [],
    );
  }

  /** The connector of a source; the built-in wiki and push sources read the platform's own S3. */
  connectorFor(def: ConnectorDef & { secretsEnc: string | null }): Connector {
    const rt = this.rt;
    if (def.type === 'wiki') {
      const ws = def.id.replace(/^wiki-/, '');
      const pages = async (): Promise<WikiPageRef[]> => {
        const out: WikiPageRef[] = [];
        for (const s of await rt.app.wiki.spaces([ws])) out.push(...(await rt.app.wiki.pages(s.id)));
        return out;
      };
      return new WikiConnector(def.id, rt.storage, pages, (id) => rt.app.wiki.currentKey(id), rt.c.PUBLIC_URL);
    }
    if (def.type === 'api') {
      const ws = def.id.replace(/^api-/, '');
      return new StoragePrefixConnector(def.id, 'api', rt.storage, pushPrefix(ws), (id) => `api://${ws}/${id}`);
    }
    if (def.type === 'upload') {
      const ws = def.id.replace(/^upload-/, '');
      return new StoragePrefixConnector(def.id, 'upload', rt.storage, uploadPrefix(ws), (id) => `upload://${ws}/${id}`);
    }
    return buildConnector(def, this.admin.secretsOf(def), {
      storage: rt.storage,
      workDir: join(tmpdir(), 'yacrag-work', def.id),
      publicUrl: rt.c.PUBLIC_URL,
      factories: rt.ext.connectors,
      platformS3: platformS3(rt.c),
      domains: () => this.admin.domainRules(),
      maxDocumentBytes: this.opts.maxDocumentBytes,
      saveSecrets: async (id, secrets) => {
        await rt.app.connectors.update(id, {}, encryptSecret(JSON.stringify(secrets), rt.c.SECRETS_KEY));
      },
    });
  }

  async context(def: ConnectorDef): Promise<Omit<PipelineContext, 'writeSidecar' | 'existingSidecar'>> {
    const settings = await this.admin.settings();
    return {
      connector: {
        id: def.id,
        type: def.type,
        workspaceIds: def.workspaceIds,
        chunking: def.chunking,
        chunkingRules: def.chunkingRules,
        mapping: (def.config as { mapping?: Record<string, string> }).mapping,
      },
      instanceChunking: settings.chunking as PipelineContext['instanceChunking'],
      documentTypes: settings.documentTypes,
      prompts: promptsWithDefaults(settings.prompts),
      metatagBlocklist: settings.metatagBlocklist,
      embedder: this.rt.embedder,
      tagger: this.tagger,
      llm: this.rt.llm,
      ocr: this.rt.ocr,
      transcriber: this.rt.transcriber,
      transcriptCache: {
        get: (key) => this.rt.storage.getText(`transcripts/${key}.json`),
        put: async (key, value) => {
          await this.rt.storage.put(`transcripts/${key}.json`, value, 'application/json');
        },
      },
      extract: this.opts.extract,
      validate: this.opts.validate,
      maxDocumentBytes: this.opts.maxDocumentBytes,
    };
  }

  /** Fetches, processes and stores one document. Errors land in the processing log, never stop the run. */
  async indexOne(
    def: ConnectorDef,
    conn: Connector,
    ref: SourceRef,
    ctx: Omit<PipelineContext, 'writeSidecar' | 'existingSidecar'>,
  ): Promise<IndexOutcome> {
    try {
      const raw = (await conn.fetchDocument(ref)) as Awaited<ReturnType<Connector['fetchDocument']>> & {
        sidecar?: string | null;
      };
      const writer = (conn as { writeSidecar?: (k: string, md: string) => Promise<void> }).writeSidecar;
      const res = await processDocument(raw, {
        ...ctx,
        reuseEmbeddings: await this.rt.docs.embeddingsOf(def.id, raw.externalId, this.rt.embedder.model),
        existingSidecar: raw.sidecar ?? null,
        writeSidecar: writer ? writer.bind(conn) : undefined,
      });
      // keepCopy: only files that passed the validation are copied; a blocked one loses an older copy.
      if (Indexer.keepsCopy(def)) {
        if (res.status === 'blocked') await this.dropCopy(def.id, raw.externalId);
        else await this.saveCopy(def, raw);
      }
      const prev = await this.rt.docs.hashOf(def.id, raw.externalId);
      if (!res.attributes.id) res.attributes.id = randomUUID();
      const chunks: StoredChunk[] = res.chunks.map((c) => ({ ...c, position: c.position as ChunkPosition }));
      const documentId = await this.rt.docs.tx((client) =>
        this.rt.docs.upsert(client, res.attributes, def.id, chunks, {
          status: res.status,
          message: res.message,
          extractor: res.extractor,
          embeddingModel: this.rt.embedder.model,
        }),
      );
      if (res.unmappedTags.length)
        await this.rt.docs.log(
          def.id,
          'info',
          `Nicht zugeordnete Tags: ${res.unmappedTags.slice(0, 20).join(', ')}`,
          raw.externalId,
        );
      if (res.status === 'blocked') {
        await this.rt.docs.log(def.id, 'warn', res.message ?? 'Blockiert', raw.externalId);
        return { kind: 'blocked', documentId, message: res.message ?? 'Blockiert' };
      }
      if (res.status === 'skipped') {
        await this.rt.docs.log(def.id, 'warn', res.message ?? 'übersprungen', raw.externalId);
        return { kind: 'skipped', documentId };
      }
      return { kind: prev ? 'updated' : 'added', documentId };
    } catch (e) {
      const message = (e as Error).message.slice(0, 1000);
      log('warn', 'index.failed', { connectorId: def.id, error: e as Error });
      await this.rt.docs.log(def.id, 'error', message, ref.externalId).catch(() => undefined);
      return { kind: 'failed', message };
    }
  }

  /** The source keeps copies of its originals in the platform's S3. */
  static keepsCopy(def: ConnectorDef) {
    return def.keepCopy && (KEEP_COPY_TYPES as readonly string[]).includes(def.type);
  }

  /** Original and its metadata to `copies/<id>/`. A failed copy is logged; the document is indexed anyway. */
  async saveCopy(def: ConnectorDef, raw: RawDocument) {
    const k = copyKeys(def.id, raw.externalId);
    try {
      await this.rt.storage.put(k.file, raw.body, raw.mimeType || 'application/octet-stream');
      const meta = {
        externalId: raw.externalId,
        name: raw.name,
        uri: raw.uri,
        path: raw.path ?? null,
        mimeType: raw.mimeType ?? null,
        version: raw.version,
        timestamp: raw.timestamp ?? null,
        copiedAt: new Date().toISOString(),
      };
      await this.rt.storage.put(k.meta, JSON.stringify(meta), 'application/json');
    } catch (e) {
      await this.rt.docs
        .log(def.id, 'warn', `Kopie nicht gespeichert: ${(e as Error).message}`.slice(0, 1000), raw.externalId)
        .catch(() => undefined);
    }
  }

  /**
   * Copy for an unchanged document that has none yet (`keepCopy` switched on after it was indexed). Validated
   * again, so a blocked document (which never has a copy) does not get one this way.
   */
  async copyOnly(def: ConnectorDef, conn: Connector, ref: SourceRef) {
    try {
      const raw = await conn.fetchDocument(ref);
      const v = await (this.opts.validate ?? validateFile)(raw.body, raw.name, raw.mimeType);
      if (v.verdict === 'clean') await this.saveCopy(def, raw);
    } catch (e) {
      await this.rt.docs
        .log(def.id, 'warn', `Kopie nicht gespeichert: ${(e as Error).message}`.slice(0, 1000), ref.externalId)
        .catch(() => undefined);
    }
  }

  async dropCopy(connectorId: string, externalId: string) {
    const k = copyKeys(connectorId, externalId);
    await this.rt.storage.delete(k.file).catch(() => undefined);
    await this.rt.storage.delete(k.meta).catch(() => undefined);
  }

  /** Segments of the copies a source has (one listing per run instead of a HEAD per document). */
  async copySegments(connectorId: string): Promise<Set<string>> {
    const prefix = `${copyPrefix(connectorId)}/`;
    const out = new Set<string>();
    for await (const o of this.rt.storage.list(prefix)) {
      if (o.key.endsWith('/file')) out.add(o.key.slice(prefix.length, -'/file'.length));
    }
    return out;
  }

  /** Workspace of a built-in source from its fixed ID. */
  static builtinWorkspace(connectorId: string) {
    const m = /^(wiki|api|upload)-(.+)$/.exec(connectorId);
    return m ? { type: m[1] as 'wiki' | 'api' | 'upload', workspaceId: m[2]! } : null;
  }

  async ensureBuiltin(connectorId: string) {
    const b = Indexer.builtinWorkspace(connectorId);
    if (!b) return null;
    if (!(await this.rt.app.workspaces.get(b.workspaceId))) return null;
    const ids = { wiki: wikiConnectorId, api: apiConnectorId, upload: uploadConnectorId } as const;
    const names = { wiki: 'Wiki', api: 'Push-API', upload: 'Uploads' } as const;
    return this.rt.app.connectors.ensureBuiltin(ids[b.type](b.workspaceId), b.type, names[b.type], b.workspaceId);
  }
}
