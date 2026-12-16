import { Hono } from 'hono';
import { SkillInput } from '@yacrag/shared';
import { SkillService, type Runtime } from '@yacrag/services';
import { body, who, type Env } from './http.ts';

/**
 * Skills of the tenant for AI clients (FR-MCP-07), served by the MCP server next to the standard skills. Tenant
 * admins only; the service checks the role, the name and the limits (service keys: 403 user_required).
 */
export function skillRoutes(rt: Runtime) {
  const r = new Hono<Env>();
  const skills = new SkillService(rt);

  r.get('/api/admin/skills', async (c) => c.json(await skills.list(who(c))));
  r.put('/api/admin/skills/:name', async (c) =>
    c.json(await skills.save(who(c), c.req.param('name'), await body(c, SkillInput))),
  );
  r.delete('/api/admin/skills/:name', async (c) => {
    await skills.remove(who(c), c.req.param('name'));
    return c.body(null, 204);
  });

  return r;
}
