import { api } from './api';

/** Image types the wiki accepts (the server checks the file content again). */
export const WIKI_IMAGE_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp';
export const isWikiImage = (f: File) => WIKI_IMAGE_ACCEPT.split(',').includes(f.type);

/** Uploads an image to a wiki space; returns its stored name and URL. */
export async function uploadWikiImage(spaceId: string, file: File): Promise<{ name: string; url: string }> {
  const form = new FormData();
  form.append('file', file, file.name || 'bild.png');
  return api(`/api/wiki/spaces/${spaceId}/files`, { method: 'POST', body: form });
}

/** URL of a stored wiki image, for Obsidian embeds `![[name.png]]`. */
export const wikiFileUrl = (spaceId: string, name: string) =>
  `/api/wiki/spaces/${spaceId}/files/${encodeURIComponent(name)}`;

/** Markdown for an uploaded image: alt text from the name without extension. */
export const imageMarkdown = (f: { name: string; url: string }) =>
  `![${f.name.replace(/\.[^.]+$/, '').replace(/[[\]]/g, '')}](${f.url})`;
