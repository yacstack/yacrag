import { createFileRoute, redirect } from '@tanstack/react-router';

/** Old address: user management now lives in one view. */
export const Route = createFileRoute('/_app/admin/members')({
  beforeLoad: () => {
    throw redirect({ to: '/admin/users', search: { tab: 'people' }, replace: true });
  },
});
