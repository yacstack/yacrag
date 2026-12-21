import { createHash } from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  SourceUnreachableError,
  type ChangeEvent,
  type Connector,
  type RawDocument,
  type SourceRef,
} from '@yacrag/core';
import { globMatch } from '@yacrag/core';
import { readFileLimited, type ConnectorLimits } from './limits.ts';

export interface FolderConfig {
  /** Server path: network drive or volume (G2). */
  path: string;
  include?: string[];
  exclude?: string[];
  /** Public base URL for citations, else `file://`. */
  uriBase?: string;
  /** Obsidian vault: skips `.obsidian/` and treats it like any Markdown folder (FR-CON-08). */
  obsidian?: boolean;
}

export const DEFAULT_EXCLUDE = [
  '**/.git/**',
  '**/node_modules/**',
  '**/.obsidian/**',
  '**/.trash/**',
  '**/.DS_Store',
  '**/~$*',
];

/** Walks a directory tree; yields relative POSIX paths. */
export async function* walk(root: string, dir = root): AsyncIterable<string> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) yield* walk(root, full);
    else if (e.isFile()) yield relative(root, full).split(sep).join('/');
  }
}

export const included = (path: string, include?: string[], exclude?: string[]) =>
  (!include?.length || include.some((g) => globMatch(g, path))) &&
  ![...DEFAULT_EXCLUDE, ...(exclude ?? [])].some((g) => globMatch(g, path) || globMatch(g, `/${path}`));

/**
 * Server path connector (G2): compares by size + modification time, the pipeline then by content hash
 * (FR-ING-05). A missing root is "unreachable", never a deletion (FR-CON-09).
 */
export class FolderConnector implements Connector {
  readonly type = 'folder' as const;
  readonly mode = 'snapshot' as const;
  private readonly maxBytes: number;
  constructor(
    readonly id: string,
    private readonly cfg: FolderConfig,
    limits: ConnectorLimits = {},
  ) {
    this.maxBytes = limits.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
  }

  private async ensureRoot() {
    try {
      const s = await stat(this.cfg.path);
      if (!s.isDirectory()) throw new Error('not a directory');
    } catch (e) {
      throw new SourceUnreachableError(`Pfad nicht erreichbar: ${this.cfg.path} (${(e as Error).message})`);
    }
  }

  async *listChanges(): AsyncIterable<ChangeEvent> {
    await this.ensureRoot();
    for await (const path of walk(this.cfg.path)) {
      if (!included(path, this.cfg.include, this.cfg.exclude)) continue;
      const s = await stat(join(this.cfg.path, path));
      yield { op: 'upsert', ref: { externalId: path }, version: `${s.size}-${Math.floor(s.mtimeMs)}` };
    }
  }

  async fetchDocument(ref: SourceRef): Promise<RawDocument> {
    const full = join(this.cfg.path, ref.externalId);
    if (!full.startsWith(this.cfg.path)) throw new Error('Path outside the root');
    // Size checked before reading: an oversized file fails alone (DocumentTooLargeError), the run goes on.
    const s = await stat(full);
    const body = await readFileLimited(full, this.maxBytes, ref.externalId);
    const uri = this.cfg.uriBase
      ? `${this.cfg.uriBase.replace(/\/$/, '')}/${ref.externalId.split('/').map(encodeURIComponent).join('/')}`
      : pathToFileURL(full).href;
    return {
      externalId: ref.externalId,
      uri,
      path: ref.externalId,
      name: ref.externalId.split('/').pop()!,
      body,
      version: createHash('sha1').update(body).digest('hex'),
      timestamp: s.mtime.toISOString(),
      createdAt: s.birthtime.toISOString(),
    };
  }

  async test() {
    try {
      await this.ensureRoot();
      let n = 0;
      for await (const p of walk(this.cfg.path))
        if (included(p, this.cfg.include, this.cfg.exclude) && ++n >= 1000) break;
      return { ok: true, message: `${n >= 1000 ? '1000+' : n} Dateien gefunden` };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }
}
