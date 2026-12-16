import { defineConfig } from 'vitest/config';

// Own config so vitest does not load the TanStack Start plugin from vite.config.ts (it fails under vitest).
export default defineConfig({ test: { include: ['src/**/*.test.ts', 'src/**/*.test.tsx'], passWithNoTests: true } });
