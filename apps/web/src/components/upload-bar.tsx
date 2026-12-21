import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link2, Upload, X } from 'lucide-react';
import { Button } from '@/components/shadcn/button';
import { Input } from '@/components/shadcn/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/shadcn/popover';
import { useToast } from '@/components/ui';
import { api, apiUpload } from '@/lib/api';
import { defineMessages, useT } from '@/lib/i18n';
import {
  indexOpen,
  mergeIndexStates,
  runQueue,
  summarize,
  summarizeIndexing,
  type IndexItem,
  type UploadItem,
} from '@/lib/upload-queue';

/** What the upload route takes at most per file (`UPLOAD_MAX_BYTES` of the API). */
export const UPLOAD_MAX = 25 * 1024 * 1024;

/** Pictures, audio and video (media page). */
export const MEDIA_ACCEPT =
  'image/png,image/jpeg,image/gif,image/webp,audio/mpeg,video/mp4,.png,.jpg,.jpeg,.gif,.webp,.mp3,.mp4';
/** Documents the ingest pipeline reads (source „Uploads“). */
export const DOCUMENT_ACCEPT = '.pdf,.docx,.xlsx,.pptx,.txt,.md,.csv,.html,.htm';

/** Files sent at the same time; more would only compete for the same line. */
const PARALLEL = 3;
/** How often the bar asks how far indexing got. */
const POLL_MS = 2500;
/** Jobs per status request (limit of the API). */
const STATUS_BATCH = 100;

const mb = (n: number) => (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0);

const M = defineMessages({
  de: {
    upload: 'Hochladen',
    pickWorkspace: 'Zum Hochladen oben einen Workspace wählen.',
    tooLarge: 'größer als 25 MB',
    failed: (n: number) => (n === 1 ? '1 Datei nicht hochgeladen' : `${n} Dateien nicht hochgeladen`),
    uploading: 'Hochladen',
    progress: (done: number, files: number, loaded: string, bytes: string) =>
      `${done} von ${files} Dateien · ${loaded} von ${bytes} MB`,
    current: 'Gerade:',
    problems: (n: number) => (n === 1 ? '1 Fehler' : `${n} Fehler`),
    cancel: 'Abbrechen',
    cancelled: (n: number) => `Abgebrochen; ${n} hochgeladen`,
    more: (n: number) => `und ${n} weitere`,
    indexing: 'Indexieren',
    indexProgress: (done: number, files: number) => `${done} von ${files} Dateien durchsuchbar`,
    retrying: (n: number) => (n === 1 ? '1 wird erneut versucht' : `${n} werden erneut versucht`),
    indexHint: 'Du kannst die Seite verlassen; das Indexieren läuft weiter.',
    indexed: (n: number) => (n === 1 ? '1 Datei hochgeladen und indexiert' : `${n} Dateien hochgeladen und indexiert`),
    indexFailed: (n: number) => (n === 1 ? '1 Datei nicht indexiert' : `${n} Dateien nicht indexiert`),
    noReason: 'Fehler beim Indexieren',
    fromUrl: 'Von URL',
    urlLabel: 'Adresse einer Datei (z. B. ein mp4-Video)',
    urlHint: 'Der Server lädt die Datei, höchstens 25 MB. Audio und Video werden transkribiert.',
    urlSubmit: 'Laden',
    urlBad: 'Bitte eine http- oder https-Adresse eingeben',
  },
  en: {
    upload: 'Upload',
    pickWorkspace: 'Pick a workspace at the top to upload.',
    tooLarge: 'larger than 25 MB',
    failed: (n: number) => (n === 1 ? '1 file not uploaded' : `${n} files not uploaded`),
    uploading: 'Uploading',
    progress: (done: number, files: number, loaded: string, bytes: string) =>
      `${done} of ${files} files · ${loaded} of ${bytes} MB`,
    current: 'Now:',
    problems: (n: number) => (n === 1 ? '1 error' : `${n} errors`),
    cancel: 'Cancel',
    cancelled: (n: number) => `Cancelled; ${n} uploaded`,
    more: (n: number) => `and ${n} more`,
    indexing: 'Indexing',
    indexProgress: (done: number, files: number) => `${done} of ${files} files searchable`,
    retrying: (n: number) => (n === 1 ? '1 being retried' : `${n} being retried`),
    indexHint: 'You can leave this page; indexing goes on.',
    indexed: (n: number) => (n === 1 ? '1 file uploaded and indexed' : `${n} files uploaded and indexed`),
    indexFailed: (n: number) => (n === 1 ? '1 file not indexed' : `${n} files not indexed`),
    noReason: 'Indexing failed',
    fromUrl: 'From URL',
    urlLabel: 'Address of a file (e.g. an mp4 video)',
    urlHint: 'The server downloads the file, at most 25 MB. Audio and video are transcribed.',
    urlSubmit: 'Load',
    urlBad: 'Please enter an http or https address',
  },
});

/** Short list of failed files for one toast: the first five with their reason. */
function failureList(rows: { name: string; reason: string }[], more: (n: number) => string) {
  const names = rows.slice(0, 5).map((x) => `${x.name}: ${x.reason}`);
  if (rows.length > 5) names.push(more(rows.length - 5));
  return new Error(names.join(' · '));
}

function Bar({ percent }: { percent: number }) {
  return (
    <div className="syncbar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <i style={{ width: `${percent}%` }} />
    </div>
  );
}

/**
 * Upload into the workspace: `uploads/<workspace>/` of the platform S3, indexed by the workspace's built-in source
 * „Uploads“ (not the push API, which is for other systems). Members of the workspace may upload; a file with the
 * same name is replaced. Shows two steps: uploading (files, megabytes, the files being sent; can be cancelled) and
 * indexing (how many files are searchable yet, from the state of their ingest jobs).
 */
export function UploadBar({
  workspaceId,
  accept,
  hint,
  label,
  folder,
  prepare,
  onDone,
  fromUrl,
  target,
  needsTarget,
}: {
  workspaceId: string | null;
  accept: string;
  hint: string;
  label?: string;
  /** Folder in the source „Uploads“ the files go to (`folder/name`); none = top level. */
  folder?: string;
  /** Runs once before the first file is sent (e.g. adds the folder to a knowledge base); a failure stops the upload. */
  prepare?: () => Promise<void>;
  onDone?: () => void;
  /** Offers „Von URL“: the server downloads a file from an address (`POST /api/uploads/:ws/from-url`). */
  fromUrl?: boolean;
  /** Shown above the buttons: where the files go (e.g. the knowledge base picker). */
  target?: ReactNode;
  /** Set while no target is chosen: uploading is locked and this text replaces the hint. */
  needsTarget?: string;
}) {
  const t = useT(M);
  const toast = useToast();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const [items, setItems] = useState<UploadItem[] | null>(null);
  const uploading = Boolean(items);

  // Indexing: the list lives in a ref as well, so polling and uploads add to the latest one.
  const indexRef = useRef<IndexItem[]>([]);
  const [indexing, setIndexingState] = useState<IndexItem[]>([]);
  const setIndexing = (next: IndexItem[]) => {
    indexRef.current = next;
    setIndexingState(next);
  };
  const watching = indexing.some(indexOpen);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  // Reloading or closing the tab would cut the upload off; clicking elsewhere in the app does not.
  useEffect(() => {
    if (!uploading) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [uploading]);

  // Asks how far the open jobs got; new documents show up in the lists as soon as they are indexed.
  useEffect(() => {
    if (!watching) return;
    let stopped = false;
    const tick = async () => {
      const open = indexRef.current.filter(indexOpen);
      const byWs = new Map<string, string[]>();
      for (const i of open) byWs.set(i.workspaceId, [...(byWs.get(i.workspaceId) ?? []), i.jobId]);
      try {
        const answers = await Promise.all(
          [...byWs].map(([ws, ids]) =>
            api<{ jobId: string; state: IndexItem['state']; message: string | null }[]>(`/api/uploads/${ws}/status`, {
              method: 'POST',
              body: { jobIds: ids.slice(0, STATUS_BATCH) },
            }),
          ),
        );
        if (stopped) return;
        const { items: next, finished } = mergeIndexStates(indexRef.current, answers.flat());
        if (next !== indexRef.current) setIndexing(next);
        if (finished) {
          void qc.invalidateQueries({ queryKey: ['documents'] });
          void qc.invalidateQueries({ queryKey: ['source-documents'] });
          onDoneRef.current?.();
        }
      } catch {
        // Next tick asks again.
      }
    };
    const timer = setInterval(() => void tick(), POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [watching, qc]);

  // All indexed (or failed) and nothing is being sent: one summary, then the bar goes away.
  useEffect(() => {
    if (uploading || !indexing.length || watching) return;
    const failed = indexing.filter((i) => i.state === 'failed');
    const ok = indexing.length - failed.length;
    if (ok) toast.ok(t.indexed(ok));
    if (failed.length)
      toast.error(
        failureList(
          failed.map((i) => ({ name: i.name, reason: i.message ?? t.noReason })),
          t.more,
        ),
        t.indexFailed(failed.length),
      );
    setIndexing([]);
  }, [uploading, indexing, watching]);

  const upload = async (files: File[]) => {
    if (!workspaceId || needsTarget || !files.length) return;
    const ws = workspaceId;
    const ctl = new AbortController();
    abort.current = ctl;
    const list: UploadItem[] = files.map((f) =>
      f.size > UPLOAD_MAX
        ? { name: f.name, size: f.size, loaded: 0, state: 'skipped', error: t.tooLarge }
        : { name: f.name, size: f.size, loaded: 0, state: 'waiting' },
    );
    const update = (i: number, patch: Partial<UploadItem>) => {
      list[i] = { ...list[i]!, ...patch };
      setItems([...list]);
    };
    setItems([...list]);
    try {
      if (prepare) {
        try {
          await prepare();
        } catch (e) {
          toast.error(e);
          return;
        }
      }
      await runQueue(
        files.length,
        PARALLEL,
        async (i) => {
          if (list[i]!.state !== 'waiting') return;
          const f = files[i]!;
          update(i, { state: 'running' });
          const form = new FormData();
          form.append('file', f, f.name);
          try {
            // Dots encoded: the Vite dev server would answer a path ending in `.png` itself instead of the /api proxy.
            const id = encodeURIComponent(folder ? `${folder}/${f.name}` : f.name).replace(/\./g, '%2E');
            const res = await apiUpload<{ jobId: string | null }>(`/api/uploads/${ws}/${id}`, form, {
              signal: ctl.signal,
              onProgress: (loaded) => update(i, { loaded }),
            });
            update(i, { state: 'done', loaded: f.size });
            // Indexing starts right away, while the other files are still being sent.
            const job: IndexItem = res?.jobId
              ? { jobId: res.jobId, workspaceId: ws, name: f.name, state: 'waiting', message: null }
              : { jobId: `none-${i}`, workspaceId: ws, name: f.name, state: 'unknown', message: null };
            setIndexing([...indexRef.current, job]);
          } catch (e) {
            if ((e as Error).name === 'AbortError') update(i, { state: 'waiting', loaded: 0 });
            else update(i, { state: 'failed', error: (e as Error).message });
          }
        },
        ctl.signal,
      );
      const s = summarize(list);
      const failed = list.filter((x) => x.state === 'failed' || x.state === 'skipped');
      if (ctl.signal.aborted) toast.ok(t.cancelled(s.done));
      if (failed.length)
        toast.error(
          failureList(
            failed.map((x) => ({ name: x.name, reason: x.error ?? '' })),
            t.more,
          ),
          t.failed(failed.length),
        );
    } finally {
      abort.current = null;
      setItems(null);
      if (input.current) input.current.value = '';
    }
  };

  const [urlOpen, setUrlOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [urlBusy, setUrlBusy] = useState(false);
  const loadUrl = async () => {
    if (!workspaceId || needsTarget) return;
    const u = url.trim();
    if (!/^https?:\/\/\S+$/i.test(u)) {
      toast.error(new Error(t.urlBad));
      return;
    }
    const ws = workspaceId;
    setUrlBusy(true);
    try {
      if (prepare) await prepare();
      const res = await api<{ jobId: string | null; name: string }>(`/api/uploads/${ws}/from-url`, {
        method: 'POST',
        body: { url: u, ...(folder ? { folder } : {}) },
      });
      const job: IndexItem = res?.jobId
        ? { jobId: res.jobId, workspaceId: ws, name: res.name, state: 'waiting', message: null }
        : { jobId: `none-url-${Date.now()}`, workspaceId: ws, name: res?.name ?? u, state: 'unknown', message: null };
      setIndexing([...indexRef.current, job]);
      setUrl('');
      setUrlOpen(false);
    } catch (e) {
      toast.error(e);
    } finally {
      setUrlBusy(false);
    }
  };

  const s = items ? summarize(items) : null;
  const ix = indexing.length ? summarizeIndexing(indexing) : null;
  return (
    <div style={{ marginBottom: 12 }}>
      {target}
      <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <input
          ref={input}
          type="file"
          multiple
          accept={accept}
          hidden
          onChange={(e) => void upload([...(e.target.files ?? [])])}
        />
        <button
          type="button"
          className="btn pri sm"
          disabled={!workspaceId || Boolean(needsTarget) || uploading}
          onClick={() => input.current?.click()}
        >
          {uploading ? <span className="spinner" /> : <Upload className="i" />}
          {label ?? t.upload}
        </button>
        {fromUrl ? (
          <Popover open={urlOpen} onOpenChange={setUrlOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                className="btn sm"
                disabled={!workspaceId || Boolean(needsTarget) || uploading || urlBusy}
              >
                {urlBusy ? <span className="spinner" /> : <Link2 className="i" />}
                {t.fromUrl}
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-96">
              <form
                className="flex flex-col gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void loadUrl();
                }}
              >
                <label htmlFor="upload-url" className="text-sm font-medium">
                  {t.urlLabel}
                </label>
                <Input
                  id="upload-url"
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://…/video.mp4"
                  autoFocus
                />
                <p className="text-xs text-muted-foreground">{t.urlHint}</p>
                <Button type="submit" size="sm" disabled={urlBusy || !url.trim()} className="self-end">
                  {t.urlSubmit}
                </Button>
              </form>
            </PopoverContent>
          </Popover>
        ) : null}
        {s ? (
          <button type="button" className="btn sm" onClick={() => abort.current?.abort()}>
            <X className="i" />
            {t.cancel}
          </button>
        ) : (
          <span
            className={needsTarget && workspaceId ? 'small' : 'small muted'}
            style={needsTarget && workspaceId ? { color: 'var(--warn)', fontWeight: 600 } : undefined}
          >
            {workspaceId ? (needsTarget ?? hint) : t.pickWorkspace}
          </span>
        )}
      </div>
      {s ? (
        <div className="small" style={{ marginTop: 8, maxWidth: 560 }} role="status" aria-live="polite">
          <div className="row" style={{ gap: 8, justifyContent: 'space-between' }}>
            <span>
              <b>{t.uploading}</b> · {t.progress(s.done + s.failed + s.skipped, s.files, mb(s.loaded), mb(s.bytes))}
            </span>
            <span>
              {s.failed + s.skipped ? (
                <span style={{ color: 'var(--err)' }}>{t.problems(s.failed + s.skipped)} · </span>
              ) : null}
              {s.percent} %
            </span>
          </div>
          <Bar percent={s.percent} />
          {s.running.length ? (
            <div
              className="muted"
              style={{ marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            >
              {t.current} {s.running.join(', ')}
            </div>
          ) : null}
        </div>
      ) : null}
      {ix ? (
        <div className="small" style={{ marginTop: 8, maxWidth: 560 }} role="status" aria-live="polite">
          <div className="row" style={{ gap: 8, justifyContent: 'space-between' }}>
            <span>
              <b>{t.indexing}</b> · {t.indexProgress(ix.done, ix.files)}
            </span>
            <span>
              {ix.failed ? <span style={{ color: 'var(--err)' }}>{t.problems(ix.failed)} · </span> : null}
              {ix.retrying ? <span className="muted">{t.retrying(ix.retrying)} · </span> : null}
              {ix.percent} %
            </span>
          </div>
          <Bar percent={ix.percent} />
          <div
            className="muted"
            style={{ marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {ix.running.length ? `${t.current} ${ix.running.join(', ')}` : t.indexHint}
          </div>
        </div>
      ) : null}
    </div>
  );
}
