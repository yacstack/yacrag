import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { sameValues, useGuardedClose } from '@/lib/unsaved';
import { ExternalLink, Tag as TagIcon } from 'lucide-react';
import type { DocumentPatch, DocumentStatus } from '@yacrag/shared';
import { BackButton, ErrorBox, Loading, Modal, useToast } from '@/components/ui';
import { AppSelect } from '@/components/app-select';
import { accessOf } from '@/lib/access';
import { ApiError, api } from '@/lib/api';
import { fmtDate, fmtDateTime, positionLabel, sourceLabel, statusLabel } from '@/lib/format';
import { useDocumentTypeLabel } from '@/lib/document-types';
import { defineMessages, useT } from '@/lib/i18n';
import { useMe, useSettings } from '@/lib/queries';
import type { DocumentChunk, DocumentDetail } from '@/lib/types';
import { originalHref } from '@/lib/original';
import { usePageNames, usePageTitle } from '@/lib/page-title';
import { TablePager, usePagination } from '@/components/table-pager';

export const Route = createFileRoute('/_app/document/$id')({
  component: DocumentPage,
});

const M = defineMessages({
  de: {
    chosenBy: {
      auto: 'automatisch',
      instance: 'Instanz',
      source: 'Quelle',
      rule: 'Regel',
      document: 'Dokument',
    } as Record<string, string>,
    origin: { auto: 'auto', source: 'Quelle', manual: 'manuell' } as Record<string, string>,
    reviewOverdue: 'Prüfdatum überschritten',
    openOriginal: 'Original öffnen',
    originalInSource: 'Original in der Quelle',
    editAttributes: 'Attribute bearbeiten',
    coreAttributes: 'Kern-Attribute',
    outgoing: (n: number) => `${n} ausgehend`,
    dead: 'tot',
    deadCount: (n: number) => `${n} tot`,
    hide: 'ausblenden',
    show: 'anzeigen',
    entries: (n: number) => `${n} Einträge`,
    noExif: '(ohne EXIF)',
    moreAttributes: 'Weitere Attribute',
    chosen: (by: string) => `gewählt: ${by}`,
    chunks: (n: number) => `Chunks (${n})`,
    adminOnly: 'nur Workspace-Admin',
    processing: (status: string) => `Verarbeitung: ${status}`,
    extractor: 'Extraktor',
    chars: (n: number) => `${n} Z.`,
    fullText: 'Volltext',
    hideCap: 'Ausblenden',
    showCap: 'Anzeigen',
    empty: '(leer)',
    saved: 'Attribute gespeichert',
    savedHint: 'Die Änderung steht im Audit-Log.',
    tagsLabel: 'A06 tags (kommagetrennt, freie Schlagwörter)',
    keywordsLabel: 'A07 keywords (kommagetrennt)',
    manualHint: 'Manuelle Werte bleiben bei erneutem Import erhalten. Jede Änderung wird protokolliert.',
    cancel: 'Abbrechen',
    save: 'Speichern',
  },
  en: {
    chosenBy: { auto: 'automatic', instance: 'instance', source: 'source', rule: 'rule', document: 'document' },
    origin: { auto: 'auto', source: 'source', manual: 'manual' },
    reviewOverdue: 'Review date passed',
    openOriginal: 'Open original',
    originalInSource: 'Original in the source',
    editAttributes: 'Edit attributes',
    coreAttributes: 'Core attributes',
    outgoing: (n: number) => `${n} outgoing`,
    dead: 'dead',
    deadCount: (n: number) => `${n} dead`,
    hide: 'hide',
    show: 'show',
    entries: (n: number) => (n === 1 ? '1 entry' : `${n} entries`),
    noExif: '(without EXIF)',
    moreAttributes: 'More attributes',
    chosen: (by: string) => `chosen: ${by}`,
    chunks: (n: number) => `Chunks (${n})`,
    adminOnly: 'workspace admins only',
    processing: (status: string) => `Processing: ${status}`,
    extractor: 'Extractor',
    chars: (n: number) => `${n} chars`,
    fullText: 'Full text',
    hideCap: 'Hide',
    showCap: 'Show',
    empty: '(empty)',
    saved: 'Attributes saved',
    savedHint: 'The change is recorded in the audit log.',
    tagsLabel: 'A06 tags (comma-separated, free keywords)',
    keywordsLabel: 'A07 keywords (comma-separated)',
    manualHint: 'Manual values are kept on re-import. Every change is logged.',
    cancel: 'Cancel',
    save: 'Save',
  },
});
const STATUS_CLASS: Record<string, string> = { active: 'ok', draft: 'info', archived: 'mute' };

const today = () => new Date().toISOString().slice(0, 10);

function DocumentPage() {
  const t = useT(M);
  const docType = useDocumentTypeLabel();
  const { id } = Route.useParams();
  const me = useMe();
  const access = accessOf(me);
  const doc = useQuery({ queryKey: ['document', id], queryFn: () => api<DocumentDetail>(`/api/documents/${id}`) });
  const d = doc.data;
  const refs = usePagination(d?.references);
  const wsAdmin = d ? d.workspaceIds.some((w) => access.isWorkspaceAdmin(w)) : false;
  const canEdit = wsAdmin;
  const chunks = useQuery({
    queryKey: ['document-chunks', id],
    queryFn: () => api<{ chunks: DocumentChunk[] }>(`/api/documents/${id}/chunks`),
    enabled: wsAdmin,
    retry: false,
  });
  const [fullText, setFullText] = useState(false);
  const text = useQuery({
    queryKey: ['document-text', id],
    queryFn: () => api<{ text: string; chunks: number }>(`/api/documents/${id}/text`),
    enabled: fullText,
  });
  const [editing, setEditing] = useState(false);
  const [showMeta, setShowMeta] = useState(false);
  const [showRefs, setShowRefs] = useState(false);
  usePageTitle(d?.title, usePageNames().document);

  if (doc.isPending)
    return (
      <div className="content">
        <Loading />
      </div>
    );
  if (doc.error || !d)
    return (
      <div className="content">
        <ErrorBox error={doc.error} />
      </div>
    );

  const href = originalHref(d);
  const expired = d.validUntil !== null && d.validUntil < today();
  const dead = d.references.filter((r) => r.dead).length;
  const metaCount = Object.keys(d.metatags).length;
  const wsNames = d.workspaceIds.map((w) => me.workspaces.find((x) => x.id === w)?.name ?? w);
  const params = Object.entries(d.chunking.params ?? {}).map(([k, v]) => `${k} ${String(v)}`);

  return (
    <div className="content">
      <div className="row" style={{ marginBottom: 12 }}>
        <BackButton to="/search" />
        <h4 className="title">{d.title}</h4>
        <span className={`st ${STATUS_CLASS[d.status] ?? 'mute'}`}>{statusLabel(d.status)}</span>
        {expired ? <span className="st warn">{t.reviewOverdue}</span> : null}
        <span style={{ flex: 1 }} />
        {href ? (
          <a
            className="btn"
            href={href}
            {...(href.startsWith('/wiki/') ? {} : { target: '_blank', rel: 'noopener noreferrer' })}
          >
            <ExternalLink className="i" />
            {t.openOriginal}
          </a>
        ) : (
          <span className="btn" style={{ opacity: 0.5 }} title={d.source.uri}>
            <ExternalLink className="i" />
            {t.originalInSource}
          </span>
        )}
        {canEdit ? (
          <button type="button" className="btn" onClick={() => setEditing(true)}>
            <TagIcon className="i" />
            {t.editAttributes}
          </button>
        ) : null}
      </div>
      <div className="grid2">
        <div className="card">
          <h5>{t.coreAttributes}</h5>
          <div className="kv">
            <div>A01 author</div>
            <div>{d.author.length ? d.author.map((a) => a.name).join(', ') : '–'}</div>
            <div>A02 version</div>
            <div>{d.version}</div>
            <div>A03 timestamp</div>
            <div>{fmtDateTime(d.timestamp)}</div>
            <div>A04 references</div>
            <div>
              {t.outgoing(d.references.length)}
              {dead ? (
                <>
                  {' · '}
                  <span className="st err">{t.deadCount(dead)}</span>
                </>
              ) : null}
              {d.references.length ? (
                <>
                  {' · '}
                  <button
                    type="button"
                    className="btn sm"
                    style={{ border: 0, padding: 0, color: 'var(--accent-deep)' }}
                    onClick={() => setShowRefs((s) => !s)}
                  >
                    {showRefs ? t.hide : t.show}
                  </button>
                </>
              ) : null}
            </div>
            <div>A05 filetype</div>
            <div>{d.filetype}</div>
            <div>A06 tags</div>
            <div>
              {d.tags.length
                ? d.tags.map((tag) => (
                    <span key={tag.concept} className="chip">
                      {tag.concept} <span className="muted">{t.origin[tag.origin] ?? tag.origin}</span>
                    </span>
                  ))
                : '–'}
            </div>
            <div>A07 keywords</div>
            <div>
              {d.keywords.length
                ? d.keywords.map((k) => (
                    <span key={k} className="chip">
                      {k}
                    </span>
                  ))
                : '–'}
            </div>
            <div>A08 source</div>
            <div>
              {sourceLabel(d.source.type)} · {d.source.path ?? d.source.externalId}
            </div>
            <div>A09 metatags</div>
            <div>
              {t.entries(metaCount)}{' '}
              {metaCount ? (
                <button
                  type="button"
                  className="btn sm"
                  style={{ border: 0, padding: 0, color: 'var(--accent-deep)' }}
                  onClick={() => setShowMeta((s) => !s)}
                >
                  {showMeta ? t.hide : t.show}
                </button>
              ) : null}{' '}
              <span className="muted small">{t.noExif}</span>
            </div>
          </div>
          {showRefs ? (
            <table className="t" style={{ marginTop: 8 }}>
              <tbody>
                {refs.pageItems.map((r, i) => (
                  <tr key={`${r.target}-${i}`}>
                    <td className="small">{r.kind}</td>
                    <td className="small" style={{ overflowWrap: 'anywhere' }}>
                      {r.documentId ? (
                        <Link to="/document/$id" params={{ id: r.documentId }}>
                          {r.target}
                        </Link>
                      ) : (
                        r.target
                      )}
                    </td>
                    <td>{r.dead ? <span className="st err">{t.dead}</span> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {showRefs ? <TablePager {...refs.pager} /> : null}
          {showMeta ? (
            <div className="kv small" style={{ marginTop: 8 }}>
              {Object.entries(d.metatags).map(([k, v]) => (
                <div key={k} style={{ display: 'contents' }}>
                  <div className="mono">{k}</div>
                  <div>{v}</div>
                </div>
              ))}
            </div>
          ) : null}
        </div>
        <div className="card">
          <h5>{t.moreAttributes}</h5>
          <div className="kv">
            <div>A10 id</div>
            <div className="mono">{d.id}</div>
            <div>A11 parentId</div>
            <div className="mono">
              {d.parentId ? (
                <Link to="/document/$id" params={{ id: d.parentId }}>
                  {d.parentId}
                </Link>
              ) : (
                '–'
              )}
            </div>
            <div>A12 title</div>
            <div>{d.title}</div>
            <div>A13 summary</div>
            <div>{d.summary ?? '–'}</div>
            <div>A14 language</div>
            <div>{d.language}</div>
            <div>A15 mimeType</div>
            <div>{d.mimeType}</div>
            <div>A16 modifiedBy</div>
            <div>{d.modifiedBy ?? '–'}</div>
            <div>A17 owner</div>
            <div>{d.owner ?? '–'}</div>
            <div>A18 createdAt</div>
            <div>{fmtDate(d.createdAt)}</div>
            <div>A19 indexedAt</div>
            <div>{fmtDateTime(d.indexedAt)}</div>
            <div>A20 validUntil</div>
            <div>
              {d.validUntil ? fmtDate(d.validUntil) : '–'}{' '}
              {expired ? <span className="st warn">{t.reviewOverdue}</span> : null}
            </div>
            <div>A21 workspaceIds</div>
            <div>{wsNames.join(', ')}</div>
            <div>A22 documentType</div>
            <div>
              {docType(d.documentType)}
              {docType(d.documentType) !== d.documentType ? <span className="muted"> ({d.documentType})</span> : null}
            </div>
            <div>A23 status</div>
            <div>{statusLabel(d.status)}</div>
            <div>A24 contentHash</div>
            <div className="mono" title={d.contentHash}>
              sha256:{d.contentHash.slice(0, 12)}…
            </div>
            <div>A25 chunking</div>
            <div>
              {[d.chunking.strategy, ...params].join(' · ')} ·{' '}
              {t.chosen(t.chosenBy[d.chunking.chosenBy] ?? d.chunking.chosenBy)}
            </div>
          </div>
        </div>
      </div>

      {wsAdmin && !(chunks.error instanceof ApiError && chunks.error.status === 403) ? (
        <div className="card" style={{ marginTop: 12 }}>
          <h5>
            {t.chunks(chunks.data?.chunks.length ?? d.chunkCount)} <span className="muted small">{t.adminOnly}</span>
          </h5>
          <div className="small muted" style={{ marginBottom: 8 }}>
            {t.processing(d.processingStatus)}
            {d.processingMessage ? ` – ${d.processingMessage}` : ''} · {t.extractor} {d.extractor ?? '–'} · Embedding{' '}
            {d.embeddingModel ?? '–'}
          </div>
          {chunks.isPending ? <Loading /> : null}
          {chunks.error ? <ErrorBox error={chunks.error} /> : null}
          {chunks.data?.chunks.map((c) => (
            <div key={c.id} className="chunk">
              <div className="muted">
                #{c.ord + 1}
                {positionLabel(c.position) ? ` · ${positionLabel(c.position)}` : ''} · {t.chars(c.content.length)}
              </div>
              {c.content}
            </div>
          ))}
        </div>
      ) : null}

      <div className="card" style={{ marginTop: 12 }}>
        <div className="row">
          <h5 style={{ margin: 0 }}>{t.fullText}</h5>
          <span style={{ flex: 1 }} />
          <button type="button" className="btn sm" onClick={() => setFullText((s) => !s)}>
            {fullText ? t.hideCap : t.showCap}
          </button>
        </div>
        {fullText ? (
          <div style={{ marginTop: 8 }}>
            {text.isPending ? <Loading /> : null}
            {text.error ? <ErrorBox error={text.error} /> : null}
            {text.data ? (
              <div className="md-src" style={{ maxHeight: 480, overflow: 'auto' }}>
                {text.data.text || t.empty}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {editing ? <EditAttributes doc={d} onClose={() => setEditing(false)} /> : null}
    </div>
  );
}

const list = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** S04.1: manual attributes; only changed fields are sent, so untouched auto tags stay auto. */
function EditAttributes({ doc, onClose }: { doc: DocumentDetail; onClose: () => void }) {
  const t = useT(M);
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useSettings();
  const docType = useDocumentTypeLabel();
  const [tags, setTags] = useState(doc.tags.map((tag) => tag.concept).join(', '));
  const [keywords, setKeywords] = useState(doc.keywords.join(', '));
  const [documentType, setDocumentType] = useState(doc.documentType);
  const [summary, setSummary] = useState(doc.summary ?? '');
  const [validUntil, setValidUntil] = useState(doc.validUntil ?? '');
  const [owner, setOwner] = useState(doc.owner ?? '');
  const [status, setStatus] = useState<DocumentStatus>(doc.status);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const types = [...new Set([...(settings.data?.documentTypes ?? []), doc.documentType])];
  const dirty = !sameValues(
    { tags: list(tags), keywords: list(keywords), documentType, summary, validUntil, owner, status },
    {
      tags: doc.tags.map((tag) => tag.concept),
      keywords: doc.keywords,
      documentType: doc.documentType,
      summary: doc.summary ?? '',
      validUntil: doc.validUntil ?? '',
      owner: doc.owner ?? '',
      status: doc.status,
    },
  );
  const guard = useGuardedClose(dirty);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const patch: DocumentPatch = {};
    if (
      !sameList(
        list(tags),
        doc.tags.map((tag) => tag.concept),
      )
    )
      patch.tags = list(tags);
    if (!sameList(list(keywords), doc.keywords)) patch.keywords = list(keywords);
    if (documentType !== doc.documentType) patch.documentType = documentType;
    if (summary !== (doc.summary ?? '')) patch.summary = summary;
    if (validUntil !== (doc.validUntil ?? '')) patch.validUntil = validUntil || null;
    if (owner !== (doc.owner ?? '')) patch.owner = owner.trim() || null;
    if (status !== doc.status) patch.status = status;
    if (!Object.keys(patch).length) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const updated = await api<DocumentDetail>(`/api/documents/${doc.id}`, { method: 'PATCH', body: patch });
      guard.release();
      qc.setQueryData(['document', doc.id], updated);
      toast.ok(t.saved, t.savedHint);
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t.editAttributes} onClose={() => guard.close(onClose)} size="wide">
      {guard.dialog}
      <form onSubmit={submit}>
        <div className="grid2" style={{ gap: 10 }}>
          <div className="field">
            <label htmlFor="a-dt">A22 documentType</label>
            <AppSelect
              id="a-dt"
              className="select"
              value={documentType}
              onChange={(v) => setDocumentType(v)}
              options={types.map((dt) => ({ value: dt, label: docType(dt) }))}
            />
          </div>
          <div className="field">
            <label htmlFor="a-st">A23 status</label>
            <AppSelect
              id="a-st"
              className="select"
              value={status}
              onChange={(v) => setStatus(v as DocumentStatus)}
              options={(['active', 'draft', 'archived'] as const).map((s) => ({ value: s, label: statusLabel(s) }))}
            />
          </div>
          <div className="field">
            <label htmlFor="a-owner">A17 owner</label>
            <input
              id="a-owner"
              className="input"
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
              maxLength={200}
            />
          </div>
          <div className="field">
            <label htmlFor="a-valid">A20 validUntil</label>
            <input
              id="a-valid"
              className="input"
              type="date"
              value={validUntil}
              onChange={(e) => setValidUntil(e.target.value)}
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor="a-tags">{t.tagsLabel}</label>
          <input id="a-tags" className="input" value={tags} onChange={(e) => setTags(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="a-kw">{t.keywordsLabel}</label>
          <input id="a-kw" className="input" value={keywords} onChange={(e) => setKeywords(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="a-sum">A13 summary</label>
          <textarea
            id="a-sum"
            className="ta"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            maxLength={2000}
          />
        </div>
        <div className="small muted">{t.manualHint}</div>
        {error ? <ErrorBox error={error} /> : null}
        <div className="modal-foot">
          <button type="button" className="btn" onClick={() => guard.close(onClose)}>
            {t.cancel}
          </button>
          <button type="submit" className="btn pri" disabled={busy}>
            {busy ? <span className="spinner" /> : null}
            {t.save}
          </button>
        </div>
      </form>
    </Modal>
  );
}
