import { isTenantAdmin, type Principal } from '@yacrag/auth';
import { STANDARD_SKILL_NAMES, SkillInput, SkillName, TENANT_SKILL_LIMITS, type TenantSkill } from '@yacrag/shared';
import { ServiceError, badRequest, forbidden, notFound } from './errors.ts';
import type { Runtime } from './runtime.ts';

/** Settings entry of the app database that holds the tenant skills (one per instance = tenant, FR-MCP-04). */
const KEY = 'mcpSkills';

interface Stored {
  skills: TenantSkill[];
}

/** The tenant skills as stored, sorted by name; no rights check (the MCP server serves them to every caller). */
export async function tenantSkills(rt: Runtime): Promise<TenantSkill[]> {
  const s = await rt.app.settings.get<Stored>(KEY, { skills: [] });
  return [...(s.skills ?? [])].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Skills of the tenant (FR-MCP-07), maintained by tenant admins. A skill only explains how to use the tools; it sees
 * no data of its own, so serving it to every MCP caller is fine. Input is checked again here (not only by the
 * route), because the MCP server builds `SKILL.md` files from it.
 */
export class SkillService {
  constructor(private readonly rt: Runtime) {}

  private admin(p: Principal) {
    if (p.kind === 'service_key') throw forbidden('user_required', 'Nur für angemeldete Personen');
    if (!isTenantAdmin(p)) throw forbidden();
  }

  private audit(p: Principal, action: string, target: string, details: Record<string, unknown> = {}) {
    return this.rt.app.audit.add({ actor: p.id, actorType: p.actorType, action, target, details });
  }

  async list(p: Principal): Promise<TenantSkill[]> {
    this.admin(p);
    return tenantSkills(this.rt);
  }

  /** Creates or replaces the skill `name`. */
  async save(p: Principal, name: string, input: SkillInput): Promise<TenantSkill> {
    this.admin(p);
    const n = SkillName.safeParse(name);
    if (!n.success) throw badRequest(n.error.issues[0]?.message ?? 'Ungültiger Name');
    if ((STANDARD_SKILL_NAMES as readonly string[]).includes(n.data))
      throw new ServiceError(409, 'reserved', 'Der Name gehört zu einem Standard-Skill');
    const parsed = SkillInput.safeParse(input);
    if (!parsed.success) throw new ServiceError(422, 'invalid', parsed.error.issues[0]?.message ?? 'Ungültige Eingabe');
    const all = await tenantSkills(this.rt);
    const exists = all.some((s) => s.name === n.data);
    if (!exists && all.length >= TENANT_SKILL_LIMITS.skills)
      throw new ServiceError(409, 'too_many', `Höchstens ${TENANT_SKILL_LIMITS.skills} eigene Skills`);
    const skill: TenantSkill = {
      name: n.data,
      ...parsed.data,
      updatedAt: new Date().toISOString(),
      updatedBy: p.name || p.id,
    };
    await this.rt.app.settings.set(KEY, { skills: [...all.filter((s) => s.name !== n.data), skill] } satisfies Stored);
    await this.audit(p, 'skill.save', n.data, { created: !exists, bytes: Buffer.byteLength(skill.body) });
    return skill;
  }

  async remove(p: Principal, name: string): Promise<void> {
    this.admin(p);
    const all = await tenantSkills(this.rt);
    if (!all.some((s) => s.name === name)) throw notFound('Skill nicht gefunden');
    await this.rt.app.settings.set(KEY, { skills: all.filter((s) => s.name !== name) } satisfies Stored);
    await this.audit(p, 'skill.delete', name);
  }
}
