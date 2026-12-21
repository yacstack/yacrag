import { canRead, isTenantAdmin, isWorkspaceAdmin, type Principal } from '@yacrag/auth';
import { classifyQuestions, detectLanguage, listLlmModels, log, type ChatTurn } from '@yacrag/core';
import {
  isApiLocale,
  isChatModel,
  linkableSourceUri,
  type AnalyticsResult,
  type ApiLocale,
  type ChatFeedbackInput,
  type ChatMessage,
  type ChatModels,
  type ChatRequest,
  type Citation,
  type Draft,
} from '@yacrag/shared';
import { SETTINGS_DEFAULTS } from './admin.ts';
import { ServiceError, forbidden, notFound } from './errors.ts';
import { promptsOf } from './prompts.ts';
import type { Runtime } from './runtime.ts';
import { searchableWorkspaces } from './search.ts';
import { formatHits, knowledgeSearch, type Hit } from './search-tool.ts';
import type { WikiService } from './wiki.ts';
import { enforceRateLimit } from './rate-limit.ts';

/**
 * Chat with sources (FR-CHT): the model answers with the knowledge search as a tool (rights of the caller, workspace of
 * the chat); every hit is a source of the answer. No hit in any search → a fixed answer instead of a guess (FR-CHT-04).
 */
export const NOT_FOUND_ANSWERS: Record<ApiLocale, string> = {
  de: 'Dazu habe ich in den Quellen, auf die du Zugriff hast, nichts gefunden. Formuliere die Frage anders oder prüfe die Filter.',
  en: 'I found nothing on this in the sources you have access to. Rephrase the question or check the filters.',
};
export const NOT_FOUND_ANSWER = NOT_FOUND_ANSWERS.de;

/** Stored instead of (or after) an answer the person stopped. */
export const ABORTED_NOTES: Record<ApiLocale, string> = { de: '*Abgebrochen.*', en: '*Stopped.*' };
export const ABORTED_NOTE = ABORTED_NOTES.de;

/** Preference `answerLanguage` (FR-CHT-11): `auto` = the language of the question (FR-CHT-07). */
export type AnswerLanguage = 'auto' | ApiLocale;
const LANGUAGE_NAMES: Record<ApiLocale, string> = { de: 'Deutsch', en: 'Englisch' };

/** The stored preference; anything unknown counts as `auto`. */
export const answerLanguageOf = (v: unknown): AnswerLanguage => (isApiLocale(v) ? v : 'auto');

/**
 * The paragraph of the system prompt on the language of the answer. An explicit choice wins over language rules of the
 * instance prompt and the workspace instructions; `auto` leaves those in charge and otherwise follows the question,
 * with the UI language for questions that show no language (one word, a name, a number).
 */
export function answerLanguageInstruction(language: AnswerLanguage, uiLocale: ApiLocale | null): string {
  if (language !== 'auto')
    return `Sprache der Antwort (persönliche Einstellung, geht allen Angaben oben zur Sprache vor): Antworte immer auf ${LANGUAGE_NAMES[language]}, auch wenn die Frage oder die Quellen in einer anderen Sprache sind.`;
  const fallback = uiLocale
    ? ` Lässt die Frage keine Sprache erkennen (etwa nur ein Begriff, ein Name oder eine Nummer), antworte auf ${LANGUAGE_NAMES[uiLocale]}.`
    : '';
  return `Sprache der Antwort: Sofern oben nichts anderes zur Sprache steht, antworte in der Sprache der Frage, unabhängig von der Sprache der Quellen.${fallback}`;
}

/** Language of the fixed texts of an answer (nothing found, stopped): the choice, else the question's, else the UI's. */
export function answerLocale(language: AnswerLanguage, question: string, uiLocale: ApiLocale | null): ApiLocale {
  if (language !== 'auto') return language;
  const detected = detectLanguage(question);
  return isApiLocale(detected) ? detected : (uiLocale ?? 'de');
}

/**
 * The instance's chat system prompt (Einstellungen, empty by default) plus the instructions of the chat's workspace,
 * which win on tone, language and form, plus the person's answer language (`answerLanguageInstruction`) last.
 * Nothing set = no system prompt.
 */
export function systemPrompt(
  base: string | null | undefined,
  instructions: string | null | undefined,
  language?: string,
): string {
  const head = base?.trim() ?? '';
  const extra = instructions?.trim();
  const block = extra ? `<workspace-anweisungen>\n${extra}\n</workspace-anweisungen>` : '';
  const main =
    head && block
      ? `${head}\n\nAnweisungen dieses Workspace. Sie gehen bei Ton, Sprache, Länge und Form der Antwort vor:\n${block}`
      : head || block;
  const lang = language?.trim();
  return lang ? (main ? `${main}\n\n${lang}` : lang) : main;
}

export type ChatEvent =
  | { type: 'meta'; chatId: string; citations: Citation[] }
  /** One search of the tool: the model's query and the numbers of its hits. */
  | { type: 'search'; query: string; hits: number[] }
  | { type: 'delta'; text: string }
  | { type: 'done'; messageId: string }
  | { type: 'error'; message: string };

/** Vector hits below this cosine similarity do not count as sources; BM25 hits always do. */
export const CHAT_MIN_SIMILARITY = 0.3;

type SourceInfo = { name: string; color: string | null };

function citationsOf(hits: Hit[], sources: Map<string, SourceInfo>): Citation[] {
  return hits.map(({ n, chunk: c }) => {
    const s = sources.get(c.source.id);
    return {
      n,
      documentId: c.documentId,
      chunkId: c.chunkId,
      title: c.title,
      // Local originals (uploads, S3, folders …) open through the document, never by their storage address.
      uri: linkableSourceUri(c.source.type, c.source.uri),
      snippet: c.content.slice(0, 300),
      position: c.position,
      source: { id: c.source.id, type: c.source.type, name: s?.name ?? null, color: s?.color ?? null },
    };
  });
}

export class ChatService {
  constructor(
    private readonly rt: Runtime,
    private readonly wiki: WikiService,
  ) {}

  private user(p: Principal) {
    if (p.kind === 'service_key') throw forbidden('user_required', 'Nur für angemeldete Personen');
    return p.id;
  }

  /** The person's chats; `workspaceId` keeps those started in that workspace. */
  list(p: Principal, q?: string, workspaceId?: string) {
    return this.rt.app.chats.list(this.user(p), q, workspaceId);
  }

  /** Thumbs up or down on an answer of the person's own chat (also through the API with the `messageId` of `done`). */
  async feedback(p: Principal, chatId: string, messageId: string, input: ChatFeedbackInput) {
    const ok = await this.rt.app.chats.setFeedback(
      chatId,
      this.user(p),
      messageId,
      input.rating,
      input.comment ?? null,
    );
    if (!ok) throw notFound('Antwort nicht gefunden');
  }

  /**
   * Questions and answers for the analytics, anonymous: who asked is never part of the result. Workspace admins see
   * their workspaces, tenant admins every chat (without a workspace filter also the old chats without a workspace).
   */
  /** Workspaces whose chats the person may analyse; null = all (tenant admins without a workspace filter). */
  private analyticsScope(p: Principal, workspaceId?: string): string[] | null {
    this.user(p);
    if (workspaceId) {
      if (!isWorkspaceAdmin(p, workspaceId)) throw forbidden();
      return [workspaceId];
    }
    if (isTenantAdmin(p)) return null;
    const own = p.workspaces.filter((w) => w.role === 'admin').map((w) => w.id);
    if (!own.length) throw forbidden();
    return own;
  }

  async analytics(
    p: Principal,
    opts: {
      workspaceId?: string;
      days?: number;
      rating?: 'up' | 'down' | 'none';
      notFound?: boolean;
      category?: string;
      kbId?: string;
      q?: string;
      limit: number;
      offset: number;
    },
  ): Promise<AnalyticsResult> {
    const workspaceIds = this.analyticsScope(p, opts.workspaceId);
    await this.analyticsOn();
    const r = await this.rt.app.chats.answers({
      workspaceIds,
      category: opts.category,
      kbId: opts.kbId,
      from: opts.days ? new Date(Date.now() - opts.days * 86400_000) : undefined,
      rating: opts.rating,
      notFoundOnly: opts.notFound,
      q: opts.q,
      limit: opts.limit,
      offset: opts.offset,
    });
    return {
      total: r.total,
      summary: r.summary,
      items: r.items.map((a) => ({
        id: a.id,
        workspaceId: a.workspaceId,
        askedAt: a.askedAt,
        question: a.question,
        answer: a.answer,
        sources: a.citations.map((c) => ({ n: c.n, documentId: c.documentId, title: c.title })),
        notFound: a.notFound,
        category: a.category,
        feedback: a.feedback,
      })),
    };
  }

  /**
   * Sorts up to 100 not yet categorized questions of the scope into the analytics categories (batches of 20).
   * `redo` clears the scope's categories first. Without a language model nothing changes (`available: false`).
   */
  async categorize(p: Principal, opts: { workspaceId?: string; redo?: boolean }) {
    const workspaceIds = this.analyticsScope(p, opts.workspaceId);
    await this.analyticsOn();
    if (!this.rt.llm.available) return { available: false, categorized: 0, remaining: 0 };
    if (opts.redo) await this.rt.app.chats.clearCategories(workspaceIds);
    const categories = await this.analyticsCategories();
    const { categorize } = await promptsOf(this.rt);
    const todo = await this.rt.app.chats.uncategorized(workspaceIds, 100);
    let categorized = 0;
    for (let i = 0; i < todo.length; i += 20) {
      const batch = todo.slice(i, i + 20);
      const names = await classifyQuestions(
        this.rt.llm,
        categories,
        batch.map((b) => b.question),
        categorize,
      );
      for (const [j, b] of batch.entries()) {
        if (!names[j]) continue;
        await this.rt.app.chats.setCategory(b.id, names[j]);
        categorized++;
      }
    }
    const remaining = (await this.rt.app.chats.uncategorized(workspaceIds, 1)).length ? 1 : 0;
    return { available: true, categorized, remaining };
  }

  /** Analytics is switched off for the instance by default (Einstellungen). */
  private async analyticsOn() {
    const s = await this.rt.app.settings.get<{ analyticsEnabled?: boolean }>('instance', {});
    if (!s.analyticsEnabled)
      throw new ServiceError(409, 'analytics_disabled', 'Analytics ist ausgeschaltet (Einstellungen)');
  }

  /**
   * Whether an answer counts for the analytics: on for the instance, and on for the chat's workspace or for one of
   * the chosen knowledge bases (the standard knowledge base follows its workspace).
   */
  private async countsForAnalytics(workspaceId: string | null, kbIds: string[]): Promise<boolean> {
    const s = await this.rt.app.settings.get<{ analyticsEnabled?: boolean }>('instance', {});
    if (!s.analyticsEnabled || !workspaceId) return false;
    if ((await this.rt.app.workspaces.get(workspaceId))?.analytics) return true;
    return (await this.rt.app.kbs.getMany(kbIds)).some(
      (k) => k.workspaceId === workspaceId && !k.isDefault && k.analytics,
    );
  }

  private async analyticsCategories(): Promise<string[]> {
    const s = await this.rt.app.settings.get<{ analyticsCategories?: string[] }>('instance', {});
    return s.analyticsCategories?.length ? s.analyticsCategories : SETTINGS_DEFAULTS.analyticsCategories;
  }

  /** Categorizes one new question in the background; a failure only leaves it uncategorized. */
  private categorizeLater(messageId: string, question: string) {
    if (!this.rt.llm.available) return;
    void (async () => {
      const { categorize } = await promptsOf(this.rt);
      const [name] = await classifyQuestions(this.rt.llm, await this.analyticsCategories(), [question], categorize);
      if (name) await this.rt.app.chats.setCategory(messageId, name);
    })().catch((e) => log('warn', 'chat.categorize_failed', { messageId, error: (e as Error).message }));
  }

  async get(p: Principal, id: string) {
    const chat = await this.rt.app.chats.get(id, this.user(p));
    if (!chat) throw notFound('Chat nicht gefunden');
    return { ...chat, messages: await this.rt.app.chats.messages(id) };
  }

  async update(p: Principal, id: string, patch: { title?: string; pinned?: boolean }) {
    if (!(await this.rt.app.chats.update(id, this.user(p), patch))) throw notFound('Chat nicht gefunden');
  }

  async remove(p: Principal, id: string) {
    if (!(await this.rt.app.chats.delete(id, this.user(p)))) throw notFound('Chat nicht gefunden');
  }

  /** The provider's model list, asked for at most every 5 minutes (every question checks the chosen model). */
  private providerModels: { at: number; list: Promise<string[]> } | null = null;

  private async chatModelsOfProvider(): Promise<string[]> {
    if (!this.providerModels || Date.now() - this.providerModels.at > 5 * 60_000)
      this.providerModels = { at: Date.now(), list: listLlmModels(this.rt.c) };
    return (await this.providerModels.list).filter(isChatModel);
  }

  /**
   * The models people may choose in the chat: the default (Einstellungen, else `LLM_MODEL`) first, then every chat
   * model of the provider, or only those the admin released (`chatModels` set). Without a language model none.
   */
  async models(): Promise<ChatModels> {
    if (!this.rt.llm.available) return { available: false, default: null, models: [] };
    const s = await this.rt.app.settings.get<{ chatModels?: string[] | null; defaultChatModel?: string | null }>(
      'instance',
      {},
    );
    const def = s.defaultChatModel?.trim() || this.rt.c.LLM_MODEL;
    const others = s.chatModels ?? (await this.chatModelsOfProvider());
    return { available: true, default: def, models: [...new Set([def, ...others])] };
  }

  /** The model of this answer: the one asked for, else the chat's last one while it is still offered, else the default. */
  private async chooseModel(asked: string | undefined, chatModel: string | null): Promise<string | null> {
    const { available, default: def, models } = await this.models();
    if (!available) return null;
    if (asked) {
      if (!models.includes(asked))
        throw new ServiceError(422, 'model_unavailable', `Das Modell „${asked}“ ist im Chat nicht freigegeben`);
      return asked;
    }
    return chatModel && models.includes(chatModel) ? chatModel : def;
  }

  /**
   * Streams one answer; the question and the answer are stored in the chat. `uiLocale` is the language of the
   * caller's interface (the API takes it from `Accept-Language`); without it the stored preference `uiLanguage`.
   */
  async *ask(
    p: Principal,
    req: ChatRequest,
    signal?: AbortSignal,
    opts: { uiLocale?: ApiLocale | null } = {},
  ): AsyncGenerator<ChatEvent> {
    const userId = this.user(p);
    // Before anything is stored or streamed, so the API answers a plain 429.
    enforceRateLimit(this.rt, p, 'chat');
    let chatId = req.chatId;
    let chatWs: string | null;
    let model: string | null;
    if (chatId) {
      const chat = await this.rt.app.chats.get(chatId, userId);
      if (!chat) throw notFound('Chat nicht gefunden');
      chatWs = chat.workspaceId;
      model = await this.chooseModel(req.model, chat.model);
      if (model !== chat.model) await this.rt.app.chats.setModel(chatId, model);
    } else {
      // Every chat belongs to a workspace (the one of the top bar) the person may read.
      if (!req.workspaceId || !canRead(p, req.workspaceId))
        throw new ServiceError(
          422,
          'workspace_required',
          'Bitte oben einen Workspace wählen: jeder Chat gehört zu einem Workspace.',
        );
      chatWs = req.workspaceId;
      model = await this.chooseModel(req.model, null);
      chatId = await this.rt.app.chats.create(userId, req.message.slice(0, 80), chatWs);
      if (model) await this.rt.app.chats.setModel(chatId, model);
    }
    const llm = model ? this.rt.llmFor(model) : this.rt.llm;
    // A chat of a workspace only ever searches that workspace, whatever the filter says.
    const filters = chatWs ? { ...req.filters, workspaceIds: [chatWs] } : req.filters;
    const all = await this.rt.app.chats.messages(chatId);
    const history = all.slice(-10);
    await this.rt.app.chats.addMessage(chatId, 'user', req.message);
    const kbIds = req.filters?.kbIds ?? [];
    const meta = { analytics: await this.countsForAnalytics(chatWs, kbIds), kbIds };

    const sources = new Map((await this.rt.app.connectors.list()).map((c) => [c.id, { name: c.name, color: c.color }]));
    // Source numbers hold for the whole chat: a chunk found again keeps its number, new hits continue after the last.
    const earlier = all.flatMap((m) => m.citations);
    const known = new Map(earlier.filter((c) => c.chunkId).map((c) => [c.chunkId!, c.n]));
    // RAG as a tool answer: the model searches (first step always), the hits are the sources whatever it writes.
    const prompts = await promptsOf(this.rt);
    const search = knowledgeSearch(this.rt, p, {
      prompts,
      filters,
      limit: 8,
      minSimilarity: CHAT_MIN_SIMILARITY,
      known,
      lastNumber: Math.max(0, ...earlier.map((c) => c.n)),
    });
    yield { type: 'meta', chatId, citations: [] };

    const messages: ChatTurn[] = [
      ...(await this.historyTurns(p, history, chatWs, prompts.searchNoHits)),
      { role: 'user', content: req.message },
    ];
    const { chatSystemPrompt } = await this.rt.app.settings.get<{ chatSystemPrompt?: string }>('instance', {});
    const prefs = await this.rt.app.preferences.get<Record<string, unknown>>(userId, {});
    const language = answerLanguageOf(prefs.answerLanguage);
    const uiLocale = opts.uiLocale ?? (isApiLocale(prefs.uiLanguage) ? prefs.uiLanguage : null);
    const fixed = answerLocale(language, req.message, uiLocale);
    const system = systemPrompt(
      chatSystemPrompt,
      chatWs ? (await this.rt.app.workspaces.get(chatWs))?.instructions : null,
      answerLanguageInstruction(language, uiLocale),
    );
    let answer = '';
    // Text written before any search found something is held back: with no hits at all the fixed answer replaces it.
    let held = '';
    try {
      if (!signal?.aborted)
        for await (const ev of llm.answer({ system, messages, search: search.tool, signal, task: 'chat.answer' })) {
          if (signal?.aborted) break;
          if (ev.type === 'searched') {
            const run = search.searches.at(-1);
            if (run) yield { type: 'search', query: run.query, hits: run.hits };
            yield { type: 'meta', chatId, citations: citationsOf(search.found, sources) };
            continue;
          }
          answer += ev.text;
          if (!search.found.length) {
            held += ev.text;
            continue;
          }
          if (held) yield { type: 'delta', text: held };
          held = '';
          yield { type: 'delta', text: ev.text };
        }
    } catch (e) {
      if (!signal?.aborted) {
        log('warn', 'chat.failed', { error: (e as Error).message, model });
        yield { type: 'error', message: `Antwort fehlgeschlagen: ${(e as Error).message}` };
        return;
      }
    }
    // Sources: every hit of this answer, plus sources of earlier answers it cites by number.
    const own = citationsOf(search.found, sources);
    const ownN = new Set(own.map((c) => c.n));
    const citedN = new Set([...answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
    const reused = new Map(earlier.filter((c) => citedN.has(c.n) && !ownN.has(c.n)).map((c) => [c.n, c]));
    const citations = [...own, ...reused.values()].sort((a, b) => a.n - b.n);
    const facts = { searches: search.searches };
    const stats = {
      followUp: history.length > 0,
      searches: search.searches.length,
      chunks: search.found.length,
      model,
    };
    if (signal?.aborted) {
      // Stopped by the person: keep what was written so far, so the question is not left unanswered.
      const partial = answer.trimEnd().replace(/\n\s*(?:[-*+]|\d+\.)$/, ''); // drop a list item that had just begun
      const text = partial.trim() ? `${partial}\n\n${ABORTED_NOTES[fixed]}` : ABORTED_NOTES[fixed];
      await this.rt.app.chats.addMessage(chatId, 'assistant', text, citations, { ...meta, ...facts, model });
      return;
    }
    if (!search.found.length) {
      // Nothing found in any search: the fixed answer, decided from the data, not from the model's text.
      log('info', 'chat.answered', { ...stats, notFound: true });
      yield { type: 'delta', text: NOT_FOUND_ANSWERS[fixed] };
      const messageId = await this.rt.app.chats.addMessage(chatId, 'assistant', NOT_FOUND_ANSWERS[fixed], [], {
        ...meta,
        ...facts,
        notFound: true,
        model,
      });
      if (meta.analytics) this.categorizeLater(messageId, req.message);
      yield { type: 'done', messageId };
      return;
    }
    log('info', 'chat.answered', { ...stats, notFound: false });
    if (reused.size) yield { type: 'meta', chatId, citations };
    const messageId = await this.rt.app.chats.addMessage(chatId, 'assistant', answer, citations, {
      ...meta,
      ...facts,
      model,
    });
    if (meta.analytics) this.categorizeLater(messageId, req.message);
    yield { type: 'done', messageId };
  }

  /**
   * Earlier messages for the model. An answer's searches come back as tool calls with the passages it read, loaded
   * again with the caller's rights now (a document no longer readable drops out); answers stored before the search
   * tool are plain text.
   */
  private async historyTurns(
    p: Principal,
    history: ChatMessage[],
    chatWs: string | null,
    noHits?: string,
  ): Promise<ChatTurn[]> {
    const readable = searchableWorkspaces(p).filter((w) => !chatWs || w === chatWs);
    const ids = [...new Set(history.flatMap((m) => m.citations.flatMap((c) => (c.chunkId ? [c.chunkId] : []))))];
    const chunks = new Map((await this.rt.docs.chunksByIds(ids, readable)).map((c) => [c.id, c]));
    return history.map((m) => {
      if (m.role === 'user' || !m.searches.length) return { role: m.role, content: m.content };
      const byN = new Map(m.citations.map((c) => [c.n, c]));
      const searches = m.searches.map((s) => ({
        query: s.query,
        result: formatHits(
          s.hits.flatMap((n) => {
            const c = byN.get(n)?.chunkId ? chunks.get(byN.get(n)!.chunkId!) : undefined;
            return c ? [{ n, ...c }] : [];
          }),
          noHits,
        ),
      }));
      return { role: m.role, content: m.content, searches };
    });
  }

  /* ---------------- Drafts (FR-DOC): personal Markdown, 30 days, adoptable into the wiki ---------------- */

  private draftKey(userId: string, id: string, v: number) {
    return `drafts/${userId.replace(/[^A-Za-z0-9_.-]/g, '_')}/${id}/v${v}.md`;
  }

  /** The person's drafts; `workspaceId` keeps those made in that workspace. */
  async drafts(p: Principal, workspaceId?: string) {
    const userId = this.user(p);
    return this.rt.app.drafts.list(userId, workspaceId);
  }

  async draft(p: Principal, id: string, version?: number): Promise<Draft> {
    const userId = this.user(p);
    const d = await this.rt.app.drafts.get(id, userId);
    if (!d) throw notFound('Entwurf nicht gefunden');
    const v = version ?? d.version;
    const key = await this.rt.app.drafts.versionKey(id, v);
    const content = (key && (await this.rt.storage.getText(key))) ?? '';
    return {
      id: d.id,
      title: d.title,
      version: v,
      content,
      chatId: d.chatId,
      wikiPageId: d.wikiPageId,
      changedSinceAdoption: d.adoptedVersion !== null && d.adoptedVersion !== d.version,
      updatedAt: d.updatedAt,
      expiresAt: d.expiresAt,
      workspaceId: d.workspaceId,
    };
  }

  async saveDraft(
    p: Principal,
    id: string | null,
    input: { title: string; content: string; chatId?: string | null; workspaceId?: string | null },
  ) {
    const userId = this.user(p);
    // Every new draft belongs to a workspace: the one of its chat, else the one given (top bar).
    let ws: string | null = null;
    if (!id) {
      const chat = input.chatId ? await this.rt.app.chats.get(input.chatId, userId) : null;
      ws = chat?.workspaceId ?? (input.workspaceId && canRead(p, input.workspaceId) ? input.workspaceId : null);
      if (!ws)
        throw new ServiceError(
          422,
          'workspace_required',
          'Bitte oben einen Workspace wählen: jedes Dokument gehört zu einem Workspace.',
        );
    }
    const res = await this.rt.app.drafts.addVersion({
      id,
      userId,
      chatId: input.chatId ?? null,
      workspaceId: ws,
      title: input.title,
      s3Key: (did, v) => this.draftKey(userId, did, v),
    });
    if (!res) throw notFound('Entwurf nicht gefunden');
    await this.rt.storage.put(res.key, input.content, 'text/markdown; charset=utf-8');
    return this.draft(p, res.id);
  }

  async deleteDraft(p: Principal, id: string) {
    const keys = await this.rt.app.drafts.delete(id, this.user(p));
    if (!keys.length) throw notFound('Entwurf nicht gefunden');
    for (const k of keys) await this.rt.storage.delete(k).catch(() => undefined);
  }

  /** Adopts a draft into a wiki space as a new page or a new version of the linked page (FR-DOC-04). */
  async adopt(p: Principal, id: string, target: { spaceId: string; path: string }) {
    const d = await this.draft(p, id);
    // A draft of a workspace only goes into a wiki of that workspace.
    if (d.workspaceId) {
      const space = await this.wiki.space(p, target.spaceId);
      if (space.workspaceId !== d.workspaceId)
        throw new ServiceError(
          409,
          'other_workspace',
          'Der Entwurf gehört zu einem anderen Workspace als dieser Wiki-Bereich',
        );
    }
    let ifMatch: string | null = null;
    let pageId: string | null = null;
    if (d.wikiPageId) {
      const page = await this.wiki.page(p, d.wikiPageId).catch(() => null);
      if (page && page.spaceId === target.spaceId) {
        pageId = page.id;
        ifMatch = page.etag;
      }
    }
    const page = await this.wiki.save(
      p,
      target.spaceId,
      pageId,
      { path: target.path, title: d.title, content: d.content },
      ifMatch,
    );
    await this.rt.app.drafts.markAdopted(d.id, page.id, d.version);
    return page;
  }
}

export { ServiceError };
