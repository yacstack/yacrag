import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { RadioGroup, RadioGroupItem } from '@/components/shadcn/radio-group';
import { ConfirmDialog, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { fmtNumber } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';
import { qk } from '@/lib/queries';

const M = defineMessages({
  de: {
    title: 'Quelle löschen',
    intro: (name: string) => `„${name}“ wird gelöscht und nicht mehr synchronisiert. Was passiert mit den Dokumenten?`,
    introEmpty: (name: string) => `„${name}“ wird gelöscht. Die Quelle hat keine Dokumente im Index.`,
    removeDocs: (n: string) => `Auch die ${n} Dokumente löschen`,
    removeDocsHint:
      'Aus dem Index und aus allen Wissensbasen entfernt, gespeicherte Originale und Kopien ebenso. Die Originale in der Quelle bleiben unverändert.',
    keepDocs: 'Dokumente behalten',
    keepDocsHint:
      'Bleiben im Workspace durchsuchbar, werden aber nicht mehr aktualisiert. Sie lassen sich danach nur noch zusammen mit dem Workspace löschen.',
    confirm: 'Quelle löschen',
    deleted: 'Quelle gelöscht',
    deletedKept: 'Quelle gelöscht, Dokumente behalten',
  },
  en: {
    title: 'Delete source',
    intro: (name: string) => `“${name}” will be deleted and no longer synced. What happens to its documents?`,
    introEmpty: (name: string) => `“${name}” will be deleted. The source has no documents in the index.`,
    removeDocs: (n: string) => `Also delete the ${n} documents`,
    removeDocsHint:
      'Removed from the index and from every knowledge base, along with stored originals and copies. The originals in the source stay unchanged.',
    keepDocs: 'Keep the documents',
    keepDocsHint:
      'They stay searchable in the workspace but are no longer updated. Afterwards they can only be deleted together with the workspace.',
    confirm: 'Delete source',
    deleted: 'Source deleted',
    deletedKept: 'Source deleted, documents kept',
  },
});

/** Asks whether the documents of a source go with it (default) or stay in the index without a source. */
export function DeleteSourceDialog({
  source,
  onClose,
  onDeleted,
}: {
  source: { id: string; name: string; documents: number };
  onClose: () => void;
  onDeleted?: () => Promise<unknown> | void;
}) {
  const t = useT(M);
  const toast = useToast();
  const qc = useQueryClient();
  const [mode, setMode] = useState<'remove' | 'keep'>('remove');
  return (
    <ConfirmDialog
      title={t.title}
      confirmLabel={t.confirm}
      text={
        source.documents === 0 ? (
          t.introEmpty(source.name)
        ) : (
          <>
            <p style={{ margin: '0 0 12px' }}>{t.intro(source.name)}</p>
            <RadioGroup value={mode} onValueChange={(v) => setMode(v as 'remove' | 'keep')} className="gap-3">
              <label className="flex items-start gap-2.5" style={{ cursor: 'pointer' }}>
                <RadioGroupItem value="remove" className="mt-0.5" />
                <span>
                  <b>{t.removeDocs(fmtNumber(source.documents))}</b>
                  <span className="small muted" style={{ display: 'block' }}>
                    {t.removeDocsHint}
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2.5" style={{ cursor: 'pointer' }}>
                <RadioGroupItem value="keep" className="mt-0.5" />
                <span>
                  <b>{t.keepDocs}</b>
                  <span className="small muted" style={{ display: 'block' }}>
                    {t.keepDocsHint}
                  </span>
                </span>
              </label>
            </RadioGroup>
          </>
        )
      }
      onClose={onClose}
      onConfirm={async () => {
        const q = mode === 'keep' ? '?keepDocuments=true' : '';
        await api(`/api/admin/connectors/${encodeURIComponent(source.id)}${q}`, { method: 'DELETE' });
        toast.ok(mode === 'keep' ? t.deletedKept : t.deleted, source.name);
        await qc.invalidateQueries({ queryKey: ['admin-connectors'] });
        // Knowledge bases lose the source (sidebar, chat chips).
        await qc.invalidateQueries({ queryKey: qk.kbs });
        await onDeleted?.();
      }}
    />
  );
}
