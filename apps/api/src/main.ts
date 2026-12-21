import { loadConfig, log, startTracing } from '@yacrag/core';
import { createRuntime } from '@yacrag/services';
import { extensions } from './ee.ts';
import { startApi } from './start.ts';

/** API process: runs the migrations (RAG first, then app), then serves. */
const config = loadConfig();
startTracing(config, 'api');
const rt = await createRuntime(config, { migrate: true, ext: extensions });
const api = await startApi(rt);

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    log('info', 'api.stopping', { sig });
    void api.stop();
    void rt.close().then(() => process.exit(0));
  });
}
