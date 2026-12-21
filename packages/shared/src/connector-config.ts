import { z } from 'zod';

/**
 * `config` per connector type. The server validates every config before storing or testing it, so no connector
 * gets a value it would pass on unchecked (git options, file:// URLs, relative paths …). Unknown keys are dropped.
 */

const httpUrl = z.url({ protocol: /^https?$/, error: 'URL mit http:// oder https://' }).max(2000);
const patterns = z.array(z.string().min(1).max(500)).max(200);

/**
 * An https address that every parser reads the same way. Node's URL treats `\` as `/`, curl (inside git) does not:
 * `https://public.example\@10.0.0.1/` would pass the address check as public.example and connect to 10.0.0.1. So
 * the host part may hold only host and port, no backslash, user info or percent escapes.
 */
export function plainHttpsUrl(s: string): boolean {
  if (!/^https:\/\//i.test(s) || s.includes('\\')) return false;
  const authority = s.slice('https://'.length).split(/[/?#]/, 1)[0]!;
  if (!authority || /[@%]/.test(authority)) return false;
  try {
    return Boolean(new URL(s).hostname);
  } catch {
    return false;
  }
}

/** Git remote: https://, ssh:// or scp style `user@host:path`. No file://, ext::, local paths or leading `-`. */
const gitUrl = z
  .string()
  .max(2000)
  .refine(
    (s) =>
      !/[\s\0]/.test(s) &&
      (plainHttpsUrl(s) || /^ssh:\/\/[^/\s][^\s]*$/i.test(s) || /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s]+$/.test(s)),
    'Repository-URL mit https://, ssh:// oder user@host:pfad (https ohne Benutzer und ohne \\)',
  );

/** Branch name as git accepts it (`git check-ref-format --branch`), without leading `-`. */
const gitBranch = z
  .string()
  .max(200)
  .regex(/^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)(?!.*\.lock$)(?!.*[/.]$)[A-Za-z0-9._/-]+$/, 'Ungültiger Branch-Name');

/** Absolute server path without `..` segments. */
const serverPath = z
  .string()
  .max(1000)
  .refine((s) => s.startsWith('/') && !s.includes('\0') && !s.split('/').includes('..'), 'Absoluter Pfad ohne ..');

export const FolderConfigSchema = z.object({
  path: serverPath,
  include: patterns.optional(),
  exclude: patterns.optional(),
  uriBase: httpUrl.optional(),
  obsidian: z.boolean().optional(),
});

export const GitConfigSchema = z.object({
  url: gitUrl,
  branch: gitBranch.optional(),
  include: patterns.optional(),
  exclude: patterns.optional(),
  webBase: httpUrl.optional(),
});

export const S3ConfigSchema = z.object({
  bucket: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{1,254}$/, 'Ungültiger Bucket-Name'),
  prefix: z.string().max(1024).optional(),
  endpoint: httpUrl.optional(),
  region: z
    .string()
    .regex(/^[a-z0-9-]{1,50}$/, 'Ungültige Region')
    .optional(),
  forcePathStyle: z.boolean().optional(),
  include: patterns.optional(),
  exclude: patterns.optional(),
  uriBase: httpUrl.optional(),
  /**
   * Use the platform's own S3 access (`S3_ACCESS_KEY`/`S3_SECRET_KEY`) instead of keys of the source; endpoint,
   * region and path style default to the platform's. The platform bucket itself is refused.
   */
  platformCredentials: z.boolean().optional(),
});

export const BookstackConfigSchema = z.object({
  baseUrl: httpUrl,
  books: z.array(z.string().min(1).max(200)).max(500).optional(),
});

/** Moodle IDs (courses, categories): the form sends them as text. */
const moodleIds = z.array(z.coerce.number().int().positive().max(2_147_483_647)).max(1000);

export const MoodleConfigSchema = z.object({
  baseUrl: httpUrl,
  /** Only these courses; with `categories` both count. Neither: the courses the token's account is enrolled in. */
  courses: moodleIds.optional(),
  categories: moodleIds.optional(),
  /** Files of "Datei" and "Verzeichnis" (default on). */
  files: z.boolean().optional(),
  /** Text pages, book chapters, text fields (default on). */
  pages: z.boolean().optional(),
  /** Forum discussions with their posts (default off). */
  forums: z.boolean().optional(),
});

/**
 * Folder below the WebDAV address: segments separated by `/`, no `.` or `..`, no control characters or backslash.
 * Leading and trailing slashes are dropped.
 */
const davPath = z
  .string()
  .max(1000)
  .transform((s) => s.trim().replace(/^\/+|\/+$/g, ''))
  .refine(
    (s) =>
      // eslint-disable-next-line no-control-regex
      !/[\u0000-\u001f\\]/.test(s) &&
      s
        .split('/')
        .every((seg, _, all) => (all.length === 1 && seg === '') || (seg !== '' && seg !== '.' && seg !== '..')),
    'Ordnerpfad ohne leere Teile, . und ..',
  );

export const WebdavConfigSchema = z.object({
  /** WebDAV address of the account, e.g. `https://cloud.example.org/remote.php/dav/files/<user>/`; https only (Basic auth). */
  baseUrl: z.string().max(2000).refine(plainHttpsUrl, 'WebDAV-Adresse mit https:// (ohne Benutzer im Host)'),
  /** Start folder below `baseUrl`; empty = all of it. */
  path: davPath.optional(),
  include: patterns.optional(),
  exclude: patterns.optional(),
  /** Base for citation links when the server has no own file view (not Nextcloud). */
  uriBase: httpUrl.optional(),
});

/** Website sources: link hops of a crawl (default and upper bound). */
export const WEB_DEFAULT_DEPTH = 1;
export const WEB_MAX_DEPTH = 3;
/** Website sources: documents per run. New sources get the default; only super admins set more than the maximum. */
export const WEB_DEFAULT_MAX_PAGES = 10;
export const WEB_MAX_PAGES = 250;
/** What the connector reads when a stored config has no `maxPages` (sources from before the defaults above). */
export const WEB_UNSET_MAX_PAGES = 500;

/** The address names an XML file (`…/sitemap.xml`, `…/sitemap_index.xml?lang=de`). */
export const isSitemapUrl = (s: string): boolean => {
  try {
    return /\.xml$/i.test(new URL(s).pathname);
  } catch {
    return false;
  }
};

export const WebConfigSchema = z
  .object({
    startUrl: httpUrl,
    mode: z.enum(['sitemap', 'crawl']).optional(),
    depth: z.number().int().min(0).max(WEB_MAX_DEPTH).optional(),
    /** Above WEB_MAX_PAGES only for super admins; the service checks that, it knows the caller. */
    maxPages: z.number().int().min(1).max(100_000).optional(),
    include: patterns.optional(),
    exclude: patterns.optional(),
    followOnly: patterns.optional(),
    delayMs: z.number().int().min(0).max(60_000).optional(),
  })
  .refine((c) => c.mode !== 'sitemap' || isSitemapUrl(c.startUrl), {
    path: ['startUrl'],
    message: 'Sitemap: Adresse einer sitemap.xml-Datei angeben',
  });

/**
 * The Graph form of a SharePoint site (`host:/sites/Name`) from what admins paste: the address of the site or of
 * any page or library in it (`https://host/sites/Name/Freigegebene%20Dokumente/...`), with or without `https://`.
 * `/teams/` sites work the same; a bare host is the root site. Anything else (site ids, the Graph form) stays as is.
 */
export function sharepointSite(raw: string): string {
  const s = raw.trim();
  const m =
    /^(?:https?:\/\/)?([a-z0-9-]+(?:\.[a-z0-9-]+)*\.sharepoint\.(?:com|us|de|cn))(?::?(\/(?:sites|teams)\/[^/?#]+))?(?:[/?#].*)?$/i.exec(
      s,
    );
  if (!m) return s;
  const host = m[1]!.toLowerCase();
  if (!m[2]) return host;
  let path = m[2];
  try {
    path = decodeURIComponent(path);
  } catch {
    /* keep it encoded */
  }
  return `${host}:${path}`;
}

export const SharepointConfigSchema = z.object({
  tenantId: z.string().regex(/^[A-Za-z0-9.-]{1,100}$/, 'Ungültige Tenant-ID'),
  site: z.string().min(1).max(500).transform(sharepointSite),
  drives: z.array(z.string().min(1).max(200)).max(200).optional(),
  auth: z.enum(['application', 'delegated']),
  /**
   * Graph change notifications: the worker subscribes to every library and a change starts a delta sync at once.
   * Needs a public https `PUBLIC_URL`; polling on the schedule stays as the fallback.
   */
  push: z.boolean().optional(),
});

export const AgentConfigSchema = z.object({});

export const CONNECTOR_CONFIG_SCHEMAS = {
  folder: FolderConfigSchema,
  git: GitConfigSchema,
  s3: S3ConfigSchema,
  bookstack: BookstackConfigSchema,
  moodle: MoodleConfigSchema,
  webdav: WebdavConfigSchema,
  web: WebConfigSchema,
  sharepoint: SharepointConfigSchema,
  agent: AgentConfigSchema,
} as const;

export type CreatableConnectorType = keyof typeof CONNECTOR_CONFIG_SCHEMAS;

/** Validates `config` for a type; returns the cleaned config or the error text. */
export function parseConnectorConfig(
  type: string,
  config: unknown,
): { ok: true; config: Record<string, unknown> } | { ok: false; error: string } {
  const schema = CONNECTOR_CONFIG_SCHEMAS[type as CreatableConnectorType];
  if (!schema) return { ok: false, error: `Unbekannter Quellentyp: ${type}` };
  const r = schema.safeParse(config);
  return r.success
    ? { ok: true, config: r.data as Record<string, unknown> }
    : { ok: false, error: z.prettifyError(r.error) };
}
