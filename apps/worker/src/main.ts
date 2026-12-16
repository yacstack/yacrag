import { isMainThread, workerData } from 'node:worker_threads';

/**
 * Entry of the worker app. esbuild bundles it into the one file dist/main.js; the extraction threads run that
 * same file again with THREAD_FLAG in workerData, so the image needs no second entry. Both branches load their
 * code lazily: a thread does not start the app, the app does not serve extraction.
 */
const THREAD_FLAG = { kbExtractThread: true };

if (!isMainThread && (workerData as typeof THREAD_FLAG | null)?.kbExtractThread) {
  const { serveExtractWorker } = await import('@yacrag/core');
  serveExtractWorker();
} else {
  const { runWorker } = await import('./app.ts');
  await runWorker(new URL(import.meta.url), THREAD_FLAG);
}
