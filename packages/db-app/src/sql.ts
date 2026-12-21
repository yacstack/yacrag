import mysql from 'mysql2/promise';
import pg from 'pg';

/**
 * A small SQL layer over both dialects of the app database (D3). Repositories write portable SQL with `?`
 * placeholders; the adapter converts them for Postgres and hides the few differences (upsert, booleans, JSON).
 */
export type Dialect = 'mysql' | 'pg';

export interface SqlRunner {
  readonly dialect: Dialect;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Runs a statement and returns the number of affected rows. */
  exec(sql: string, params?: unknown[]): Promise<number>;
}

export interface SqlClient extends SqlRunner {
  /** The driver's connection pool, for libraries that bring their own queries (better-auth, `packages/auth/src/local.ts`). */
  readonly pool: pg.Pool | mysql.Pool;
  tx<T>(fn: (tx: SqlRunner) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** `?` → `$1, $2 …` for Postgres. Repositories never put `?` inside string literals. */
export function toPgPlaceholders(sql: string): string {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

/** Parameters as both drivers expect them: objects and arrays as JSON text, dates as Date. */
function prepare(params: unknown[]): unknown[] {
  return params.map((p) =>
    p === undefined
      ? null
      : p !== null && typeof p === 'object' && !(p instanceof Date) && !Buffer.isBuffer(p)
        ? JSON.stringify(p)
        : p,
  );
}

class PgRunner implements SqlRunner {
  readonly dialect = 'pg' as const;
  constructor(private readonly q: pg.Pool | pg.PoolClient) {}
  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.q.query(toPgPlaceholders(sql), prepare(params))).rows as T[];
  }
  async exec(sql: string, params: unknown[] = []): Promise<number> {
    return (await this.q.query(toPgPlaceholders(sql), prepare(params))).rowCount ?? 0;
  }
}

class MysqlRunner implements SqlRunner {
  readonly dialect = 'mysql' as const;
  constructor(private readonly q: mysql.Pool | mysql.PoolConnection) {}
  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const [rows] = await this.q.query(sql, prepare(params));
    return rows as T[];
  }
  async exec(sql: string, params: unknown[] = []): Promise<number> {
    const [res] = await this.q.query(sql, prepare(params));
    return (res as mysql.ResultSetHeader).affectedRows ?? 0;
  }
}

/** Opens the app database from `APP_DATABASE_URL` (`mysql://…` or `postgres://…?schema=…`). */
export function createSqlClient(url: string): SqlClient {
  const u = new URL(url);
  if (u.protocol === 'mysql:') {
    // TLS: `?ssl=require` (verify CA) or `?ssl=skip-verify`; local dev only: `?allowPublicKeyRetrieval=true`.
    const ssl = u.searchParams.get('ssl');
    const allowPublicKeyRetrieval = u.searchParams.get('allowPublicKeyRetrieval') === 'true';
    u.searchParams.delete('ssl');
    u.searchParams.delete('allowPublicKeyRetrieval');
    const pool = mysql.createPool({
      uri: u.toString(),
      timezone: 'Z',
      connectionLimit: 10,
      supportBigNumbers: true,
      ...(ssl ? { ssl: { rejectUnauthorized: ssl !== 'skip-verify' } } : {}),
      ...(allowPublicKeyRetrieval ? { allowPublicKeyRetrieval: true } : {}),
    } as mysql.PoolOptions);
    const runner = new MysqlRunner(pool);
    return {
      dialect: 'mysql',
      pool,
      query: (s, p) => runner.query(s, p),
      exec: (s, p) => runner.exec(s, p),
      async tx(fn) {
        const conn = await pool.getConnection();
        try {
          await conn.beginTransaction();
          const out = await fn(new MysqlRunner(conn));
          await conn.commit();
          return out;
        } catch (e) {
          await conn.rollback().catch(() => undefined);
          throw e;
        } finally {
          conn.release();
        }
      },
      close: () => pool.end(),
    };
  }
  if (u.protocol === 'postgres:' || u.protocol === 'postgresql:') {
    const schema = u.searchParams.get('schema') ?? 'public';
    if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error(`Invalid schema in APP_DATABASE_URL: ${schema}`);
    u.searchParams.delete('schema');
    // Every connection starts in the tenant schema (NFR-12).
    const pool = new pg.Pool({ connectionString: u.toString(), max: 10, options: `-c search_path=${schema}` });
    const runner = new PgRunner(pool);
    return {
      dialect: 'pg',
      pool,
      query: (s, p) => runner.query(s, p),
      exec: (s, p) => runner.exec(s, p),
      async tx(fn) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const out = await fn(new PgRunner(client));
          await client.query('COMMIT');
          return out;
        } catch (e) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw e;
        } finally {
          client.release();
        }
      },
      close: () => pool.end(),
      // The schema is needed by the migrator.
      ...{ schema },
    } as SqlClient & { schema: string };
  }
  throw new Error('APP_DATABASE_URL must start with mysql:// or postgres://');
}

/**
 * Portable upsert. Postgres: `ON CONFLICT … DO UPDATE`, MySQL: row alias + `ON DUPLICATE KEY UPDATE`
 * (MySQL ≥ 8.0.19; MySQL 9 is the minimum, D3).
 */
export function upsertSql(dialect: Dialect, table: string, cols: string[], keys: string[], update: string[]): string {
  const values = cols.map(() => '?').join(', ');
  const base = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${values})`;
  if (!update.length) {
    return dialect === 'pg'
      ? `${base} ON CONFLICT (${keys.join(', ')}) DO NOTHING`
      : `INSERT IGNORE INTO ${table} (${cols.join(', ')}) VALUES (${values})`;
  }
  return dialect === 'pg'
    ? `${base} ON CONFLICT (${keys.join(', ')}) DO UPDATE SET ${update.map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`
    : `${base} AS new ON DUPLICATE KEY UPDATE ${update.map((c) => `${c} = new.${c}`).join(', ')}`;
}

/** Reads a boolean column: MySQL returns 0/1. */
export const bool = (v: unknown): boolean => v === true || v === 1 || v === '1';

/** Reads a JSON column: both drivers parse it, but be tolerant of text. */
export function json<T>(v: unknown, fallback: T): T {
  if (v == null) return fallback;
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as T;
    } catch {
      return fallback;
    }
  }
  return v as T;
}

/** Reads a timestamp column as ISO string. */
export const isoOf = (v: unknown): string | null => (v == null ? null : new Date(v as string).toISOString());
