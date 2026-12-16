import { createFileRoute, redirect } from '@tanstack/react-router';

/** Old address: user management now lives in one view. */
export const Route = createFileRoute('/_app/admin/roles')({
  beforeLoad: () => {
    throw redirect({ to: '/admin/users', search: { tab: 'roles' }, replace: true });
  },
});
