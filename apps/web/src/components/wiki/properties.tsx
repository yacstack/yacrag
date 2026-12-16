import { Link } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { Calendar, ChevronDown, ChevronRight, Hash, List, ToggleLeft, Type } from 'lucide-react';
import { fmtDate, intlLocale } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { Checkbox } from '@/components/shadcn/checkbox';

const M = defineMessages({
  de: { properties: 'Eigenschaften', yes: 'ja', no: 'nein' },
  en: { properties: 'Properties', yes: 'yes', no: 'no' },
});

/**
 * Frontmatter of a wiki page as a properties block, like Obsidian: one row per key, lists as chips,
 * lists of objects as a table, dates formatted, booleans as checkboxes. Read-only.
 */
export function Properties({
  attributes,
  hidden = ['title'],
}: {
  attributes: Record<string, unknown>;
  hidden?: string[];
}) {
  const t = useT(M);
  const [open, setOpen] = useState(true);
  const entries = Object.entries(attributes).filter(([k, v]) => !hidden.includes(k) && !isEmpty(v));
  if (!entries.length) return null;
  return (
    <section className="props" aria-label={t.properties}>
      <button type="button" className="props-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {open ? <ChevronDown className="i" /> : <ChevronRight className="i" />}
        {t.properties}
        <span className="muted">{entries.length}</span>
      </button>
      {open ? (
        <div className="props-body">
          {entries.map(([k, v]) => (
            <div key={k} className="props-row">
              <div className="props-key" title={k}>
                <KindIcon value={v} name={k} />
                <span>{label(k)}</span>
              </div>
              <div className="props-val">
                <Value value={v} name={k} />
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

const isEmpty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** `documentType` → "Document type", `amtszeiten` → "Amtszeiten": first letter up, camelCase split. */
const label = (k: string) => {
  const s = k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

function KindIcon({ value, name }: { value: unknown; name: string }) {
  if (name === 'tags' || name === 'aliases') return <Hash className="i" />;
  if (Array.isArray(value)) return <List className="i" />;
  if (typeof value === 'boolean') return <ToggleLeft className="i" />;
  if (typeof value === 'string' && ISO_DATE.test(value)) return <Calendar className="i" />;
  if (typeof value === 'number') return <Hash className="i" />;
  return <Type className="i" />;
}

function Scalar({ value, name }: { value: unknown; name?: string }): ReactNode {
  const t = useT(M);
  if (typeof value === 'boolean') return <Checkbox checked={value} disabled aria-label={value ? t.yes : t.no} />;
  if (typeof value === 'number') return value.toLocaleString(intlLocale());
  if (typeof value !== 'string') return String(value);
  if (ISO_DATE.test(value)) return fmtDate(value);
  if (/^https?:\/\/\S+$/i.test(value))
    return (
      <a href={value} target="_blank" rel="noopener noreferrer">
        {value.replace(/^https?:\/\//, '')}
      </a>
    );
  if (name === 'tags')
    return (
      <Link to="/search" search={{ tag: [value] }} className="tag">
        #{value.replace(/^#/, '')}
      </Link>
    );
  return value;
}

function Value({ value, name }: { value: unknown; name?: string }): ReactNode {
  if (Array.isArray(value)) {
    if (value.every(isPlainObject)) return <ObjectTable rows={value} />;
    // Long text items read better as a list than as chips.
    if (value.every((x) => typeof x === 'string') && value.some((x) => (x as string).length > 40))
      return (
        <ul className="props-list">
          {value.map((x, i) => (
            <li key={i}>
              <Scalar value={x} name={name} />
            </li>
          ))}
        </ul>
      );
    return (
      <div className="props-chips">
        {value.map((x, i) =>
          name === 'tags' ? (
            <Scalar key={i} value={x} name={name} />
          ) : (
            <span key={i} className="chip">
              {isPlainObject(x) || Array.isArray(x) ? <Value value={x} /> : <Scalar value={x} />}
            </span>
          ),
        )}
      </div>
    );
  }
  if (isPlainObject(value))
    return (
      <dl className="props-obj">
        {Object.entries(value).map(([k, v]) => (
          <div key={k}>
            <dt>{label(k)}</dt>
            <dd>
              <Value value={v} name={k} />
            </dd>
          </div>
        ))}
      </dl>
    );
  return <Scalar value={value} name={name} />;
}

/** A list of objects as a table; columns are the union of keys in order of first appearance. */
function ObjectTable({ rows }: { rows: Record<string, unknown>[] }) {
  const cols: string[] = [];
  for (const r of rows) for (const k of Object.keys(r)) if (!cols.includes(k)) cols.push(k);
  return (
    <div className="props-table">
      <table className="t">
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c}>{label(c)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {cols.map((c) => (
                <td key={c}>{isEmpty(r[c]) ? <span className="muted">–</span> : <Cell value={r[c]} />}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Table cell: a list of `{von, bis}`-like objects becomes one line per item ("01.04.2020 – 31.03.2026"). */
function Cell({ value }: { value: unknown }): ReactNode {
  if (Array.isArray(value) && value.every(isPlainObject))
    return (
      <div className="props-lines">
        {value.map((o, i) => (
          <div key={i}>
            {Object.values(o)
              .map((x) =>
                typeof x === 'string' && ISO_DATE.test(x)
                  ? fmtDate(x)
                  : isPlainObject(x) || Array.isArray(x)
                    ? JSON.stringify(x)
                    : String(x),
              )
              .join(' – ')}
          </div>
        ))}
      </div>
    );
  return <Value value={value} />;
}
