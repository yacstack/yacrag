import { useLocation } from '@tanstack/react-router';
import { useEffect } from 'react';
import { defineMessages, useT } from './i18n';

/** Product name: the last part of every tab title and the title before a page sets its own. */
export const APP_NAME = 'yacRag';
const SEP = ' – ';

const M = defineMessages({
  de: {
    admin: 'Verwaltung',
    chat: 'Chat',
    newChat: 'Neuer Chat',
    document: 'Dokument',
    myDocuments: 'Meine Dokumente',
    wiki: 'Wiki',
    search: 'Suche',
    media: 'Medien',
    profile: 'Mein Zugang & MCP',
    preferences: 'Präferenzen',
    signIn: 'Anmelden',
  },
  en: {
    admin: 'Administration',
    chat: 'Chat',
    newChat: 'New chat',
    document: 'Document',
    myDocuments: 'My documents',
    wiki: 'Wiki',
    search: 'Search',
    media: 'Media',
    profile: 'My access & MCP',
    preferences: 'Preferences',
    signIn: 'Sign in',
  },
});

/** Names of pages and sections for tab titles, in the current language. */
export const usePageNames = () => useT(M);

type Part = string | null | undefined | false;

/** Most specific first, product name last: "Quelle X – Verwaltung – yacRag". Empty and repeated parts are dropped. */
export function formatPageTitle(parts: readonly Part[]): string {
  const out: string[] = [];
  for (const p of parts) {
    const s = typeof p === 'string' ? p.replace(/\s+/g, ' ').trim() : '';
    if (s && !out.includes(s)) out.push(s);
  }
  return [...out.filter((s) => s !== APP_NAME), APP_NAME].join(SEP);
}

// The pages that set a title, in mount order; the last one wins and the one before returns when it unmounts.
const stack: { title: string }[] = [];

function apply() {
  if (typeof document !== 'undefined') document.title = stack.at(-1)?.title ?? APP_NAME;
}

/**
 * Sets the browser tab title while the calling page is shown. Pass the parts most specific first, e.g. the name of a
 * document, then the kind of page; the product name is added. Pages under /admin get "Verwaltung" added.
 * Call it once per page, also while data is loading (with the parts known so far).
 */
export function usePageTitle(...parts: Part[]) {
  const inAdmin = /^\/admin(\/|$)/.test(useLocation({ select: (l) => l.pathname }));
  const admin = useT(M).admin;
  const title = formatPageTitle(inAdmin ? [...parts, admin] : parts);
  useEffect(() => {
    const entry = { title };
    stack.push(entry);
    apply();
    return () => {
      stack.splice(stack.indexOf(entry), 1);
      apply();
    };
  }, [title]);
}
