import { loadConfig, startTracing } from '@yacrag/core';
import { createRuntime } from '@yacrag/services';
import { extensions } from './ee.ts';
import { startMcp } from './start.ts';

const config = loadConfig();
startTracing(config, 'mcp');
const rt = await createRuntime(config, { poolSize: 5, ext: extensions });
const mcp = startMcp(rt);

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    void mcp.stop();
    void rt.close().then(() => process.exit(0));
  });
}
