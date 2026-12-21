import { describe, expect, it } from 'vitest';
import { docPages, rewriteLinks } from '../src/docs-wiki.ts';

const titles = new Map([
  ['01-overview.md', 'Overview'],
  ['README.md', 'yacrag knowledge base'],
]);

describe('rewriteLinks', () => {
  it('turns doc links into wikilinks, without label in table rows', () => {
    expect(rewriteLinks('See [the overview](01-overview.md#concepts).', titles)).toBe('See [[Overview|the overview]].');
    expect(rewriteLinks('See [Overview](01-overview.md).', titles)).toBe('See [[Overview]].');
    expect(rewriteLinks('| 01 | [Overview](01-overview.md) | x |', titles)).toBe('| 01 | [[Overview]] | x |');
  });

  it('points code links to the repository, or keeps the text without a repo URL', () => {
    const line = '[wiki.ts](../../packages/services/src/wiki.ts#L10) and [PRD](../PRD.md)';
    expect(rewriteLinks(line, titles, 'https://git.example/r/blob/main/')).toBe(
      '[wiki.ts](https://git.example/r/blob/main/packages/services/src/wiki.ts#L10) and [PRD](https://git.example/r/blob/main/docs/PRD.md)',
    );
    expect(rewriteLinks(line, titles)).toBe('wiki.ts and PRD');
  });

  it('leaves external links, anchors, images and code blocks alone', () => {
    const text = '[a](https://x.y) [b](#top) ![i](pic.png)\n```\n[c](01-overview.md)\n```';
    expect(rewriteLinks(text, titles)).toBe(text);
  });
});

describe('docPages', () => {
  it('maps README to the start page and keeps frontmatter as attributes', () => {
    const pages = docPages([
      { file: 'README.md', text: '---\ntitle: yacrag knowledge base\ntags: [a]\n---\n\n[O](01-overview.md)\n' },
      { file: '01-overview.md', text: '---\ntitle: Overview\nsummary: S\n---\n\nText' },
    ]);
    expect(pages[0]).toEqual({
      path: 'index',
      title: 'yacrag knowledge base',
      content: '[[Overview|O]]\n',
      attributes: { tags: ['a'] },
    });
    expect(pages[1]).toMatchObject({ path: '01-overview', title: 'Overview', attributes: { summary: 'S' } });
  });
});
