import { z } from 'zod';
import { PUSH_MAX_BYTES } from '@yacrag/shared';

/** Placeholder values an operator might leave in; refused for secrets (like the elUid checker). */
const PLACEHOLDERS = ['changeme', 'change-me', 'password', 'secret', 'admin', 'todo', 'xxx', '<password>'];

const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

const num = (def: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? def : Number(v)))
    .pipe(z.number().finite());

const opt = z
  .string()
  .optional()
  .transform((v) => (v === '' ? undefined : v));

/**
 * The whole configuration of an instance, from environment variables only (NFR-09). One instance = one tenant
 * (F): nothing here names a tenant, the URLs point at the tenant's own schema/database/bucket.
 */
const Env = z.object({
  APP_STAGE: z.enum(['dev', 'test', 'staging', 'productive']).default('dev'),
  /** `server`: the multi-user platform. `local` (yacRag Local, one person, SQLite) follows. */
  EDITION: z.enum(['server']).default('server'),
  /** Display name of the instance; the super admin can override it in the settings (`instanceName`). */
  INSTANCE_NAME: z.string().default('Rag'),

  RAG_DATABASE_URL: z.string().min(1),
  APP_DATABASE_URL: z.string().min(1),

  /** Backend of the platform storage. Only `s3` today; a local folder follows for yacRag Local. */
  STORAGE_DRIVER: z.enum(['s3']).default('s3'),
  S3_ENDPOINT: opt,
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().min(1),
  S3_PREFIX: z.string().default(''),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: bool,
  /** Create `S3_BUCKET` at start if it is missing (always on in dev/test), e.g. for SeaweedFS in the stack. */
  S3_CREATE_BUCKET: bool,
  /**
   * Moving the platform storage: with `S3_MIGRATE_FROM_BUCKET` set, the API copies every object under the old
   * prefix into the current storage before it serves (same relative keys; objects already there with the same
   * size are skipped). The old storage is only read. Remove the variables once `storage.migrate.done` is logged.
   */
  S3_MIGRATE_FROM_ENDPOINT: opt,
  S3_MIGRATE_FROM_REGION: z.string().default('us-east-1'),
  S3_MIGRATE_FROM_BUCKET: opt,
  S3_MIGRATE_FROM_PREFIX: z.string().default(''),
  S3_MIGRATE_FROM_ACCESS_KEY: opt,
  S3_MIGRATE_FROM_SECRET_KEY: opt,
  S3_MIGRATE_FROM_FORCE_PATH_STYLE: bool,

  AUTH_PROVIDER: z.enum(['keycloak', 'entra', 'none']).default('none'),
  AUTH_ISSUER: opt,
  AUTH_CLIENT_ID: opt,
  AUTH_CLIENT_SECRET: opt,
  AUTH_TENANT_ID: opt,
  /** Keycloak: service-account client for the Admin REST API (group sync). Entra: same app, Graph permissions. */
  AUTH_SYNC_CLIENT_ID: opt,
  AUTH_SYNC_CLIENT_SECRET: opt,
  AUTH_GROUPS_CLAIM: z.string().default('groups'),

  /**
   * Seeded at API start while the instance has no workspace yet (FR-IAM-12 still holds: without a mapping nobody
   * sees it). Empty `DEFAULT_WORKSPACE` turns seeding off. The groups name IdP groups (Entra: object ID or name).
   */
  DEFAULT_WORKSPACE: z.string().default('Allgemein'),
  DEFAULT_WORKSPACE_GROUP: opt,
  DEFAULT_WORKSPACE_ADMIN_GROUP: opt,
  TENANT_ADMIN_GROUP: opt,
  /**
   * Comma-separated e-mail addresses with the role `superadmin` (every workspace as admin, roles page). Applied at
   * API start; only accounts whose IdP marks the address as verified get it.
   */
  SUPERADMIN_EMAILS: z
    .string()
    .default('')
    .transform((s) =>
      s
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    ),
  /** Invitations create missing Keycloak accounts through the sync client (needs `manage-users`). */
  INVITE_CREATE_ACCOUNTS: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),

  /**
   * Accounts with e-mail address and password, kept in the app database; works next to an identity provider.
   * People get one by invitation, or register themselves with an address in one of `SIGNUP_EMAIL_DOMAINS`.
   */
  LOCAL_ACCOUNTS: bool,
  SIGNUP_EMAIL_DOMAINS: z
    .string()
    .default('')
    .transform((s) => [
      ...new Set(
        s
          .split(/[\s,]+/)
          .map((d) => d.toLowerCase().replace(/^@/, ''))
          .filter(Boolean),
      ),
    ]),

  /** Outgoing mail (invitations and password reset of local accounts); off without `SMTP_HOST`. */
  SMTP_HOST: opt,
  SMTP_PORT: num(587).pipe(z.number().int().min(1).max(65535)),
  /** `starttls` insists on encryption (no fallback to plain text), `tls` encrypts from the start (port 465). */
  SMTP_SECURITY: z.enum(['starttls', 'tls', 'none']).default('starttls'),
  SMTP_USER: opt,
  SMTP_PASSWORD: opt,
  /** Sender, e.g. `yacRag <noreply@example.com>`. */
  MAIL_FROM: opt,

  /**
   * Platform documentation imported into the wiki at every API start (the Docker image ships `docs/kb` and sets
   * the path). Empty turns it off. Target: wiki space `DOCS_WIKI_SPACE` in workspace `DOCS_WIKI_WORKSPACE`
   * (default: `DEFAULT_WORKSPACE`). Links into the code point to `DOCS_WIKI_REPO_URL` (…/blob/<branch>) if set.
   */
  DOCS_WIKI_DIR: opt,
  DOCS_WIKI_SPACE: z.string().default('Plattform-Doku'),
  DOCS_WIKI_WORKSPACE: opt,
  DOCS_WIKI_REPO_URL: opt,

  /**
   * Where the source code of the running version is offered; the web app links it for everyone (AGPL section 13).
   * Whoever runs a modified version sets the address of the modified code.
   */
  SOURCE_CODE_URL: z
    .string()
    .regex(/^https?:\/\/\S+$/, 'SOURCE_CODE_URL must be an http(s) address')
    .default('https://github.com/yacstack/yacrag'),

  /**
   * More addresses (IPs or CIDR ranges) of the platform's own server, besides what the hosts of PUBLIC_URL,
   * API_PUBLIC_URL and MCP_PUBLIC_URL resolve to. Sources of workspace admins reach them only on ports 80 and 443.
   */
  SOURCE_OWN_ADDRESSES: opt,
  PUBLIC_URL: z.string().url().default('http://localhost:3010'),
  API_PUBLIC_URL: z.string().url().default('http://localhost:3011'),
  MCP_PUBLIC_URL: z.string().url().default('http://localhost:3012'),
  API_PORT: num(3011),
  MCP_PORT: num(3012),

  BETTER_AUTH_SECRET: z.string().min(32),
  SESSION_HOURS: num(8).pipe(z.number().min(1).max(8)),
  /**
   * Reverse proxies in front of the web app that append to `X-Forwarded-For` (Traefik/Coolify: 1). The login
   * throttle skips that many entries from the right to find the browser. 0 = the web app is reached directly.
   */
  TRUSTED_PROXY_HOPS: num(0).pipe(z.number().int().min(0).max(5)),
  ADMIN_USER: opt,
  ADMIN_PASSWORD: opt,
  /** 32-byte key (hex or base64) for connector secrets at rest (NFR-06). */
  SECRETS_KEY: z.string().min(32),

  LLM_PROVIDER: z.enum(['openai', 'openai-compatible', 'none']).default('none'),
  LLM_BASE_URL: opt,
  LLM_API_KEY: opt,
  LLM_MODEL: z.string().default('gpt-4.1-mini'),

  EMBEDDING_PROVIDER: z.enum(['openai', 'openai-compatible', 'hash']).default('hash'),
  EMBEDDING_BASE_URL: opt,
  EMBEDDING_API_KEY: opt,
  EMBEDDING_MODEL: z.string().default('text-embedding-3-small'),
  EMBEDDING_DIMENSIONS: num(1536).pipe(z.number().int().min(2).max(4000)),

  /**
   * Speech to text for audio and video (mp3, mp4) over `POST {base}/audio/transcriptions` (OpenAI format: OpenAI,
   * LiteLLM, faster-whisper servers); off by default. Without it, media are indexed without text.
   */
  TRANSCRIPTION_PROVIDER: z.enum(['openai', 'openai-compatible', 'none']).default('none'),
  TRANSCRIPTION_BASE_URL: opt,
  TRANSCRIPTION_API_KEY: opt,
  TRANSCRIPTION_MODEL: z.string().default('whisper-1'),

  /** Reranking after the hybrid search (cross-encoder over `POST {base}/rerank`, Cohere format); off by default. */
  RERANK_PROVIDER: z.enum(['http', 'none']).default('none'),
  RERANK_BASE_URL: opt,
  RERANK_API_KEY: opt,
  RERANK_MODEL: opt,
  /** Relevance (0–1) a hit needs after reranking; 0 = keep every hit. */
  RERANK_MIN_SCORE: num(0).pipe(z.number().min(0).max(1)),

  /** Tracing (OpenTelemetry, OTLP over HTTP); off without an endpoint. The exporter reads further OTEL_* variables. */
  OTEL_EXPORTER_OTLP_ENDPOINT: opt,
  OTEL_SERVICE_NAME: opt,
  /** Also record prompts, documents and answers in the spans; off by default (personal data). */
  OTEL_RECORD_AI_CONTENT: bool,

  OCR_PROVIDER: z.enum(['vision', 'none']).default('none'),
  VISION_MODEL: opt,

  /** Largest document a source may deliver (download, file, object); larger ones are skipped with an error. */
  MAX_DOCUMENT_MB: num(PUSH_MAX_BYTES / 1024 / 1024).pipe(z.number().min(1).max(1024)),
  /** Text extraction runs in worker threads (worker app): count (0 = in-process), time and heap limit per document. */
  EXTRACT_WORKERS: num(2).pipe(z.number().int().min(0).max(16)),
  EXTRACT_TIMEOUT_SECONDS: num(120).pipe(z.number().min(5).max(3600)),
  EXTRACT_MEMORY_MB: num(1024).pipe(z.number().int().min(128).max(16384)),

  GROUP_SYNC_MINUTES: num(15).pipe(z.number().int().min(1).max(59)),
  /**
   * Requests per minute and person or key (0 = no limit): searches (web search, MCP `search`) and answers of the
   * language model (chat, research). Counted per process of api and mcp.
   */
  RATE_LIMIT_SEARCH_PER_MINUTE: num(60).pipe(z.number().int().min(0).max(100_000)),
  RATE_LIMIT_CHAT_PER_MINUTE: num(20).pipe(z.number().int().min(0).max(100_000)),
  CHAT_RETENTION_DAYS: num(30),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

export type Config = z.infer<typeof Env> & { admin: { user: string; password: string } | null };

/** The bare address of `Name <address>` or `address`; null if it is neither. */
export function mailAddressOf(from: string): string | null {
  const address = (/^[^<>\r\n]*<([^<>\r\n]+)>$/.exec(from.trim())?.[1] ?? from).trim();
  return z.email().safeParse(address).success ? address : null;
}

/** Reads and validates the configuration; collects every problem so the log names all of them at once. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid configuration:\n- ${problems.join('\n- ')}`);
  }
  const c = parsed.data;
  const problems: string[] = [];

  // Local admin (FR-IAM-13): both or neither, password ≥ 16 characters and not a placeholder.
  let admin: Config['admin'] = null;
  if (Boolean(c.ADMIN_USER) !== Boolean(c.ADMIN_PASSWORD))
    problems.push('ADMIN_USER and ADMIN_PASSWORD must be set together');
  else if (c.ADMIN_USER && c.ADMIN_PASSWORD) {
    if (c.ADMIN_PASSWORD.length < 16) problems.push('ADMIN_PASSWORD must have at least 16 characters');
    else if (PLACEHOLDERS.includes(c.ADMIN_PASSWORD.toLowerCase())) problems.push('ADMIN_PASSWORD is a placeholder');
    else admin = { user: c.ADMIN_USER, password: c.ADMIN_PASSWORD };
  }
  if (c.AUTH_PROVIDER !== 'none') {
    if (!c.AUTH_CLIENT_ID || !c.AUTH_CLIENT_SECRET) problems.push('AUTH_CLIENT_ID and AUTH_CLIENT_SECRET are required');
    if (c.AUTH_PROVIDER === 'keycloak' && !c.AUTH_ISSUER) problems.push('AUTH_ISSUER is required for Keycloak');
    if (
      c.AUTH_PROVIDER === 'entra' &&
      (!c.AUTH_TENANT_ID || ['common', 'organizations', 'consumers'].includes(c.AUTH_TENANT_ID))
    )
      problems.push('AUTH_TENANT_ID must name one Entra tenant');
  }
  if (c.AUTH_PROVIDER === 'none' && !admin)
    problems.push('No login configured: set AUTH_PROVIDER or ADMIN_USER/ADMIN_PASSWORD');
  if (c.SMTP_HOST && !c.MAIL_FROM) problems.push('SMTP_HOST needs MAIL_FROM');
  if (c.MAIL_FROM && !mailAddressOf(c.MAIL_FROM))
    problems.push('MAIL_FROM must be an address like "yacRag <noreply@example.com>"');
  if (Boolean(c.SMTP_USER) !== Boolean(c.SMTP_PASSWORD))
    problems.push('SMTP_USER and SMTP_PASSWORD must be set together');
  if (c.SMTP_SECURITY === 'none' && c.SMTP_PASSWORD && ['staging', 'productive'].includes(c.APP_STAGE))
    problems.push('SMTP_SECURITY=none would send SMTP_PASSWORD unencrypted');
  if (c.SIGNUP_EMAIL_DOMAINS.length) {
    if (!c.LOCAL_ACCOUNTS) problems.push('SIGNUP_EMAIL_DOMAINS needs LOCAL_ACCOUNTS=true');
    if (!c.SMTP_HOST) problems.push('SIGNUP_EMAIL_DOMAINS needs SMTP_HOST');
    const wrong = c.SIGNUP_EMAIL_DOMAINS.filter((d) => !/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/.test(d));
    if (wrong.length) problems.push(`SIGNUP_EMAIL_DOMAINS: not a domain: ${wrong.join(', ')}`);
  }
  if (c.RERANK_PROVIDER === 'http' && !c.RERANK_MODEL) problems.push('RERANK_PROVIDER=http needs RERANK_MODEL');
  if (c.RERANK_PROVIDER === 'http' && !(c.RERANK_BASE_URL ?? c.LLM_BASE_URL))
    problems.push('RERANK_PROVIDER=http needs RERANK_BASE_URL or LLM_BASE_URL');
  if (c.TRANSCRIPTION_PROVIDER === 'openai-compatible' && !c.TRANSCRIPTION_BASE_URL)
    problems.push('TRANSCRIPTION_PROVIDER=openai-compatible needs TRANSCRIPTION_BASE_URL');
  if (c.EMBEDDING_PROVIDER === 'hash' && (c.APP_STAGE === 'productive' || c.APP_STAGE === 'staging'))
    problems.push('EMBEDDING_PROVIDER=hash is for development only');
  if (problems.length) throw new Error(`Invalid configuration:\n- ${problems.join('\n- ')}`);
  return { ...c, admin };
}

/** A configuration for tests and scripts. */
export function testConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    RAG_DATABASE_URL: 'postgres://kb:kb@127.0.0.1:5433/kb?schema=test',
    APP_DATABASE_URL: 'postgres://kb:kb@127.0.0.1:5433/kb?schema=test_app',
    S3_ENDPOINT: 'http://127.0.0.1:8333',
    S3_BUCKET: 'kb-test',
    S3_ACCESS_KEY: 'kbaccess',
    S3_SECRET_KEY: 'kbsecret-dev-only',
    S3_FORCE_PATH_STYLE: 'true',
    BETTER_AUTH_SECRET: 'x'.repeat(32),
    SECRETS_KEY: '0'.repeat(64),
    ADMIN_USER: 'admin',
    ADMIN_PASSWORD: 'a-long-test-password',
    EMBEDDING_DIMENSIONS: '64',
    APP_STAGE: 'test',
    ...overrides,
  });
}
