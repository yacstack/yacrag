import { McpServer, createMcpHandler, type CallToolResult } from '@modelcontextprotocol/server';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  BearerVerifier,
  hasScope,
  looksLikeKey,
  looksLikePersonalKey,
  principalOfKey,
  principalOfPersonalKey,
  type Principal,
} from '@yacrag/auth';
import { log } from '@yacrag/core';
import { isEmptyKb, SearchFilters } from '@yacrag/shared';
import {
  AdminService,
  ServiceError,
  WikiService,
  documentText,
  enforceRateLimit,
  mayRunAdminTasks,
  planAdminTask,
  research,
  search,
  searchableWorkspaces,
  startAdminTask,
  type AdminTaskKind,
  type Runtime,
} from '@yacrag/services';
import { confirmGate } from './elicit.ts';
import { SearchResult, hitsData, hitsMarkdown } from './format.ts';
import { MCP_APP_MIME, SEARCH_APP_HTML, SEARCH_APP_URI } from './search-app.ts';
import { skillsFor } from './skills.ts';
import { TASKS_EXTENSION_ID, handleTaskRequest, startResearch, toolText } from './tasks.ts';

/**
 * MCP server (FR-MCP), spec 2026-07-28 with SDK v2: `server/discover`, per-request client capabilities, the skills
 * extension (standard and tenant skills, skills.ts), the tasks extension (tasks.ts) and elicitation (elicit.ts). Clients of 2025-11-25 and older are served by the SDK's stateless
 * legacy path. Stateless: one server per request, bound to the caller. Auth: personal MCP key, service key with
 * scope `mcp`, or an IdP access token; tools only see what the caller may read (FR-IAM-07).
 */
const VERSION = '0.2.0';
/** Same limit as the SDK's default, enforced here because this app reads the body first (tasks layer). */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

const failure = (e: unknown): CallToolResult => ({
  isError: true,
  content: [
    { type: 'text', text: e instanceof ServiceError ? `${e.code}: ${e.message}` : `Fehler: ${(e as Error).message}` },
  ],
});

async function run<T>(fn: () => Promise<T>): Promise<CallToolResult> {
  try {
    return toolText(await fn());
  } catch (e) {
    if (!(e instanceof ServiceError)) log('error', 'mcp.tool_failed', { error: e as Error });
    return failure(e);
  }
}

export async function buildMcpServer(rt: Runtime, p: Principal): Promise<McpServer> {
  const server = new McpServer(
    { name: await new AdminService(rt).instanceName(), version: VERSION },
    { capabilities: { tools: {} } },
  );
  // Advertised in server/discover; tasks.ts answers the requests in front of the SDK.
  server.server.registerCapabilities({ extensions: { [TASKS_EXTENSION_ID]: {} } });
  (await skillsFor(rt)).attach(server);

  const wiki = new WikiService(rt);
  const readOnly = { readOnlyHint: true, openWorldHint: false } as const;

  // MCP App: hosts with the UI extension show the search hits as cards (search-app.ts).
  const appMeta = { ui: { prefersBorder: false } };
  server.registerResource(
    'search-results',
    SEARCH_APP_URI,
    {
      title: 'Suchtreffer',
      description: 'Zeigt die Treffer von search als Karten mit Links.',
      mimeType: MCP_APP_MIME,
      _meta: appMeta,
    },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: MCP_APP_MIME, text: SEARCH_APP_HTML, _meta: appMeta }] }),
  );

  server.registerTool(
    'search',
    {
      title: 'Wissen durchsuchen',
      description:
        'Hybride Suche (Volltext + semantisch) über alle Quellen, auf die du Zugriff hast. Liefert nummerierte Treffer als Markdown: Titel mit Link, Fundstelle, Text und Dokument-ID für get_document. ' +
        'Der Server kennt das Gespräch nicht: `query` muss für sich allein verständlich sein. Löse Bezüge wie „davor“, „dort“ oder „und für X?“ auf und schreibe Namen, Organisationen und Jahre aus. ' +
        'Bei wenigen oder unpassenden Treffern erneut mit anderen Begriffen oder Synonymen suchen; für Details das Dokument mit get_document lesen.',
      inputSchema: z.object({
        query: z
          .string()
          .min(1)
          .max(2000)
          .describe(
            'Eigenständige Suchanfrage ohne Bezüge auf den Gesprächsverlauf, z. B. „Geschäftsführung der Muster GmbH vor 2024“ statt „und wer davor?“ oder im Kundensupport „Produkt X Downgrade von Pro auf Basic: was passiert mit den Daten?“ statt „und meine Daten?“',
          ),
        limit: z.number().int().min(1).max(50).default(10),
        filters: SearchFilters.optional(),
      }),
      // The hits as data for clients that read structuredContent; the Markdown stays for the model.
      outputSchema: SearchResult,
      annotations: readOnly,
      // `ui/resourceUri` is the older key some hosts still read.
      _meta: { ui: { resourceUri: SEARCH_APP_URI }, 'ui/resourceUri': SEARCH_APP_URI },
    },
    async ({ query, limit, filters }): Promise<CallToolResult> => {
      try {
        const hits = await search(rt, p, { query, limit, filters });
        return {
          content: [{ type: 'text', text: hitsMarkdown(query, hits, rt.c.PUBLIC_URL) }],
          structuredContent: hitsData(query, hits, rt.c.PUBLIC_URL),
        };
      } catch (e) {
        if (!(e instanceof ServiceError)) log('error', 'mcp.tool_failed', { error: e as Error });
        return failure(e);
      }
    },
  );

  server.registerTool(
    'get_document',
    {
      title: 'Dokument lesen',
      description: 'Attribute und Volltext eines Dokuments (aus den Chunks zusammengesetzt).',
      inputSchema: z.object({
        documentId: z.uuid(),
        maxChars: z.number().int().min(1000).max(500_000).default(100_000),
      }),
      annotations: readOnly,
    },
    ({ documentId, maxChars }) =>
      run(async () => {
        const { document: d, text: body, chunks } = await documentText(rt, p, documentId, maxChars);
        const { manual: _m, ...attrs } = d;
        return { ...attrs, chunks, text: body };
      }),
  );

  server.registerTool(
    'list_tags',
    { title: 'Schlagworte', description: 'Schlagworte (Taxonomie) mit Anzahl der Dokumente.', annotations: readOnly },
    () => run(() => rt.docs.tagCounts(searchableWorkspaces(p))),
  );

  server.registerTool(
    'list_sources',
    { title: 'Quellen', description: 'Quellen mit Anzahl der Dokumente, die du lesen darfst.', annotations: readOnly },
    () =>
      run(async () => {
        const names = new Map((await rt.app.connectors.list()).map((c) => [c.id, c.name]));
        return (await rt.docs.sourceCounts(searchableWorkspaces(p))).map((s) => ({
          ...s,
          name: names.get(s.connectorId) ?? s.connectorId,
        }));
      }),
  );

  server.registerTool(
    'list_knowledge_bases',
    {
      title: 'Wissensbasen',
      description:
        'Wissensbasen (benannte Teile eines Workspaces aus ganzen Quellen, Ordnern von Quellen und Wiki-Bereichen), ohne leere. Die IDs grenzen search über filters.kbIds ein.',
      annotations: readOnly,
    },
    () => run(async () => (await rt.app.kbs.list(searchableWorkspaces(p))).filter((k) => !isEmptyKb(k))),
  );

  server.registerTool(
    'wiki_list_spaces',
    { title: 'Wiki-Bereiche', description: 'Wiki-Bereiche, die du lesen darfst.', annotations: readOnly },
    () => run(() => wiki.spaces(p)),
  );

  server.registerTool(
    'wiki_list_pages',
    {
      title: 'Wiki-Seiten',
      description: 'Seiten eines Wiki-Bereichs.',
      inputSchema: z.object({ spaceId: z.uuid() }),
      annotations: readOnly,
    },
    ({ spaceId }) => run(() => wiki.pages(p, spaceId)),
  );

  server.registerTool(
    'wiki_get_page',
    {
      title: 'Wiki-Seite lesen',
      description:
        'Inhalt (Markdown), Attribute, Backlinks und ETag einer Seite. Den ETag für wiki_save_page aufheben.',
      inputSchema: z.object({ pageId: z.uuid() }),
      annotations: readOnly,
    },
    ({ pageId }) => run(() => wiki.page(p, pageId)),
  );

  server.registerTool(
    'wiki_save_page',
    {
      title: 'Wiki-Seite speichern',
      description:
        'Legt eine Seite an (ohne pageId) oder ändert sie (mit pageId und etag aus wiki_get_page). Bei geändertem ETag: neu lesen, zusammenführen, erneut speichern.',
      inputSchema: z.object({
        spaceId: z.uuid(),
        pageId: z.uuid().optional(),
        etag: z.string().optional(),
        path: z.string().min(1).max(500),
        title: z.string().min(1).max(500),
        content: z.string().max(2_000_000),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ spaceId, pageId, etag, path, title, content }, ctx) => {
      // FR-WIK-11: a client that can elicit asks its user before the page is written; others save as before.
      const gate = confirmGate(ctx, `Wiki-Seite „${title}“ (${path}) ${pageId ? 'ändern' : 'anlegen'}?`);
      if (gate === 'declined')
        return toolText({ saved: false, message: 'Nicht gespeichert: die Person hat abgelehnt.' });
      if (gate !== 'go' && gate !== 'ask') {
        // Do not ask about a space the caller cannot even read.
        try {
          await wiki.space(p, spaceId);
        } catch (e) {
          return failure(e);
        }
        return gate;
      }
      return run(async () => {
        const page = await wiki.save(p, spaceId, pageId ?? null, { path, title, content }, etag ?? null);
        return { id: page.id, version: page.version, etag: page.etag };
      });
    },
  );

  /*
   * Research over many documents (FR-MCP-08). Clients that declare the tasks extension get a task: tasks.ts answers
   * the call before it reaches this handler. Everyone else gets the answer directly.
   */
  server.registerTool(
    'research',
    {
      title: 'Umfassend recherchieren',
      description:
        'Recherche über viele Dokumente: sucht die besten Quellen und fasst sie mit Belegen [n] zusammen. Dauert länger als search; ' +
        'mit Tasks-Unterstützung des Clients läuft sie im Hintergrund. Die Frage muss für sich allein verständlich sein.',
      inputSchema: z.object({ query: z.string().min(1).max(2000) }),
      annotations: readOnly,
    },
    ({ query }) =>
      run(() => {
        enforceRateLimit(rt, p, 'chat');
        return research(rt, p, query);
      }),
  );

  /* Tasks as tools, for clients without the tasks extension (2025-11-25, VS Code …). Tasks belong to their caller. */
  server.registerTool(
    'start_research',
    {
      title: 'Recherche starten',
      description:
        'Startet eine längere Recherche im Hintergrund. Liefert eine taskId für get_task. Clients mit Tasks-Unterstützung nutzen research.',
      inputSchema: z.object({ query: z.string().min(1).max(2000) }),
    },
    ({ query }) =>
      run(async () => {
        const t = await startResearch(rt, p, query);
        return { taskId: t.id, status: t.status };
      }),
  );

  server.registerTool(
    'get_task',
    {
      title: 'Aufgabe abfragen',
      description: 'Status und Ergebnis einer Aufgabe.',
      inputSchema: z.object({ taskId: z.uuid() }),
      annotations: readOnly,
    },
    ({ taskId }) =>
      run(async () => {
        const t = await rt.tasks.get(taskId, p.id);
        if (!t) throw new ServiceError(404, 'not_found', 'Aufgabe nicht gefunden');
        return { taskId: t.id, status: t.status, statusMessage: t.statusMessage, result: t.result, error: t.error };
      }),
  );

  server.registerTool(
    'cancel_task',
    {
      title: 'Aufgabe abbrechen',
      description: 'Bricht eine laufende Aufgabe ab.',
      inputSchema: z.object({ taskId: z.uuid() }),
    },
    ({ taskId }) =>
      run(async () => {
        if (!(await rt.tasks.cancel(taskId, p.id)))
          throw new ServiceError(404, 'not_found', 'Aufgabe nicht gefunden oder schon beendet');
        return { taskId, status: 'cancelled' };
      }),
  );

  if (mayRunAdminTasks(p)) registerAdminTools(server, rt, p);

  return server;
}

/**
 * Admin runs as tools (FR-MCP-08/09), only for people who may start one; the service checks again per source.
 * Clients with the tasks extension get a task (tasks.ts answers before the SDK); here the synchronous path: confirm
 * (elicitation or `confirm: true`), then start the task and return its id for `get_task`.
 */
function registerAdminTools(server: McpServer, rt: Runtime, p: Principal) {
  const confirm = z
    .boolean()
    .optional()
    .describe(
      'Nur für Clients ohne Rückfrage-Dialog: true, nachdem die Person dem Lauf zugestimmt hat. Clients mit Elicitation fragen selbst.',
    );
  const annotations = {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  } as const;

  const handler =
    (kind: AdminTaskKind) =>
    async (
      args: { connectorId?: string; confirm?: boolean },
      ctx: Parameters<Parameters<McpServer['registerTool']>[2]>[1],
    ) => {
      try {
        const plan = await planAdminTask(rt, p, {
          kind,
          ...(args.connectorId ? { connectorId: args.connectorId } : {}),
        });
        const gate = confirmGate(ctx, plan.message, args.confirm);
        if (gate === 'declined') return toolText({ started: false, message: 'Abgebrochen: nichts gestartet.' });
        if (gate === 'ask')
          return toolText({
            started: false,
            confirmationRequired: true,
            message: plan.message,
            documents: plan.documents,
            estimatedMinutes: plan.minutes,
            next: 'Frage die Person. Stimmt sie zu, das Tool erneut mit confirm: true aufrufen.',
          });
        if (gate !== 'go') return gate;
        const t = await startAdminTask(rt, p, plan);
        return toolText({ started: true, taskId: t.id, status: t.status, next: 'Fortschritt mit get_task abfragen.' });
      } catch (e) {
        if (!(e instanceof ServiceError)) log('error', 'mcp.tool_failed', { error: e as Error });
        return failure(e);
      }
    };

  server.registerTool(
    'reindex',
    {
      title: 'Neu indexieren',
      description:
        'Liest eine Quelle (connectorId aus list_sources) oder ohne connectorId alle Quellen neu ein: neu zerlegen, einbetten und verschlagworten, auch unveränderte Dokumente. ' +
        'Für Workspace-Admins (ihre Quellen) und Mandanten-Admins (alle). Fragt vorher mit Dokumentzahl und geschätzter Dauer nach; läuft als Hintergrund-Aufgabe.',
      inputSchema: z.object({ connectorId: z.uuid().optional(), confirm }),
      annotations,
    },
    handler('reindex'),
  );
  server.registerTool(
    'retag',
    {
      title: 'Neu verschlagworten',
      description:
        'Vergibt Schlagworte und Dokumentarten aller Dokumente neu (nach geänderten Dokumentarten oder Prompts). Nur Mandanten-Admins. ' +
        'Fragt vorher mit Dokumentzahl und geschätzter Dauer nach; läuft als Hintergrund-Aufgabe.',
      inputSchema: z.object({ confirm }),
      annotations,
    },
    handler('retag'),
  );
  server.registerTool(
    'sync_source',
    {
      title: 'Quelle synchronisieren (Massen-Import)',
      description:
        'Vollständiger Lauf einer Quelle (connectorId aus list_sources), z. B. nachdem viele Dateien in einem S3-Bucket gelandet sind: neue und geänderte Dokumente werden importiert, unveränderte übersprungen, entfernte gelöscht. ' +
        'Für Admins der Quelle. Fragt vorher nach; läuft als Hintergrund-Aufgabe.',
      inputSchema: z.object({ connectorId: z.uuid(), confirm }),
      annotations,
    },
    handler('sync'),
  );
}

export interface McpAppOptions {
  /** Resolves a bearer token or key to a principal. Default: personal key, service key, then IdP token. Tests set it. */
  principalOf?: (token: string) => Promise<Principal | null>;
}

export function createMcpApp(rt: Runtime, opts: McpAppOptions = {}) {
  const app = new Hono();

  // One handler for every request; the factory builds a server bound to the caller (stateless, 2025 clients too).
  const handler = createMcpHandler(
    async (ctx) => {
      const p = ctx.authInfo?.extra?.principal as Principal | undefined;
      if (!p) throw new Error('MCP request without principal');
      return buildMcpServer(rt, p);
    },
    { legacy: 'stateless', responseMode: 'json', onerror: (e) => log('warn', 'mcp.handler_error', { error: e }) },
  );

  /**
   * No OAuth discovery (no `resource_metadata`, no `/.well-known/oauth-protected-resource`): AI clients connect with a
   * personal MCP key or a service key. Advertising the IdP made clients without a key start an OAuth flow that has no
   * client to end in.
   */
  const unauthorized = (message: string) =>
    new Response(
      JSON.stringify({ error: 'unauthorized', message: `${message}. Schlüssel unter „Mein Zugang“ erzeugen.` }),
      {
        status: 401,
        headers: { 'content-type': 'application/json', 'www-authenticate': 'Bearer realm="mcp"' },
      },
    );

  const bearer = opts.principalOf ? null : new BearerVerifier(rt.c, rt.app, rt.idp);
  const principalOf =
    opts.principalOf ??
    ((token: string) =>
      looksLikePersonalKey(token)
        ? principalOfPersonalKey(rt.app, token, { localAccounts: rt.c.LOCAL_ACCOUNTS })
        : looksLikeKey(token)
          ? principalOfKey(rt.app, token)
          : bearer!.principal(token));

  const handle = async (ctx: Context, token: string) => {
    if (!token) return unauthorized('Anmeldung erforderlich');
    const p = await principalOf(token);
    if (!p) return unauthorized('Token oder Schlüssel ungültig');
    if (p.kind === 'service_key' && !hasScope(p, 'mcp')) {
      return ctx.json({ error: 'scope_required', message: 'Service-Key braucht den Scope mcp' }, 403);
    }
    const authInfo = { token: 'redacted', clientId: p.id, scopes: p.scopes ?? [], extra: { principal: p } };
    if (ctx.req.method !== 'POST') return handler.fetch(ctx.req.raw, { authInfo });

    // The tasks layer needs the parsed body; the SDK gets it as `parsedBody`.
    const raw = await ctx.req.raw.text();
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES)
      return ctx.json({ error: 'too_large', message: 'Anfrage zu groß' }, 413);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return ctx.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
    }
    const answered = await handleTaskRequest(rt, p, body);
    if (answered) return answered;
    return handler.fetch(new Request(ctx.req.raw.url, { method: 'POST', headers: ctx.req.raw.headers, body: raw }), {
      authInfo,
      parsedBody: body,
    });
  };

  app.get('/health', (ctx) => ctx.json({ ok: true }));

  app.all('/mcp', (ctx) => {
    const auth = ctx.req.header('authorization');
    return handle(ctx, auth?.startsWith('Bearer ') ? auth.slice(7).trim() : '');
  });
  /**
   * Personal key in the path, for clients that cannot send headers (claude.ai, ChatGPT). Only personal keys: the URL
   * is a secret then, and revoking the key closes it.
   */
  app.all('/mcp/:key', (ctx) => {
    const key = ctx.req.param('key');
    return looksLikePersonalKey(key) ? handle(ctx, key) : unauthorized('Schlüssel ungültig');
  });

  return app;
}
