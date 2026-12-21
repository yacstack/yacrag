import { randomUUID } from 'node:crypto';
import { applyLogin, encodeSession, SESSION_COOKIE } from '@yacrag/auth';
import { testConfig } from '@yacrag/core';
import { PgRagBackend } from '@yacrag/db-rag';
import { createRuntime, type Extensions, type Runtime } from '@yacrag/services';
import { createHandlers } from '../../worker/src/jobs.ts';
import { createApi, type Services } from '../src/app.ts';
import { extensions } from '../src/ee.ts';

/**
 * A whole platform for integration tests: the real runtime against the dev Postgres and S3 (`pnpm dev:db`), in
 * schemas and an S3 prefix of its own that are dropped afterwards, the real Hono app, and the worker's real job
 * handlers (sync, ingest, cleanup) to run jobs by hand instead of through the queue.
 */
export interface Harness {
  rt: Runtime;
  svc: Services;
  jobs: ReturnType<typeof createHandlers>;
  /** A request against the API; `as` picks the session (cookie) or a bearer key. */
  call(method: string, path: string, opts?: CallOpts): Promise<Response>;
  /** Same, parsed as JSON (throws with the body on an unexpected status). Untyped by default: tests read loosely. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json<T = any>(method: string, path: string, opts?: CallOpts & { status?: number }): Promise<T>;
  admin: string;
  /** Session cookie of a person who signed in through the IdP with these groups. */
  person(name: string, groups: string[], email?: string): Promise<string>;
  close(): Promise<void>;
}

export interface CallOpts {
  /** Cookie header value, or `Bearer …`. Default: the local admin. */
  as?: string | null;
  body?: unknown;
  /** Raw body (file upload) with its content type. */
  raw?: { data: Buffer | FormData; type?: string };
  /** Leaves out the CSRF header `X-KB-Request` that the web app sends. */
  noCsrf?: boolean;
  headers?: Record<string, string>;
}

const RAG = process.env.TEST_RAG_DATABASE_URL ?? 'postgres://kb:kb@127.0.0.1:5433/kb';
const APP = process.env.TEST_APP_DATABASE_URL ?? 'postgres://kb:kb@127.0.0.1:5433/kb';

export interface HarnessOptions {
  /** Environment variables on top of the test configuration. */
  env?: Record<string, string>;
  /** Changes the runtime before the API is built, e.g. a mailer that only collects. */
  setup?: (rt: Runtime) => void;
  /** What the build adds to the core; default: the `ee/` folder if it is there. */
  ext?: Extensions;
  /** App database instead of a schema in the dev Postgres; the caller creates and drops it. */
  appUrl?: string;
}

export async function startHarness(opts: HarnessOptions = {}): Promise<Harness> {
  const id = `t${Date.now().toString(36)}${randomUUID().slice(0, 6)}`;
  const c = testConfig({
    RAG_DATABASE_URL: `${RAG}?schema=it_rag_${id}`,
    APP_DATABASE_URL: opts.appUrl ?? `${APP}?schema=it_app_${id}`,
    S3_PREFIX: `it/${id}`,
    EXTRACT_WORKERS: '0',
    LOG_LEVEL: 'error',
    ...opts.env,
  });
  const rt = await createRuntime(c, { migrate: true, ext: opts.ext ?? extensions });
  opts.setup?.(rt);
  const jobs = createHandlers(rt);
  const { app, svc } = createApi(rt);

  const call = async (method: string, path: string, opts: CallOpts = {}) => {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    const as = opts.as === undefined ? h.admin : opts.as;
    if (as?.startsWith('Bearer ')) headers.authorization = as;
    else if (as) headers.cookie = as;
    if (!opts.noCsrf && method !== 'GET') headers['x-kb-request'] = '1';
    let body: BodyInit | undefined;
    if (opts.raw) {
      body = opts.raw.data instanceof FormData ? opts.raw.data : new Uint8Array(opts.raw.data);
      if (opts.raw.type) headers['content-type'] = opts.raw.type;
    } else if (opts.body !== undefined) {
      body = JSON.stringify(opts.body);
      headers['content-type'] = 'application/json';
    }
    return app.request(path, { method, headers, body });
  };

  const h: Harness = {
    rt,
    svc,
    jobs,
    call,
    async json(method, path, opts = {}) {
      const res = await call(method, path, opts);
      const text = await res.text();
      const want = opts.status ?? (method === 'POST' ? [200, 201, 202] : [200, 202]);
      const ok = Array.isArray(want) ? want.includes(res.status) : res.status === want;
      if (!ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${text.slice(0, 300)}`);
      return text ? JSON.parse(text) : null;
    },
    admin: '',
    async person(name, groups, email) {
      const uid = `keycloak:${name.toLowerCase().replace(/\W+/g, '-')}`;
      await applyLogin(
        rt.app,
        { id: uid, name, email: email ?? null, emailVerified: Boolean(email), groups, groupsOverage: false },
        null,
      );
      const session = encodeSession({ uid, name, method: 'oidc', exp: Date.now() + 3600_000 }, c.BETTER_AUTH_SECRET);
      return `${SESSION_COOKIE}=${session}`;
    },
    async close() {
      for await (const o of rt.storage.list('')) await rt.storage.delete(o.key);
      // The integration tests run on Postgres; the schemas go with SQL of their own.
      const { pool } = (rt.rag as PgRagBackend).db;
      await pool.query(`DROP SCHEMA IF EXISTS "it_rag_${id}" CASCADE`).catch(() => undefined);
      await pool.query(`DROP SCHEMA IF EXISTS "it_rag_${id}_boss" CASCADE`).catch(() => undefined);
      await pool.query(`DROP SCHEMA IF EXISTS "it_app_${id}" CASCADE`).catch(() => undefined);
      await rt.close();
    },
  };

  // The local admin of testConfig (admin / a-long-test-password).
  const login = await call('POST', '/api/auth/password', {
    as: null,
    body: { user: 'admin', password: 'a-long-test-password' },
  });
  if (login.status !== 200) throw new Error(`login failed: ${login.status} ${await login.text()}`);
  h.admin = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
  return h;
}

/** A tiny PDF with one line of text per page. */
export function pdf(pages: string[]): Buffer {
  const objs: string[] = ['<< /Type /Catalog /Pages 2 0 R >>', ''];
  const kids: string[] = [];
  const font = 3 + pages.length * 2;
  pages.forEach((text, i) => {
    const page = 3 + i * 2;
    kids.push(`${page} 0 R`);
    const stream = `BT /F1 18 Tf 20 100 Td (${text}) Tj ET`;
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents ${page + 1} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`,
    );
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`;
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let out = '%PDF-1.4\n';
  const offs: number[] = [];
  objs.forEach((s, i) => {
    offs.push(out.length);
    out += `${i + 1} 0 obj\n${s}\nendobj\n`;
  });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** A 2×2 red PNG. */
export function png(): Buffer {
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==',
    'base64',
  );
}

/** Multipart body with one file, as the media page sends it. */
export function form(name: string, data: Buffer, type: string): FormData {
  const f = new FormData();
  f.append('file', new Blob([new Uint8Array(data)], { type }), name);
  return f;
}
