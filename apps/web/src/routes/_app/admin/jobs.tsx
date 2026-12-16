import { createFileRoute, redirect } from '@tanstack/react-router';

/** Old address, kept for bookmarks. */
export const Route = createFileRoute('/_app/admin/jobs')({
  beforeLoad: () => {
    throw redirect({ to: '/tasks', replace: true });
  },
});
