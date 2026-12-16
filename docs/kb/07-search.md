---
title: Search and retrieval
summary: 'How yacRag finds chunks: workspace filter before ranking, pgvector and BM25 lists per language, Reciprocal Rank Fusion of the candidate lists, filters and the scoring returned per hit.'
tags: [yacrag, search, retrieval, rrf, pgvector]
language: en
---

# Search and retrieval

yacRag has one search path. The REST API, the MCP server, the chat and the research function all call the same service function, which calls the same retriever. There is no second search implementation (rule in [ARCHITECTURE.md](../ARCHITECTURE.md): "one search path, one wiki path, one rights path").

| Layer     | File                                                    | Role                                                                                             |
| --------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Contract  | [api.ts](../../packages/shared/src/api.ts)              | `SearchRequest`, `SearchFilters`, `SearchHit` (Zod)                                              |
| Service   | [search.ts](../../packages/services/src/search.ts)      | Rights check, query embedding, mapping to `SearchHit`                                            |
| Retriever | [retriever.ts](../../packages/db-rag/src/retriever.ts)  | One SQL query for the candidate lists (filter, vector list, BM25 lists), one for the chunk rows  |
| Fusion    | [fusion.ts](../../packages/db-rag/src/fusion.ts)        | `fuseRrf()`: RRF, weights, guaranteed top ranks; pure TypeScript, the same for every RAG backend |
| UI        | [search.tsx](../../apps/web/src/routes/_app/search.tsx) | Search page with facets and a score modal                                                        |

## Flow

1. **Allowed workspaces.** `searchableWorkspaces(principal)` returns the workspaces the caller may read. For a person they come from `memberships` in the app database (FR-IAM-07); for a service key from its binding. The local super admin gets all workspaces. A service key needs the scope `search:read`; `mcp` alone is not enough (FR-IAM-14). No allowed workspace means an empty result.
2. **Query embedding.** The query is embedded with the configured embedder. If embedding fails, the search logs `search.embed_failed` and runs on BM25 alone (FR-SEA-01).
3. **One SQL query** in the RAG database (Postgres): a shared `WHERE` clause, one vector list, one BM25 list per text search configuration in use. The candidate lists are fused by RRF in TypeScript (`fuseRrf`), then a second query loads the chunk rows of the result.
4. **Mapping.** Each row becomes a `SearchHit` with a 400-character snippet, the whole chunk text and the scoring details.

The app database and the RAG database are separate (decision D3). The allowed workspaces are therefore read first and passed as a parameter into the RAG query. There is no join across the two databases.

## Workspace filter before ranking

The workspace filter is part of the `WHERE` clause that every ranked list uses, so it applies before ranking, never afterwards (FR-SEA-04, rule 5 in ARCHITECTURE.md):

```sql
c.workspace_ids && $1::uuid[]   -- allowed workspaces
```

Filter fields are copied onto every chunk (`workspace_ids`, `source_type`, `filetype`, `document_type`, `status`, `language`, timestamp, tags) so this works in one query (FR-ATT-08). If the request names `filters.workspaceIds`, the retriever intersects them with the allowed list. A caller cannot widen access through the filter.

## Vector list (pgvector)

- Embeddings are stored as `halfvec(n)` on `chunks.embedding`. The dimension comes from `EMBEDDING_DIMENSIONS` at the first migration.
- Index: HNSW with `halfvec_cosine_ops`.
- The query orders by cosine distance (`<=>`) and takes `k` candidates.
- Before the query the retriever sets, inside a transaction:
  - `SET LOCAL hnsw.iterative_scan = relaxed_order` (pgvector 0.8 or later). The index scan continues until enough rows pass the filters.
  - `SET LOCAL hnsw.ef_search = max(100, k)`.
- `minSimilarity` (optional) drops vector hits below a cosine similarity. The chat uses 0.3; plain search uses none.

## BM25 lists (pg_textsearch)

- Every chunk has a `ts_config` derived from its language: `en` → `english`, `de` → `german` and about 30 more ([languages.ts](../../packages/shared/src/languages.ts)). Languages without a configuration use `simple` (FR-SEA-02).
- The migration creates one partial BM25 index per configuration: `chunks_bm25_<cfg> ON chunks USING bm25(content) ... WHERE ts_config = '<cfg>'`.
- At query time the retriever reads which configurations actually have chunks (`SELECT DISTINCT ts_config`, cached for one minute) and builds one ranked list per configuration.
- Score: `content <@> to_bm25query(query, 'chunks_bm25_<cfg>')`. pg_textsearch returns the score negated (smaller is better), so the list is sorted ascending and keeps only rows with a score below 0, that is, real keyword matches.
- The returned `scoring.bm25.score` is the positive value (higher is better).

## Settings of the hybrid search

The values below are an instance setting (`hybridSearch` in `GET/PUT /api/admin/settings`, page Verwaltung → Einstellungen → „Hybride Suche“, tenant admins). They apply to search, chat, research and MCP. A search request may override single values for itself (`hybrid` in the body), which the search page uses to try values out.

| Value           | Default | Range  | Effect                                                                         |
| --------------- | ------- | ------ | ------------------------------------------------------------------------------ |
| `vectorWeight`  | 1       | 0–5    | Weight of the vector list; 0 leaves it out (no embedding call)                 |
| `keywordWeight` | 1       | 0–5    | Weight of every BM25 list; 0 leaves them out                                   |
| `rrfK`          | 60      | 1–500  | RRF constant: small values favour the first ranks                              |
| `candidates`    | 40      | 10–200 | Candidates per list before fusion                                              |
| `guaranteedTop` | 2       | 0–10   | First ranks of every list that are always kept                                 |
| `minSimilarity` | 0       | 0–1    | Cosine similarity a vector hit needs; the chat always uses its own minimum 0.3 |

- Order: built-in defaults, then the stored setting, then the request (`hybridOf` in [search.ts](../../packages/services/src/search.ts)).
- At least one weight must be above 0 (400 otherwise).
- The retriever clamps every value again before it goes into the SQL; weights are bound as parameters.

## Candidates per list

`k = max(limit, candidates)`. With `candidates` 40 the chat (limit 8), MCP (10) and research (20) take 40 per list; the search page (limit 50) takes 50. Until this setting existed it was `max(limit × 4, 40)`: research took 80, the search page 200. Raise `candidates` to get that back.

## Reciprocal Rank Fusion

The SQL returns all lists combined with `UNION ALL` (chunk ID, list, rank, raw value). [fusion.ts](../../packages/db-rag/src/fusion.ts) groups them by chunk ID:

```
score(chunk) = Σ over lists  weight / (k_rrf + rank)      with k_rrf = rrfK (60), weight = vectorWeight or keywordWeight (1)
```

RRF only counts ranks, not raw scores, so vector distances and BM25 scores need no normalisation (D1, FR-SEA-01).

### The top 2 of every list are always kept

(`guaranteedTop`, default 2; the example below uses the defaults.)

The fused list is ordered like this before the limit is applied: first the chunks whose best rank in any list is at most 2, then by score; then the limit cuts.

A chunk that is rank 1 or 2 in any list (the vector list or any BM25 list) is always selected. The selected rows are then returned ordered by fused score.

Why: a clear first place in only one list lost against chunks that were mediocre in both lists. The CHANGELOG example: "Produkt X downgrade" found the downgrade section at BM25 rank 1 but only vector rank 83, and it fell out of the result. Since the fix, the best 2 of each list are always in the result.

If more chunks are guaranteed than `limit` allows (for example with several language lists and a small limit), the guaranteed ones with the highest score win.

### Worked example

Limit 4. Vector list: A, B, C, D, F (ranks 1 to 5). BM25 list: E, C, D, B, F (ranks 1 to 5). E is not among the vector candidates; A has no keyword hit.

| Chunk | Vector rank | BM25 rank | RRF score             | Guaranteed (rank ≤ 2) |
| ----- | ----------- | --------- | --------------------- | --------------------- |
| C     | 3           | 2         | 1/63 + 1/62 = 0.03200 | yes                   |
| B     | 2           | 4         | 1/62 + 1/64 = 0.03175 | yes                   |
| D     | 4           | 3         | 1/64 + 1/63 = 0.03150 | no                    |
| F     | 5           | 5         | 1/65 + 1/65 = 0.03077 | no                    |
| A     | 1           | –         | 1/61 = 0.01639        | yes                   |
| E     | –           | 1         | 1/61 = 0.01639        | yes                   |

- Pure RRF with limit 4 would return C, B, D, F. A (best by meaning) and E (best by wording) would be lost.
- With the guarantee the result is C, B, A, E (A and E tie on score). D and F drop out.
- For E, `scoring.vector` is `null`; for A, `scoring.bm25` is `null`.

## Filters

`SearchFilters` ([api.ts](../../packages/shared/src/api.ts)). All are optional and combined with AND. Values inside one array are combined with OR.

| Field           | Type                      | SQL condition on `chunks`                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `workspaceIds`  | UUID[]                    | Intersected with the allowed workspaces                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `sourceTypes`   | `SourceType`[]            | `source_type = ANY(...)`                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `sourceIds`     | string[] (connector IDs)  | `connector_id = ANY(...)`                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `kbIds`         | UUID[] (knowledge bases)  | Resolved by the service: `connector_id = ANY(<sources>)` OR, per chosen folder, `connector_id = <source> AND path LIKE '<folder>/%'` (LIKE wildcards in the folder name escaped) OR the chunk's document (or its parent) is one of the current pages of the knowledge bases' wiki spaces. A folder of a source that is in the knowledge base as a whole is dropped. Knowledge bases outside the caller's workspaces count as empty; nothing found when they hold nothing |
| `pathPrefix`    | string (max 2000)         | `path LIKE '<prefix>%'` (wildcards escaped)                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `tags`          | string[] (concept labels) | `tags && ...` (any overlap)                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `filetypes`     | `Filetype`[]              | `filetype = ANY(...)`                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `documentTypes` | string[]                  | `document_type = ANY(...)`                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `languages`     | string[] (2–3 letters)    | `language = ANY(...)`                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `status`        | `DocumentStatus`[]        | `status = ANY(...)`; default `['active']`, so archived documents are left out unless asked for (A23)                                                                                                                                                                                                                                                                                                                                                                     |
| `from`          | ISO datetime with offset  | `ts >= from`                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `to`            | ISO datetime with offset  | `ts <= to`                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

The tag filter matches the given keywords exactly (several act as OR). `GET /api/tags?connectorId=` narrows the keyword counts to one source.

## Request and response

`POST /api/search` takes a `SearchRequest`:

| Field     | Type                 | Default  |
| --------- | -------------------- | -------- |
| `query`   | string, 1–2000 chars | required |
| `filters` | `SearchFilters`      | none     |
| `limit`   | integer 1–50         | 10       |

```json
{
  "query": "Produkt X downgrade",
  "filters": { "languages": ["de"], "status": ["active"] },
  "limit": 10
}
```

The answer is `{ "hits": SearchHit[] }`, ordered by fused score.

| Field                                                                       | Meaning                                                                                                               |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `chunkId`, `documentId`                                                     | IDs of the chunk and its document                                                                                     |
| `title`                                                                     | Document title                                                                                                        |
| `snippet`                                                                   | First 400 characters of the chunk, with " …" if cut                                                                   |
| `content`                                                                   | Whole chunk text                                                                                                      |
| `score`                                                                     | Fused RRF score                                                                                                       |
| `position`                                                                  | Where the chunk sits: `headingPath`, `page`, `slide`, `rows`, `timeStart`, `timeEnd`                                  |
| `source`                                                                    | Source type, connector ID, external ID, URI, optional path                                                            |
| `workspaceIds`, `filetype`, `documentType`, `language`, `timestamp`, `tags` | Attributes copied onto the chunk                                                                                      |
| `scoring.rrf`, `scoring.rrfK`                                               | Fused score and the constant used (default 60)                                                                        |
| `scoring.vectorWeight`, `scoring.keywordWeight`                             | Weights used; a list's contribution is `weight / (rrfK + rank)`                                                       |
| `scoring.vector`                                                            | `{ rank, similarity }` (cosine similarity = 1 − distance) or `null` if not among the vector candidates                |
| `scoring.bm25`                                                              | `{ rank, score, config }` (`config` = text search configuration, e.g. `german`) or `null` if there was no keyword hit |

`scoring` and `content` were added so the UI can explain a ranking (CHANGELOG, Unreleased).

## Reranker

Optional step after the fusion (FR-SEA-05), off by default. With `RERANK_PROVIDER=http` and `RERANK_MODEL` ([Configuration](03-configuration.md)), `retrieve()` in [search.ts](../../packages/services/src/search.ts) asks the hybrid search for more candidates (3 × the limit, at least 30, at most 100), sends them with the query to the cross-encoder (`HttpReranker` in [ai.ts](../../packages/core/src/ai.ts), `POST {base}/rerank` in Cohere format), keeps the best `limit` in its order and drops hits below `RERANK_MIN_SCORE`. A hit carries its relevance in `scoring.rerank`; the search page shows it in the score modal. The reranker reads the parent section of a hierarchical chunk, like the answer model. If the call fails, the search logs `search.rerank_failed` and keeps the fused order. `rerank: false` in the request skips it for that search (the search lab compares with and without); the answer's `reranker` says whether one is configured.

Reranking applies to every caller of `retrieve()`: search page, REST, MCP, chat and research.

## Who uses the search path

| Caller                           | Call         | Limit                        | Extra                                                                                                                       |
| -------------------------------- | ------------ | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| REST `POST /api/search`          | `search()`   | from request (default 10)    | –                                                                                                                           |
| MCP tool `search`                | `search()`   | from tool input (default 10) | see [12-mcp.md](12-mcp.md)                                                                                                  |
| Chat                             | `retrieve()` | 8                            | `minSimilarity` 0.3; workspace forced to the chat's workspace; see [08-chat-research-drafts.md](08-chat-research-drafts.md) |
| Research (MCP `research`, tasks) | `retrieve()` | 20                           | –                                                                                                                           |

All of them go through `searchableWorkspaces()`, so rights are checked the same way everywhere.

## Search page in the web app

[search.tsx](../../apps/web/src/routes/_app/search.tsx) (route `/search`):

- Sends `POST /api/search` with `limit: 50`.
- Facets: source, document type, tags, file type, language, modified (any time, last 30 days, last 12 months) and status (default `active`). Facet counts and the search are limited to the workspace chosen in the top bar.
- Filter state lives in the URL (`q`, `src`, `dt`, `tag`, `ft`, `lang`, `since`, `st`).
- Query words are highlighted in the snippets.
- Clicking a hit opens a modal with the whole chunk and the scores: total RRF, vector rank and cosine similarity, BM25 rank, configuration and score, and each list's share of the total.
- „Feineinstellung“ (workspace and tenant admins): sliders for the values of the hybrid search. The search runs again with them (`hybrid` in the request, only for this person). Each hit shows its rank against the default result (▲/▼, „neu“), the hit count line how many default hits dropped out. Tenant admins save the values as the new default; „Zurücksetzen“ returns to the stored setting. „Labor“ opens the search lab with the same query.

## Search lab

[search-lab.tsx](../../apps/web/src/routes/_app/search-lab.tsx) (route `/search-lab?q=`, workspace and tenant admins) runs one query with two to four settings of the hybrid search side by side, each as its own `POST /api/search` with the full `hybrid` values, 20 hits, status `active`, workspace of the top bar.

- The lab starts with two columns: the stored default (A) and BM25 weight doubled (B). „+ Spalte“ adds C (vector weight doubled) and D (the default), up to four; × removes any column but A while more than two are left. The columns of the last session stay in the browser (`localStorage`, `kb.searchLab.columns`).
- Each column shows its six sliders always, in two lines of three (`HybridFields compact`: short label, slider, value; values off the default in the accent color; an ⓘ per slider shows the full label, hint and default as a tooltip on hover or focus). A change searches again after 300 ms.
- A is the reference: hits in the other columns show their move against A (▲/▼, „neu“), the count line how many of the top 8 equal those of A.
- A dashed line marks the 8th hit: as far as one chat search reads. „Wie der Chat“ searches like the chat: 8 hits and a minimum similarity of at least 0.30.
- Each hit shows its vector similarity („Ähnl. 0,52“, the value the minimum similarity cuts; „nur BM25“ for BM25-only hits) next to the RRF score, which sets the order but is no similarity. The count line has an ⓘ for both (`InfoTip`, [info-tip.tsx](../../apps/web/src/components/info-tip.tsx)).
- Each hit shows the first 6 characters of its document and chunk ID (`d … · c …`, full IDs in the tooltip), so two chunks of one document are told apart.
- „Reranker“ in each column header turns the reranker on or off for that column (`rerank: false`, stored in `kb.searchLab.rerank`); disabled when none is configured. Reranked hits show their rerank score next to the RRF score.
- Hovering a hit marks the same chunk in the other columns. A click opens the score modal of the search page ([search-hit.tsx](../../apps/web/src/components/search-hit.tsx)).
- „Standard laden“ resets a column to the stored setting. Tenant admins save any column as the new default (disk icon) and reset the stored default to the built-in values („Werkseinstellung“, `HYBRID_DEFAULTS`); both ask first and list each value that changes (`HybridChanges`).

## Related

- Ingest, chunking and language detection: [05-ingest-pipeline.md](05-ingest-pipeline.md)
- Tables `documents` and `chunks`: [04-data-model.md](04-data-model.md)
- Memberships, service keys and scopes: [10-auth-and-permissions.md](10-auth-and-permissions.md)
