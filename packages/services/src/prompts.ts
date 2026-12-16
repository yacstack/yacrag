import { promptsWithDefaults, type Prompts } from '@yacrag/shared';
import type { Runtime } from './runtime.ts';

/** The instance's prompts (Einstellungen → Prompts) over the defaults. */
export async function promptsOf(rt: Runtime): Promise<Prompts> {
  const stored = await rt.app.settings.get<{ prompts?: Partial<Prompts> }>('instance', {});
  return promptsWithDefaults(stored.prompts);
}
