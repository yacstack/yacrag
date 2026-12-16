import { createAppDb } from '@yacrag/db-app';
import { createRagBackend } from '@yacrag/db-rag';
import { loadConfig, log } from '@yacrag/core';

/** Runs the migrations without starting the API (RAG first, then app), e.g. before a deployment. */
const c = loadConfig();
const rag = createRagBackend(c.RAG_DATABASE_URL, { max: 2 });
const app = createAppDb(c.APP_DATABASE_URL);
try {
  await rag.migrate(c.EMBEDDING_DIMENSIONS, (m) => log('info', 'migrate.rag', { m }));
  await app.migrate();
  log('info', 'migrate.done', { dialect: app.sql.dialect });
} finally {
  await Promise.allSettled([rag.close(), app.close()]);
}
