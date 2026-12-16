import { defineConfig } from 'vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { nitro } from 'nitro/vite';

/**
 * Headers for static files, which Nitro serves without passing through the TanStack Start middleware
 * (`src/start.ts` sets them, plus the CSP, on everything else outside `/api`).
 */
const staticHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

export default defineConfig(({ command }) => ({
  resolve: { tsconfigPaths: true },
  server: { port: 3010, strictPort: true },
  preview: { port: 3010 },
  plugins: [
    // Build only: in dev Vite serves the static files itself, and route rules break Nitro's dev routing
    // ("Cannot find module 'h3-rules'").
    nitro(
      command === 'build'
        ? { routeRules: { '/assets/**': { headers: staticHeaders }, '/favicon.svg': { headers: staticHeaders } } }
        : {},
    ),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
}));
