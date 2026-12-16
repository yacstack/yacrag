import { Check } from 'lucide-react';
import type { KnowledgeBase } from '@yacrag/shared';
import { colorStyle } from '@/lib/color';
import { defineMessages, useT } from '@/lib/i18n';

const M = defineMessages({
  de: {
    on: (name: string) => `Nur in „${name}“ – klicken zum Abwählen`,
    off: (name: string) => `Nur in „${name}“ suchen`,
    group: 'Wissensbasen',
    all: 'Ohne Auswahl: ganzer Workspace',
  },
  en: {
    on: (name: string) => `Only in "${name}" – click to deselect`,
    off: (name: string) => `Search only in "${name}"`,
    group: 'Knowledge bases',
    all: 'None selected: whole workspace',
  },
});

/**
 * The knowledge bases selected in `?kb=`; the chat searches only those. `null` = none selected, which means the
 * whole workspace, including sources outside every knowledge base. Unknown IDs (another workspace, deleted) are
 * ignored.
 */
export function activeKbs(kbs: KnowledgeBase[], kb: string | undefined): string[] | null {
  const want = new Set(kb?.split(',') ?? []);
  const on = kbs.filter((k) => want.has(k.id)).map((k) => k.id);
  return on.length ? on : null;
}

/** One chip per knowledge base under the chat input; a click selects or deselects it. */
export function KbChips({
  kbs,
  value,
  onChange,
}: {
  kbs: KnowledgeBase[];
  value: string | undefined;
  onChange: (kb: string | undefined) => void;
}) {
  const t = useT(M);
  if (!kbs.length) return null;
  const active = activeKbs(kbs, value);
  const isOn = (id: string) => Boolean(active?.includes(id));
  const flip = (id: string) => {
    const next = kbs.filter((k) => (k.id === id ? !isOn(k.id) : isOn(k.id))).map((k) => k.id);
    onChange(next.length ? next.join(',') : undefined);
  };
  return (
    <div role="group" aria-label={t.group} title={active ? undefined : t.all} style={{ display: 'contents' }}>
      {kbs.map((k) => {
        const on = isOn(k.id);
        return (
          <button
            key={k.id}
            type="button"
            className={`pill ${on ? 'on' : ''} ${on && k.color ? 'colored' : ''}`}
            style={on ? colorStyle(k.color) : undefined}
            aria-pressed={on}
            title={on ? t.on(k.name) : t.off(k.name)}
            onClick={() => flip(k.id)}
          >
            {on ? <Check className="i" /> : k.color ? <span className="kbdot" style={{ background: k.color }} /> : null}
            {k.name}
          </button>
        );
      })}
    </div>
  );
}
