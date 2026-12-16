import type { Mermaid } from 'mermaid';
import { defineMessages, msg } from './i18n';

const M = defineMessages({
  de: { diagramError: (e: string) => `Diagramm fehlerhaft: ${e}` },
  en: { diagramError: (e: string) => `Diagram error: ${e}` },
});

/** Mermaid is large, so it loads on the first diagram only. `strict`: no HTML labels, no click handlers. */
let loader: Promise<Mermaid> | null = null;
const load = () =>
  (loader ??= import('mermaid').then(({ default: m }) => {
    m.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral', fontFamily: 'inherit' });
    return m;
  }));

const cache = new Map<string, string>();
let seq = 0;

/** Diagram source → SVG. Throws with Mermaid's message on a syntax error. Results are cached per source. */
export async function renderMermaid(code: string): Promise<string> {
  const hit = cache.get(code);
  if (hit) return hit;
  const m = await load();
  await m.parse(code); // throws before render() would leave an error graphic in the page
  const { svg } = await m.render(`kb-mermaid-${++seq}`, code);
  if (cache.size > 100) cache.clear();
  cache.set(code, svg);
  return svg;
}

/** Replaces every `<pre class="mermaid-src">` under `root` with its diagram; a broken one stays as code with the error. */
export async function renderMermaidIn(root: HTMLElement) {
  for (const pre of root.querySelectorAll<HTMLElement>('pre.mermaid-src:not([data-done])')) {
    pre.dataset.done = '1';
    const code = pre.textContent ?? '';
    try {
      const svg = await renderMermaid(code);
      if (!pre.isConnected) continue;
      const div = document.createElement('div');
      div.className = 'mermaid-diagram';
      div.innerHTML = svg;
      pre.replaceWith(div);
    } catch (e) {
      if (!pre.isConnected) continue;
      const note = document.createElement('div');
      note.className = 'notice warn small';
      note.textContent = msg(M).diagramError((e as Error).message.split('\n')[0] ?? '');
      pre.before(note);
    }
  }
}
