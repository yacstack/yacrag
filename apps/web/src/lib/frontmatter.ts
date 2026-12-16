import { parse, stringify } from 'yaml';
import { defineMessages, msg } from './i18n';

const M = defineMessages({
  de: {
    missing: 'Frontmatter fehlt: Die Seite muss mit --- und einem Titel beginnen.',
    invalidYaml: (detail: string) => `Frontmatter ist kein gültiges YAML: ${detail}`,
    notMap: 'Frontmatter muss Schlüssel: Wert-Paare enthalten.',
    noTitle: 'Im Frontmatter fehlt „title“.',
    propsInvalidYaml: (detail: string) => `Eigenschaften sind kein gültiges YAML: ${detail}`,
    propsNotMap: 'Eigenschaften müssen Schlüssel: Wert-Paare sein.',
  },
  en: {
    missing: 'Frontmatter missing: the page must start with --- and a title.',
    invalidYaml: (detail: string) => `Frontmatter is not valid YAML: ${detail}`,
    notMap: 'Frontmatter must contain key: value pairs.',
    noTitle: 'The frontmatter has no "title".',
    propsInvalidYaml: (detail: string) => `Properties are not valid YAML: ${detail}`,
    propsNotMap: 'Properties must be key: value pairs.',
  },
});

/** Editor text = YAML frontmatter (title + attributes) + Markdown body, as in the prototype (S06). */
export function toEditorText(title: string, attributes: Record<string, unknown>, content: string): string {
  const fm = stringify({ title, ...attributes }, { lineWidth: 0 }).trimEnd();
  return `---\n${fm}\n---\n${content}`;
}

export interface ParsedEditorText {
  title: string;
  attributes: Record<string, unknown>;
  content: string;
}

/** Splits editor text; throws a readable error for broken YAML or a missing title. */
export function fromEditorText(text: string): ParsedEditorText {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error(msg(M).missing);
  let data: unknown;
  try {
    data = parse(m[1]!) ?? {};
  } catch (e) {
    throw new Error(msg(M).invalidYaml((e as Error).message), { cause: e });
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error(msg(M).notMap);
  const { title, ...attributes } = data as Record<string, unknown>;
  if (typeof title !== 'string' || !title.trim()) throw new Error(msg(M).noTitle);
  // YAML dates become Date objects; the API expects ISO dates.
  for (const [k, v] of Object.entries(attributes)) if (v instanceof Date) attributes[k] = v.toISOString().slice(0, 10);
  return { title: title.trim(), attributes, content: m[2] ?? '' };
}

/** Editor text without the title (the editor shows it as its own field): attributes as frontmatter, if any. */
export function toBodyText(attributes: Record<string, unknown>, content: string): string {
  if (!Object.keys(attributes).length) return content;
  return `---\n${stringify(attributes, { lineWidth: 0 }).trimEnd()}\n---\n${content}`;
}

/** Inverse of `toBodyText`; a `title` in the frontmatter is returned separately. Throws for broken YAML. */
export function fromBodyText(text: string): { title?: string; attributes: Record<string, unknown>; content: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { attributes: {}, content: text };
  let data: unknown;
  try {
    data = parse(m[1]!) ?? {};
  } catch (e) {
    throw new Error(msg(M).propsInvalidYaml((e as Error).message), { cause: e });
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error(msg(M).propsNotMap);
  const { title, ...attributes } = data as Record<string, unknown>;
  for (const [k, v] of Object.entries(attributes)) if (v instanceof Date) attributes[k] = v.toISOString().slice(0, 10);
  return {
    title: typeof title === 'string' && title.trim() ? title.trim() : undefined,
    attributes,
    content: m[2] ?? '',
  };
}
