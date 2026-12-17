import { useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { Library } from 'lucide-react';
import type { KnowledgeBase } from '@yacrag/shared';
import { AppSelect } from '@/components/app-select';
import { UploadBar } from '@/components/upload-bar';
import { accessOf } from '@/lib/access';
import { defineMessages, useT } from '@/lib/i18n';
import { useActiveKb } from '@/lib/kb-scope';
import { kbUploadable, useKbUpload } from '@/lib/kb-upload';
import { useKbs, useMe } from '@/lib/queries';

/** Value of the choice „no knowledge base, only All content“. */
const NONE = 'none';

const M = defineMessages({
  de: {
    question: 'In welche Wissensbasis?',
    choose: 'Wissensbasis wählen …',
    none: 'Keine – nur „Alle Inhalte“',
    mustChoose: 'Erst oben wählen, in welche Wissensbasis die Dateien kommen.',
    into: (kb: string) => `Die Dateien kommen in „${kb}“ und sind dort sofort nach dem Indexieren zu finden.`,
    intoNone: 'Die Dateien kommen in keine Wissensbasis, nur in „Alle Inhalte“.',
    target: 'Ziel',
  },
  en: {
    question: 'Which knowledge base?',
    choose: 'Choose a knowledge base …',
    none: 'None – only “All content”',
    mustChoose: 'First choose above which knowledge base the files go into.',
    into: (kb: string) => `The files go into “${kb}” and show up there as soon as they are indexed.`,
    intoNone: 'The files go into no knowledge base, only into “All content”.',
    target: 'Target',
  },
});

/** Box above the upload buttons that names where the files go; amber while nothing is chosen, teal once it is. */
export function UploadTarget({
  chosen,
  label,
  children,
  note,
}: {
  chosen: boolean;
  label: ReactNode;
  children: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div
      role="group"
      style={{
        border: `2px solid ${chosen ? 'var(--accent)' : 'var(--warn)'}`,
        background: chosen ? 'var(--soft)' : 'var(--warn-bg)',
        borderRadius: 10,
        padding: '10px 12px',
        marginBottom: 10,
        maxWidth: 560,
      }}
    >
      <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <b className="row" style={{ gap: 6, alignItems: 'center' }}>
          <Library className="i" />
          {label}
        </b>
        {children}
      </div>
      {note ? (
        <div className="small" style={{ marginTop: 6, color: chosen ? 'var(--ink)' : 'var(--warn)' }}>
          {note}
        </div>
      ) : null}
    </div>
  );
}

/** The fixed target of an upload made on a knowledge base itself (admin page). */
export function FixedUploadTarget({ kb }: { kb: KnowledgeBase }) {
  const t = useT(M);
  return (
    <UploadTarget chosen label={`${t.target}:`} note={t.into(kb.name)}>
      <span style={{ fontWeight: 600 }}>{kb.name}</span>
    </UploadTarget>
  );
}

/**
 * Upload bar with a knowledge base choice in front of it. When the workspace has knowledge bases the person can
 * upload into, one must be chosen (or „none“) before anything is sent; `?kb=` preselects it. Without any, it is the
 * plain upload bar.
 */
export function KbUploadBar(
  props: Omit<ComponentProps<typeof UploadBar>, 'folder' | 'prepare' | 'target' | 'needsTarget'>,
) {
  const t = useT(M);
  const access = accessOf(useMe());
  const active = useActiveKb();
  const kbs = useKbs(props.workspaceId);
  const choices = props.workspaceId
    ? (kbs.data ?? [])
        .filter((k) => kbUploadable(k, access.isWorkspaceAdmin(k.workspaceId)))
        .sort((a, b) => a.name.localeCompare(b.name))
    : [];
  const preset = active && choices.some((k) => k.id === active.id) ? active.id : '';
  const [picked, setPicked] = useState(preset);
  // A new `?kb=` or workspace starts over with its own preset.
  useEffect(() => setPicked(preset), [preset, props.workspaceId]);
  const kb = choices.find((k) => k.id === picked) ?? null;
  const upload = useKbUpload(kb);
  if (!choices.length) return <UploadBar {...props} />;

  const chosen = picked !== '';
  const note = kb ? t.into(kb.name) : picked === NONE ? t.intoNone : t.mustChoose;
  return (
    <UploadBar
      {...props}
      {...upload}
      needsTarget={chosen ? undefined : t.mustChoose}
      target={
        <UploadTarget chosen={chosen} label={t.question} note={note}>
          <AppSelect
            value={picked}
            onChange={setPicked}
            placeholder={t.choose}
            aria-label={t.question}
            className="min-w-56 bg-background"
            options={[
              ...choices.map((k) => ({
                value: k.id,
                label: (
                  <span className="row" style={{ gap: 6, alignItems: 'center' }}>
                    <Library className="i" style={k.color ? { color: k.color } : undefined} />
                    {k.name}
                  </span>
                ),
              })),
              { value: NONE, label: t.none },
            ]}
          />
        </UploadTarget>
      }
    />
  );
}
