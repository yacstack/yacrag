import { createFileRoute, redirect } from '@tanstack/react-router';

/** Old address, kept for bookmarks. */
export const Route = createFileRoute('/_app/admin/sync')({
  beforeLoad: () => {
    throw redirect({ to: '/admin/sources', search: { tab: 'sync' }, replace: true });
  },
});
