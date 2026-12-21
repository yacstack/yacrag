import { describe, expect, it } from 'vitest';
import { MarkdownManager } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import Highlight from '@tiptap/extension-highlight';
import Image from '@tiptap/extension-image';
import { Callout, WikiLink } from './wiki-nodes';

const mm = new MarkdownManager({ extensions: [StarterKit, Highlight, Image, Callout, WikiLink] });
const roundtrip = (md: string) => mm.serialize(mm.parse(md));

describe('visual editor Markdown round trip', () => {
  it('keeps callouts, highlights and wiki links unescaped', () => {
    const md =
      '> [!warning] Achtung\n> Text mit **fett**.\n\nEin ==markierter== Satz und [[Seite|Alias]] und [[Andere]].';
    const out = roundtrip(md);
    expect(out).toContain('> [!warning] Achtung\n> Text mit **fett**.');
    expect(out).toContain('==markierter==');
    expect(out).toContain('[[Seite|Alias]]');
    expect(out).toContain('[[Andere]]');
    expect(out).not.toContain('\\[');
  });

  it('leaves plain blockquotes as blockquotes', () => {
    expect(roundtrip('> nur ein Zitat')).toBe('> nur ein Zitat');
  });

  it('keeps mermaid blocks and uploaded images', () => {
    const md = '```mermaid\nflowchart LR\n  A --> B\n```\n\n![Plan](/api/wiki/spaces/x/files/Plan.png)';
    const out = roundtrip(md);
    expect(out).toContain('```mermaid\nflowchart LR\n  A --> B\n```');
    expect(out).toContain('![Plan](/api/wiki/spaces/x/files/Plan.png)');
  });
});
