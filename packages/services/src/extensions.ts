import type { IdpProvider } from '@yacrag/auth';
import type { ConnectorFactory } from '@yacrag/connectors';
import { EE_SOURCE_TYPES } from '@yacrag/shared';

/** What a build adds to the core; the packages know only these interfaces. */
export interface Extensions {
  /** Source types by type. */
  connectors: Record<string, ConnectorFactory>;
  /** Identity providers next to Keycloak. */
  idps: IdpProvider[];
}

export const NO_EXTENSIONS: Extensions = { connectors: {}, idps: [] };

/** Source types this build has no connector for: existing sources stay, but are neither synced nor changed. */
export const missingSourceTypes = (ext: Extensions): string[] =>
  EE_SOURCE_TYPES.filter((type) => !Object.hasOwn(ext.connectors, type));

/**
 * Loads the `ee/` folder for an app. Without the folder the core runs alone; any other failure while loading it
 * stops the start, so a broken build never passes for one without `ee/`.
 */
export async function loadExtensions(load: () => Promise<unknown>): Promise<Extensions> {
  try {
    const { connectors, idps } = (await load()) as Extensions;
    return { connectors, idps };
  } catch (e) {
    // Only the entry file itself may be missing, not something it imports (that message names it as the importer).
    const { code, message } = e as { code?: string; message?: string };
    if (
      code === 'ERR_MODULE_NOT_FOUND' &&
      /^Cannot find module '[^']*[\\/]ee[\\/]src[\\/]index\.ts'/.test(message ?? '')
    )
      return NO_EXTENSIONS;
    throw e;
  }
}
