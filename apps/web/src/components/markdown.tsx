import { useEffect, useMemo, useRef, type MouseEvent } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { isBrokenImage, renderMarkdown, resolveWikilinks, type ImagePolicy, type WikiTarget } from '@/lib/markdown';
import { renderMermaidIn } from '@/lib/mermaid';
import { defineMessages, useT } from '@/lib/i18n';

const M = defineMessages({
  de: { imageIgnored: 'Bild ignoriert' },
  en: { imageIgnored: 'image ignored' },
});

/**
 * Rendered, sanitized Markdown. Internal links navigate inside the app; `[n]` citation badges call `onCite`.
 * Raw HTML is shown as text; `images="none"` (chat answers) loads no images at all, otherwise only same-origin ones.
 */
export function Markdown({
  text,
  citations,
  citationAnchorPrefix,
  citationColors,
  onCite,
  wiki,
  images = 'same-origin',
  className = 'prose-kb',
}: {
  text: string;
  citations?: Set<number> | null;
  citationAnchorPrefix?: string;
  citationColors?: Map<number, string>;
  onCite?: (n: number) => void;
  wiki?: { pages: WikiTarget[]; hrefOf: (path: string) => string; fileUrl?: (name: string) => string };
  images?: ImagePolicy;
  className?: string;
}) {
  const navigate = useNavigate();
  const t = useT(M);
  const html = useMemo(() => {
    const md = wiki ? resolveWikilinks(text, wiki.pages, wiki.hrefOf, wiki.fileUrl) : text;
    return renderMarkdown(md, { citations, citationAnchorPrefix, citationColors, images, tags: Boolean(wiki) });
  }, [text, citations, citationAnchorPrefix, citationColors, wiki, images]);

  const ref = useRef<HTMLDivElement>(null);
  // Mermaid blocks are drawn after the sanitized HTML is in the page (Mermaid sanitizes its own SVG).
  useEffect(() => {
    if (ref.current && html.includes('mermaid-src')) void renderMermaidIn(ref.current);
  }, [html]);

  // Images that cannot load (no src after sanitizing, 404, unreadable file) become a short note instead of
  // the browser's broken-image icon with the alt text.
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const drop = (img: HTMLImageElement) => {
      const note = document.createElement('span');
      note.className = 'muted small';
      note.textContent = `[${t.imageIgnored}]`;
      img.replaceWith(note);
    };
    const imgs = [...root.querySelectorAll('img')];
    for (const img of imgs) {
      if (isBrokenImage({ src: img.getAttribute('src') ?? '', complete: img.complete, naturalWidth: img.naturalWidth }))
        drop(img);
      else img.addEventListener('error', () => drop(img), { once: true });
    }
  }, [html, t]);

  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const a = (e.target as HTMLElement).closest('a');
    if (!a) return;
    const cite = a.getAttribute('data-cite');
    if (cite && onCite) {
      e.preventDefault();
      onCite(Number(cite));
      return;
    }
    const href = a.getAttribute('href') ?? '';
    if (href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/api/') && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      void navigate({ href });
    } else if (/^https?:/i.test(href)) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    }
  };

  return <div ref={ref} className={className} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
}
