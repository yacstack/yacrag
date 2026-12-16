import type { DiffLine } from '@/lib/diff';
import { defineMessages, useT } from '@/lib/i18n';

const M = defineMessages({
  de: { noChanges: 'Keine Unterschiede.' },
  en: { noChanges: 'No changes.' },
});

/** Line diff in the prototype's style (S07): removed lines red, added lines green. */
export function DiffView({ lines, maxHeight }: { lines: DiffLine[]; maxHeight?: number }) {
  const t = useT(M);
  const changed = lines.some((l) => l.kind !== 'same');
  return (
    <div className="md-src diff" style={{ maxHeight, overflow: 'auto', whiteSpace: 'pre-wrap' }}>
      {!changed ? <span className="muted">{t.noChanges}</span> : null}
      {changed
        ? lines.map((l, i) => (
            <div key={i} className={l.kind === 'same' ? undefined : l.kind}>
              {l.kind === 'add' ? '+ ' : l.kind === 'del' ? '- ' : '  '}
              {l.text || ' '}
            </div>
          ))
        : null}
    </div>
  );
}
