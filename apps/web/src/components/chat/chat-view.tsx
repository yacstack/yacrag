import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, BookOpen, ChevronDown, FileText, Pencil, Pin, PinOff, RotateCcw, Square, Trash2 } from 'lucide-react';
import {
  isEmptyKb,
  linkableSourceUri,
  type Citation,
  type ChatFeedback,
  type ChatMessage,
  type Draft,
  type SearchFilters,
} from '@yacrag/shared';
import { AppSelect } from '@/components/app-select';
import { DraftPane } from '@/components/drafts/draft-pane';
import { Markdown } from '@/components/markdown';
import { ConfirmDialog, CopyButton, ErrorBox, Loading, useClickOutside, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { streamChat } from '@/lib/chat-stream';
import { fmtTime, intlLocale } from '@/lib/format';
import { defineMessages, msg, useT } from '@/lib/i18n';
import { qk, useChatModels, useKbs, useMe } from '@/lib/queries';
import type { ChatDetail, DraftSummary } from '@/lib/types';
import { useWorkspace } from '@/lib/workspace';
import { EMPTY_FILTERS, FilterPopover, toSearchFilters, type ChatFilterState } from './filter-popover';
import { activeKbs, KbChips } from './kb-chips';
import { SourceList, SourceSheet } from './sources';
import { AnswerFeedback } from './answer-feedback';
import { usePageNames, usePageTitle } from '@/lib/page-title';
import { chatInputKey, loadChatInput, saveChatInput } from '@/lib/chat-input';

const M = defineMessages({
  de: {
    today: 'Heute',
    yesterday: 'Gestern',
    sources: 'Quellen',
    document: 'Dokument',
    emptyTitle: 'Was möchtest du wissen?',
    emptyHint: 'Die Antwort stützt sich nur auf Dokumente, die du lesen darfst, und nennt ihre Quellen.',
    copyQuestion: 'Frage kopieren',
    generating: 'Antwort wird erzeugt',
    aborted: 'Abgebrochen.',
    copyAnswer: 'Antwort mit Quellen kopieren',
    askAgain: 'Erneut fragen',
    draftFailed: 'Dokument konnte nicht angelegt werden',
    makeDocument: 'Als Dokument ausarbeiten',
    docVersion: (v: number) => `Dokument · Version ${v}`,
    needsWorkspace: 'Jeder Chat gehört zu einem Workspace. In welchem soll er laufen?',
    chatWorkspace: 'Workspace für den Chat',
    chooseWorkspace: 'Workspace wählen …',
    describeChange: 'Änderung beschreiben …',
    replyOrAsk: 'Antworten oder neue Frage stellen …',
    ask: 'Frage stellen …',
    message: 'Nachricht',
    docModeTitle: 'Dokument-Modus: die Antwort entsteht als Dokument neben dem Chat',
    stopTitle: 'Abbrechen (Esc)',
    stopAnswer: 'Antwort abbrechen',
    send: 'Senden',
    model: 'Sprachmodell für die Antwort',
    answeredBy: (m: string) => `Geantwortet von ${m}`,
    newChat: 'Neuer Chat',
    save: 'Speichern',
    cancel: 'Abbrechen',
    chatMenu: 'Chat-Menü',
    unpin: 'Lösen',
    pin: 'Anheften',
    rename: 'Umbenennen',
    delete: 'Löschen',
    deleteTitle: 'Chat löschen?',
    deleteText: (title: string) => `„${title}“ wird mit allen Nachrichten gelöscht.`,
  },
  en: {
    today: 'Today',
    yesterday: 'Yesterday',
    sources: 'Sources',
    document: 'Document',
    emptyTitle: 'What would you like to know?',
    emptyHint: 'Answers use only documents you are allowed to read, and name their sources.',
    copyQuestion: 'Copy question',
    generating: 'Generating answer',
    aborted: 'Stopped.',
    copyAnswer: 'Copy answer with sources',
    askAgain: 'Ask again',
    draftFailed: 'Could not create the document',
    makeDocument: 'Turn into document',
    docVersion: (v: number) => `Document · version ${v}`,
    needsWorkspace: 'Every chat belongs to a workspace. Which one should it use?',
    chatWorkspace: 'Workspace for the chat',
    chooseWorkspace: 'Choose workspace …',
    describeChange: 'Describe a change …',
    replyOrAsk: 'Reply or ask a new question …',
    ask: 'Ask a question …',
    message: 'Message',
    docModeTitle: 'Document mode: the answer is written as a document next to the chat',
    stopTitle: 'Stop (Esc)',
    stopAnswer: 'Stop answer',
    send: 'Send',
    model: 'Language model for the answer',
    answeredBy: (m: string) => `Answered by ${m}`,
    newChat: 'New chat',
    save: 'Save',
    cancel: 'Cancel',
    chatMenu: 'Chat menu',
    unpin: 'Unpin',
    pin: 'Pin',
    rename: 'Rename',
    delete: 'Delete',
    deleteTitle: 'Delete chat?',
    deleteText: (title: string) => `"${title}" will be deleted with all its messages.`,
  },
});

interface ViewMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations: Citation[];
  createdAt: string;
  streaming?: boolean;
  error?: string;
  aborted?: boolean;
  feedback?: ChatFeedback | null;
  /** Answers: the language model that wrote it. */
  model?: string | null;
}

const toView = (m: ChatMessage): ViewMessage => ({
  id: m.id,
  role: m.role,
  content: m.content,
  citations: m.citations,
  createdAt: m.createdAt,
  feedback: m.feedback,
  model: m.model,
});

/** Day label above the first message of each day: today, yesterday or the date. */
function dayLabel(iso: string): string {
  const d = new Date(iso);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(new Date()) - start(d)) / 86_400_000);
  if (diff === 0) return msg(M).today;
  if (diff === 1) return msg(M).yesterday;
  return d.toLocaleDateString(intlLocale(), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: diff > 300 ? 'numeric' : undefined,
  });
}

const colorsOf = (citations: Citation[]) =>
  new Map(citations.filter((c) => c.source?.color).map((c) => [c.n, c.source!.color!] as [number, string]));

/** Markdown for a draft made from an answer: the text plus its sources as footnotes (S23.8, A04). */
function draftContent(answer: string, citations: Citation[]): string {
  if (!citations.length) return answer;
  // Stored citations of older chats may still carry a local storage address: only linkable ones go into the draft.
  const uriOf = (c: Citation) => (c.source ? linkableSourceUri(c.source.type, c.uri) : c.uri);
  const list = citations.map((c) => `[${c.n}] ${c.title}${uriOf(c) ? ` – ${uriOf(c)}` : ''}`).join('\n');
  return `${answer.trim()}\n\n---\n\n**${msg(M).sources}**\n\n${list.split('\n').join('  \n')}\n`;
}

function draftTitle(question: string): string {
  const t = question.replace(/\s+/g, ' ').trim();
  return t.length > 80 ? `${t.slice(0, 77)}…` : t || msg(M).document;
}

interface Prefs {
  answerAsDocument?: boolean;
  defaultDocumentTypes?: string[];
}

/** Adds the knowledge bases switched on; `null` (all on) leaves the whole workspace. */
const withKbs = (f: SearchFilters | undefined, kbIds: string[] | null): SearchFilters | undefined =>
  kbIds ? { ...f, kbIds } : f;

/** Chat (S02) with the draft pane next to it (S23). */
export function ChatView({ chatId, docId, kb }: { chatId?: string; docId?: string; kb?: string }) {
  const t = useT(M);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { workspaceId, setWorkspaceId } = useWorkspace();
  const me = useMe();
  const chat = useQuery({
    queryKey: qk.chat(chatId ?? ''),
    queryFn: () => api<ChatDetail>(`/api/chats/${chatId}`),
    enabled: Boolean(chatId),
  });
  const names = usePageNames();
  usePageTitle(chatId ? chat.data?.title || names.chat : names.newChat, chatId ? names.chat : null);
  // An open chat searches its own workspace; a new one the workspace of the top bar.
  const scopeWs = chatId && chat.data ? (chat.data.workspaceId ?? workspaceId) : workspaceId;
  // Knowledge bases of that workspace; the chips under the input switch them on and off (`?kb=`).
  const kbs = useKbs(scopeWs);
  // Empty knowledge bases would find nothing; they are not offered.
  const kbList = scopeWs ? (kbs.data ?? []).filter((k) => !isEmptyKb(k)) : [];
  const kbIds = activeKbs(kbList, kb);
  const setKb = (next: string | undefined) =>
    void navigate({ to: '.', search: (prev: object) => ({ ...prev, kb: next }), replace: true });
  // Chat history is per workspace: switching the workspace at the top away from this chat's one starts a new chat.
  const lastWorkspace = useRef(workspaceId);
  useEffect(() => {
    if (lastWorkspace.current === workspaceId) return;
    lastWorkspace.current = workspaceId;
    if (chatId && workspaceId && chat.data && chat.data.workspaceId !== workspaceId) void navigate({ to: '/chat' });
  }, [workspaceId, chatId, chat.data, navigate]);
  const prefs = useQuery({ queryKey: ['preferences'], queryFn: () => api<Prefs>('/api/me/preferences') });
  // Language model: the one picked here, else the chat's last one, else the admin's default (while still offered).
  const chatModels = useChatModels();
  const offered = chatModels.data?.models ?? [];
  const [pickedModel, setPickedModel] = useState<string | null>(null);
  useEffect(() => setPickedModel(null), [chatId]);
  const model =
    [pickedModel, chat.data?.model].find((x): x is string => Boolean(x) && offered.includes(x!)) ??
    chatModels.data?.default ??
    null;
  const drafts = useQuery({ queryKey: qk.drafts, queryFn: () => api<DraftSummary[]>('/api/drafts') });

  const [pending, setPending] = useState<ViewMessage[]>([]);
  // The unsent text stays when clicking elsewhere and coming back (lib/chat-input.ts).
  const inputKey = chatInputKey(chatId, workspaceId);
  const [input, setInputState] = useState(() => loadChatInput(inputKey));
  const setInput = (text: string) => {
    setInputState(text);
    saveChatInput(inputKey, text);
  };
  const shownKey = useRef(inputKey);
  useEffect(() => {
    // A new chat switches to another workspace: show that workspace's unsent text.
    if (shownKey.current === inputKey) return;
    shownKey.current = inputKey;
    setInputState(loadChatInput(inputKey));
  }, [inputKey]);
  const [filters, setFilters] = useState<ChatFilterState>(EMPTY_FILTERS);
  const [docMode, setDocMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [highlight, setHighlight] = useState<{ msg: string; n: number } | null>(null);
  const [openSource, setOpenSource] = useState<Citation | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const prefsApplied = useRef(false);

  useEffect(() => {
    if (prefsApplied.current || !prefs.data) return;
    prefsApplied.current = true;
    if (prefs.data.answerAsDocument) setDocMode(true);
    if (prefs.data.defaultDocumentTypes?.length)
      setFilters((f) => ({ ...f, documentTypes: prefs.data.defaultDocumentTypes ?? [] }));
  }, [prefs.data]);

  useEffect(() => () => abortRef.current?.abort(), []);
  // Esc stops a running answer.
  useEffect(() => {
    if (!busy) return;
    const onEsc = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') abortRef.current?.abort();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [busy]);

  const messages: ViewMessage[] = [...(chat.data?.messages ?? []).map(toView), ...pending];
  const lastContent = messages[messages.length - 1]?.content.length ?? 0;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 160 || busy) el.scrollTop = el.scrollHeight;
  }, [messages.length, lastContent, busy]);

  const openDoc = (id: string | undefined, target = chatId) => {
    if (target) void navigate({ to: '/chat/$chatId', params: { chatId: target }, search: id ? { doc: id } : {} });
    else void navigate({ to: '/chat', search: id ? { doc: id } : {} });
  };

  const makeDraft = async (question: string, answer: string, citations: Citation[], target: string | undefined) => {
    const content = draftContent(answer, citations);
    let d: Draft;
    if (docId) {
      const cur = await api<Draft>(`/api/drafts/${docId}`);
      d = await api<Draft>(`/api/drafts/${docId}`, {
        method: 'PUT',
        body: { title: cur.title, content, chatId: target ?? null },
      });
    } else {
      d = await api<Draft>('/api/drafts', {
        method: 'POST',
        body: { title: draftTitle(question), content, chatId: target ?? null, workspaceId },
      });
    }
    await Promise.all([
      qc.invalidateQueries({ queryKey: qk.drafts }),
      qc.invalidateQueries({ queryKey: ['draft', d.id] }),
    ]);
    return d;
  };

  // Every chat belongs to a workspace: a new chat under "Workspace: alle" first needs one.
  const needsWorkspace = !scopeWs;
  const send = async (text: string) => {
    const message = text.trim();
    if (!message || busy || needsWorkspace) return;
    setInput('');
    setBusy(true);
    const at = new Date().toISOString();
    const local: ViewMessage = {
      id: `local-a-${Date.now()}`,
      role: 'assistant',
      content: '',
      citations: [],
      createdAt: at,
      streaming: true,
      model,
    };
    setPending([{ id: `local-u-${Date.now()}`, role: 'user', content: message, citations: [], createdAt: at }, local]);
    const update = (patch: Partial<ViewMessage>) =>
      setPending((xs) => xs.map((m) => (m.id === local.id ? { ...m, ...patch } : m)));
    const ac = new AbortController();
    abortRef.current = ac;
    let target = chatId;
    let answer = '';
    let citations: Citation[] = [];
    let ok = false;
    let aborted = false;
    try {
      for await (const ev of streamChat(
        {
          chatId,
          message,
          filters: withKbs(toSearchFilters(scopeWs ? { ...filters, workspaceIds: [] } : filters, scopeWs), kbIds),
          workspaceId,
          model: model ?? undefined,
        },
        ac.signal,
      )) {
        if (ev.type === 'start') {
          target = ev.chatId;
        } else if (ev.type === 'citations') {
          citations = ev.citations;
          update({ citations });
        } else if (ev.type === 'delta') {
          answer += ev.text;
          update({ content: answer });
        } else if (ev.type === 'done') {
          ok = true;
          update({ streaming: false });
        } else if (ev.type === 'error') {
          update({ streaming: false, error: ev.message });
        }
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') {
        aborted = true;
        update({ streaming: false, aborted: true });
      } else update({ streaming: false, error: errorMessage(e) });
    } finally {
      abortRef.current = null;
    }

    let draftId: string | undefined = docId;
    if (ok && docMode && answer.trim()) {
      try {
        draftId = (await makeDraft(message, answer, citations, target)).id;
      } catch (e) {
        toast.error(e, t.draftFailed);
      }
    }
    await qc.invalidateQueries({ queryKey: ['chats'] });
    // After a stop the server keeps question and partial answer: open that chat like after a full answer.
    if (target && (ok || aborted)) {
      if (aborted) await new Promise((r) => setTimeout(r, 300)); // the server saves the partial answer after noticing the stop
      await qc.fetchQuery({ queryKey: qk.chat(target), queryFn: () => api<ChatDetail>(`/api/chats/${target}`) });
      if (target !== chatId || draftId !== docId) {
        setBusy(false);
        void navigate({ to: '/chat/$chatId', params: { chatId: target }, search: draftId ? { doc: draftId } : {} });
        return;
      }
      setPending([]);
    }
    setBusy(false);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(input);
    }
  };

  const cite = (msg: string, n: number) => {
    setHighlight({ msg, n });
    const c = messages.find((m) => m.id === msg)?.citations.find((x) => x.n === n);
    if (c) setOpenSource(c);
  };

  const questionBefore = (idx: number) => {
    for (let i = idx - 1; i >= 0; i--) if (messages[i]?.role === 'user') return messages[i]!.content;
    return '';
  };

  const chatDrafts = chatId ? (drafts.data ?? []).filter((d) => d.chatId === chatId) : [];

  const column = (
    <div className="chatpane">
      <SourceSheet citation={openSource} onClose={() => setOpenSource(null)} />
      <div className="chatscroll" ref={scrollRef}>
        <div className={docId ? undefined : 'chatcol'}>
          <ChatHeader chat={chat.data} chatId={chatId} />
          {chat.error ? <ErrorBox error={chat.error} /> : null}
          {chatId && chat.isPending ? <Loading /> : null}
          {!chatId && !messages.length ? (
            <div className="empty" style={{ marginTop: 40 }}>
              <b>{t.emptyTitle}</b>
              <div className="small" style={{ marginTop: 6 }}>
                {t.emptyHint}
              </div>
            </div>
          ) : null}
          <div className="thread">
            {messages.map((m, i) => {
              const day = dayLabel(m.createdAt);
              const newDay = i === 0 || dayLabel(messages[i - 1]!.createdAt) !== day;
              return (
                <div key={m.id}>
                  {newDay ? <div className="daysep">{day}</div> : null}
                  {m.role === 'user' ? (
                    <div className="turn user">
                      <div className="bubble">
                        <CopyButton text={m.content} iconOnly label={t.copyQuestion} className="hovercopy msgcopy" />
                        {m.content}
                      </div>
                      <div className="uacts">
                        <span className="when">{fmtTime(m.createdAt)}</span>
                      </div>
                    </div>
                  ) : (
                    <div className="turn bot">
                      <span className="botav" aria-hidden>
                        <BookOpen className="i" />
                      </span>
                      <div className="turnbody">
                        <div className="bubble">
                          {!m.streaming && m.content ? (
                            <CopyButton
                              text={draftContent(m.content, m.citations)}
                              iconOnly
                              label={t.copyAnswer}
                              className="hovercopy msgcopy"
                            />
                          ) : null}
                          {m.content ? (
                            <Markdown
                              text={m.content}
                              citations={new Set(m.citations.map((c) => c.n))}
                              citationAnchorPrefix={`src-${m.id}-`}
                              citationColors={colorsOf(m.citations)}
                              onCite={(n) => cite(m.id, n)}
                              images="none"
                            />
                          ) : null}
                          {m.streaming ? <span className="caret" aria-label={t.generating} /> : null}
                          {m.aborted ? <div className="small muted">{t.aborted}</div> : null}
                          {m.error ? <div className="notice err small">{m.error}</div> : null}
                          <SourceList
                            citations={m.citations}
                            anchorPrefix={`src-${m.id}-`}
                            highlighted={highlight?.msg === m.id ? highlight.n : null}
                            onOpen={(c) => {
                              setHighlight({ msg: m.id, n: c.n });
                              setOpenSource(c);
                            }}
                          />
                        </div>
                        {!m.streaming && m.content ? (
                          <div className="acts">
                            <span className="when" title={m.model ? t.answeredBy(m.model) : undefined}>
                              {fmtTime(m.createdAt)}
                              {m.model ? ` · ${m.model}` : ''}
                            </span>
                            {chatId && !m.id.startsWith('local-') ? (
                              <AnswerFeedback chatId={chatId} messageId={m.id} value={m.feedback ?? null} />
                            ) : null}
                            <button
                              type="button"
                              className="ib"
                              title={t.askAgain}
                              disabled={busy}
                              onClick={() => void send(questionBefore(i))}
                            >
                              <RotateCcw className="i" />
                            </button>
                            <button
                              type="button"
                              className="pill"
                              disabled={busy}
                              onClick={async () => {
                                try {
                                  const d = await api<Draft>('/api/drafts', {
                                    method: 'POST',
                                    body: {
                                      title: draftTitle(questionBefore(i)),
                                      content: draftContent(m.content, m.citations),
                                      chatId: chatId ?? null,
                                      workspaceId,
                                    },
                                  });
                                  await qc.invalidateQueries({ queryKey: qk.drafts });
                                  openDoc(d.id);
                                } catch (e) {
                                  toast.error(e, t.draftFailed);
                                }
                              }}
                            >
                              <FileText className="i" />
                              {t.makeDocument}
                            </button>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {chatDrafts.length ? (
            <div style={{ marginBottom: 12 }}>
              {chatDrafts.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className={`doccard ${d.id === docId ? 'on' : ''}`}
                  onClick={() => openDoc(d.id === docId ? undefined : d.id)}
                >
                  <span className="ico">
                    <FileText className="i" />
                  </span>
                  <div>
                    <b>{d.title}</b>
                    <div className="small muted">{t.docVersion(d.version)}</div>
                  </div>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>
      <div className="chatfoot">
        <div className={docId ? undefined : 'chatcol'}>
          {needsWorkspace ? (
            <div className="notice warn small row" style={{ marginBottom: 8, gap: 8 }}>
              <span>{t.needsWorkspace}</span>
              <AppSelect
                className="select"
                value=""
                aria-label={t.chatWorkspace}
                onChange={(v) => v && setWorkspaceId(v)}
                options={[
                  { value: '', label: t.chooseWorkspace },
                  ...me.workspaces.map((w) => ({ value: w.id, label: w.name })),
                ]}
              />
            </div>
          ) : null}
          <div className="composer">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKey}
              placeholder={docId ? t.describeChange : messages.length ? t.replyOrAsk : t.ask}
              rows={2}
              aria-label={t.message}
            />
            <div className="cbar">
              <KbChips kbs={kbList} value={kb} onChange={setKb} />
              <FilterPopover
                value={filters}
                onChange={setFilters}
                topWorkspace={scopeWs}
                fixedWorkspace={Boolean(scopeWs)}
              />
              <button
                type="button"
                className={`pill ${docMode ? 'on' : ''}`}
                onClick={() => setDocMode((d) => !d)}
                title={t.docModeTitle}
              >
                <FileText className="i" />
                {t.document}
              </button>
              {offered.length > 1 && model ? (
                <AppSelect
                  className="modelsel"
                  value={model}
                  title={t.model}
                  aria-label={t.model}
                  disabled={busy}
                  onChange={(v) => setPickedModel(v)}
                  options={offered.map((m) => ({ value: m, label: m }))}
                />
              ) : null}
              {busy ? (
                <button
                  type="button"
                  className="sendb"
                  title={t.stopTitle}
                  aria-label={t.stopAnswer}
                  onClick={() => abortRef.current?.abort()}
                >
                  <Square className="i" />
                </button>
              ) : (
                <button
                  type="button"
                  className="sendb"
                  title={t.send}
                  disabled={!input.trim() || needsWorkspace}
                  onClick={() => void send(input)}
                >
                  <ArrowUp className="i" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  if (!docId) return <div className="content flush">{column}</div>;
  return (
    <div className="content flush">
      <div className="artgrid">
        {column}
        <DraftPane draftId={docId} onClose={() => openDoc(undefined)} />
      </div>
    </div>
  );
}

/** Title with menu: rename, pin, delete (S02.1). */
function ChatHeader({ chat, chatId }: { chat: ChatDetail | undefined; chatId?: string }) {
  const t = useT(M);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [confirm, setConfirm] = useState(false);
  const ref = useClickOutside<HTMLDivElement>(menu, () => setMenu(false));
  if (!chatId) return <div className="chathead">{t.newChat}</div>;
  if (!chat) return <div className="chathead">&nbsp;</div>;

  const patch = async (body: { title?: string; pinned?: boolean }) => {
    try {
      await api(`/api/chats/${chatId}`, { method: 'PATCH', body });
      await Promise.all([
        qc.invalidateQueries({ queryKey: qk.chat(chatId) }),
        qc.invalidateQueries({ queryKey: ['chats'] }),
      ]);
    } catch (e) {
      toast.error(e);
    }
  };

  return (
    <div className="chathead" ref={ref}>
      {editing ? (
        <form
          className="row"
          style={{ gap: 6 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim()) void patch({ title: title.trim() });
            setEditing(false);
          }}
        >
          <input className="input" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
          <button type="submit" className="btn sm pri">
            {t.save}
          </button>
          <button type="button" className="btn sm" onClick={() => setEditing(false)}>
            {t.cancel}
          </button>
        </form>
      ) : (
        <>
          {chat.title}
          <button type="button" className="ib" onClick={() => setMenu((m) => !m)} aria-label={t.chatMenu}>
            <ChevronDown className="i" />
          </button>
        </>
      )}
      <span style={{ flex: 1 }} />
      <button
        type="button"
        className={`ib ${chat.pinned ? 'on' : ''}`}
        title={chat.pinned ? t.unpin : t.pin}
        onClick={() => void patch({ pinned: !chat.pinned })}
      >
        <Pin className="i" />
      </button>
      {menu ? (
        <div className="menu" style={{ top: 34, left: 0 }}>
          <button
            type="button"
            onClick={() => {
              setTitle(chat.title);
              setEditing(true);
              setMenu(false);
            }}
          >
            <Pencil className="i" />
            {t.rename}
          </button>
          <button
            type="button"
            onClick={() => {
              void patch({ pinned: !chat.pinned });
              setMenu(false);
            }}
          >
            {chat.pinned ? <PinOff className="i" /> : <Pin className="i" />}
            {chat.pinned ? t.unpin : t.pin}
          </button>
          <div className="sepl" />
          <button
            type="button"
            className="danger"
            onClick={() => {
              setConfirm(true);
              setMenu(false);
            }}
          >
            <Trash2 className="i" />
            {t.delete}
          </button>
        </div>
      ) : null}
      {confirm ? (
        <ConfirmDialog
          title={t.deleteTitle}
          text={t.deleteText(chat.title)}
          onClose={() => setConfirm(false)}
          onConfirm={async () => {
            await api(`/api/chats/${chatId}`, { method: 'DELETE' });
            qc.removeQueries({ queryKey: qk.chat(chatId) });
            await qc.invalidateQueries({ queryKey: ['chats'] });
            void navigate({ to: '/chat' });
          }}
        />
      ) : null}
    </div>
  );
}
