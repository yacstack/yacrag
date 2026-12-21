import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createUIMessageStream, createUIMessageStreamResponse, type UIMessage } from 'ai';
import { toUIMessageChunks, type ChatDataTypes, type ChatMessageMetadata } from './chat-stream.ts';
import { z } from 'zod';
import { hasScope, isWorkspaceAdmin, type Principal } from '@yacrag/auth';
import { agentPrefix, copyKeys, pushKeys, pushPrefix, uploadPrefix, type StoredMeta } from '@yacrag/connectors';
import { log, sha256 } from '@yacrag/core';
import { QUEUES, type IngestJob } from '@yacrag/db-rag';
import {
  ChatFeedbackInput,
  ChatRequest,
  DocumentPatch,
  Filetype,
  PUSH_MAX_BYTES,
  PushMetadata,
  PushQuery,
  SearchRequest,
  SourceType,
  UploadStatusInput,
  UploadUrlInput,
  WikiFolderInput,
  WikiMoveInput,
  WikiPageInput,
  WikiSpaceInput,
  localizeError,
  requestedLocale,
} from '@yacrag/shared';
import {
  ServiceError,
  WIKI_FILE_MAX_BYTES,
  documentText,
  getDocument,
  kbScope,
  patchDocument,
  search,
  searchableWorkspaces,
  type ChatEvent,
  type Runtime,
} from '@yacrag/services';
import type { DocumentRow } from '@yacrag/db-rag';
import type { Services } from './app.ts';
import { body, errorJson, localeOf, query, uuid, who, type Env } from './http.ts';

/** Types the preview may show in the browser; SVG stays out (it can carry script). */
const INLINE_TYPES = /^(image\/(png|jpe?g|gif|webp)|application\/pdf|audio\/(mpeg|mp4|wav|ogg)|video\/(mp4|webm))$/;

/** Multipart overhead on top of the 25 MB file. */
const PUSH_BODY_LIMIT = PUSH_MAX_BYTES + 1024 * 1024;

const tooLarge = bodyLimit({
  maxSize: PUSH_BODY_LIMIT,
  onError: (c) => errorJson(c, 'too_large', 'Datei größer als 25 MB', 413),
});

/** Reads an upload: multipart (`file` + optional `metadata` JSON) or a raw body with `?name=`. */
async function readUpload(c: Context<Env, string>, fallbackName: string) {
  const ct = c.req.header('content-type') ?? 'application/octet-stream';
  if (ct.startsWith('multipart/form-data')) {
    const form = await c.req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) throw new ServiceError(400, 'bad_request', 'Feld "file" fehlt');
    const metaRaw = form.get('metadata');
    const meta = PushMetadata.safeParse(typeof metaRaw === 'string' ? JSON.parse(metaRaw) : {});
    if (!meta.success) throw new ServiceError(422, 'invalid', z.prettifyError(meta.error));
    return {
      body: Buffer.from(await file.arrayBuffer()),
      contentType: file.type || 'application/octet-stream',
      name: file.name || fallbackName,
      meta: meta.data,
    };
  }
  const metaHeader = c.req.header('x-kb-metadata');
  const meta = PushMetadata.safeParse(metaHeader ? JSON.parse(Buffer.from(metaHeader, 'base64').toString('utf8')) : {});
  if (!meta.success) throw new ServiceError(422, 'invalid', z.prettifyError(meta.error));
  return {
    body: Buffer.from(await c.req.arrayBuffer()),
    contentType: ct,
    name: c.req.query('name') ?? fallbackName,
    meta: meta.data,
  };
}

/** Source types whose originals always lie in the platform's S3 (uploads, push API, agent). */
const PLATFORM_FILE_TYPES = new Set(['upload', 'api', 'agent']);

export function contentRoutes(rt: Runtime, svc: Services) {
  const r = new Hono<Env>();

  /* --------------------------------------------------------------- Search ---- */

  // `reranker`: whether one is configured (`RERANK_*`), so a client can offer `rerank: false` to compare.
  r.post('/api/search', async (c) =>
    c.json({ hits: await search(rt, who(c), await body(c, SearchRequest)), reranker: rt.reranker.available }),
  );

  /* ------------------------------------------------------------ Documents ---- */

  r.get('/api/documents', async (c) => {
    const p = who(c);
    const q = query(
      c,
      z.object({
        workspaceId: z.uuid().optional(),
        connectorId: z.string().optional(),
        /** Only the documents of this knowledge base (what the chat searches when it is chosen). */
        kbId: z.uuid().optional(),
        q: z.string().max(200).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      }),
    );
    // `?filetype=` is repeatable (the media page asks for images, audio and video).
    const filetypes = z.array(Filetype).safeParse(c.req.queries('filetype') ?? []);
    if (!filetypes.success) throw new ServiceError(400, 'bad_request', 'Unbekannter Dateityp');
    // `?sourceType=` is repeatable too (the documents page asks for the website pages, `web`).
    const sourceTypes = z.array(SourceType).safeParse(c.req.queries('sourceType') ?? []);
    if (!sourceTypes.success) throw new ServiceError(400, 'bad_request', 'Unbekannter Quellentyp');
    const allowed = searchableWorkspaces(p);
    const ws = q.workspaceId ? allowed.filter((w) => w === q.workspaceId) : allowed;
    if (!ws.length) return c.json({ items: [], total: 0 });
    const scope = q.kbId ? await kbScope(rt, ws, [q.kbId]) : undefined;
    const list = await rt.docs.list({
      workspaceIds: ws,
      connectorId: q.connectorId,
      filetypes: filetypes.data,
      sourceTypes: sourceTypes.data,
      query: q.q,
      limit: q.limit,
      offset: q.offset,
      scope,
    });
    // `hasFile`: the original lies in the platform's S3, so lists link `/api/documents/:id/file` (rights checked)
    // instead of a raw storage address. Decided by source, without a storage request per row.
    const keepCopy = new Set((await rt.app.connectors.list()).filter((x) => x.keepCopy).map((x) => x.id));
    return c.json({
      ...list,
      items: list.items.map((d) => ({
        ...d,
        hasFile:
          d.processingStatus !== 'blocked' && (PLATFORM_FILE_TYPES.has(d.source.type) || keepCopy.has(d.connectorId)),
      })),
    });
  });

  /** Where the platform keeps a document's original file, if it keeps one (wiki pages have none). */
  const fileKey = (d: DocumentRow) => {
    const ws = d.connectorId.replace(/^(api|upload|wiki)-/, '');
    if (d.source.type === 'api') return pushKeys(pushPrefix(ws), d.source.externalId).file;
    if (d.source.type === 'upload') return pushKeys(uploadPrefix(ws), d.source.externalId).file;
    if (d.source.type === 'agent') return pushKeys(agentPrefix(d.connectorId), d.source.externalId).file;
    if (d.source.type === 'wiki') return null;
    return copyKeys(d.connectorId, d.source.externalId).file;
  };

  /** `hasFile`: the original lies in the platform's S3, so the UI can show and download it. */
  r.get('/api/documents/:id', async (c) => {
    const d = await getDocument(rt, who(c), c.req.param('id'));
    const key = fileKey(d);
    // A file blocked by the file validation is never offered, even where the platform still holds it.
    const hasFile =
      key && d.processingStatus !== 'blocked' ? Boolean(await rt.storage.head(key).catch(() => null)) : false;
    return c.json({ ...d, hasFile });
  });
  r.get('/api/documents/:id/text', async (c) => c.json(await documentText(rt, who(c), c.req.param('id'))));
  r.patch('/api/documents/:id', async (c) =>
    c.json(await patchDocument(rt, who(c), c.req.param('id'), await body(c, DocumentPatch))),
  );

  /** Chunk inspector (FR-ING-02f): chunks with position, for admins of a workspace the document belongs to. */
  r.get('/api/documents/:id/chunks', async (c) => {
    const p = who(c);
    const d = await getDocument(rt, p, c.req.param('id'));
    if (p.kind === 'service_key' || !d.workspaceIds.some((w) => isWorkspaceAdmin(p, w)))
      throw new ServiceError(403, 'forbidden', 'Keine Berechtigung');
    return c.json({ document: d, chunks: await rt.docs.chunksOf(d.id) });
  });

  /**
   * Original file of a document from the platform's own S3 (push API, uploads, agent, and sources with `keepCopy`).
   * `?inline=1` shows images and PDFs in the browser (preview); other types are always a download, so an uploaded
   * HTML or SVG file never runs as a page of this origin. The Content-Type is the type found in the content (file
   * validation), never the one the source claimed; blocked files are never served.
   */
  r.get('/api/documents/:id/file', async (c) => {
    const d = await getDocument(rt, who(c), c.req.param('id'));
    if (d.processingStatus === 'blocked')
      throw new ServiceError(404, 'blocked_file', 'Datei bei der Prüfung blockiert');
    const key = fileKey(d);
    const obj = key ? await rt.storage.get(key) : null;
    if (!obj)
      throw new ServiceError(404, 'not_found', 'Keine Datei im Plattformspeicher; Original liegt in der Quelle');
    const type = d.mimeType || 'application/octet-stream';
    const inline = c.req.query('inline') === '1' && INLINE_TYPES.test(type);
    // The file name of the source (with its extension), else the title.
    const name = d.source.path?.split('/').pop() || d.title;
    return c.body(new Uint8Array(obj.body), 200, {
      'content-type': type,
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=300',
    });
  });

  /** The caller's workspaces, narrowed to `?workspaceId=` (repeatable) when given, e.g. the workspace of the top bar. */
  const scoped = (c: Context<Env>) => {
    const all = searchableWorkspaces(who(c));
    const want = c.req.queries('workspaceId') ?? [];
    return want.length ? all.filter((w) => want.includes(w)) : all;
  };
  r.get('/api/tags', async (c) => {
    const ws = scoped(c);
    return c.json(ws.length ? await rt.docs.tagCounts(ws, c.req.query('connectorId') || undefined) : []);
  });
  r.get('/api/sources', async (c) => {
    const ws = scoped(c);
    const counts = ws.length ? await rt.docs.sourceCounts(ws) : [];
    const names = new Map((await rt.app.connectors.list()).map((x) => [x.id, x.name]));
    return c.json(counts.map((s) => ({ ...s, name: names.get(s.connectorId) ?? s.connectorId })));
  });

  /** Knowledge bases of the caller's workspaces (`?workspaceId=` narrows to one); used by the chat chips. */
  r.get('/api/kbs', async (c) => c.json(await svc.kbs.list(who(c), c.req.query('workspaceId') || undefined)));

  /* ----------------------------------------------------------------- Wiki ---- */

  r.get('/api/wiki/spaces', async (c) => c.json(await svc.wiki.spaces(who(c))));
  r.post('/api/wiki/spaces', async (c) =>
    c.json(await svc.wiki.createSpace(who(c), await body(c, WikiSpaceInput)), 201),
  );
  r.delete('/api/wiki/spaces/:id', async (c) => {
    await svc.wiki.deleteSpace(who(c), uuid(c.req.param('id')));
    return c.body(null, 204);
  });
  r.get('/api/wiki/spaces/:id/pages', async (c) => c.json(await svc.wiki.pages(who(c), uuid(c.req.param('id')))));
  r.get('/api/wiki/spaces/:id/folders', async (c) => c.json(await svc.wiki.folders(who(c), uuid(c.req.param('id')))));
  r.post('/api/wiki/spaces/:id/folders', async (c) =>
    c.json(await svc.wiki.createFolder(who(c), uuid(c.req.param('id')), (await body(c, WikiFolderInput)).path), 201),
  );
  r.delete('/api/wiki/spaces/:id/folders', async (c) => {
    const p = who(c);
    return c.json(await svc.wiki.deleteFolder(p, uuid(c.req.param('id')), query(c, WikiFolderInput).path));
  });
  /** Moves or renames a page or folder with everything below it. */
  r.post('/api/wiki/spaces/:id/move', async (c) =>
    c.json(await svc.wiki.move(who(c), uuid(c.req.param('id')), await body(c, WikiMoveInput))),
  );
  /** Image upload for wiki pages: multipart field `file`. */
  r.post(
    '/api/wiki/spaces/:id/files',
    bodyLimit({
      maxSize: WIKI_FILE_MAX_BYTES + 1024 * 1024,
      onError: (c) => errorJson(c, 'too_large', 'Bild größer als 10 MB', 413),
    }),
    async (c) => {
      const p = who(c); // before reading the body, so an anonymous request gets 401, not a parse error
      const spaceId = uuid(c.req.param('id'));
      const form = await c.req.formData().catch(() => {
        throw new ServiceError(400, 'bad_request', 'multipart/form-data mit Feld "file" erwartet');
      });
      const file = form.get('file');
      if (!(file instanceof File)) throw new ServiceError(400, 'bad_request', 'Feld "file" fehlt');
      const out = await svc.wiki.uploadFile(p, spaceId, file.name || 'bild', Buffer.from(await file.arrayBuffer()));
      return c.json(out, 201);
    },
  );
  r.get('/api/wiki/spaces/:id/files/:name', async (c) => {
    const f = await svc.wiki.file(who(c), uuid(c.req.param('id')), c.req.param('name'));
    if (c.req.header('if-none-match') === `"${f.etag}"`) return c.body(null, 304);
    return c.body(new Uint8Array(f.body), 200, {
      'content-type': f.contentType,
      etag: `"${f.etag}"`,
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    });
  });
  r.get('/api/wiki/spaces/:id/page', async (c) => {
    const page = await svc.wiki.pageByPath(who(c), uuid(c.req.param('id')), c.req.query('path') ?? '');
    c.header('etag', page.etag);
    return c.json(page);
  });
  r.post('/api/wiki/spaces/:id/pages', async (c) => {
    const page = await svc.wiki.save(who(c), uuid(c.req.param('id')), null, await body(c, WikiPageInput), null);
    c.header('etag', page.etag);
    return c.json(page, 201);
  });
  r.get('/api/wiki/pages/:id', async (c) => {
    const page = await svc.wiki.page(who(c), uuid(c.req.param('id')));
    c.header('etag', page.etag);
    if (c.req.header('if-none-match') === page.etag) return c.body(null, 304);
    return c.json(page);
  });
  r.put('/api/wiki/pages/:id', async (c) => {
    const p = who(c);
    const cur = await svc.wiki.page(p, uuid(c.req.param('id')));
    const page = await svc.wiki.save(
      p,
      cur.spaceId,
      cur.id,
      await body(c, WikiPageInput),
      c.req.header('if-match') ?? null,
    );
    c.header('etag', page.etag);
    return c.json(page);
  });
  r.delete('/api/wiki/pages/:id', async (c) => {
    await svc.wiki.remove(who(c), uuid(c.req.param('id')), c.req.header('if-match') ?? null);
    return c.body(null, 204);
  });
  r.get('/api/wiki/pages/:id/versions', async (c) => c.json(await svc.wiki.versions(who(c), uuid(c.req.param('id')))));
  r.get('/api/wiki/pages/:id/versions/:v', async (c) =>
    c.json(await svc.wiki.versionText(who(c), uuid(c.req.param('id')), Number(c.req.param('v')))),
  );
  r.post('/api/wiki/pages/:id/versions/:v/restore', async (c) => {
    const page = await svc.wiki.restore(
      who(c),
      uuid(c.req.param('id')),
      Number(c.req.param('v')),
      c.req.header('if-match') ?? null,
    );
    c.header('etag', page.etag);
    return c.json(page);
  });

  /* ----------------------------------------------------- Push API (FR-CON-16) ---- */

  r.put('/api/push/:ws/items/:externalId{.+}', tooLarge, async (c) => {
    const externalId = decodeURIComponent(c.req.param('externalId'));
    const opts = query(c, PushQuery);
    const up = await readUpload(c, externalId.split('/').pop() ?? externalId);
    const res = await svc.push.put(who(c), uuid(c.req.param('ws')), externalId, up, up.meta, opts);
    return c.json(res, res.unchanged ? 200 : 202);
  });
  r.delete('/api/push/:ws/items/:externalId{.+}', async (c) =>
    c.json(await svc.push.remove(who(c), uuid(c.req.param('ws')), decodeURIComponent(c.req.param('externalId'))), 202),
  );
  r.get('/api/push/:ws/status/:externalId{.+}', async (c) =>
    c.json(await svc.push.status(who(c), uuid(c.req.param('ws')), decodeURIComponent(c.req.param('externalId')))),
  );

  /* ------------------------------------------- Uploads in the UI (media page) ---- */

  r.put('/api/uploads/:ws/:name{.+}', tooLarge, async (c) => {
    const name = decodeURIComponent(c.req.param('name'));
    const up = await readUpload(c, name);
    return c.json(await svc.push.upload(who(c), uuid(c.req.param('ws')), name, up), 202);
  });
  r.post('/api/uploads/:ws/from-url', async (c) => {
    const { url, name, folder } = await body(c, UploadUrlInput);
    return c.json(await svc.push.uploadFromUrl(who(c), uuid(c.req.param('ws')), url, name, folder), 202);
  });
  r.post('/api/uploads/:ws/status', async (c) =>
    c.json(await svc.push.uploadStatus(who(c), uuid(c.req.param('ws')), (await body(c, UploadStatusInput)).jobIds)),
  );
  r.delete('/api/uploads/:ws/:name{.+}', async (c) =>
    c.json(await svc.push.removeUpload(who(c), uuid(c.req.param('ws')), decodeURIComponent(c.req.param('name'))), 202),
  );

  /* ------------------------------------------------- Sync agent (G1) uploads ---- */

  async function agentConnector(p: Principal, id: string) {
    const conn = await rt.app.connectors.get(id);
    if (!conn || conn.type !== 'agent') throw new ServiceError(404, 'not_found', 'Agent-Quelle nicht gefunden');
    const ok =
      p.kind === 'service_key'
        ? hasScope(p, 'ingest:write') && conn.workspaceIds.every((w) => p.workspaces.some((x) => x.id === w))
        : conn.workspaceIds.every((w) => isWorkspaceAdmin(p, w));
    if (!ok) throw new ServiceError(403, 'forbidden', 'Keine Berechtigung für diese Agent-Quelle');
    await svc.admin.assertTypeEnabled(conn.type);
    return conn;
  }

  /** What the platform holds: externalId → hash, so the agent uploads only changes. */
  r.get('/api/agent/:id/manifest', async (c) => {
    const conn = await agentConnector(who(c), c.req.param('id'));
    const items: Record<string, string> = {};
    for await (const o of rt.storage.list(`${agentPrefix(conn.id)}/`)) {
      const m = /\/([^/]+)\/meta\.json$/.exec(o.key);
      if (!m) continue;
      const meta = JSON.parse((await rt.storage.getText(o.key)) ?? '{}') as StoredMeta & { hash?: string };
      if (meta.hash) items[Buffer.from(m[1]!, 'base64url').toString('utf8')] = meta.hash;
    }
    return c.json({ connectorId: conn.id, items });
  });

  r.put('/api/agent/:id/items/:externalId{.+}', tooLarge, async (c) => {
    const p = who(c);
    const conn = await agentConnector(p, c.req.param('id'));
    const externalId = decodeURIComponent(c.req.param('externalId'));
    const up = await readUpload(c, externalId.split('/').pop() ?? externalId);
    if (up.body.length > PUSH_MAX_BYTES) throw new ServiceError(413, 'too_large', 'Datei größer als 25 MB');
    const keys = pushKeys(agentPrefix(conn.id), externalId);
    const hash = sha256(up.body);
    await rt.storage.put(keys.file, up.body, up.contentType);
    await rt.storage.put(
      keys.meta,
      JSON.stringify({ ...up.meta, name: up.name, contentType: up.contentType, path: externalId, hash }),
      'application/json',
    );
    const job: IngestJob = { connectorId: conn.id, externalId, op: 'upsert' };
    return c.json({ jobId: await rt.jobs.send(QUEUES.ingest, job), hash }, 202);
  });

  r.delete('/api/agent/:id/items/:externalId{.+}', async (c) => {
    const conn = await agentConnector(who(c), c.req.param('id'));
    const externalId = decodeURIComponent(c.req.param('externalId'));
    const keys = pushKeys(agentPrefix(conn.id), externalId);
    await Promise.all([rt.storage.delete(keys.file), rt.storage.delete(keys.meta)]);
    const job: IngestJob = { connectorId: conn.id, externalId, op: 'delete' };
    return c.json({ jobId: await rt.jobs.send(QUEUES.ingest, job) }, 202);
  });

  /* ----------------------------------------------------------------- Chat ---- */

  r.get('/api/chats', async (c) =>
    c.json(await svc.chat.list(who(c), c.req.query('q'), c.req.query('workspaceId') || undefined)),
  );
  r.get('/api/chats/:id', async (c) => c.json(await svc.chat.get(who(c), uuid(c.req.param('id')))));
  r.patch('/api/chats/:id', async (c) => {
    await svc.chat.update(
      who(c),
      uuid(c.req.param('id')),
      await body(c, z.object({ title: z.string().min(1).max(200).optional(), pinned: z.boolean().optional() })),
    );
    return c.body(null, 204);
  });
  r.delete('/api/chats/:id', async (c) => {
    await svc.chat.remove(who(c), uuid(c.req.param('id')));
    return c.body(null, 204);
  });
  /** Thumbs up/down on an answer; the `messageId` comes from the `finish` chunk of `POST /api/chat`. */
  r.put('/api/chats/:id/messages/:messageId/feedback', async (c) => {
    await svc.chat.feedback(
      who(c),
      uuid(c.req.param('id')),
      uuid(c.req.param('messageId')),
      await body(c, ChatFeedbackInput),
    );
    return c.body(null, 204);
  });

  /** Models the chat offers (`model` of `POST /api/chat`) and the default a new chat starts with. */
  r.get('/api/chat/models', async (c) => {
    who(c);
    return c.json(await svc.chat.models());
  });
  /**
   * One answer as an AI SDK UI message stream (SSE, `x-vercel-ai-ui-message-stream: v1`): `start` with the chat ID,
   * the searches as tool calls, the sources as `data-citations`, the text, `finish` with the message ID (see chat-stream.ts).
   */
  r.post('/api/chat', async (c) => {
    const p = who(c);
    const req = await body(c, ChatRequest);
    // The web app sends its UI language as `Accept-Language`: it picks the language of error texts and is the
    // fallback language of answers to questions that show none (preference `answerLanguage` = auto).
    const locale = localeOf(c);
    const events = svc.chat.ask(p, req, c.req.raw.signal, {
      uiLocale: requestedLocale(c.req.header('accept-language')),
    });
    const first = await events.next(); // errors before streaming (404, 403) become normal JSON errors
    const localized = (ev: ChatEvent): ChatEvent =>
      ev.type === 'error' ? { ...ev, message: localizeError(ev.message, locale) } : ev;
    async function* all() {
      if (!first.done) yield localized(first.value);
      for await (const ev of events) yield localized(ev);
    }
    const stream = createUIMessageStream<UIMessage<ChatMessageMetadata, ChatDataTypes>>({
      execute: async ({ writer }) => {
        for await (const chunk of toUIMessageChunks(all())) writer.write(chunk);
      },
      onError: (e) => {
        log('warn', 'chat.stream_failed', { error: (e as Error).message });
        return localizeError('Antwort fehlgeschlagen', locale);
      },
    });
    return createUIMessageStreamResponse({ stream });
  });

  /* --------------------------------------------------------------- Drafts ---- */

  const DraftInput = z.object({
    title: z.string().min(1).max(500),
    content: z.string().max(2_000_000),
    chatId: z.uuid().nullable().optional(),
    workspaceId: z.uuid().nullable().optional(),
  });
  r.get('/api/drafts', async (c) => c.json(await svc.chat.drafts(who(c), c.req.query('workspaceId') || undefined)));
  r.get('/api/drafts/:id', async (c) => {
    const v = c.req.query('version');
    return c.json(await svc.chat.draft(who(c), uuid(c.req.param('id')), v ? Number(v) : undefined));
  });
  r.post('/api/drafts', async (c) => c.json(await svc.chat.saveDraft(who(c), null, await body(c, DraftInput)), 201));
  r.put('/api/drafts/:id', async (c) =>
    c.json(await svc.chat.saveDraft(who(c), uuid(c.req.param('id')), await body(c, DraftInput))),
  );
  r.delete('/api/drafts/:id', async (c) => {
    await svc.chat.deleteDraft(who(c), uuid(c.req.param('id')));
    return c.body(null, 204);
  });
  r.post('/api/drafts/:id/adopt', async (c) =>
    c.json(
      await svc.chat.adopt(
        who(c),
        uuid(c.req.param('id')),
        await body(c, z.object({ spaceId: z.uuid(), path: WikiPageInput.shape.path })),
      ),
    ),
  );

  /* ---------------------------------------------------------------- Tasks ---- */

  r.get('/api/tasks', async (c) => c.json(await rt.tasks.list(who(c).id)));
  r.get('/api/tasks/:id', async (c) => {
    const t = await rt.tasks.get(c.req.param('id'), who(c).id);
    if (!t) throw new ServiceError(404, 'not_found', 'Aufgabe nicht gefunden');
    return c.json(t);
  });
  r.post('/api/tasks/:id/cancel', async (c) => {
    if (!(await rt.tasks.requestCancel(c.req.param('id'), who(c).id)))
      throw new ServiceError(404, 'not_found', 'Aufgabe nicht gefunden');
    return c.body(null, 202);
  });

  return r;
}
