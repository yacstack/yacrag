import type { IdpProvider } from '@yacrag/auth';
import type { ConnectorFactory } from '@yacrag/connectors';
import { entraIdp } from './entra.ts';
import { sharepointConnector } from './sharepoint.ts';

/**
 * What this folder adds to the core: the SharePoint source and the direct sign-in with Microsoft Entra ID. The
 * dependency points one way: `ee/` uses the core packages, no core package imports from here. The server apps load
 * this file in their `src/ee.ts` and pass it to the runtime.
 */
export const connectors: Record<string, ConnectorFactory> = { sharepoint: sharepointConnector };
export const idps: IdpProvider[] = [entraIdp];
