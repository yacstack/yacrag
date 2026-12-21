import { loadExtensions } from '@yacrag/services';

/**
 * The only file of this app that knows the `ee/` folder (SharePoint, direct sign-in with Entra ID). The folder may
 * be missing; then the app runs without it.
 */
export const extensions = await loadExtensions(
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore -- not there in a build without `ee/`
  () => import('../../../ee/src/index.ts'),
);
