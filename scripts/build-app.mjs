// Bundles one Node app into dist/main.js with all its code, workspace packages and dependencies included, so the
// image needs no node_modules except the few packages listed in EXTERNAL (optional or native, never loaded).
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const EXTERNAL = ['pg-native', 'cloudflare:sockets', 'fsevents', '@aws-sdk/signature-v4-crt', 'aws-crt'];

// `YACRAG_WITHOUT_EE=1` or a removed `ee/` folder: a build of the core alone, without SharePoint and Entra sign-in.
const withoutEe =
  ['1', 'true'].includes(process.env.YACRAG_WITHOUT_EE ?? '') ||
  !existsSync(fileURLToPath(new URL('../ee/src/index.ts', import.meta.url)));
const emptyEe = {
  name: 'without-ee',
  setup(b) {
    b.onResolve({ filter: /\/ee\/src\/index\.ts$/ }, () => ({ path: 'ee', namespace: 'without-ee' }));
    b.onLoad({ filter: /.*/, namespace: 'without-ee' }, () => ({
      contents: 'export const connectors = {}; export const idps = [];',
    }));
  },
};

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
  plugins: withoutEe ? [emptyEe] : [],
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
console.log(`built dist/main.js ${withoutEe ? 'without' : 'with'} ee/`);
