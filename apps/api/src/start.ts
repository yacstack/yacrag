import { serve } from '@hono/node-server';
import { S3Storage, copyStorage, log } from '@yacrag/core';
import { importDocsToWiki, type Runtime } from '@yacrag/services';
import { createApi } from './app.ts';

/**
 * Serves the API on a runtime created with `migrate: true`. Returns `stop()`, which closes the HTTP server; the
 * caller closes the runtime. A process that hosts API, worker and MCP together (yacRag Local) calls this with its
 * one runtime.
 */
export async function startApi(rt: Runtime, port = rt.c.API_PORT): Promise<{ stop(): Promise<void> }> {
  const config = rt.c;
  // Platform storage moving (S3_MIGRATE_FROM_*): copy before serving, so no page is read while its file is missing.
  // The API health check has a long start period for this (docker-compose.yml).
  const migrateFrom = S3Storage.migrationSource(config);
  if (migrateFrom) {
    const t0 = Date.now();
    log('info', 'storage.migrate.start', {
      from: `${config.S3_MIGRATE_FROM_BUCKET}/${config.S3_MIGRATE_FROM_PREFIX}`,
      to: `${config.S3_BUCKET}/${config.S3_PREFIX}`,
    });
    const stats = await copyStorage(migrateFrom, rt.storage, (p) => log('info', 'storage.migrate.progress', p));
    log('info', 'storage.migrate.done', { ...stats, seconds: Math.round((Date.now() - t0) / 1000) });
  }
  const { app } = createApi(rt);
  const server = serve({ fetch: app.fetch, port });
  log('info', 'api.started', {
    port,
    auth: config.AUTH_PROVIDER,
    localAdmin: Boolean(config.admin),
    appDb: rt.app.sql.dialect,
  });
  // Platform docs → wiki (DOCS_WIKI_DIR); in the background, a failure never stops the API.
  void importDocsToWiki(rt, config).catch((e: unknown) => log('warn', 'docs-wiki.failed', { error: e as Error }));
  return {
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
