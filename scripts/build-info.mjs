// Writes build-info.json (version, commit, build time) into the given directory; the API serves it at /api/build.
// The commit comes from SOURCE_COMMIT (Coolify's build argument) or from .git in the build context.
// Usage: node scripts/build-info.mjs <out dir>
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8').trim() : null);
const SHA = /^[0-9a-f]{40}$/;

function gitCommit() {
  const git = join(root, '.git');
  const head = read(join(git, 'HEAD'));
  if (!head) return null;
  if (SHA.test(head)) return head;
  const ref = /^ref: (.+)$/.exec(head)?.[1];
  if (!ref) return null;
  const loose = read(join(git, ref));
  if (loose && SHA.test(loose)) return loose;
  const packed = read(join(git, 'packed-refs'));
  return (
    packed
      ?.split('\n')
      .find((l) => l.endsWith(` ${ref}`))
      ?.slice(0, 40) ?? null
  );
}

const env = process.env.SOURCE_COMMIT?.trim();
const info = {
  version: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version,
  commit: env && SHA.test(env) ? env : gitCommit(),
  builtAt: new Date().toISOString(),
};
const out = process.argv[2] ?? '.';
writeFileSync(join(out, 'build-info.json'), JSON.stringify(info) + '\n');
console.log(`build-info: ${info.version} ${info.commit?.slice(0, 7) ?? 'unknown'} ${info.builtAt}`);
