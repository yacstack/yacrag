// Bundles one Node app into dist/main.js with all its code, workspace packages and dependencies included, so the
// image needs no node_modules except the few packages listed in EXTERNAL (optional or native, never loaded).
import { build } from 'esbuild';

const EXTERNAL = ['pg-native', 'cloudflare:sockets', 'fsevents', '@aws-sdk/signature-v4-crt', 'aws-crt'];

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  legalComments: 'linked',
  logLevel: 'warning',
  external: EXTERNAL,
  // ESM bundles have no require/__dirname; some dependencies still use them.
  banner: {
    js: [
      "import { createRequire as __kbRequire } from 'node:module';",
      "import { fileURLToPath as __kbPath } from 'node:url';",
      'const require = __kbRequire(import.meta.url);',
      'const __filename = __kbPath(import.meta.url);',
      "const __dirname = __kbPath(new URL('.', import.meta.url));",
    ].join('\n'),
  },
});
console.log('built dist/main.js');
