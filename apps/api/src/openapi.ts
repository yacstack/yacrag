import { Hono } from 'hono';
import { Scalar } from '@scalar/hono-api-reference';
import { z } from 'zod';
import type { Config } from '@yacrag/core';
import {
  ApiError,
  DocumentAttributes,
  KnowledgeBase,
  PushAccepted,
  PushMetadata,
  PushStatus,
  SearchRequest,
  SearchResponse,
  WikiPage,
  WikiPageInput,
  WikiPageSummary,
  WikiSpace,
  WikiVersion,
} from '@yacrag/shared';
import type { Env } from './http.ts';

/**
 * OpenAPI description of the endpoints meant for other systems (service keys, MCP clients): search, documents,
 * wiki, push. Built from the same Zod schemas the handlers validate with. Admin endpoints are for the web app.
 */
const schema = (s: z.ZodType) => z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
const json = (s: z.ZodType, description = 'OK') => ({
  description,
  content: { 'application/json': { schema: schema(s) } },
});
const err = (description: string) => json(ApiError, description);
const pathParam = (name: string, description: string) => ({
  name,
  in: 'path',
  required: true,
  schema: { type: 'string' },
  description,
});
const etag = {
  'If-Match': {
    name: 'If-Match',
    in: 'header',
    required: true,
    schema: { type: 'string' },
    description: 'ETag der zuletzt gelesenen Fassung',
  },
};

export function openApiDocument(c: Config) {
  return {
    openapi: '3.1.0',
    info: {
      title: `${c.INSTANCE_NAME} API`,
      version: '0.1.0',
      description:
        'Authentifizierung: `Authorization: Bearer kb_sk_…` (Service-Key mit passendem Scope) oder ein Access-Token des Identity Providers. Fehler: `{ error, message }`.',
    },
    servers: [{ url: c.API_PUBLIC_URL }],
    components: {
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer' },
        webhook: {
          type: 'http',
          scheme: 'bearer',
          description: 'Webhook-Token der Quelle (kbwh_…), in der Administration angelegt',
        },
      },
    },
    security: [{ bearer: [] }],
    paths: {
      '/api/search': {
        post: {
          summary: 'Hybride Suche (Scope search:read)',
          requestBody: { content: { 'application/json': { schema: schema(SearchRequest) } } },
          responses: { 200: json(SearchResponse), 401: err('Nicht angemeldet'), 403: err('Scope fehlt') },
        },
      },
      '/api/documents/{id}': {
        get: {
          summary: 'Dokument mit Attributen',
          parameters: [pathParam('id', 'Dokument-ID')],
          responses: { 200: json(DocumentAttributes), 404: err('Nicht gefunden') },
        },
      },
      '/api/documents/{id}/text': {
        get: {
          summary: 'Volltext eines Dokuments',
          parameters: [pathParam('id', 'Dokument-ID')],
          responses: { 200: { description: 'OK' }, 404: err('Nicht gefunden') },
        },
      },
      '/api/kbs': {
        get: {
          summary: 'Wissensbasen der eigenen Workspaces; IDs für filters.kbIds',
          parameters: [
            { name: 'workspaceId', in: 'query', required: false, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: { 200: json(z.array(KnowledgeBase)) },
        },
      },
      '/api/wiki/spaces': {
        get: { summary: 'Wiki-Bereiche (Scope wiki:read)', responses: { 200: json(z.array(WikiSpace)) } },
      },
      '/api/wiki/spaces/{id}/pages': {
        get: {
          summary: 'Seiten eines Bereichs',
          parameters: [pathParam('id', 'Bereich')],
          responses: { 200: json(z.array(WikiPageSummary)) },
        },
        post: {
          summary: 'Seite anlegen (Scope wiki:write)',
          parameters: [pathParam('id', 'Bereich')],
          requestBody: { content: { 'application/json': { schema: schema(WikiPageInput) } } },
          responses: { 201: json(WikiPage), 409: err('Pfad existiert') },
        },
      },
      '/api/wiki/pages/{id}': {
        get: {
          summary: 'Seite lesen (liefert ETag)',
          parameters: [pathParam('id', 'Seite')],
          responses: { 200: json(WikiPage), 404: err('Nicht gefunden') },
        },
        put: {
          summary: 'Seite ändern (Scope wiki:write, If-Match Pflicht)',
          parameters: [pathParam('id', 'Seite'), etag['If-Match']],
          requestBody: { content: { 'application/json': { schema: schema(WikiPageInput) } } },
          responses: { 200: json(WikiPage), 412: err('Inzwischen geändert'), 428: err('If-Match fehlt') },
        },
        delete: {
          summary: 'Seite löschen (If-Match Pflicht)',
          parameters: [pathParam('id', 'Seite'), etag['If-Match']],
          responses: { 204: { description: 'Gelöscht' }, 412: err('Inzwischen geändert') },
        },
      },
      '/api/wiki/pages/{id}/versions': {
        get: {
          summary: 'Versionen einer Seite',
          parameters: [pathParam('id', 'Seite')],
          responses: { 200: json(z.array(WikiVersion)) },
        },
      },
      '/api/push/{workspaceId}/items/{externalId}': {
        put: {
          summary:
            'Dokument einliefern: in Dokumente, Medien oder das Wiki (Scope ingest:write, für das Wiki auch wiki:write; max. 25 MB)',
          description:
            'Multipart mit `file` und optional `metadata` (JSON), oder roher Body mit `?name=` und optional Header `X-KB-Metadata` (Base64-JSON). Gleicher Inhalt → 200 unchanged. ' +
            '`target=dokumente` (Standard): Quelle „Uploads“, Ordner = Pfad der externalId. `target=medien`: dasselbe, nur Bilder, Audio, Video. ' +
            '`target=wiki&space=<ID oder Kürzel>`: Markdown/Text als Wiki-Seite, Pfad = externalId ohne Endung, Frontmatter und Metadaten als Eigenschaften. ' +
            'Eine externalId liegt an genau einem Ort: ein anderes Ziel → 409 target_changed (erst löschen).',
          parameters: [
            pathParam('workspaceId', 'Workspace'),
            pathParam('externalId', 'Eigene ID des Systems, darf / enthalten'),
            {
              name: 'target',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['dokumente', 'medien', 'wiki'], default: 'dokumente' },
            },
            {
              name: 'space',
              in: 'query',
              required: false,
              description: 'Wiki-Bereich (ID oder Kürzel), Pflicht bei target=wiki',
              schema: { type: 'string' },
            },
          ],
          requestBody: {
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  properties: { file: { type: 'string', format: 'binary' }, metadata: schema(PushMetadata) },
                  required: ['file'],
                },
              },
              'application/octet-stream': { schema: { type: 'string', format: 'binary' } },
            },
          },
          responses: {
            200: json(PushAccepted, 'Unverändert'),
            202: json(PushAccepted, 'Angenommen'),
            400: err('Bei target=wiki fehlt space, oder die externalId taugt nicht als Wiki-Pfad'),
            403: err('Scope oder Workspace fehlt, oder die Datei gehört einer Person (not_owner)'),
            404: err('Wiki-Bereich gibt es nicht'),
            409: err('externalId liegt schon an einem anderen Ziel (target_changed)'),
            413: err('Größer als 25 MB'),
            422: err('Ziel passt nicht zur Datei (not_media, wiki_text_only)'),
          },
        },
        delete: {
          summary: 'Dokument entfernen, wo es liegt (Wiki-Seiten: Scope wiki:write)',
          parameters: [pathParam('workspaceId', 'Workspace'), pathParam('externalId', 'ID')],
          responses: { 202: { description: 'Angenommen' } },
        },
      },
      '/api/push/{workspaceId}/status/{externalId}': {
        get: {
          summary: 'Indexierungsstatus',
          parameters: [pathParam('workspaceId', 'Workspace'), pathParam('externalId', 'ID')],
          responses: { 200: json(PushStatus) },
        },
      },
      '/api/hooks/sources/{id}': {
        post: {
          summary:
            'Webhook einer Quelle: startet einen Sync (Token der Quelle statt Schlüssel; mehrere Aufrufe kurz hintereinander = ein Lauf)',
          security: [{ webhook: [] }],
          parameters: [pathParam('id', 'Quelle')],
          responses: {
            202: json(z.object({ queued: z.boolean() }), 'Angenommen; queued=false bei pausierter Quelle'),
            401: err('Token ungültig oder Quelle ohne Webhook'),
            429: err('Zu viele Fehlversuche'),
          },
        },
      },
    },
  };
}

export function openApiRoutes(c: Config) {
  const r = new Hono<Env>();
  const doc = openApiDocument(c);
  r.get('/api/openapi.json', (ctx) => ctx.json(doc));
  r.get('/api/docs', Scalar({ url: '/api/openapi.json', pageTitle: `${c.INSTANCE_NAME} API` }));
  return r;
}
