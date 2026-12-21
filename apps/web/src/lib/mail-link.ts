import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from './api';

/**
 * The token of a link from a mail and the address it is for. The token is the part of the URL after `#`, which
 * browsers never send to a server. Looking up the address does not use the link up; only the form does.
 */
export function useMailLink(kind: 'invite' | 'reset') {
  // null = not read yet (the server renders without it).
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    const read = () => setToken(window.location.hash.slice(1));
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  const link = useQuery({
    queryKey: ['mail-link', kind, token],
    queryFn: () => api<{ email: string }>('/api/auth/link', { method: 'POST', body: { kind, token } }),
    enabled: Boolean(token),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  return { token: token ?? '', email: link.data?.email ?? null, error: link.error, missing: token === '' };
}
