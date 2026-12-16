import { z } from 'zod';

/**
 * Skills of the tenant (FR-MCP-07): instructions for AI clients that tenant admins maintain next to the standard
 * skills of the platform. Admins edit name, description and body; the server writes the frontmatter itself, so a
 * skill cannot carry `allowed-tools`, scripts or other files.
 */
export const TENANT_SKILL_LIMITS = {
  skills: 20,
  name: 64,
  description: 1024,
  body: 32_000,
} as const;

/** Names of the platform's standard skills; reserved, a tenant skill cannot replace them. */
export const STANDARD_SKILL_NAMES = ['wissensbasis-recherche', 'schlagworte-nutzen'] as const;

/** Agent Skills rule: lowercase letters, digits and single hyphens, no hyphen at the start or end. */
export const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// Control characters other than tab, line feed and carriage return.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export const SkillName = z
  .string()
  .min(1)
  .max(TENANT_SKILL_LIMITS.name)
  .regex(SKILL_NAME_PATTERN, 'Nur Kleinbuchstaben, Ziffern und einzelne Bindestriche, z. B. support-tickets');

export const SkillInput = z.object({
  description: z
    .string()
    .trim()
    .min(1)
    .max(TENANT_SKILL_LIMITS.description)
    // One line, no control characters (also no tab): it becomes the frontmatter `description`.
    .refine((s) => !/[\r\n\t]/.test(s) && !CONTROL.test(s), 'Beschreibung in einer Zeile, ohne Steuerzeichen'),
  body: z
    .string()
    .trim()
    .min(1)
    .max(TENANT_SKILL_LIMITS.body)
    .refine((s) => !CONTROL.test(s), 'Keine Steuerzeichen')
    .refine((s) => !s.startsWith('---'), 'Ohne eigenes Frontmatter: Name und Beschreibung sind eigene Felder'),
});
export type SkillInput = z.infer<typeof SkillInput>;

/** A tenant skill as stored and as the admin API returns it. */
export interface TenantSkill extends SkillInput {
  name: string;
  updatedAt: string;
  updatedBy: string;
}

/** The `SKILL.md` the MCP server serves for a tenant skill; the description is quoted as a YAML string. */
export function tenantSkillFile(s: Pick<TenantSkill, 'name' | 'description' | 'body'>): string {
  return `---\nname: ${s.name}\ndescription: ${JSON.stringify(s.description)}\n---\n\n${s.body.trim()}\n`;
}
