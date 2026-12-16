import { serve } from '@hono/node-server';
import { log } from '@yacrag/core';
import type { Runtime } from '@yacrag/services';
import { createMcpApp } from './server.ts';

/**
 * Serves the MCP server on a runtime. Returns `stop()`, which closes the HTTP server; the caller closes the
 * runtime. A process that hosts API, worker and MCP together (yacRag Local) calls this with its one runtime.
 */
export function startMcp(rt: Runtime, port = rt.c.MCP_PORT): { stop(): Promise<void> } {
  const app = createMcpApp(rt);
  const server = serve({ fetch: app.fetch, port });
  log('info', 'mcp.started', { port });
  return {
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
