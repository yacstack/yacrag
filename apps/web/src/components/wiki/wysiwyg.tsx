import { useEffect, useRef, useState, type ReactNode } from 'react';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import { Node } from '@tiptap/core';
import { PluginKey } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { TableKit } from '@tiptap/extension-table';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Placeholder } from '@tiptap/extensions';
import Highlight from '@tiptap/extension-highlight';
import Image from '@tiptap/extension-image';
import FileHandler from '@tiptap/extension-file-handler';
import Suggestion, { type SuggestionProps } from '@tiptap/suggestion';
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  ImagePlus,
  Workflow,
  Info,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Quote,
  Redo2,
  SquareCode,
  Strikethrough,
  Table,
  Undo2,
} from 'lucide-react';
import type { WikiPageSummary } from '@yacrag/shared';
import { Callout, WikiLink } from './wiki-nodes';
import { WikiCodeBlock } from './code-block';
import { isWikiImage, uploadWikiImage, WIKI_IMAGE_ACCEPT } from '@/lib/wiki-files';
import { useToast } from '@/components/ui';
import { defineMessages, useT } from '@/lib/i18n';

const M = defineMessages({
  de: {
    notImage: (name: string) => `${name}: nur PNG, JPEG, GIF oder WebP`,
    notImageTitle: 'Kein Bild',
    uploadFailed: 'Hochladen fehlgeschlagen',
    placeholder: 'Schreiben … „[[“ für einen Verweis auf eine Seite',
    linkToPage: 'Verweis auf Seite',
    noMatch: 'Keine passende Seite',
    linkPrompt: 'Adresse des Links (https://…)',
    formatting: 'Formatierung',
    mermaidSample: 'flowchart LR\n  A[Start] --> B[Ende]',
    heading1: 'Überschrift 1',
    heading2: 'Überschrift 2',
    heading3: 'Überschrift 3',
    bold: 'Fett (⌘B)',
    italic: 'Kursiv (⌘I)',
    strike: 'Durchgestrichen',
    highlight: 'Markieren (==Text==)',
    code: 'Code',
    link: 'Link',
    bulletList: 'Liste',
    orderedList: 'Nummerierte Liste',
    taskList: 'Aufgabenliste',
    quote: 'Zitat',
    callout: 'Callout (Typ und Titel in der Markdown-Ansicht ändern)',
    codeBlock: 'Codeblock',
    table: 'Tabelle',
    divider: 'Trennlinie',
    uploadImage: 'Bild hochladen (auch per Einfügen oder Ziehen)',
    mermaid: 'Mermaid-Diagramm',
    undo: 'Rückgängig (⌘Z)',
    redo: 'Wiederholen (⌘⇧Z)',
  },
  en: {
    notImage: (name: string) => `${name}: only PNG, JPEG, GIF or WebP`,
    notImageTitle: 'Not an image',
    uploadFailed: 'Upload failed',
    placeholder: 'Write … "[[" to link to a page',
    linkToPage: 'Link to page',
    noMatch: 'No matching page',
    linkPrompt: 'Link address (https://…)',
    formatting: 'Formatting',
    mermaidSample: 'flowchart LR\n  A[Start] --> B[End]',
    heading1: 'Heading 1',
    heading2: 'Heading 2',
    heading3: 'Heading 3',
    bold: 'Bold (⌘B)',
    italic: 'Italic (⌘I)',
    strike: 'Strikethrough',
    highlight: 'Highlight (==text==)',
    code: 'Code',
    link: 'Link',
    bulletList: 'Bullet list',
    orderedList: 'Numbered list',
    taskList: 'Task list',
    quote: 'Quote',
    callout: 'Callout (change type and title in the Markdown view)',
    codeBlock: 'Code block',
    table: 'Table',
    divider: 'Divider',
    uploadImage: 'Upload image (or paste or drag it in)',
    mermaid: 'Mermaid diagram',
    undo: 'Undo (⌘Z)',
    redo: 'Redo (⌘⇧Z)',
  },
});

interface PickerState {
  items: WikiPageSummary[];
  index: number;
  rect: DOMRect | null;
  command: (p: WikiPageSummary) => void;
}

/** `[[` opens a page picker (TipTap suggestion); Enter or click inserts a wiki link. */
function wikiLinkSuggestion(
  getPages: () => WikiPageSummary[],
  setPicker: (s: PickerState | null) => void,
  pickerRef: { current: PickerState | null },
) {
  return Node.create({
    name: 'wikiLinkSuggestion',
    addProseMirrorPlugins() {
      return [
        Suggestion<WikiPageSummary>({
          editor: this.editor,
          pluginKey: new PluginKey('wikiLinkSuggestion'),
          char: '[[',
          allowSpaces: true,
          startOfLine: false,
          items: ({ query }) => {
            const q = query.toLowerCase().replace(/\]+$/, '');
            return getPages()
              .filter((p) => `${p.title} ${p.path}`.toLowerCase().includes(q))
              .slice(0, 8);
          },
          command: ({ editor, range, props }) => {
            // Swallow a `]]` the user may already have typed.
            const after = editor.state.doc.textBetween(
              range.to,
              Math.min(range.to + 2, editor.state.doc.content.size),
              '',
            );
            const to = after === ']]' ? range.to + 2 : range.to;
            editor
              .chain()
              .focus()
              .insertContentAt({ from: range.from, to }, [
                { type: 'wikiLink', attrs: { target: props.title, alias: null } },
                { type: 'text', text: ' ' },
              ])
              .run();
          },
          render: () => {
            const show = (p: SuggestionProps<WikiPageSummary>) => {
              const next = {
                items: p.items,
                index: 0,
                rect: p.clientRect?.() ?? null,
                command: (x: WikiPageSummary) => p.command(x),
              };
              pickerRef.current = next;
              setPicker(next);
            };
            return {
              onStart: show,
              onUpdate: show,
              onExit: () => {
                pickerRef.current = null;
                setPicker(null);
              },
              onKeyDown: ({ event }) => {
                const cur = pickerRef.current;
                if (!cur || !cur.items.length) return false;
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  const d = event.key === 'ArrowDown' ? 1 : -1;
                  const next = { ...cur, index: (cur.index + d + cur.items.length) % cur.items.length };
                  pickerRef.current = next;
                  setPicker(next);
                  return true;
                }
                if (event.key === 'Enter' || event.key === 'Tab') {
                  cur.command(cur.items[cur.index]!);
                  return true;
                }
                return false;
              },
            };
          },
        }),
      ];
    },
  });
}

/**
 * Visual editor for the body of a wiki page (TipTap). Reads and writes Markdown, so the stored format, the
 * search index and the Markdown mode stay the same. `[[Links]]` stay links; typing `[[` offers the pages.
 */
export function WikiWysiwyg({
  spaceId,
  value,
  onChange,
  pages,
  onSave,
}: {
  spaceId: string;
  value: string;
  onChange: (md: string) => void;
  pages: WikiPageSummary[];
  onSave: () => void;
}) {
  const t = useT(M);
  const toast = useToast();
  /** Uploads images and inserts them at `pos` (or the cursor); non-images are refused with a message. */
  const insertImages = async (ed: Editor, files: File[], pos?: number) => {
    for (const f of files) {
      if (!isWikiImage(f)) {
        toast.error(new Error(t.notImage(f.name)), t.notImageTitle);
        continue;
      }
      try {
        const up = await uploadWikiImage(spaceId, f);
        const node = { type: 'image', attrs: { src: up.url, alt: up.name.replace(/\.[^.]+$/, '') } };
        if (pos === undefined) ed.chain().focus().insertContent(node).run();
        else ed.chain().focus().insertContentAt(pos, node).run();
      } catch (e) {
        toast.error(e, t.uploadFailed);
      }
    }
  };
  const insertRef = useRef(insertImages);
  insertRef.current = insertImages;
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const saveRef = useRef(onSave);
  saveRef.current = onSave;
  const [picker, setPicker] = useState<PickerState | null>(null);
  const pickerRef = useRef<PickerState | null>(null);

  // TipTap rewrites Markdown it loads (list markers, tables, escaping). Until someone actually edits, that is not a
  // change: switching between Visuell and Markdown must not make a page "unsaved". Back at the loaded state, the
  // original text is reported again.
  const loaded = useRef(value);
  const baseline = useRef<string | null>(null);
  const touched = useRef(false);
  const touch = () => {
    touched.current = true;
    return false;
  };

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, autolink: true }, codeBlock: false }),
      WikiCodeBlock,
      Image.configure({ allowBase64: false }),
      FileHandler.configure({
        allowedMimeTypes: WIKI_IMAGE_ACCEPT.split(','),
        onDrop: (ed, files, pos) => void insertRef.current(ed, files, pos),
        onPaste: (ed, files) => void insertRef.current(ed, files),
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      TableKit.configure({ table: { resizable: false } }),
      Placeholder.configure({ placeholder: t.placeholder }),
      Highlight,
      Callout,
      WikiLink,
      wikiLinkSuggestion(() => pagesRef.current, setPicker, pickerRef),
      Markdown,
    ],
    content: value,
    contentType: 'markdown',
    editorProps: {
      attributes: { class: 'prose-kb wiki-read wysiwyg-body' },
      handleDOMEvents: { keydown: touch, mousedown: touch, paste: touch, drop: touch, cut: touch, beforeinput: touch },
      handleKeyDown: (_view, e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 's') {
          e.preventDefault();
          saveRef.current();
          return true;
        }
        return false;
      },
    },
    onCreate: ({ editor: ed }) => {
      baseline.current = ed.getMarkdown();
    },
    onUpdate: ({ editor: ed }) => {
      const md = ed.getMarkdown();
      if (!touched.current) {
        baseline.current = md;
        return;
      }
      onChange(md === baseline.current ? loaded.current : md);
    },
  });

  // Close the picker when the editor goes away.
  useEffect(() => () => setPicker(null), []);

  return (
    // Toolbar buttons and the image input count as editing, too.
    <div className="wysiwyg" onMouseDownCapture={() => void touch()} onChangeCapture={() => void touch()}>
      {editor ? <Toolbar editor={editor} onImages={(files) => void insertImages(editor, files)} /> : null}
      <EditorContent editor={editor} />
      {picker ? (
        <div
          className="menu"
          style={{
            position: 'fixed',
            left: picker.rect?.left ?? 0,
            top: (picker.rect?.bottom ?? 0) + 4,
            maxHeight: 260,
            overflow: 'auto',
            zIndex: 60,
          }}
        >
          <div className="small muted" style={{ padding: '2px 8px 4px' }}>
            {t.linkToPage}
          </div>
          {picker.items.map((p, i) => (
            <button
              key={p.id}
              type="button"
              className={i === picker.index ? 'on' : ''}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => picker.command(p)}
            >
              {p.title}
              <span className="small muted mono" style={{ marginLeft: 'auto' }}>
                {p.path}
              </span>
            </button>
          ))}
          {!picker.items.length ? (
            <div className="small muted" style={{ padding: '4px 8px' }}>
              {t.noMatch}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Toolbar({ editor, onImages }: { editor: Editor; onImages: (files: File[]) => void }) {
  const t = useT(M);
  const fileRef = useRef<HTMLInputElement>(null);
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      h1: e.isActive('heading', { level: 1 }),
      h2: e.isActive('heading', { level: 2 }),
      h3: e.isActive('heading', { level: 3 }),
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      strike: e.isActive('strike'),
      code: e.isActive('code'),
      link: e.isActive('link'),
      bullet: e.isActive('bulletList'),
      ordered: e.isActive('orderedList'),
      task: e.isActive('taskList'),
      quote: e.isActive('blockquote'),
      callout: e.isActive('callout'),
      highlight: e.isActive('highlight'),
      codeBlock: e.isActive('codeBlock'),
      table: e.isActive('table'),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });
  const c = () => editor.chain().focus();
  const setLink = () => {
    if (s.link) {
      c().unsetLink().run();
      return;
    }
    const url = window.prompt(t.linkPrompt);
    if (url && /^(https?:\/\/|\/|mailto:)/i.test(url.trim())) c().setLink({ href: url.trim() }).run();
  };
  const B = ({
    on,
    title,
    onClick,
    disabled,
    children,
  }: {
    on?: boolean;
    title: string;
    onClick: () => void;
    disabled?: boolean;
    children: ReactNode;
  }) => (
    <button
      type="button"
      className={`ib ${on ? 'on' : ''}`}
      title={title}
      aria-label={title}
      aria-pressed={on}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
  return (
    <div className="wysiwyg-bar" role="toolbar" aria-label={t.formatting}>
      <B title={t.heading1} on={s.h1} onClick={() => c().toggleHeading({ level: 1 }).run()}>
        <Heading1 className="i" />
      </B>
      <B title={t.heading2} on={s.h2} onClick={() => c().toggleHeading({ level: 2 }).run()}>
        <Heading2 className="i" />
      </B>
      <B title={t.heading3} on={s.h3} onClick={() => c().toggleHeading({ level: 3 }).run()}>
        <Heading3 className="i" />
      </B>
      <span className="sep" />
      <B title={t.bold} on={s.bold} onClick={() => c().toggleBold().run()}>
        <Bold className="i" />
      </B>
      <B title={t.italic} on={s.italic} onClick={() => c().toggleItalic().run()}>
        <Italic className="i" />
      </B>
      <B title={t.strike} on={s.strike} onClick={() => c().toggleStrike().run()}>
        <Strikethrough className="i" />
      </B>
      <B title={t.highlight} on={s.highlight} onClick={() => c().toggleHighlight().run()}>
        <Highlighter className="i" />
      </B>
      <B title={t.code} on={s.code} onClick={() => c().toggleCode().run()}>
        <Code className="i" />
      </B>
      <B title={t.link} on={s.link} onClick={setLink}>
        <Link2 className="i" />
      </B>
      <span className="sep" />
      <B title={t.bulletList} on={s.bullet} onClick={() => c().toggleBulletList().run()}>
        <List className="i" />
      </B>
      <B title={t.orderedList} on={s.ordered} onClick={() => c().toggleOrderedList().run()}>
        <ListOrdered className="i" />
      </B>
      <B title={t.taskList} on={s.task} onClick={() => c().toggleTaskList().run()}>
        <ListChecks className="i" />
      </B>
      <B title={t.quote} on={s.quote} onClick={() => c().toggleBlockquote().run()}>
        <Quote className="i" />
      </B>
      <B
        title={t.callout}
        on={s.callout}
        onClick={() =>
          s.callout ? c().lift('callout').run() : c().wrapIn('callout', { type: 'note', title: '' }).run()
        }
      >
        <Info className="i" />
      </B>
      <B title={t.codeBlock} on={s.codeBlock} onClick={() => c().toggleCodeBlock().run()}>
        <SquareCode className="i" />
      </B>
      <B title={t.table} on={s.table} onClick={() => c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}>
        <Table className="i" />
      </B>
      <B title={t.divider} onClick={() => c().setHorizontalRule().run()}>
        <Minus className="i" />
      </B>
      <span className="sep" />
      <B title={t.uploadImage} onClick={() => fileRef.current?.click()}>
        <ImagePlus className="i" />
      </B>
      <input
        ref={fileRef}
        type="file"
        accept={WIKI_IMAGE_ACCEPT}
        multiple
        hidden
        onChange={(e) => {
          onImages([...(e.target.files ?? [])]);
          e.target.value = '';
        }}
      />
      <B
        title={t.mermaid}
        onClick={() =>
          c()
            .insertContent({
              type: 'codeBlock',
              attrs: { language: 'mermaid' },
              content: [{ type: 'text', text: t.mermaidSample }],
            })
            .run()
        }
      >
        <Workflow className="i" />
      </B>
      <span style={{ flex: 1 }} />
      <B title={t.undo} onClick={() => c().undo().run()} disabled={!s.canUndo}>
        <Undo2 className="i" />
      </B>
      <B title={t.redo} onClick={() => c().redo().run()} disabled={!s.canRedo}>
        <Redo2 className="i" />
      </B>
    </div>
  );
}
