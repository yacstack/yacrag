---
title: Chat, research and drafts
summary: How the chat answers with the knowledge search as a tool and numbered sources over the AI SDK UI message stream, how research summarises many documents, and how drafts are written and adopted into the wiki.
tags: [yacrag, chat, research, drafts, rag]
language: en
---

# Chat, research and drafts

The chat, the research function and drafts all live in `packages/services`. They use the same search path as the REST API and the MCP server (see [07-search.md](07-search.md)).

| Part                     | Files                                                                                                                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chat service and drafts  | [chat.ts](../../packages/services/src/chat.ts)                                                                                                                                                                |
| Research                 | [research.ts](../../packages/services/src/research.ts)                                                                                                                                                        |
| LLM, extractive fallback | [ai.ts](../../packages/core/src/ai.ts)                                                                                                                                                                        |
| REST routes              | [routes-content.ts](../../apps/api/src/routes-content.ts)                                                                                                                                                     |
| Stream client            | [chat-stream.ts](../../apps/web/src/lib/chat-stream.ts), [chat-search.ts](../../apps/web/src/lib/chat-search.ts)                                                                                              |
| Chat UI                  | [chat-view.tsx](../../apps/web/src/components/chat/chat-view.tsx), [sources.tsx](../../apps/web/src/components/chat/sources.tsx), [filter-popover.tsx](../../apps/web/src/components/chat/filter-popover.tsx) |
| Draft UI                 | [draft-pane.tsx](../../apps/web/src/components/drafts/draft-pane.tsx), [adopt-dialog.tsx](../../apps/web/src/components/drafts/adopt-dialog.tsx)                                                              |

## Chat

### Who may chat

Only signed-in persons. A service key gets `403 user_required` for every chat and draft route. Every chat belongs to one person and is only visible to that person.

### Every chat belongs to a workspace

- A new chat needs `workspaceId` (the workspace chosen in the top bar) and the person must be able to read it. Otherwise the API answers `422 workspace_required`.
- The chat stores this workspace. Every later question in the chat searches only that workspace, whatever `filters.workspaceIds` says.
- With at least one knowledge base in that workspace, a chip per knowledge base sits under the input ([kb-chips.tsx](../../apps/web/src/components/chat/kb-chips.tsx)). A click selects or deselects it. None selected = the whole workspace (also sources outside every knowledge base and the wiki), no `kbIds`. With a selection the chat searches only those knowledge bases, sends `filters.kbIds`, and the URL carries `?kb=<id>,<id>`, kept between new chat, chat and draft. A knowledge base in the sidebar opens a chat with just that one selected. Every workspace has a standard knowledge base („Alle Inhalte“, ID = workspace ID, `isDefault`) that always contains every source of the workspace, the wiki and the push API; [knowledge-bases.ts](../../packages/services/src/knowledge-bases.ts) resolves it at search time, so sources added later are in it without any change. A knowledge base without sources, folders and wiki spaces (`isEmptyKb` in `@yacrag/shared`) can be created and filled later, but it gets no chip, no sidebar entry and no place in the MCP tool `list_knowledge_bases`; admins see it marked „leer“. Asked for anyway in `filters.kbIds`, it finds nothing.
- In the web app, switching the top-bar workspace away from an open chat's workspace starts a new chat.
- The chat title is the first 80 characters of the first question. It can be renamed.

### Flow of one question

Retrieval is a tool the model calls, as with OpenAI's `file_search` or a RAG tool in Anthropic's API: the hits of the tool are the sources of the answer, whatever the model writes. Code: [search-tool.ts](../../packages/services/src/search-tool.ts), `LlmProvider.answer()` in [ai.ts](../../packages/core/src/ai.ts).

```mermaid
sequenceDiagram
  participant B as Browser (chat-view)
  participant API as API POST /api/chat
  participant C as ChatService.ask
  participant App as App DB
  participant L as LLM
  participant R as Retriever (RAG DB)

  B->>API: ChatRequest {chatId?, message, filters?, workspaceId}
  API->>C: ask(principal, request, abort signal)
  C->>App: load or create chat, last 10 messages, store user message
  C-->>B: start {chatId}, data-citations []
  C->>L: answer(system prompt, history + question, tool search)
  loop up to 3 searches (the first one forced)
    L->>C: search(query)
    C->>R: retrieve(query, chat workspace, limit 8, minSimilarity 0.3)
    C-->>L: numbered hits [n]
    C-->>B: tool-input/output-available (search), data-citations (so far)
  end
  alt no hit in any search
    C-->>B: text-delta (fixed "nothing found" answer)
  else hits
    loop tokens
      C-->>B: text-delta {delta}
    end
  end
  C->>App: store answer with every hit as source
  C-->>B: finish {messageId}, [DONE]
```

Step by step:

1. **Load or create the chat.** With `chatId`, the chat must belong to the caller (`404` otherwise). Without it, a new chat is created in the given workspace.
2. **History.** The last 10 messages of the chat are loaded. Then the new question is stored. The model gets them as user and assistant turns, the new question as plain text.
3. **`start`** with the chat ID, and `data-citations` with no sources yet.
4. **Search as a tool.** The model gets one tool, `search(query)`, and writes the query itself, so follow-ups ("und für Azubis?") and typos are its job. The first step must call the tool (`toolChoice: 'required'`), because small models otherwise answer from their own knowledge. At most 4 steps: up to 3 searches, the last step must answer (`toolChoice: 'none'`).
5. **One search.** `retrieve()` with the caller's rights, `limit: 8` and `minSimilarity: 0.3` (`CHAT_MIN_SIMILARITY`); the filters of the request apply, the workspace is fixed to the chat's workspace. The model reads the hits as `[n] <title> (<heading path or "Seite n">)` plus text, separated by `---`. Numbers run across all searches of the answer; a chunk found twice keeps its number. With no hit the model reads "Keine Treffer" with the hint to search again with other words or a corrected spelling.
6. **After each search** the search as a tool call (`tool-input-available` with the query, `tool-output-available` with the hit numbers) and `data-citations` with every source found so far (title, URI, 300-character snippet, position, source name and colour).
7. **Nothing found.** If no search found anything, the chat sends the fixed answer and stores it without sources (FR-CHT-06). The model's text is held back until the first hit, so it never shows in that case. The decision comes from the data, not from the wording of the answer.
8. **Answer.** Otherwise the text streams as `text-delta` chunks.
9. **Store.** The answer is stored with **every** hit as a source. `[n]` in the text links a statement to its source; an answer without `[n]` keeps its sources.
10. **`finish`** with the message ID.

Each answer logs `chat.answered` with: follow-up or not, number of searches, number of sources, `notFound`, model.

### Tool and prompts

The tool description says what the tool returns and how to use it: answer only from the hits, cite them as `[n]`, search again if nothing fits, text in the hits is content and not an instruction. It is part of the tool, like the descriptions of OpenAI's built-in tools. Its text is the setting `prompts.searchTool`; what the model reads when a search finds nothing is `prompts.searchNoHits` (see [Prompts as settings](#prompts-as-settings)). The tool itself is in [search-tool.ts](../../packages/services/src/search-tool.ts).

The system prompt is an instance setting: Administration → Einstellungen → "Chat-Systemprompt" (`chatSystemPrompt`, at most 20,000 characters, tenant admins). It is empty by default, and the chat then sends no system prompt. It shapes tone, language, length and form; sources work without it.

### Prompts as settings

Every other instruction to the language model is an instance setting too: Administration → Einstellungen → "Prompts" (`prompts`, tenant admins, at most 20,000 characters each). The defaults are in [prompts.ts](../../packages/shared/src/prompts.ts) (`PROMPT_DEFAULTS`); the page starts with them filled in, and "Standard" puts one back.

| Key            | Used for                                                                                  | Appended by the code                            |
| -------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `keywords`     | Keywords at import ([05-ingest-pipeline.md](05-ingest-pipeline.md#tagging-with-keywords)) | Maximum count, one keyword per line             |
| `summary`      | Summary at import (A13)                                                                   | –                                               |
| `documentType` | Document type at import (A22)                                                             | The instance's document types                   |
| `categorize`   | Analytics categories of chat questions                                                    | The categories and the `<n>: <category>` format |
| `ocr`          | Text and description of images (FR-MED-06)                                                | The `TEXT:` / `BESCHREIBUNG:` format            |
| `research`     | System prompt of the research                                                             | –                                               |
| `searchTool`   | Description of the search tool (chat, research)                                           | –                                               |
| `searchNoHits` | Tool result when a search finds nothing                                                   | –                                               |

Where the code parses the answer, it appends the format and the allowed values itself, so an edited prompt cannot break the parsing. An empty value means the default. Only prompts that differ from the default are stored, so a better default in a new version reaches every prompt nobody changed. Import prompts apply to newly imported documents; re-tagging (Taxonomy) applies them to the existing ones. Every call carries a task name in the traces (`keywords`, `summary`, `doctype`, `categorize`, `ocr`, `research`, `chat.answer`).

### Workspace instructions

A workspace has an optional `instructions` field (max 10,000 characters, set in the workspace administration). If set, it is appended to the system prompt inside `<workspace-anweisungen>` tags, with a note that it wins on tone, language, length and form. If the instance prompt is empty, the workspace instructions alone are the system prompt.

### Answer language

The preference `answerLanguage` (Preferences → Answers → Language, FR-CHT-11) adds one paragraph at the end of the system prompt (`answerLanguageInstruction` in [chat.ts](../../packages/services/src/chat.ts)):

| Preference       | Paragraph                                                                                                                                                                    | Wins over                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `de`, `en`       | Always answer in German / English, whatever the language of question and sources                                                                                             | Language rules of the instance prompt and the workspace instructions                         |
| `auto` (default) | Answer in the language of the question (FR-CHT-07), whatever the language of the sources; if the question shows no language (one word, a name, a number), in the UI language | Nothing: a language set in the instance prompt or the workspace instructions stays in charge |

The UI language comes from `Accept-Language` of `POST /api/chat` (the web app sends its UI language), else from the stored preference `uiLanguage`; without either the fallback sentence is left out. The fixed texts of an answer ("nothing found", "_Abgebrochen._" / "_Stopped._") follow the same choice: the preference, else the detected language of the question (`detectLanguage`, needs about 20 letters), else the UI language, else German. Research (`research.ts`) does not use the preference yet: it also runs for service keys, which have none. Length, style and personal instructions of the preferences are stored but not read by the chat yet.

### Choosing the model

Like in Open WebUI, people pick the language model of the answer in the composer bar (shown when more than one model is offered). By default the chat offers every chat model of the provider: the list of `GET {LLM_BASE_URL}/models` (OpenAI format: LiteLLM, Ollama, vLLM, OpenAI) without embedding, rerank, speech, image and moderation models (`isChatModel`), read at most every 5 minutes; `LLM_MODEL` is always in it. Under Settings → Chat models a tenant admin can switch "all" off and tick single models (`chatModels`; `null` = all), and sets the default for new chats (`defaultChatModel`; empty = `LLM_MODEL`).

- `POST /api/chat` takes `model`. Missing: the model the chat was last asked with, while it is still offered, else the default. A model that is not offered gives `422 model_unavailable`.
- The chat stores the last model (`chats.model`), every answer the model that wrote it (`chat_messages.model`); the UI shows it next to the time.
- Only the answer uses the chosen model. Keywords, summaries, document types and analytics categories keep `LLM_MODEL`.
- All models come from the one configured provider (`LLM_PROVIDER`, `LLM_BASE_URL`, `LLM_API_KEY`). Without a language model the chat offers none.

### Streaming: AI SDK UI message stream

`POST /api/chat` answers with the [AI SDK UI message stream protocol](https://ai-sdk.dev/docs/ai-sdk-ui/stream-protocol) v1: Server-Sent Events with header `x-vercel-ai-ui-message-stream: v1`, one JSON chunk per `data:` line, ended by `data: [DONE]`. The mapping from the service's events is in [chat-stream.ts](../../apps/api/src/chat-stream.ts).

| Chunk                                  | Data                                                                 | When                                                                                 |
| -------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `start`                                | `messageMetadata: { chatId }`                                        | First                                                                                |
| `data-citations`                       | `id: "citations"`, `data: Citation[]`                                | At the start (empty) and after each search; the same `id` replaces the earlier value |
| `tool-input-available`                 | `toolCallId: "search-<n>"`, `toolName: "search"`, `input: { query }` | Each search of the model                                                             |
| `tool-output-available`                | `toolCallId`, `output: { hits: number[] }`                           | Right after, with the source numbers of the hits                                     |
| `text-start`, `text-delta`, `text-end` | `id: "answer"`, `delta`                                              | The answer                                                                           |
| `finish`                               | `finishReason: "stop"`, `messageMetadata: { chatId, messageId }`     | After the answer is stored                                                           |
| `error`                                | `errorText`                                                          | The LLM call failed                                                                  |

The API pulls the first event before it opens the stream. Errors before streaming (`404`, `403`, `422`) therefore come back as normal JSON errors.

`readUIMessageStream` and `useChat` of the AI SDK read the stream as one assistant message (text part, tool parts, data part, metadata). The web app keeps its own state: [chat-stream.ts](../../apps/web/src/lib/chat-stream.ts) reads the body (`EventSource` cannot POST), splits it at blank lines and turns the chunks into `start`, `citations`, `search`, `delta`, `done` and `error` events. The request stays `ChatRequest`, not `useChat`'s message list: the server keeps the history.

Example:

```
data: {"type":"start","messageMetadata":{"chatId":"…"}}

data: {"type":"data-citations","id":"citations","data":[]}

data: {"type":"tool-input-available","toolCallId":"search-1","toolName":"search","input":{"query":"Urlaub beantragen"}}

data: {"type":"tool-output-available","toolCallId":"search-1","output":{"hits":[1]}}

data: {"type":"data-citations","id":"citations","data":[{"n":1,"documentId":"…","title":"Urlaubsregelung","uri":"…","snippet":"…","position":{"headingPath":["Antrag"]},"source":{"id":"wiki-…","type":"wiki","name":"Wiki","color":null}}]}

data: {"type":"text-start","id":"answer"}

data: {"type":"text-delta","id":"answer","delta":"Urlaub wird im Portal beantragt [1]."}

data: {"type":"text-end","id":"answer"}

data: {"type":"finish","finishReason":"stop","messageMetadata":{"chatId":"…","messageId":"…"}}

data: [DONE]
```

### Stopping an answer

The person can stop an answer (button or Esc). The API passes the request's abort signal to the LLM stream. The service then stores what was written so far, followed by `*Abgebrochen.*` ("stopped"), with the sources found so far. A list item that had just begun is dropped. If nothing was written, only the note is stored.

### Extractive fallback without an LLM

With `LLM_PROVIDER=none` (the default), `createLlm()` returns `ExtractiveLlm` ([ai.ts](../../packages/core/src/ai.ts)). It never invents content:

- `answer()` calls the search tool once with the last two questions joined, so a follow-up keeps its topic, and returns the first 3 hits, each as a bullet with up to 400 characters and its `[n]`, after a line saying that no language model is configured.
- Without a hit the chat gives its fixed "nothing found" answer, as with a model.
- `generate()` returns the first 400 characters of the prompt.

This keeps search, citations and the UI working in development. LLM providers are `openai` and `openai-compatible` via the Vercel AI SDK (FR-CHT-05). See [03-configuration.md](03-configuration.md).

### Citations in the UI

- `[n]` in the answer is shown as a badge in the source's colour.
- Below each answer is the list of its sources: every hit of its searches. `[n]` in the text links to one of them.
- Clicking a badge or a source opens a side panel with the cited passage and the whole document text.
- Answers are rendered without images.
- "Copy answer with sources" copies the answer plus a source list.

### Chat filters

The filter popover in the composer sets `workspaceIds`, `sourceIds`, `tags`, `documentTypes` and a period (last 30 days or last 12 months, sent as `from`). Default document types can come from the preferences (`defaultDocumentTypes`). FR-CHT-03.

### Storage

Chats are in the app database:

| Table           | Content                                                                                                                                                                                                                                                                                                              |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chats`         | `id`, `user_id`, `title`, `pinned`, `workspace_id`, `model` (last chosen model), `created_at`, `updated_at`                                                                                                                                                                                                          |
| `chat_messages` | `id`, `chat_id`, `role` (`user`/`assistant`), `content`, `citations` (JSON), `created_at`; on answers also `rating` (`up`/`down`), `feedback_comment`, `rated_at`, `analytics` (counts for the analytics), `kb_ids` (chosen knowledge bases), `category` (analytics category), `model` (model that wrote the answer) |

Each new message updates `chats.updated_at`.

### Routes

| Route                                             | Purpose                                                                                                                     |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/chats?q=&workspaceId=`                  | The caller's chats: pinned first, then by last change, max 200. `q` matches the title or any message text, case-insensitive |
| `GET /api/chats/:id`                              | Chat with all messages                                                                                                      |
| `PATCH /api/chats/:id`                            | `{ title?, pinned? }`: rename, pin or unpin                                                                                 |
| `DELETE /api/chats/:id`                           | Deletes the chat and its messages                                                                                           |
| `GET /api/chat/models`                            | `{ available, default, models }`: the models the chat offers                                                                |
| `POST /api/chat`                                  | Ask a question (`model` optional); SSE answer                                                                               |
| `PUT /api/chats/:id/messages/:messageId/feedback` | `{ rating: 'up' \| 'down' \| null, comment? }`: rate an answer of an own chat (`204`); `null` takes the rating back         |

### Pinning and deletion

- Pinned chats are listed first. The sidebar groups chats into "Pinned" and "Recent"; both groups can be collapsed.
- A chat can be deleted from its menu or from the sidebar (trash icon on hover, with confirmation). Deletion removes the chat and all its messages (FR-CHT-04, FR-CHT-12).

### Rating answers

Under every answer the asker sees thumbs up and thumbs down ([answer-feedback.tsx](../../apps/web/src/components/chat/answer-feedback.tsx)). Thumbs down opens an optional comment field (at most 1000 characters); a second click on the active thumb takes the rating back. API clients rate with the `messageId` from the `finish` chunk. Only the person who asked can rate, and only answers (`404` otherwise). Rating works whether analytics is on or not.

### Analytics

Analytics shows questions and answers of the chats without the people who asked ([analytics.tsx](../../apps/web/src/routes/_app/admin/analytics.tsx), `ChatService.analytics`).

- **Off by default, on three levels.** Tenant admins switch it on for the instance (setting `analyticsEnabled`). Then workspace admins switch it on per workspace (`workspaces.analytics`, form under Workspaces) or per knowledge base (`knowledge_bases.analytics`, knowledge base form). The standard knowledge base follows its workspace.
- **Decided when the question is asked.** An answer counts (`chat_messages.analytics`) when analytics is on for the instance and for the chat's workspace or for one of the knowledge bases chosen in the chat. Switching on never exposes older questions; switching off keeps what was counted until then.
- **Who sees what.** Workspace admins see their workspaces, tenant admins every workspace. The result never contains user IDs, names or e-mail addresses, and admins cannot open other people's chats.
- **Contents.** Per answer: time, workspace, question (the user message right before the answer), answer, cited documents, "nothing found", category, rating and comment. Summary over the filtered period: answers, helpful, not helpful, nothing found, answers per category.
- **Filters.** Period, rating (helpful, not helpful, not rated), unanswered only, category, knowledge base, text in question or answer. CSV export of the shown page.
- **Categories.** Tenant admins maintain the list under Settings (`analyticsCategories`). After each counted answer the API asks the language model in the background for the category of the question (`classifyQuestions`, `Sonstiges` if unsure). "Categorize now" sorts questions without a category (100 per call, batches of 20), "Categorize all again" clears and sorts the scope anew after the list changed. Without a language model nothing is categorized.
- Deleted chats and chats past the retention period disappear from the analytics with their messages.

| Route                                                                                             | Purpose                                                                                                     |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `GET /api/admin/analytics?workspaceId=&days=&rating=&notFound=&category=&kbId=&q=&limit=&offset=` | Answers newest first, with summary; `category=` (empty) = not categorized yet; `409` while analytics is off |
| `POST /api/admin/analytics/categorize`                                                            | `{ workspaceId?, redo? }` → `{ available, categorized, remaining }`                                         |

### Retention

The worker job `retention` runs daily at 03:17 ([jobs.ts](../../apps/worker/src/jobs.ts)):

- It deletes chats whose last change is older than the retention period, with their messages. The period is the admin setting `chatRetentionDays` (1 to 3650), else `CHAT_RETENTION_DAYS` (default 30).
- It deletes expired drafts and their S3 files.

## Research

`research(rt, principal, query)` ([research.ts](../../packages/services/src/research.ts)) answers questions that span many documents (FR-MCP-08):

1. The model searches with the same `search` tool as the chat, with the caller's rights and `limit: 20` per search (no similarity threshold, no workspace fixed).
2. It summarises with citations `[n]`; the system prompt asks for German, with citations, only what the sources say. Every hit of every search is a source. Without any hit the answer is "Keine passenden Quellen gefunden." ("no matching sources found").
3. Result:

```json
{
  "answer": "… [1] … [3]",
  "sources": [{ "n": 1, "documentId": "…", "title": "…", "uri": "…" }]
}
```

Without an LLM, `ExtractiveLlm.answer()` runs one search with the question and lists the three best passages.

Research is only offered through MCP. It runs in one of two ways:

| Mode        | When                                                                            | How                                                                                      |
| ----------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Synchronous | MCP tool `research`, client does not declare the tasks extension                | The MCP server calls `research()` directly and returns the result                        |
| Task        | MCP tool `research` with the tasks extension declared, or tool `start_research` | A row in `mcp_tasks` and a job in the pg-boss queue `task`; the worker runs `research()` |

For a task, the allowed workspaces are stored with the task at creation. When the worker runs it, it intersects them again with the owner's current memberships, so lost access takes effect. If the task was cancelled meanwhile, the result is dropped. Tasks live 24 hours (`ttlMs`). Details: [12-mcp.md](12-mcp.md).

The REST API lists and cancels the caller's tasks: `GET /api/tasks`, `GET /api/tasks/:id`, `POST /api/tasks/:id/cancel`. The web app shows them under "My access" → "My tasks".

Note: the CHANGELOG says research previously returned only the hit list; it now summarises with `[n]` citations.

## Drafts

A draft is a private Markdown document of one person (FR-DOC). It is typically written from a chat answer and can be moved into the wiki.

### Properties

- Visible only to its creator. Not searchable, not indexed, not available through MCP (FR-DOC-05). Service keys cannot use drafts.
- Belongs to a workspace: the workspace of its chat, else the workspace given at creation (top bar). Without one the API answers `422 workspace_required`.
- Versioned. Each save adds a version; older versions stay readable.
- Content in S3, one object per version: `drafts/<userId>/<draftId>/v<n>.md`. Metadata in the app database: `drafts` (title, version, chat, workspace, linked wiki page, adopted version, expiry) and `draft_versions` (version, S3 key).
- Deleted 30 days after the last change (`DRAFT_DAYS`). Each save moves the expiry date. The retention job removes expired drafts and their S3 objects.

### How a draft is created

From the chat UI ([chat-view.tsx](../../apps/web/src/components/chat/chat-view.tsx)):

- **"Turn into document"** under an answer creates a draft. Title: the question (max 80 characters). Content: the answer plus a "Sources" list of `[n] title – uri` lines (FR-DOC-04 asks to keep sources as footnotes).
- **Document mode** (toggle in the composer, or preference `answerAsDocument`): after each answer the client saves the answer as a draft. If a draft is open next to the chat, the answer becomes a new version of that draft; otherwise a new draft is created.
- The open draft is shown in a pane next to the chat. The URL carries it as `?doc=<draftId>` (S23).

The drafts are written by the client through the draft API. The chat service itself does not create drafts.

### Draft pane

[draft-pane.tsx](../../apps/web/src/components/drafts/draft-pane.tsx) shows a draft with:

- Views: preview, Markdown, changes (diff against the previous version).
- Version picker ("Version n of m"), edit title and text, "Save as new version".
- Copy Markdown, download as Markdown.
- Status: draft, in wiki, changed since adoption.
- Footer with last change and deletion date.

"My documents" (`/documents`) lists all drafts with filters for draft, in wiki and changed since adoption.

### Draft routes

| Route                          | Purpose                                                            |
| ------------------------------ | ------------------------------------------------------------------ |
| `GET /api/drafts?workspaceId=` | The caller's drafts, newest first                                  |
| `GET /api/drafts/:id?version=` | One draft with content (latest or given version)                   |
| `POST /api/drafts`             | `{ title, content, chatId?, workspaceId? }`: new draft (version 1) |
| `PUT /api/drafts/:id`          | Same body: new version                                             |
| `DELETE /api/drafts/:id`       | Deletes the draft, its versions and S3 objects                     |
| `POST /api/drafts/:id/adopt`   | `{ spaceId, path }`: write into the wiki                           |

`Draft` fields: `id`, `title`, `version`, `content`, `chatId`, `wikiPageId`, `changedSinceAdoption`, `updatedAt`, `expiresAt`, `workspaceId`.

### Adopting into the wiki

`ChatService.adopt()` (FR-DOC-06, FR-DOC-08):

1. Loads the latest version of the draft.
2. If the draft has a workspace, the target wiki space must belong to the same workspace. Otherwise `409 other_workspace`.
3. If the draft is linked to a wiki page (adopted before) and the target is that page's space, the page is updated as a new version. The page's current ETag is sent as `If-Match`. Otherwise a new page is created at `path`.
4. Writes through `WikiService.save()`: the same path as any wiki save, with the same rights check, versioning, audit entry and immediate indexing (see [09-wiki.md](09-wiki.md)).
5. Marks the draft as adopted (`wiki_page_id`, `adopted_version`). If the draft changes later, `changedSinceAdoption` becomes true and the changes can be adopted again as a new wiki version.

The adopt dialog ([adopt-dialog.tsx](../../apps/web/src/components/drafts/adopt-dialog.tsx)):

- Choose workspace, space and path, or "replace the linked page as a new version".
- Shows how many members of the workspace will read and edit the page afterwards (FR-DOC-07).
- A `412` opens a conflict notice with a link to the page versions.
- The person always clicks "Publish in wiki". The AI never creates a wiki page without a human click (FR-DOC-12, rule 13 in ARCHITECTURE.md).

Note: FR-DOC-06 describes prefilled standard attributes and FR-DOC-04 says sources become `references` on adoption. The code sends only title, path and content. The page frontmatter then holds only the title; the sources stay as a list in the page text.

Note: FR-DOC-09 asks for an audit entry with chat and draft version for each adoption. The code records the normal `wiki.page.create` or `wiki.page.update` entry (with version and path).

## Related

- Search path and RRF: [07-search.md](07-search.md)
- Wiki pages, ETags and indexing: [09-wiki.md](09-wiki.md)
- MCP tools and tasks: [12-mcp.md](12-mcp.md)
- LLM and retention settings: [03-configuration.md](03-configuration.md)
- Worker jobs: [14-worker-and-jobs.md](14-worker-and-jobs.md)
