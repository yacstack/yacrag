---
title: Search and answers (RAG)
summary: How a question becomes a cited answer in yacRag, which settings tune it, how to use it from the web chat, research and AI clients over MCP, and how to check result quality.
tags: [yacrag, howto, rag, search, chat, mcp]
language: en
---

# Search and answers (RAG)

This guide explains how a question becomes an answer with sources, which settings change the result, and how to check and improve the quality.

## Before you start

- An instance with a real embedding model and a language model ([Connect a LiteLLM proxy](litellm.md)). Without a language model the chat returns passages instead of answers.
- At least one source that has finished its first sync.
- Tenant admin to save search settings; workspace admin to try them out and to see chunks.
- A short list of real questions with the document that should answer each. You need it to judge every change; `pnpm eval` runs it (see [Check](#check)).

## How a question becomes an answer

All callers use the same search: the search page, the chat, research, the REST API and the MCP server.

1. **Allowed workspaces.** The platform reads the caller's workspaces from its own database. A person gets their memberships, a service key its bound workspaces.
2. **Filter before ranking.** The workspace filter, and any other filter (knowledge bases, sources, tags, document types, languages, dates, status `active` by default), is part of the query that ranks the chunks. A chunk the caller may not read is never a candidate.
3. **Two kinds of lists.**
   - Meaning: the question is embedded and compared with the chunk vectors (pgvector).
   - Wording: BM25 keyword search, one list per text search language of the chunks (pg_textsearch).
4. **Reciprocal Rank Fusion.** The lists are merged by rank: `points = weight / (k + rank)`, summed over the lists. The first 2 ranks of each list are always kept.
5. **Reranking (optional).** With a reranker configured, a cross-encoder reads the question and each candidate together and orders them anew (see step 4).
6. **Answer.** In the chat the search is a tool the language model calls: it writes the search query itself and gets the best 8 chunks as numbered sources `[n]`. With a typo or no hits it searches again (at most 3 searches). Every hit is a source of the answer; `[n]` in the text links a statement to its source. If no search finds anything, the chat gives a fixed "nothing found" answer instead of guessing.

Chat details:

- Each chat belongs to one workspace. Selected knowledge bases narrow it further.
- Follow-up questions ("and for trainees?"): the model sees the last 10 messages, including earlier searches and their hits, and writes a standalone query itself.
- Vector hits below a cosine similarity of 0.3 do not count in the chat; keyword hits always do.
- Source numbers hold for the whole chat: a passage found again keeps its number.

Research (MCP tool `research`) takes the best 20 chunks without a similarity floor and summarises them with `[n]` citations.

Details: [Search](../kb/07-search.md), [Chat, research and drafts](../kb/08-chat-research-drafts.md).

## What you can tune

| Setting                     | Where                                                                   | Effect                                                                                              |
| --------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Hybrid search values        | Administration → Settings → Hybrid search; try first on the search page | Balance of meaning and wording, see step 3                                                          |
| Chunking                    | Settings, source, rules                                                 | What a hit contains, see [Choose and change chunking](chunking.md)                                  |
| Knowledge bases             | Administration → Knowledge bases                                        | Narrow the chat to some sources, folders or wiki spaces of a workspace                              |
| Workspace instructions      | Administration → Workspaces → "Instructions (optional)"                 | Tone, language, length and form of chat answers (max 10,000 characters)                             |
| Chat models                 | Administration → Settings → Chat models                                 | Which models people can pick, and the default                                                       |
| Chat system prompt, prompts | Administration → Settings → Chat system prompt, Prompts                 | Tone and form of every chat; description of the search tool and the other instructions to the model |
| Reranker                    | `RERANK_*`                                                              | Order of the hits by a cross-encoder, see step 4                                                    |
| Embedding model             | `EMBEDDING_*`                                                           | Quality of the meaning list; fixed size after the first start                                       |

Fixed in the code and not configurable: 8 chunks per search and similarity 0.3 for the chat, at most 3 searches per answer, 20 chunks for research, 10 chat messages of history.

The chat system prompt is empty by default. For a fixed answer language, set it there or in the workspace instructions.

## Steps

### 1. Check the inputs

1. Open a few documents of each source. Check `Processing: indexed`, a sensible language (`A14`) and the chunks ("Chunks (n)", workspace admins).
2. Documents with `skipped` have no text (for example scanned PDFs) and cannot be found.
3. Keyword search uses a text search configuration per language. A wrong language weakens the wording list.

### 2. Organise what the chat searches

1. Put content that belongs together into one workspace. Every member reads everything in it.
2. Under Administration → Knowledge bases create knowledge bases for topics (whole sources, folders of sources, wiki spaces). In the chat they appear as chips under the input; none selected means the whole workspace.
3. Under Administration → Workspaces write instructions for the answers, for example the answer language or a required structure.

### 3. Tune the hybrid search

1. Open Search, enter a test question, open "Fine-tuning" next to the search button (workspace and tenant admins).
2. Move one slider at a time. The search runs again for you only. Each hit shows ▲, ▼ or "new" against the current default.
3. Click a hit to see its points from each list.
4. Run your other test questions with the same values.
5. Tenant admins click "Save as default". The values then apply to search, chat, research and MCP. "Reset" returns to the stored values.

To compare settings directly, open "Lab" in the fine-tuning panel (route `/search-lab`). It runs the same query with two settings side by side, A as the stored default and B with double BM25 weight; "+ Column" adds C (double vector weight) and D (the default again), × removes a column. The other columns show each hit's move against A and how many of the top 8 match A; a dashed line marks the 8 hits a chat search reads, and "Like the chat" applies the chat's limits (8 hits, similarity at least 0.3). Each hit shows its vector similarity and, with a reranker, its rerank score; "Reranker" turns the reranker off or on per column. Hovering a hit marks it in all columns. Tenant admins save the best column as the default (with a confirmation) or reset the default to the built-in values.

| Value                | Default | Range  | Raise it when                                                                           |
| -------------------- | ------- | ------ | --------------------------------------------------------------------------------------- |
| Weight of vector     | 1       | 0–5    | Questions are phrased differently from the documents; 0 switches the list off           |
| Weight of BM25       | 1       | 0–5    | People search for exact terms, product names, error codes, IDs; 0 switches the list off |
| RRF constant k       | 60      | 1–500  | Results jump around for small differences (small k favours rank 1 strongly)             |
| Candidates per list  | 40      | 10–200 | Good documents are missing further down                                                 |
| Guaranteed top ranks | 2       | 0–10   | A clear first place in one list gets lost                                               |
| Minimum similarity   | 0       | 0–1    | Weak, unrelated vector hits show up in the search (the chat always uses at least 0.3)   |

At least one weight must be above 0. Integrations can pass the same values for one request: `POST /api/search` with `"hybrid": { "keywordWeight": 2 }`.

### 4. Add a reranker (optional)

A reranker is usually the cheapest real gain in result quality. The hybrid search scores question and chunk separately and merges ranks; a cross-encoder reads both together and tells "about Frankenberg" from "mentions Frankenberg in passing". The chat passes only its best 8 hits per search to the model, so this order decides which sources it sees. It helps most with many similar documents (press, minutes, policies).

It does not fix typos or find documents the hybrid search missed: it only reorders the candidates. Each search takes about 0.1–0.5 s longer. If the reranker fails, the hybrid order is used (log `search.rerank_failed`).

How it works: with a reranker the hybrid search fetches 3 × the needed hits (30 to 100), sends question and texts to `POST {RERANK_BASE_URL}/rerank` (Cohere format, as LiteLLM, Jina, vLLM and Infinity offer it), keeps the best by score and drops those below `RERANK_MIN_SCORE`. It applies to search, chat, research and MCP.

Model choice for German content:

| Model                                                           | Notes                                                                               |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `BAAI/bge-reranker-v2-m3`                                       | Multilingual, free, self-hosted (Infinity or vLLM behind LiteLLM). Good default     |
| Cohere `rerank-v3.5`, Jina `jina-reranker-v2-base-multilingual` | Hosted, no GPU, paid per call. Only if sending chunks to the provider is acceptable |

Steps:

1. Write 20–30 real questions with the document each should find (format: [eval/questions.example.json](../../eval/questions.example.json)). Include typos and follow-up style questions.
2. Measure without a reranker: `YACRAG_URL=https://kb.example.de YACRAG_KEY=<key> pnpm eval eval/questions.json`. Note hit@1, hit@5 and MRR.
3. Add the rerank model to the LiteLLM proxy ([Connect a LiteLLM proxy](litellm.md)).
4. Set the environment and redeploy:

   ```bash
   RERANK_PROVIDER=http
   RERANK_MODEL=<model name in LiteLLM>
   RERANK_MIN_SCORE=0   # raise later, e.g. 0.1, once you have seen real scores
   # RERANK_BASE_URL and RERANK_API_KEY default to LLM_BASE_URL and LLM_API_KEY
   ```

5. Run the same eval again. Keep the reranker if hit@1 or MRR clearly rise; otherwise switch it off (`RERANK_PROVIDER=none`) and save the time.
6. On the search page, click a hit: the scoring shows a "Reranker" row. Use these scores to choose `RERANK_MIN_SCORE`.

### 5. Use it in the web app

- **Search:** facets for source, document type, tags, file type, language, date and status.
- **Chat:** choose the workspace in the top bar, optionally knowledge bases and filters, then ask. Click `[n]` to see the cited passage and the whole document. "Turn into document" makes a draft that can go into the wiki.

### 6. Use it from AI clients over MCP

1. Each person creates a personal key under "My access & MCP". The page shows the server URL and guides for Claude, ChatGPT, Copilot and Open WebUI.
2. Server URL: `https://mcp.kb.example.de/mcp`. Clients that cannot send headers use `https://mcp.kb.example.de/mcp/<personal key>`.
3. Example for Claude Code:

   ```bash
   claude mcp add --transport http knowledge https://mcp.kb.example.de/mcp --header "Authorization: Bearer <personal key>"
   ```

4. The client gets these tools, among others:

   | Tool                                                | Use                                                  |
   | --------------------------------------------------- | ---------------------------------------------------- |
   | `search`                                            | Hybrid search, default 10 hits, optional filters     |
   | `get_document`                                      | Full text of a hit                                   |
   | `list_knowledge_bases`, `list_sources`, `list_tags` | Values for filters                                   |
   | `research`                                          | Summary over the best 20 chunks with `[n]` citations |

5. `search` returns Markdown, not JSON: numbered hits `## [n] [Title](https://kb.example.de/document/<id>)`, then the place in the document, date, keywords, the original address, the document ID and the chunk text. The client's model can cite `[n]` with a working link.
6. The server knows nothing of the conversation. A good client sends a standalone query; the built-in skill `wissensbasis-recherche` tells it so.

In Open WebUI, tick the connection under the model's tools, set Function Calling to "Native" and add a system prompt that tells the model to use the knowledge platform first. Small models otherwise often answer from their own knowledge.

For integrations without a person: a service key (Administration → API) with scopes `mcp` and `search:read`. Details: [MCP server](../kb/12-mcp.md).

### 7. Use it from scripts (REST)

```bash
curl -X POST https://kb.example.de/api/search \
  -H "Authorization: Bearer <service key>" \
  -H "Content-Type: application/json" \
  -d '{"query": "holiday request", "limit": 10}'
```

The service key needs the scope `search:read`. Each hit carries `scoring` with its vector and BM25 ranks, and `rerank` with a reranker. See [REST API](../kb/11-rest-api.md).

## Typos and spelling in queries

Typos hurt BM25 most. A generic spell checker in front of the search is still the wrong fix: build tolerance into the search, and let the language model rewrite the query where one is involved anyway.

### What BM25 matches here

BM25 is only a scoring formula: it counts how often a term occurs, weights rare terms higher and evens out document length. A term matches only if it is identical after the analyzer has prepared it, the same way for the index and for the query. In yacRag the analyzer is the Postgres text search configuration of the chunk's language (`ts_config`, e.g. `german`, `english`, `simple`; index `chunks_bm25_<cfg>`):

| Step                | Done here         | Effect                                                      |
| ------------------- | ----------------- | ----------------------------------------------------------- |
| Lower case          | yes               | "Prüfung" = "prüfung"                                       |
| Stemming (Snowball) | yes, per language | "Prüfungen" = "Prüfung"                                     |
| Umlaut folding      | no                | "Pruefung" ≠ "Prüfung"                                      |
| Splitting compounds | no                | "Prüfungsordnung" does not match "Ordnung der Prüfung"      |
| Synonyms            | no                | "PO" ≠ "Prüfungsordnung"                                    |
| Typos               | no                | "Prüfungsordung" is a different term from "Prüfungsordnung" |

The vector list is more tolerant: the embedding model splits words into sub-word tokens and still roughly hits the meaning, so the hybrid search already catches many typos. It is, however, case-sensitive: "maus auf schoki" and "Maus auf Schoki" give clearly different vectors. With short queries and no BM25 hit, that alone can change the whole result list (compare both in the search lab).

### Why a generic spell checker can do harm

Tools like Hunspell or SymSpell with a general dictionary "correct" exactly what matters in internal documents: product and module codes, abbreviations, technical terms and names. Long German compounds are in no dictionary either. A wrong correction costs more than the original typo.

### What works better, in this order

1. **Hybrid search.** Already on: keep a vector weight above 0, so the vector list catches typos BM25 misses.
2. **Fuzzy matching in the index.** Postgres offers trigrams (`pg_trgm`); other engines have `fuzziness` or are typo-tolerant by default. Nothing is corrected, a near match counts. Not built into yacRag yet.
3. **Splitting compounds.** For German, stemming plus decompounding often helps more than any spell checker. The Postgres `german` configuration does not split compounds.
4. **Correction from your own vocabulary only.** If you correct, use a word list built from your own documents, correct only words that do not occur there, and search with both variants (original OR correction) instead of replacing the original.
5. **Rewriting by the language model.** The chat needs this step anyway, because follow-ups like "and in the master?" cannot be searched without the conversation: the model writes its own search query, and the search tool's description (Settings → Prompts → `searchTool`, `searchNoHits`) tells it to search again with corrected spelling. With a small model this costs a fraction of a cent and a few hundred milliseconds per question. For the plain search page, see the next section.

### Should a prompt correct the spelling first?

Yes, but not everywhere and not silently.

- **Chat:** already done. The model writes its own search query, and the description of the search tool tells it to search again with corrected spelling.
- **Plain search:** sending every query through a language model costs 0.5–2 s and money per search. The model also "corrects" proper names, place names and IDs that were right.
- **Better:** search normally first. Only when the hits are weak (no BM25 hit and a vector similarity below about 0.5) ask the model for a correction and show it as "Did you mean: Mousse au Chocolat?". The user's query stays unchanged, and the model is called rarely.
- **Reranker:** does not replace the correction. It only reorders the candidates the hybrid search found (step 4); if the right document is not among them, it cannot help. For "maus auf schoki" the mousse is still in the top 10 of the vector list, so there it would work.

### Decide by measuring

Collect 50 to 100 real queries, typos included, and note which document each should find ([eval/questions.example.json](../../eval/questions.example.json)). Compare hit@5 and hit@10 with `pnpm eval` with and without each step. Usually hybrid search, fuzzy matching and decompounding cover most cases.

## Check

Check quality with the same questions after every change:

| What                                         | Where                                                                                                                                                                                          |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hit rate of your test questions              | `YACRAG_URL=… YACRAG_KEY=… pnpm eval eval/questions.json` (hit@1, hit@5, MRR; `--mode chat` for the chat's sources)                                                                                    |
| Is the right passage among the hits, and why | Search page, click a hit: vector rank and similarity, BM25 rank, configuration and score                                                                                                       |
| Is the answer backed by the sources          | Chat: click each `[n]` badge                                                                                                                                                                   |
| What people think                            | Thumbs up or down under every answer, optional comment                                                                                                                                         |
| Unanswered and unhelpful questions           | Administration → Analytics (off by default; tenant admins switch it on in Settings, workspace admins per workspace or knowledge base); filters "not helpful" and "unanswered only", CSV export |
| What happened per answer                     | API log `chat.answered`: follow-up or not, number of searches and sources, `notFound`, model                                                                                                   |
| Embedding failures at query time             | Log `search.embed_failed`; the search then runs on keywords only                                                                                                                               |

## Troubleshooting

| Symptom                                                           | Cause                                                                             | Fix                                                                                         |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| "Nothing found" although the document exists                      | Wrong workspace or knowledge base selected; document archived; document `skipped` | Check the top bar and chips; open the document page for status and processing               |
| The right document is missing in the chat but found by the search | Its vector similarity is below 0.3 and it has no BM25 hit                         | Rephrase with the document's terms; check chunking; raise "Weight of BM25"                  |
| Exact terms, codes or names are not found                         | BM25 list too weak, or wrong document language                                    | Raise "Weight of BM25"; check `A14` language                                                |
| Paraphrases are not found                                         | Vector list too weak, or the dev embedder `hash`                                  | Raise "Weight of vector"; configure a real embedding model                                  |
| Typos, colloquial words or lower-case queries give poor results   | BM25 finds nothing; the vector list alone is fragile for short queries            | See [Typos and spelling in queries](#typos-and-spelling-in-queries)                         |
| A clear match in one list drops out                               | Too few guaranteed ranks                                                          | Raise "Guaranteed top ranks"                                                                |
| Hits are whole chapters or cut tables                             | Chunking does not fit the content                                                 | See [Choose and change chunking](chunking.md)                                               |
| Answers are in the wrong language                                 | No language set                                                                   | Set it in the chat system prompt or the workspace instructions                              |
| Follow-up questions find nothing                                  | No language model                                                                 | Configure `LLM_PROVIDER`; until then the previous question is searched along                |
| Right document found, but too far down                            | Hybrid order too rough                                                            | Add a reranker (step 4)                                                                     |
| The AI client answers without searching                           | Tool not enabled, or model does not call tools                                    | Enable the connector or tool; in Open WebUI use native function calling and a system prompt |
| MCP answers `403 scope_required`                                  | Service key lacks `mcp` or `search:read`                                          | Create a key with both scopes                                                               |
| MCP answers `401`                                                 | Missing, expired or revoked key                                                   | Create a new personal key under "My access & MCP"                                           |

## See also

- [Search](../kb/07-search.md)
- [Chat, research and drafts](../kb/08-chat-research-drafts.md)
- [MCP server](../kb/12-mcp.md)
- [Ingest pipeline](../kb/05-ingest-pipeline.md)
- [REST API](../kb/11-rest-api.md)
- [Glossary](../kb/glossary.md)
