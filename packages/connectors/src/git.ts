import { execFile } from 'node:child_process';
import { lstat, mkdir, realpath, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  SourceUnreachableError,
  type ChangeEvent,
  type Connector,
  type RawDocument,
  type SourceRef,
} from '@yacrag/core';
import { plainHttpsUrl } from '@yacrag/shared';
import { included } from './folder.ts';
import { readFileLimited, type ConnectorLimits } from './limits.ts';
import { assertPublicUrl, rulesOnce, type DomainRules } from './net-guard.ts';

const run = promisify(execFile);

/** Time limits per git call: network (clone, fetch, ls-remote) and local (ls-files, log, …). */
export const GIT_NETWORK_TIMEOUT_MS = 10 * 60_000;
export const GIT_LOCAL_TIMEOUT_MS = 60_000;

/** Index entries that are files: regular (100644) and executable (100755); not symlinks (120000) or submodules (160000). */
const FILE_MODES = new Set(['100644', '100755']);

/** `git ls-files -s -z` output → path, mode and blob SHA of each regular file. */
export function parseLsFiles(stdout: string): { path: string; mode: string; sha: string }[] {
  const out: { path: string; mode: string; sha: string }[] = [];
  for (const rec of stdout.split('\0')) {
    const m = /^(\d{6}) ([0-9a-f]{40,64}) \d\t/.exec(rec);
    if (!m || !FILE_MODES.has(m[1]!)) continue;
    out.push({ mode: m[1]!, sha: m[2]!, path: rec.slice(m[0].length) });
  }
  return out;
}

export interface GitConfig {
  url: string;
  branch?: string;
  include?: string[];
  exclude?: string[];
  /** Base for citations, e.g. `https://git.example/repo/blob/main`. */
  webBase?: string;
}

/**
 * Git repository the server pulls (G3). Version = blob SHA, so unchanged files are skipped cheaply.
 * Credentials go into the URL from the connector secrets (`token`), never into logs.
 */
export class GitConnector implements Connector {
  readonly type = 'git' as const;
  readonly mode = 'snapshot' as const;
  private readonly dir: string;

  constructor(
    readonly id: string,
    private readonly cfg: GitConfig,
    workDir: string,
    private readonly token?: string,
    limits: ConnectorLimits = {},
  ) {
    this.dir = join(workDir, `git-${id}`);
    this.maxBytes = limits.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
    this.publicOnly = Boolean(limits.publicOnly);
    this.domains = rulesOnce(limits.domains);
  }

  private readonly maxBytes: number;
  private readonly publicOnly: boolean;
  private readonly domains: () => Promise<DomainRules>;

  /**
   * Options for network commands. Sources of workspace admins: https only, no redirects, and the host pinned to the
   * public address checked here, so git cannot be pointed at the internal network (not even by DNS tricks).
   */
  private async netArgs(): Promise<string[]> {
    if (!this.publicOnly) return [];
    const addrs = await assertPublicUrl(this.cfg.url, ['https:'], await this.domains());
    // Checked and used must be the same address: no `\`, user info or escapes that curl reads differently.
    if (!plainHttpsUrl(this.cfg.url)) throw new Error('Repository-URL nur als https://host/pfad');
    const u = new URL(this.cfg.url);
    const ip = addrs[0]!.includes(':') ? `[${addrs[0]}]` : addrs[0]!;
    return [
      '-c',
      'protocol.allow=never',
      '-c',
      'protocol.https.allow=always',
      '-c',
      'http.followRedirects=false',
      '-c',
      `http.curloptResolve=${u.hostname}:${u.port || 443}:${ip}`,
    ];
  }

  /** The address handed to git; https in the form the address check parsed, so both see the same host. */
  private authUrl() {
    if (!/^https:\/\//i.test(this.cfg.url)) return this.cfg.url;
    const u = new URL(this.cfg.url);
    if (!this.token) return u.toString();
    u.username = 'oauth2';
    u.password = this.token;
    return u.toString();
  }

  /**
   * Runs git with a time limit, stdin closed (a path like `--stdin` can never make it wait for input) and
   * literal pathspecs (`*`, `:(glob)` in file names are names, not patterns).
   */
  private async git(args: string[], cwd = this.dir, timeout = GIT_LOCAL_TIMEOUT_MS) {
    const p = run('git', args, {
      cwd,
      maxBuffer: 64 * 1024 * 1024,
      timeout,
      killSignal: 'SIGKILL',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1' },
    });
    p.child.stdin?.end();
    return p;
  }

  /** Clones on first run, else fetches and resets to the remote branch. */
  private async sync() {
    const branch = this.cfg.branch ?? 'main';
    const net = await this.netArgs();
    try {
      const exists = await stat(join(this.dir, '.git')).then(
        () => true,
        () => false,
      );
      if (!exists) {
        await mkdir(this.dir, { recursive: true });
        await this.git(
          [...net, 'clone', '--depth', '1', '--branch', branch, '--', this.authUrl(), this.dir],
          process.cwd(),
          GIT_NETWORK_TIMEOUT_MS,
        );
      } else {
        await this.git(['remote', 'set-url', '--', 'origin', this.authUrl()]);
        await this.git([...net, 'fetch', '--depth', '1', '--', 'origin', branch], this.dir, GIT_NETWORK_TIMEOUT_MS);
        await this.git(['reset', '--hard', `origin/${branch}`, '--']);
      }
    } catch (e) {
      const msg = String((e as Error).message).replace(this.token ?? '\u0000', '…');
      throw new SourceUnreachableError(`Git nicht erreichbar: ${msg.slice(0, 300)}`, /auth|403|401/i.test(msg));
    }
  }

  async *listChanges(): AsyncIterable<ChangeEvent> {
    await this.sync();
    const { stdout } = await this.git(['ls-files', '-s', '-z']);
    for (const f of parseLsFiles(stdout)) {
      if (!included(f.path, this.cfg.include, this.cfg.exclude)) continue;
      yield { op: 'upsert', ref: { externalId: f.path, hint: { sha: f.sha } }, version: f.sha };
    }
    const { stdout: head } = await this.git(['rev-parse', 'HEAD']);
    yield { op: 'cursor', cursor: head.trim() };
  }

  /** The checked-out file of an index entry: a regular file inside the clone, never a symlink out of it. */
  private async filePath(externalId: string): Promise<string> {
    const root = resolve(this.dir);
    const full = resolve(root, externalId);
    if (!full.startsWith(root + sep)) throw new Error('Pfad außerhalb des Repositorys');
    if (!(await lstat(full)).isFile()) throw new Error(`${externalId}: keine reguläre Datei (Symlink oder Submodul)`);
    const real = await realpath(full);
    if (!real.startsWith((await realpath(root)) + sep))
      throw new Error(`${externalId}: zeigt aus dem Repository heraus`);
    return full;
  }

  async fetchDocument(ref: SourceRef): Promise<RawDocument> {
    let sha = typeof ref.hint?.sha === 'string' ? ref.hint.sha : undefined;
    if (!sha) {
      // Version = blob SHA from the index (as in listChanges); `hash-object` is not needed.
      const { stdout } = await this.git(['ls-files', '-s', '-z', '--', ref.externalId]);
      const entry = parseLsFiles(stdout).find((f) => f.path === ref.externalId);
      if (!entry) throw new Error(`${ref.externalId}: keine Datei im Repository`);
      sha = entry.sha;
    }
    const body = await readFileLimited(await this.filePath(ref.externalId), this.maxBytes, ref.externalId, {
      noFollow: true,
    });
    let timestamp: string | undefined;
    let author: string | undefined;
    try {
      const { stdout } = await this.git(['log', '-1', '--format=%aI%x00%an', '--', ref.externalId]);
      [timestamp, author] = stdout.trim().split('\u0000');
    } catch {
      /* shallow clone may not know */
    }
    const uri = this.cfg.webBase
      ? `${this.cfg.webBase.replace(/\/$/, '')}/${ref.externalId}`
      : `${this.cfg.url.replace(/\.git$/, '')}#${ref.externalId}`;
    return {
      externalId: ref.externalId,
      uri,
      path: ref.externalId,
      name: ref.externalId.split('/').pop()!,
      body,
      version: sha,
      timestamp: timestamp || undefined,
      modifiedBy: author || undefined,
    };
  }

  async test() {
    try {
      await this.git(
        [...(await this.netArgs()), 'ls-remote', '--heads', '--', this.authUrl()],
        process.cwd(),
        GIT_NETWORK_TIMEOUT_MS,
      );
      return { ok: true, message: 'Repository erreichbar' };
    } catch (e) {
      return {
        ok: false,
        message: String((e as Error).message)
          .replace(this.token ?? '\u0000', '…')
          .slice(0, 300),
      };
    }
  }
}
