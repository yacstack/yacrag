import { Node, mergeAttributes } from '@tiptap/core';

/**
 * `[[Target]]` / `[[Target|Alias]]` as an inline atom: shown as a link chip, written back to Markdown unchanged.
 * Without it the Markdown serializer would escape the brackets.
 */
export const WikiLink = Node.create({
  name: 'wikiLink',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { target: { default: '' }, alias: { default: null } };
  },
  parseHTML() {
    return [
      {
        tag: 'span[data-wikilink]',
        getAttrs: (el) => ({
          target: (el as HTMLElement).dataset.wikilink ?? '',
          alias: (el as HTMLElement).dataset.alias ?? null,
        }),
      },
    ];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-wikilink': node.attrs.target,
        'data-alias': node.attrs.alias ?? undefined,
        class: 'wikilink',
      }),
      node.attrs.alias || node.attrs.target,
    ];
  },
  renderText({ node }) {
    return `[[${node.attrs.target}${node.attrs.alias ? `|${node.attrs.alias}` : ''}]]`;
  },
  markdownTokenizer: {
    name: 'wikiLink',
    level: 'inline',
    start: (src: string) => src.indexOf('[['),
    tokenize(src: string) {
      const m = /^!?\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/.exec(src);
      if (!m) return undefined;
      return { type: 'wikiLink', raw: m[0], target: m[1]!.trim(), alias: m[2]?.trim() ?? null };
    },
  },
  parseMarkdown(token) {
    return {
      type: 'wikiLink',
      attrs: { target: token.target as string, alias: (token.alias as string | null) ?? null },
    };
  },
  renderMarkdown(node) {
    const { target, alias } = node.attrs ?? {};
    return `[[${target}${alias ? `|${alias}` : ''}]]`;
  },
});

const CALLOUT_HEAD = /^ {0,3}> ?\[!([\w-]+)\][+-]?[ \t]*(.*)$/;

/**
 * Obsidian callout (`> [!warning] Title` + quoted lines) as its own block, so it survives the visual editor;
 * as a plain blockquote the serializer would escape `[!warning]`. Type and title are edited in Markdown mode.
 */
export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return { type: { default: 'note' }, title: { default: '' } };
  },
  parseHTML() {
    return [
      {
        tag: 'div[data-callout]',
        contentElement: '.callout-content',
        getAttrs: (el) => ({
          type: (el as HTMLElement).dataset.callout ?? 'note',
          title: (el as HTMLElement).dataset.title ?? '',
        }),
      },
    ];
  },
  renderHTML({ node }) {
    const type = String(node.attrs.type);
    const title = String(node.attrs.title || type.charAt(0).toUpperCase() + type.slice(1));
    return [
      'div',
      { class: 'callout', 'data-callout': type, 'data-title': node.attrs.title },
      ['div', { class: 'callout-title', contenteditable: 'false' }, title],
      ['div', { class: 'callout-content' }, 0],
    ];
  },
  markdownTokenizer: {
    name: 'callout',
    level: 'block',
    start: (src: string) => {
      const m = /^ {0,3}> ?\[!/m.exec(src);
      return m ? m.index : -1;
    },
    tokenize(src, _tokens, lexer) {
      const block = /^(?: {0,3}>[^\n]*(?:\n|$))+/.exec(src);
      if (!block) return undefined;
      const lines = block[0].replace(/\n$/, '').split('\n');
      const head = CALLOUT_HEAD.exec(lines[0]!);
      if (!head) return undefined;
      const inner = lines
        .slice(1)
        .map((l) => l.replace(/^ {0,3}> ?/, ''))
        .join('\n');
      return {
        type: 'callout',
        raw: block[0],
        calloutType: head[1]!.toLowerCase(),
        title: head[2]!.trim(),
        tokens: lexer.blockTokens(inner),
      };
    },
  },
  parseMarkdown(token, h) {
    const children = (h.parseBlockChildren ?? h.parseChildren)(token.tokens ?? []);
    return h.createNode(
      'callout',
      { type: token.calloutType, title: token.title },
      children.length ? children : [{ type: 'paragraph' }],
    );
  },
  renderMarkdown(node, h) {
    const head = `> [!${node.attrs?.type ?? 'note'}]${node.attrs?.title ? ` ${node.attrs.title}` : ''}`;
    const body = (node.content ?? []).map((child: unknown) =>
      h
        .renderChildren([child as never])
        .split('\n')
        .map((l) => (l.trim() ? `> ${l}` : '>'))
        .join('\n'),
    );
    return [head, ...body].join('\n');
  },
});
