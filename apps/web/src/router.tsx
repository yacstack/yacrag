import { createRouter as createTanStackRouter } from '@tanstack/react-router';
import { getGlobalStartContext } from '@tanstack/react-start';
import { routeTree } from './routeTree.gen';
import { ErrorBox, NotFound } from './components/ui';
import { workspaceRewrite } from './lib/workspace-url';

/** CSP nonce of the current request, set by the security-header middleware in `start.ts` (server, production only). */
function cspNonce(): string | undefined {
  if (typeof window !== 'undefined') return undefined;
  try {
    return (getGlobalStartContext() as { nonce?: string } | undefined)?.nonce;
  } catch {
    return undefined;
  }
}

export function getRouter() {
  const nonce = cspNonce();
  return createTanStackRouter({
    routeTree,
    rewrite: workspaceRewrite,
    ssr: nonce ? { nonce } : undefined,
    scrollRestoration: true,
    defaultPreload: false,
    defaultErrorComponent: ({ error }) => (
      <div className="content">
        <ErrorBox error={error} />
      </div>
    ),
    defaultNotFoundComponent: () => <NotFound />,
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
