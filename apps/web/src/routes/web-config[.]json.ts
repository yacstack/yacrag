import { createFileRoute } from '@tanstack/react-router';

/** Runtime settings of the web app that the API does not publish (MCP address for S09). */
export const Route = createFileRoute('/web-config.json')({
  server: {
    handlers: {
      GET: () =>
        Response.json({ mcpUrl: process.env.MCP_PUBLIC_URL || null }, { headers: { 'cache-control': 'no-store' } }),
    },
  },
});
