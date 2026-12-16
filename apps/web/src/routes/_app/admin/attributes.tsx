import { createFileRoute, redirect } from '@tanstack/react-router';

/** Old address, kept for bookmarks: the metadata block list lives in the instance settings. */
export const Route = createFileRoute('/_app/admin/attributes')({
  beforeLoad: () => {
    throw redirect({ to: '/admin/settings', replace: true });
  },
});
