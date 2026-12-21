import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import { PUSH_MAX_BYTES } from '@yacrag/shared';

/**
 * One-way sync of a local folder (or Obsidian vault) into an `agent` source: upload what changed, remove what
 * is gone. The server's manifest (externalId → hash) decides what to send, so restarts cost one listing.
 */
export interface SyncOptions {
  server: string;
  connectorId: string;
  dir: string;
  token: () => Promise<string>;
  include?: string[];
  dryRun?: boolean;
  log: (s: string) => void;
}

const IGNORED_DIRS = new Set(['.git', '.obsidian', '.trash', 'node_modules', '.DS_Store']);
const DEFAULT_EXT = [
  '.md',
  '.txt',
  '.pdf',
  '.docx',
  '.pptx',
  '.xlsx',
  '.csv',
  '.html',
  '.htm',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
];

const MIME: Record<string, string> = {
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.csv': 'text/csv',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

export async function* walk(
  root: string,
  include = DEFAULT_EXT,
): AsyncGenerator<{ abs: string; id: string; size: number }> {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || IGNORED_DIRS.has(e.name)) continue;
      const abs = join(dir, e.name);
      if (e.isDirectory()) stack.push(abs);
      else if (e.isFile() && include.includes(extname(e.name).toLowerCase())) {
        const s = await stat(abs);
        yield { abs, id: relative(root, abs).split(sep).join('/'), size: s.size };
      }
    }
  }
}

const enc = (id: string) => id.split('/').map(encodeURIComponent).join('/');

async function api(o: SyncOptions, method: string, path: string, body?: Buffer, headers: Record<string, string> = {}) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${o.server.replace(/\/$/, '')}${path}`, {
      method,
      body,
      headers: { authorization: `Bearer ${await o.token()}`, ...headers },
    });
    if (res.ok || attempt >= 4 || (res.status < 500 && res.status !== 429)) return res;
    await new Promise((r) => setTimeout(r, attempt * 2000));
  }
}

export async function syncOnce(
  o: SyncOptions,
): Promise<{ uploaded: number; deleted: number; unchanged: number; failed: number }> {
  const m = await api(o, 'GET', `/api/agent/${o.connectorId}/manifest`);
  if (!m.ok) throw new Error(`Manifest: HTTP ${m.status} ${await m.text()}`);
  const remote = ((await m.json()) as { items: Record<string, string> }).items;
  const stats = { uploaded: 0, deleted: 0, unchanged: 0, failed: 0 };
  const seen = new Set<string>();
  for await (const f of walk(o.dir, o.include)) {
    seen.add(f.id);
    if (f.size > PUSH_MAX_BYTES) {
      o.log(`übersprungen (> 25 MB): ${f.id}`);
      stats.failed++;
      continue;
    }
    const body = await readFile(f.abs);
    const hash = createHash('sha256').update(body).digest('hex');
    if (remote[f.id] === hash) {
      stats.unchanged++;
      continue;
    }
    if (o.dryRun) {
      o.log(`würde hochladen: ${f.id}`);
      continue;
    }
    const name = f.id.split('/').pop()!;
    const res = await api(
      o,
      'PUT',
      `/api/agent/${o.connectorId}/items/${enc(f.id)}?name=${encodeURIComponent(name)}`,
      body,
      {
        'content-type': MIME[extname(name).toLowerCase()] ?? 'application/octet-stream',
      },
    );
    if (res.ok) {
      stats.uploaded++;
      o.log(`hochgeladen: ${f.id}`);
    } else {
      stats.failed++;
      o.log(`Fehler ${res.status} bei ${f.id}: ${(await res.text()).slice(0, 200)}`);
    }
  }
  for (const id of Object.keys(remote)) {
    if (seen.has(id)) continue;
    if (o.dryRun) {
      o.log(`würde löschen: ${id}`);
      continue;
    }
    const res = await api(o, 'DELETE', `/api/agent/${o.connectorId}/items/${enc(id)}`);
    if (res.ok) {
      stats.deleted++;
      o.log(`gelöscht: ${id}`);
    } else stats.failed++;
  }
  return stats;
}
