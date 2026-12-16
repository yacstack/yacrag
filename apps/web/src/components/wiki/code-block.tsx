import { useEffect, useState } from 'react';
import { CodeBlock } from '@tiptap/extension-code-block';
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { defineMessages, useT } from '@/lib/i18n';
import { renderMermaid } from '@/lib/mermaid';

const M = defineMessages({
  de: {
    diagramError: (e: string) => `Diagramm fehlerhaft: ${e}`,
    mermaidDiagram: 'Mermaid-Diagramm',
  },
  en: {
    diagramError: (e: string) => `Diagram error: ${e}`,
    mermaidDiagram: 'Mermaid diagram',
  },
});

/** Diagram under a ```mermaid block, redrawn 400 ms after the last change. */
function MermaidPreview({ code }: { code: string }) {
  const t = useT(M);
  const [out, setOut] = useState<{ svg?: string; error?: string }>({});
  useEffect(() => {
    if (!code.trim()) return setOut({});
    let live = true;
    const timer = setTimeout(() => {
      renderMermaid(code).then(
        (svg) => live && setOut({ svg }),
        (e: Error) => live && setOut({ error: e.message.split('\n')[0] }),
      );
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [code]);
  if (out.error) return <div className="notice warn small">{t.diagramError(out.error)}</div>;
  return out.svg ? <div className="mermaid-diagram" dangerouslySetInnerHTML={{ __html: out.svg }} /> : null;
}

function CodeBlockView({ node }: NodeViewProps) {
  const t = useT(M);
  const lang = String(node.attrs.language ?? '');
  return (
    <NodeViewWrapper className={`cb ${lang === 'mermaid' ? 'cb-mermaid' : ''}`}>
      {lang ? (
        <div className="cb-lang" contentEditable={false}>
          {lang === 'mermaid' ? t.mermaidDiagram : lang}
        </div>
      ) : null}
      <pre>
        <NodeViewContent<'code'> as="code" />
      </pre>
      {lang === 'mermaid' ? (
        <div contentEditable={false}>
          <MermaidPreview code={node.textContent} />
        </div>
      ) : null}
    </NodeViewWrapper>
  );
}

/** Code block with a live diagram for ```mermaid; Markdown in and out stays the standard fenced block. */
export const WikiCodeBlock = CodeBlock.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockView);
  },
});
