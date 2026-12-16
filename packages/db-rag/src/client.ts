import pg from 'pg';
import { RAG_MIGRATIONS } from './migrations.ts';

// DATE columns (valid_until) as the plain `YYYY-MM-DD` string: the default parser makes a local-midnight Date,
// which shifts the day when converted to UTC.
pg.types.setTypeParser(pg.types.builtins.DATE, (v: string) => v);

/**
 * Connection to the RAG database. The tenant schema comes from the URL:
 * `postgres://…/kb?options=-c%20search_path%3Dtenant_a` or the shorter `?schema=tenant_a`.
 * The extensions (vector, pg_textsearch) live in `public`, so `public` stays on the search path.
 */
export interface RagDb {
  pool: pg.Pool;
  schema: string;
  close(): Promise<void>;
}

/** Splits our `schema` parameter off the URL; node-postgres would pass it on as an unknown option. */
export function parseRagUrl(url: string): { connectionString: string; schema: string } {
  const u = new URL(url);
  let schema = u.searchParams.get('schema') ?? '';
  u.searchParams.delete('schema');
  const options = u.searchParams.get('options') ?? '';
  u.searchParams.delete('options');
  const fromOptions = /search_path\s*=\s*([A-Za-z0-9_]+)/.exec(options)?.[1];
  if (!schema && fromOptions) schema = fromOptions;
  if (!schema) schema = 'public';
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error(`Invalid schema name in RAG_DATABASE_URL: ${schema}`);
  return { connectionString: u.toString(), schema };
}

export function createRagDb(url: string, opts: { max?: number } = {}): RagDb {
  const { connectionString, schema } = parseRagUrl(url);
  // Every connection works in the tenant schema only (NFR-12); extensions are found in public.
  const pool = new pg.Pool({ connectionString, max: opts.max ?? 10, options: `-c search_path=${schema},public` });
  return { pool, schema, close: () => pool.end() };
}

/**
 * Applies the pending migrations in the tenant schema. Fails if the embedding dimension differs from the one the
 * schema was created with: a model change needs a re-embed, not a silent mismatch.
 */
export async function migrateRag(db: RagDb, dims: number, log: (msg: string) => void = () => undefined) {
  const client = await db.pool.connect();
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${db.schema}"`);
    await client.query(`SET search_path TO "${db.schema}", public`);
    await client.query(`CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public`);
    await client.query(`CREATE EXTENSION IF NOT EXISTS pg_textsearch WITH SCHEMA public`);
    await client.query(
      `CREATE TABLE IF NOT EXISTS kb_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
    // One migrator at a time per schema (several containers may start together).
    await client.query(`SELECT pg_advisory_lock(hashtext($1))`, [`kb_migrate_rag_${db.schema}`]);
    try {
      const done = new Set((await client.query<{ id: string }>('SELECT id FROM kb_migrations')).rows.map((r) => r.id));
      for (const m of RAG_MIGRATIONS) {
        if (done.has(m.id)) continue;
        await client.query('BEGIN');
        try {
          await client.query(m.sql({ dims }));
          await client.query('INSERT INTO kb_migrations (id) VALUES ($1)', [m.id]);
          await client.query('COMMIT');
          log(`rag migration applied: ${m.id}`);
        } catch (e) {
          await client.query('ROLLBACK');
          throw e;
        }
      }
      const stored = await client.query<{ value: string }>(`SELECT value FROM rag_meta WHERE key = 'embedding_dims'`);
      if (!stored.rows[0]) {
        await client.query(`INSERT INTO rag_meta (key, value) VALUES ('embedding_dims', $1)`, [String(dims)]);
      } else if (Number(stored.rows[0].value) !== dims) {
        throw new Error(
          `EMBEDDING_DIMENSIONS=${dims}, but schema ${db.schema} was created with ${stored.rows[0].value}. ` +
            'Changing the embedding model needs a re-embed (ARCHITECTURE.md, RAG-Datenmodell).',
        );
      }
    } finally {
      await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [`kb_migrate_rag_${db.schema}`]);
    }
  } finally {
    client.release();
  }
}
