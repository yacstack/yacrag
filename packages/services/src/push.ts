import { canRead, hasScope, isWorkspaceAdmin, type Principal } from '@yacrag/auth';
import {
  apiConnectorId,
  publicFetch,
  pushKeys,
  pushPrefix,
  readBodyLimited,
  uploadConnectorId,
  uploadPrefix,
  type StoredMeta,
} from '@yacrag/connectors';
import {
  DocumentTooLargeError,
  SourceUnreachableError,
  firstHeading,
  mimeOf,
  parseFrontmatter,
  sha256,
  withFrontmatter,
} from '@yacrag/core';
import { QUEUES, type IngestJob } from '@yacrag/db-rag';
import {
  Filetype,
  PUSH_MAX_BYTES,
  trimChars,
  type PushAccepted,
  type PushMetadata,
  type PushStatus,
  type PushTarget,
  type UploadJobState,
} from '@yacrag/shared';
import { AdminService } from './admin.ts';
import { ServiceError, badRequest, forbidden, notFound } from './errors.ts';
import type { Runtime } from './runtime.ts';
import { etagOf, type WikiService } from './wiki.ts';

/**
 * Push API (FR-CON-16): a system delivers single documents into a workspace, to one of the places people see:
 * - `dokumente` (default) and `medien`: the workspace's source „Uploads“ (`uploads/<workspace>/…` in S3), listed
 *   under Dokumente; images, audio and video also appear under Medien. `medien` accepts only those.
 * - `wiki`: a Markdown or text file becomes a wiki page of a space of the workspace (path = external ID without
 *   the extension), created or updated through the wiki service with versions and immediate indexing.
 * There is no source of its own any more. Items pushed before targets existed (`api-<workspace>`) can still be
 * read, queried and deleted.
 */
function check(p: Principal, workspaceId: string) {
  if (!hasScope(p, 'ingest:write') || p.kind !== 'service_key')
    throw forbidden('scope_required', 'Scope ingest:write fehlt');
  if (!canRead(p, workspaceId))
    throw forbidden('workspace_forbidden', 'Schlüssel ist nicht an diesen Workspace gebunden');
}

/** Uploads in the UI (media page): members of the workspace, like writing its wiki. */
function checkUpload(p: Principal, workspaceId: string) {
  if (p.kind === 'service_key')
    throw forbidden('user_required', 'Nur für angemeldete Personen; Systeme nutzen die Push-API');
  if (!canRead(p, workspaceId)) throw forbidden('workspace_forbidden', 'Kein Mitglied dieses Workspace');
}

/**
 * Replacing or deleting a file in „Uploads“: whoever stored it (person or service key), or an admin of the
 * workspace. Files without a recorded owner (older uploads) are left to admins.
 */
async function checkOwnUpload(rt: Runtime, p: Principal, workspaceId: string, metaKey: string) {
  if (isWorkspaceAdmin(p, workspaceId)) return;
  const text = await rt.storage.getText(metaKey);
  if (!text) return; // nothing there yet (new file) or already gone
  const m = JSON.parse(text) as StoredMeta;
  if ((m.uploadedBy ?? m.owner) !== p.id)
    throw forbidden(
      'not_owner',
      'Nur wer die Datei hochgeladen hat oder ein Admin des Workspace darf sie ersetzen oder löschen',
    );
}

/** Largest file the upload accepts. */
export const UPLOAD_MAX_BYTES = 25 * 1024 * 1024;

function checkId(externalId: string) {
  if (!externalId || externalId.length > 1000 || /[\0]/.test(externalId))
    throw badRequest('externalId ungültig (1–1000 Zeichen)');
}

const MEDIA_EXT =
  /\.(png|jpe?g|gif|webp|bmp|tiff?|heic|svg|mp3|wav|m4a|aac|ogg|oga|flac|opus|mp4|m4v|mov|webm|mkv|avi)$/i;
/** Images, audio and video: what the Medien page shows. */
const isMedia = (contentType: string, name: string) =>
  /^(image|audio|video)\//i.test(contentType) || MEDIA_EXT.test(name);

/** File type → extension for a downloaded file whose name has none (`video/mp4` → `.mp4`). */
const EXT_BY_MIME = new Map(Filetype.options.map((t) => [mimeOf(t), t] as const));

/**
 * File name of a download: `filename` of `Content-Disposition`, else the last path segment of the URL, else
 * `download`; an extension from the content type when the name has none.
 */
export function downloadName(url: string, contentType: string, disposition: string | null): string {
  const cd = disposition
    ? (/filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1] ?? /filename="?([^";]+)"?/i.exec(disposition)?.[1])
    : undefined;
  let name = cd ?? new URL(url).pathname.split('/').filter(Boolean).pop() ?? '';
  try {
    name = decodeURIComponent(name);
  } catch {
    // keep it as it is
  }
  name =
    name
      .replace(/[\\/\0]+/g, '_')
      .replace(/^\.+/, '')
      .trim()
      .slice(0, 200) || 'download';
  const ext = EXT_BY_MIME.get(contentType.split(';')[0]!.trim().toLowerCase());
  return /\.[a-z0-9]{1,5}$/i.test(name) || !ext ? name : `${name}.${ext}`;
}

const TEXT_EXT = /\.(md|markdown|txt)$/i;
/** What a wiki page can hold: Markdown or plain text. */
const isText = (contentType: string, name: string) =>
  /^text\/(markdown|x-markdown|plain)\b/i.test(contentType) || TEXT_EXT.test(name);

/** `Rezepte/Desserts/tiramisu.md` → `Rezepte/Desserts/tiramisu`; segments must not be empty or start with a dot. */
function wikiPath(externalId: string): string {
  const path = externalId.replace(TEXT_EXT, '');
  const segs = path.split('/');
  if (!path || path.length > 500 || segs.some((s) => !s || s.startsWith('.')))
    throw badRequest(
      'externalId taugt nicht als Wiki-Pfad: keine leeren Teile, keiner mit „.“ am Anfang, höchstens 500 Zeichen',
    );
  return path;
}

/** Wiki attributes from push metadata; `uri` becomes `source`, the address of the original. */
function wikiAttributes(meta: PushMetadata): Record<string, unknown> {
  const { title: _t, path: _p, uri, ...rest } = meta;
  return { ...rest, ...(uri ? { source: uri } : {}) };
}

export interface PushOptions {
  target?: PushTarget;
  /** Wiki space of the workspace, by ID or slug; required for `wiki`. */
  space?: string;
}

export class PushService {
  constructor(
    private readonly rt: Runtime,
    private readonly wiki: WikiService,
  ) {}

  async put(
    p: Principal,
    workspaceId: string,
    externalId: string,
    file: { body: Buffer; contentType: string; name: string },
    meta: PushMetadata,
    opts: PushOptions = {},
  ): Promise<PushAccepted> {
    check(p, workspaceId);
    checkId(externalId);
    if (file.body.length > PUSH_MAX_BYTES) throw new ServiceError(413, 'too_large', 'Datei größer als 25 MB');
    if (!file.body.length) throw badRequest('Leere Datei');
    const target = opts.target ?? 'dokumente';
    const prev = await this.rt.push.get(workspaceId, externalId);
    // One external ID, one place: moving it means deleting it first, so nothing is left behind in the old place.
    const prevLive = prev && prev.message !== 'delete';
    if (
      prevLive &&
      prev.target !== target &&
      (prev.target !== 'api' || (await this.legacyExists(workspaceId, externalId)))
    )
      throw new ServiceError(
        409,
        'target_changed',
        `Unter dieser externalId liegt schon ein Dokument in „${prev.target}“; erst löschen`,
      );
    const documentKey = `${workspaceId}/${externalId}`;
    if (target === 'wiki') return this.putWiki(p, workspaceId, externalId, file, meta, opts.space, documentKey);
    if (target === 'medien' && !isMedia(file.contentType, file.name))
      throw new ServiceError(
        422,
        'not_media',
        'Unter „medien“ nur Bilder, Audio und Video; andere Dateien nach „dokumente“',
      );

    const stored: StoredMeta = { ...meta, name: file.name, contentType: file.contentType, uploadedBy: p.id };
    const hash = sha256(Buffer.concat([file.body, Buffer.from(JSON.stringify(stored))]));
    if (prev && prev.target === target && prev.content_hash === hash && prev.status !== 'failed')
      return { documentKey, jobId: null, unchanged: true };

    const keys = pushKeys(uploadPrefix(workspaceId), externalId);
    await checkOwnUpload(this.rt, p, workspaceId, keys.meta);
    await this.rt.storage.put(keys.file, file.body, file.contentType);
    await this.rt.storage.put(keys.meta, JSON.stringify(stored), 'application/json');
    await this.rt.app.connectors.ensureBuiltin(uploadConnectorId(workspaceId), 'upload', 'Uploads', workspaceId);
    const job: IngestJob = {
      connectorId: uploadConnectorId(workspaceId),
      externalId,
      op: 'upsert',
      pushId: externalId,
    };
    const jobId = await this.rt.jobs.send(QUEUES.ingest, job);
    await this.rt.push.set(workspaceId, externalId, {
      status: 'pending',
      contentHash: hash,
      jobId,
      message: null,
      target,
    });
    await this.audit(p, 'push.put', documentKey, { target, bytes: file.body.length });
    return { documentKey, jobId, unchanged: false };
  }

  /** Creates or updates the wiki page at the external ID's path; frontmatter in the file and metadata become attributes. */
  private async putWiki(
    p: Principal,
    workspaceId: string,
    externalId: string,
    file: { body: Buffer; contentType: string; name: string },
    meta: PushMetadata,
    spaceRef: string | undefined,
    documentKey: string,
  ): Promise<PushAccepted> {
    if (!hasScope(p, 'wiki:write')) throw forbidden('scope_required', 'Für target=wiki fehlt der Scope wiki:write');
    if (!isText(file.contentType, file.name))
      throw new ServiceError(422, 'wiki_text_only', 'Ins Wiki nur Markdown oder Text (.md, .markdown, .txt)');
    const space = await this.spaceOf(workspaceId, spaceRef);
    const path = wikiPath(externalId);
    const { data, body } = parseFrontmatter(file.body.toString('utf8'));
    const { title: fmTitle, ...fmAttrs } = data;
    const heading = firstHeading(body);
    const title = (
      meta.title ??
      (typeof fmTitle === 'string' && fmTitle.trim() ? fmTitle : null) ??
      heading ??
      path.split('/').pop()!
    ).slice(0, 500);
    const attributes = { ...fmAttrs, ...wikiAttributes(meta) };

    const cur = await this.rt.app.wiki.pageByPath(space.id, path);
    const live = cur && !cur.deletedAt ? cur : null;
    if (live && live.etag === etagOf(`${path}\n${withFrontmatter({ title, ...attributes }, body)}`))
      return { documentKey, jobId: null, unchanged: true };
    const page = await this.wiki.save(
      p,
      space.id,
      live?.id ?? null,
      { path, title, content: body, attributes },
      live?.etag ?? null,
      {
        pushId: externalId,
      },
    );
    await this.rt.push.set(workspaceId, externalId, {
      status: 'pending',
      contentHash: page.etag,
      message: null,
      target: 'wiki',
      ref: page.id,
    });
    await this.audit(p, 'push.put', documentKey, { target: 'wiki', spaceId: space.id, path, pageId: page.id });
    return { documentKey, jobId: null, unchanged: false };
  }

  private async spaceOf(workspaceId: string, ref: string | undefined) {
    if (!ref) throw badRequest('Für target=wiki fehlt space (ID oder Kürzel eines Wiki-Bereichs)');
    const space = (await this.rt.app.wiki.spaces([workspaceId])).find((s) => s.id === ref || s.slug === ref);
    if (!space) throw notFound(`Wiki-Bereich „${ref}“ gibt es in diesem Workspace nicht`);
    return space;
  }

  private async legacyExists(workspaceId: string, externalId: string) {
    return (await this.rt.storage.head(pushKeys(pushPrefix(workspaceId), externalId).file)) !== null;
  }

  async remove(p: Principal, workspaceId: string, externalId: string): Promise<{ jobId: string | null }> {
    check(p, workspaceId);
    checkId(externalId);
    const row = await this.rt.push.get(workspaceId, externalId);
    const target: string = row?.target ?? ((await this.legacyExists(workspaceId, externalId)) ? 'api' : 'dokumente');
    const documentKey = `${workspaceId}/${externalId}`;

    if (target === 'wiki') {
      if (!hasScope(p, 'wiki:write')) throw forbidden('scope_required', 'Für Wiki-Seiten fehlt der Scope wiki:write');
      const page = row?.ref ? await this.rt.app.wiki.getPage(row.ref) : null;
      if (page && !page.deletedAt) await this.wiki.remove(p, page.id, page.etag, { pushId: externalId });
      else await this.rt.push.remove(workspaceId, externalId);
      await this.audit(p, 'push.delete', documentKey, { target });
      return { jobId: null };
    }

    const legacy = target === 'api';
    const keys = pushKeys(legacy ? pushPrefix(workspaceId) : uploadPrefix(workspaceId), externalId);
    if (!legacy) await checkOwnUpload(this.rt, p, workspaceId, keys.meta);
    await Promise.all([this.rt.storage.delete(keys.file), this.rt.storage.delete(keys.meta)]);
    const connectorId = legacy ? apiConnectorId(workspaceId) : uploadConnectorId(workspaceId);
    const job: IngestJob = { connectorId, externalId, op: 'delete', pushId: externalId };
    const jobId = await this.rt.jobs.send(QUEUES.ingest, job);
    await this.rt.push.set(workspaceId, externalId, { status: 'pending', jobId, message: 'delete' });
    await this.audit(p, 'push.delete', documentKey, { target });
    return { jobId };
  }

  private audit(p: Principal, action: string, target: string, details: Record<string, unknown>) {
    return this.rt.app.audit.add({ actor: p.id, actorType: p.actorType, action, target, details });
  }

  /**
   * A file uploaded in the UI: stored as `uploads/<workspace>/…` and indexed by the workspace's built-in source
   * „Uploads“, apart from documents systems deliver through the push API. The file name is the ID, so the same
   * name replaces the file.
   */
  async upload(
    p: Principal,
    workspaceId: string,
    name: string,
    file: { body: Buffer; contentType: string },
  ): Promise<{ jobId: string | null }> {
    checkUpload(p, workspaceId);
    checkId(name);
    if (file.body.length > UPLOAD_MAX_BYTES) throw new ServiceError(413, 'too_large', 'Datei größer als 25 MB');
    if (!file.body.length) throw badRequest('Leere Datei');
    const keys = pushKeys(uploadPrefix(workspaceId), name);
    await checkOwnUpload(this.rt, p, workspaceId, keys.meta);
    // `Ordner/datei.pdf` lands in that folder (path = name); title and file type come from the file name alone.
    const meta: StoredMeta = {
      name: name.split('/').pop() || name,
      contentType: file.contentType,
      owner: p.id,
      uploadedBy: p.id,
    };
    await this.rt.storage.put(keys.file, file.body, file.contentType);
    await this.rt.storage.put(keys.meta, JSON.stringify(meta), 'application/json');
    await this.rt.app.connectors.ensureBuiltin(uploadConnectorId(workspaceId), 'upload', 'Uploads', workspaceId);
    const job: IngestJob = { connectorId: uploadConnectorId(workspaceId), externalId: name, op: 'upsert' };
    const jobId = await this.rt.jobs.send(QUEUES.ingest, job);
    await this.rt.app.audit.add({
      actor: p.id,
      actorType: p.actorType,
      action: 'upload.put',
      target: `${workspaceId}/${name}`,
      details: { bytes: file.body.length },
    });
    return { jobId };
  }

  /**
   * Upload from a URL: the server downloads the file (public addresses only, the super admin's domain lists, at
   * most 25 MB) and stores it like an upload. Audio and video are transcribed by the indexer.
   */
  async uploadFromUrl(
    p: Principal,
    workspaceId: string,
    url: string,
    name?: string,
    folder?: string,
  ): Promise<{ jobId: string | null; name: string }> {
    checkUpload(p, workspaceId);
    let res: Response;
    try {
      res = await publicFetch(
        url,
        { signal: AbortSignal.timeout(120_000), headers: { 'user-agent': 'yacRag-Upload/1.0' } },
        await new AdminService(this.rt).domainRules(),
      );
    } catch (e) {
      if (e instanceof SourceUnreachableError) throw new ServiceError(422, 'url_blocked', e.message);
      throw new ServiceError(422, 'url_unreachable', `Adresse nicht erreichbar: ${(e as Error).message}`);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new ServiceError(422, 'url_unreachable', `Adresse antwortet mit HTTP ${res.status}`);
    }
    const contentType = res.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream';
    let body: Buffer;
    try {
      body = await readBodyLimited(res, UPLOAD_MAX_BYTES, url);
    } catch (e) {
      if (e instanceof DocumentTooLargeError) throw new ServiceError(413, 'too_large', 'Datei größer als 25 MB');
      throw new ServiceError(422, 'url_unreachable', `Download abgebrochen: ${(e as Error).message}`);
    }
    const base = name?.trim() || downloadName(url, contentType, res.headers.get('content-disposition'));
    const file = folder ? `${trimChars(folder, '/')}/${base}` : base;
    const out = await this.upload(p, workspaceId, file, { body, contentType });
    await this.rt.app.audit.add({
      actor: p.id,
      actorType: p.actorType,
      action: 'upload.url',
      target: `${workspaceId}/${file}`,
      details: { host: new URL(url).host },
    });
    return { ...out, name: file };
  }

  async removeUpload(p: Principal, workspaceId: string, name: string): Promise<{ jobId: string | null }> {
    checkUpload(p, workspaceId);
    checkId(name);
    const keys = pushKeys(uploadPrefix(workspaceId), name);
    await checkOwnUpload(this.rt, p, workspaceId, keys.meta);
    await Promise.all([this.rt.storage.delete(keys.file), this.rt.storage.delete(keys.meta)]);
    const jobId = await this.rt.jobs.send(QUEUES.ingest, {
      connectorId: uploadConnectorId(workspaceId),
      externalId: name,
      op: 'delete',
    } satisfies IngestJob);
    await this.rt.app.audit.add({
      actor: p.id,
      actorType: p.actorType,
      action: 'upload.delete',
      target: `${workspaceId}/${name}`,
      details: {},
    });
    return { jobId };
  }

  /**
   * Indexing state of uploads by the `jobId` the upload returned, for the progress of the upload bar. Only jobs of
   * this workspace's „Uploads“ source count; others read as `unknown`. A retry waits again; the job fails for good
   * once its retries are used up.
   */
  async uploadStatus(p: Principal, workspaceId: string, jobIds: string[]): Promise<UploadJobState[]> {
    checkUpload(p, workspaceId);
    const connectorId = uploadConnectorId(workspaceId);
    return Promise.all(
      jobIds.map(async (jobId): Promise<UploadJobState> => {
        const job = await this.rt.jobs.findJob<IngestJob>(QUEUES.ingest, jobId);
        if (!job || job.data?.connectorId !== connectorId) return { jobId, state: 'unknown', message: null };
        const output = job.output as { message?: unknown; kind?: unknown } | null;
        const text = typeof output?.message === 'string' ? output.message.slice(0, 300) : null;
        // A blocked file (file validation) ends the job normally, but for the uploader it failed: show why.
        if (job.state === 'completed')
          return output?.kind === 'blocked'
            ? { jobId, state: 'failed', message: text }
            : { jobId, state: 'done', message: null };
        if (job.state === 'failed' || job.state === 'cancelled') return { jobId, state: 'failed', message: text };
        if (job.state === 'active') return { jobId, state: 'running', message: null };
        return { jobId, state: 'waiting', message: job.state === 'retry' ? text : null };
      }),
    );
  }

  async status(p: Principal, workspaceId: string, externalId: string): Promise<PushStatus> {
    check(p, workspaceId);
    const r = await this.rt.push.get(workspaceId, externalId);
    if (!r) return { externalId, status: 'unknown', documentId: null, message: null, indexedAt: null };
    return {
      externalId,
      status: r.status,
      documentId: r.document_id ?? null,
      message: r.message ?? null,
      target: r.target ?? 'api',
      indexedAt: r.status === 'indexed' ? new Date(r.updated_at).toISOString() : null,
    };
  }
}
