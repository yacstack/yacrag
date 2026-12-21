---
title: Ingest pipeline
summary: How a document travels from a source into the search index - sync run, lock, cursor, fetch, version check, extraction, OCR, attributes, chunking, embeddings, tagging, storage, deletes and limits.
tags: [yacrag, ingest, pipeline, chunking, embeddings]
language: en
---

# Ingest pipeline

Every document in the index, whatever its source, goes through the same steps: fetch, extract text, OCR for images, standard attributes, chunking, embeddings, tagging, and one database write. The connectors only list and fetch; the core contains no source-specific logic (FR-CON-01).

Main code:

| Part                                             | File                                                       |
| ------------------------------------------------ | ---------------------------------------------------------- |
| Sync run and ingest job                          | [jobs.ts](../../apps/worker/src/jobs.ts)                   |
| Connector build, pipeline context, one document  | [indexer.ts](../../apps/worker/src/indexer.ts)             |
| Pipeline (raw document to attributes and chunks) | [pipeline.ts](../../packages/core/src/pipeline.ts)         |
| File type and language detection                 | [detect.ts](../../packages/core/src/detect.ts)             |
| File validation (block rules)                    | [validate.ts](../../packages/core/src/validate.ts)         |
| Extractors                                       | [extract.ts](../../packages/core/src/extract.ts)           |
| Extraction threads                               | [extract-pool.ts](../../packages/core/src/extract-pool.ts) |
| Chunking                                         | [chunk.ts](../../packages/core/src/chunk.ts)               |
| Embeddings, LLM, OCR, tagger, summary            | [ai.ts](../../packages/core/src/ai.ts)                     |
| Size and ZIP limits                              | [limits.ts](../../packages/core/src/limits.ts)             |
| Document store (RAG DB)                          | [documents.ts](../../packages/db-rag/src/documents.ts)     |
| Sync state, lock, cursor                         | [state.ts](../../packages/db-rag/src/state.ts)             |
| Standard attributes A01-A25                      | [document.ts](../../packages/shared/src/document.ts)       |

For the connectors themselves see [06-connectors.md](06-connectors.md). For the queues and schedules see [14-worker-and-jobs.md](14-worker-and-jobs.md).

## Two ways in

| Way                    | Queue    | Used by                                                               |
| ---------------------- | -------- | --------------------------------------------------------------------- |
| Sync run               | `sync`   | Every configured source on its schedule, manual syncs, re-tag tasks   |
| Single-document ingest | `ingest` | Wiki save/delete, push API, sync agent uploads (FR-WIK-06, FR-CON-16) |

Both end in the same function, `Indexer.indexOne`, which fetches the document, runs `processDocument` and stores the result.

## Flow of a sync run

```mermaid
flowchart TD
  A[sync job for connector] --> B{pg_try_advisory_lock}
  B -- busy --> S[sync_state: skipped_runs + 1<br/>'übersprungen, Lauf aktiv']
  B -- free --> C[sync_state = running, new sync_runs row]
  C --> D[Load connector config, decrypt secrets, build connector]
  D --> E[Read cursor and known versions of this source]
  E --> F[listChanges cursor]
  F --> G{event}
  G -- cursor --> F
  G -- delete --> H[delete document in own transaction] --> F
  G -- upsert --> I{same version as stored<br/>and not forced?}
  I -- yes --> F
  I -- no --> J[fetchDocument]
  J --> K[processDocument:<br/>detect, extract/OCR, attributes,<br/>chunk, embed, tag]
  K --> L[one transaction:<br/>document + tags + chunks]
  L --> F
  F -- end of listing --> M{full listing?}
  M -- yes --> N[delete documents not seen]
  M -- no --> O
  N --> O[store cursor, finish run, release lock]
  D -. SourceUnreachableError .-> U[status unreachable or reauth_required<br/>nothing deleted]
```

### 1. Lock per connector

A run first takes a Postgres session advisory lock `pg_try_advisory_lock(hashtext('kb_sync_<connectorId>'))` on a dedicated connection (FR-CON-14). If another run holds it, the job ends at once and `sync_state.skipped_runs` goes up with the message "übersprungen, Lauf aktiv". The lock covers scheduled runs, manual runs and task runs alike, also across several worker instances.

A run that hangs is aborted after `SYNC_TIMEOUT_SECONDS - 60` seconds (2 hours minus one minute) by an `AbortController`; the queue expires the job after 2 hours (FR-CON-15). Runs left as `running` by a dead worker are set to `error` ("Lauf abgebrochen (Worker beendet oder neu gestartet)") by the next `sync-tick`, but only after it could take their lock.

### 2. Cursor and delta

Each connector declares a mode:

| Mode       | Meaning                                                                          | Connectors                                        |
| ---------- | -------------------------------------------------------------------------------- | ------------------------------------------------- |
| `snapshot` | Every run lists everything. What is not listed after a complete run was deleted. | folder, git, s3, bookstack, web, wiki, api, agent |
| `delta`    | The source reports changes and deletions itself since a cursor.                  | sharepoint (Graph delta)                          |

A run is "full" when the job says `full: true` (manual full resync) or the connector is `snapshot`. A full run starts with cursor `null`; a delta run reads the cursor from `sync_state.cursor`. Connectors emit `cursor` events (Git: commit SHA, SharePoint: JSON of one deltaLink per drive). The worker stores the last cursor at the end of a successful run (FR-CON-11).

Note: [ARCHITECTURE.md](../ARCHITECTURE.md) says documents, chunks and cursor are written in one transaction. In the code each document has its own transaction, and the cursor is written once at the end of the run on the lock connection (`setCursor(lock, …)` in [jobs.ts](../../apps/worker/src/jobs.ts)). A run that breaks off keeps the documents it already stored and restarts from the old cursor.

### 3. Version check ("unchanged")

Before the run the worker loads `external_id → version` of all documents of the source. For each `upsert` event it compares the listed `version` with the stored one. If they are equal and the run is not forced, the document is skipped without fetching. Only runs with `trigger: 'task'` (re-tag) are forced.

The stored `version` (A02) is what `fetchDocument` returned:

| Source        | Listed version                                               | Stored version                      |
| ------------- | ------------------------------------------------------------ | ----------------------------------- |
| git           | blob SHA                                                     | blob SHA                            |
| s3            | ETag (images with sidecar: `<etag>+<sidecar etag>`)          | ETag                                |
| bookstack     | `updated_at#revision_count`                                  | same                                |
| sharepoint    | `cTag` or `eTag`                                             | same                                |
| web (crawl)   | ETag, trusted Last-Modified, or SHA-1 of main content        | same                                |
| web (sitemap) | `<lastmod>` from the sitemap                                 | ETag, Last-Modified or content hash |
| folder        | `<size>-<mtime>`                                             | SHA-1 of the file                   |
| wiki          | page version number                                          | same                                |
| api, agent    | S3 ETag of the stored file (or `version` from push metadata) | same                                |

Note: The README and FR-ING-05 say documents with an unchanged hash are not embedded again. The code compares versions, not hashes. Where listed and stored versions have different formats (folder, web in sitemap mode, S3 images with a sidecar), they never match, so those documents are fetched and processed again on every run. `contentHash` (A24) is stored (SHA-256 of the extracted text, or of the raw body if there is no text) but is not used to skip work. The helper `rawHash` in [pipeline.ts](../../packages/core/src/pipeline.ts) is unused.

### 4. Fetch

`fetchDocument(ref)` returns a `RawDocument`: `externalId`, `uri` (opens the original, A08), `path`, `name`, `body` (bytes), optional `mimeType`, `title`, `version`, `timestamp`, `createdAt`, `author`, `modifiedBy`, `sourceTags`, `metatags`. S3 sources may add `sidecar` (the existing OCR sidecar of an image). Connectors enforce the size limit while reading (see [Limits](#limits)).

### 5. File validation and language

Every file passes `validateFile` ([validate.ts](../../packages/core/src/validate.ts)) before anything parses it. **A file with any finding is blocked**: it is stored as a document row with `processing_status = blocked` and the reason as message, without text, chunks, summary or tags; no language model, OCR or embedding sees it. There is no "clean up and import anyway". In the worker the check runs in the extraction threads (`ExtractPool.validate`), like the extraction itself.

The real type comes from the content, never from the name: [`file-type`](https://github.com/sindresorhus/file-type) reads the magic bytes and, for Office files, the content types inside the ZIP (A05). Content that reads as text (no NUL byte, under 1 % other control characters in the first 64 KB) is text, even if it starts with a short magic number like `BM` or `MZ` (a CSV with „BMW" in the first cell). Text becomes `md`, `txt`, `html` or `csv` by extension, then by the declared type, then `html` if it starts with `<!doctype html` or `<html`, else `txt`. Known types: `pdf docx xlsx pptx md html txt csv png jpg gif webp mp3 mp4 other`; `m4a` and `mov` count as `mp4`.

| Finding                                   | Blocked when                                                                                                                           |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `type.mismatch`                           | The extension names another type than the content (`.pdf` that is a PNG, `.txt` that is a GIF); text types agree with each other       |
| `type.mismatch_mime`                      | The declared MIME type names another type than the content. Generic types (`application/octet-stream` …) and unknown ones are no claim |
| `type.svg`                                | `.svg` / `.svgz`, or text that starts like an SVG document                                                                             |
| `type.executable`, `type.archive`         | Executables (`exe`, `elf`, `msi`, `apk`, `jar` …), archives (`zip`, `rar`, `7z`, `gz` …)                                               |
| `type.unsupported`, `type.unknown_binary` | Any other binary type, or binary content without a known signature                                                                     |
| `text.encoding`                           | UTF-16 text (BOM `FF FE` / `FE FF`)                                                                                                    |
| `office.macros`                           | Macro-enabled Office files (`docm`, `xlsm`, `pptm` …), also when renamed to `.docx`                                                    |
| `office.encrypted`, `office.legacy`       | Password-protected OOXML (a CFB container with `EncryptedPackage`), legacy `doc`/`xls`/`ppt`/`msg`                                     |
| `zip.unsafe`                              | A ZIP over the [limits](#limits) or broken; checked before `file-type` opens it                                                        |
| `pdf.encrypted`                           | A `/Encrypt` entry (also written with `#xx` escapes), i.e. any password or permission protection                                       |
| `pdf.trailing_data`, `pdf.malformed`      | More than 32 bytes after the last `%%EOF` (e.g. a ZIP appended to the PDF), or no `%%EOF` at all                                       |

The stored `mimeType` (A15) is the type found in the content; the original is served with it (`GET /api/documents/:id/file`). A blocked document has `hasFile: false`, and its file is never served (`404 blocked_file`), even where the platform still holds the upload. With `keepCopy`, only clean files are copied; a file that turns blocked loses its older copy. A blocked file stays blocked until its version changes, because the sync skips unchanged versions.

`detectLanguage` runs `franc` on the first 5000 characters and maps ISO 639-3 to ISO 639-1 (about 40 languages). Under 20 non-blank characters or an unknown code gives `und` (FR-ING-04, A14). For an image the language comes from the text OCR found in it, not from the whole sidecar, whose German headings and image description would otherwise make every image German.

The detected language goes into the prompts for keywords and the summary as an explicit line ("Antworte auf Englisch.", `answerLanguage` in [ai.ts](../../packages/core/src/ai.ts)), so an English document gets English keywords and an English summary even though the prompt frame is German. With `und` the line is left out. The OCR prompt asks for the image description in the language of the text in the image.

## Extraction

| File type    | Extractor (`extractor` value)        | Sections and metadata                                                                                                                                                              |
| ------------ | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `md`         | `markdown`                           | Frontmatter (YAML) → metatags and mapping; blocks with heading path; `[[wikilinks]]` and Markdown links as references; inline `#tags`; title from frontmatter or first `#` heading |
| `txt`        | `text`                               | Paragraphs split at blank lines                                                                                                                                                    |
| `html`       | `html`                               | `<main>`, else `<article>`, else the page, converted to Markdown (`node-html-markdown`, without `script style nav footer noscript`); `<meta>` and `<title>` as metatags            |
| `pdf`        | `unpdf`                              | Paragraphs per page (`page` set); PDF info fields as metatags; `Title`, `Keywords`                                                                                                 |
| `docx`       | `mammoth`                            | HTML → Markdown → blocks; `docProps/core.xml` properties                                                                                                                           |
| `pptx`       | `pptx`                               | One section per slide (`slide` set)                                                                                                                                                |
| `xlsx`       | `xlsx`                               | One section per row with sheet name and row number; first row is the table header                                                                                                  |
| `csv`        | `csv`                                | One section per row; `;` or `,` detected; first row is the header                                                                                                                  |
| images       | `ocr:<engine>` or `sidecar:<engine>` | See OCR below                                                                                                                                                                      |
| `mp3`, `mp4` | `transcription:<model>` or `none`    | Transcript, one section per segment with `timeStart`/`timeEnd` (see Transcription below); without `TRANSCRIPTION_PROVIDER` no text                                                 |
| `other`      | `none`                               | No text                                                                                                                                                                            |

In `html` and `docx`, an image becomes its alt text (`[Bild: …]`, `imageAltText` in [extract.ts](../../packages/core/src/extract.ts)) or nothing if it has no alt text. The alt text is untrusted: Markdown and HTML characters and table pipes are removed, it is cut at 200 characters, and the brackets are escaped so that text right after the image cannot turn the marker into a link. This also applies inside table cells and links. Image links are never kept: relative paths of web pages and Moodle (`@@PLUGINFILE@@/…`) would point nowhere in the platform. Documents imported before this change keep their image links until they are re-indexed; the web app shows such an image as "Bild ignoriert" when it cannot load.

The HTML, XML and link scanners are linear on purpose (`scan.ts`, `markdown.ts`), because the input is untrusted (ReDoS hardening, tests in `packages/core/test/hardening.test.ts`). Office files pass the ZIP check before any extractor opens them.

There is no OCR step for scanned PDFs: a PDF without a text layer ends as `skipped` with "Kein Text erkannt".

### Transcription

Audio and video (`mp3`, `mp4`) are transcribed when `TRANSCRIPTION_PROVIDER` is set ([03-configuration.md](03-configuration.md)). `HttpTranscriber` in [ai.ts](../../packages/core/src/ai.ts) posts the file to `POST {TRANSCRIPTION_BASE_URL}/audio/transcriptions` (OpenAI format, so OpenAI, LiteLLM and faster-whisper servers work) with `response_format=verbose_json` and segment timestamps. A model that refuses that format (`gpt-4o-transcribe`) is asked again with `json`; its transcript then has no time ranges and is chunked by sentences.

- Each segment becomes a section with `timeStart` and `timeEnd`; the document text has one line per segment, `[mm:ss] text`. `auto` chunking picks `time` for media, so a hit cites the time range of the passage.
- The worker stores every transcript in the platform's S3 under `transcripts/<sha256 of the file>-<model>.json`. Indexing the same recording again (re-index, new chunking, the same file in another source) reads it from there and does not call the model again. A new model transcribes again.
- The file goes to the model as it is, so the provider's limit applies (OpenAI and whisper behind LiteLLM: 25 MB, the same as the upload limit). A larger file from a source with a higher `MAX_DOCUMENT_MB` fails with the provider's HTTP error.
- Without a transcriber, or when the transcript is empty, the document ends as `skipped` with "Kein Transkript vorhanden". A failed call fails the document; the next sync tries again.

### Extraction threads

In the worker, text extraction runs in a pool of worker threads (`ExtractPool`, [extract-pool.ts](../../packages/core/src/extract-pool.ts)). A crafted file can at most use up one thread's heap or time. Then that thread is terminated, the document fails, and the next document gets a fresh thread. The worker's event loop stays free.

| Setting                   | Default | Range     | Effect                                                    |
| ------------------------- | ------- | --------- | --------------------------------------------------------- |
| `EXTRACT_WORKERS`         | 2       | 0-16      | Threads; `0` runs extraction in the worker process itself |
| `EXTRACT_TIMEOUT_SECONDS` | 120     | 5-3600    | Time per document, then the thread is killed              |
| `EXTRACT_MEMORY_MB`       | 1024    | 128-16384 | `maxOldGenerationSizeMb` of each thread (stack 4 MB)      |

More requests than threads wait in a queue. The threads run the same bundle as the worker (`apps/worker/dist/main.js`), started with a flag in `workerData` ([main.ts](../../apps/worker/src/main.ts)), so the image needs no second entry file. OCR and LLM calls run in the main thread.

## OCR, image descriptions and sidecars

Images (`png jpg gif webp`) do not go through the extractors. `imageText` in [pipeline.ts](../../packages/core/src/pipeline.ts) does this:

1. If the connector delivered an existing sidecar and its frontmatter has `derivedFromVersion` equal to the image version, or `edited: true` (corrected by a person), the sidecar body is the text. No OCR runs.
2. Otherwise the OCR engine runs. `createOcr` ([ai.ts](../../packages/core/src/ai.ts)) returns `VisionOcr` when `OCR_PROVIDER=vision` and `LLM_PROVIDER` is not `none`; the model is `VISION_MODEL`, else `LLM_MODEL`. It asks for the literal text and a 1-3 sentence description (FR-MED-06); the instruction is the setting `prompts.ocr`, the answer format is fixed ([08-chat-research-drafts.md](08-chat-research-drafts.md#prompts-as-settings)). In all other cases `NoOcr` returns no text.
3. A new sidecar is built: frontmatter `derivedFrom`, `derivedFromVersion`, `ocrEngine`, `ocrAt`, `edited: false` (FR-MED-02), body `## Text` (or "_Kein Text erkannt._", FR-MED-05) and `## Bildbeschreibung` if there is a description.
4. If the connector can write sidecars, it stores it. Only the S3 connector has `writeSidecar`: it writes `<key>.md` next to the image (FR-MED-01). If the existing sidecar has `edited: true`, the new OCR goes to `<key>.ocr-neu.md` instead.

The sidecar body is the document text and is chunked like any other text. The S3 connector does not list sidecar files (`*.png.md` and so on) as documents of their own (FR-MED-03); it folds the sidecar ETag into the image version so a corrected sidecar triggers a re-index. EXIF is never read (FR-ATT-09).

## Standard attributes and frontmatter mapping

`processDocument` builds `DocumentAttributes` ([document.ts](../../packages/shared/src/document.ts)). The names are the same in the database, frontmatter, REST and MCP (FR-ATT).

| No. | Attribute      | How the pipeline sets it                                                                                                            |
| --- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| A01 | `author`       | From the source; else mapped `author`/`authors`                                                                                     |
| A02 | `version`      | From the source                                                                                                                     |
| A03 | `timestamp`    | From the source; else time of indexing                                                                                              |
| A04 | `references`   | Links found by the extractor (`wikilink`, `link`)                                                                                   |
| A05 | `filetype`     | `detectFiletype`                                                                                                                    |
| A06 | `tags`         | Source tags plus AI keywords (see below)                                                                                            |
| A07 | `keywords`     | Mapped `keywords` plus extractor keywords, max 50                                                                                   |
| A08 | `source`       | `type`, connector `id`, `externalId`, `uri`, `path`                                                                                 |
| A09 | `metatags`     | Extractor metadata plus source metadata, without blocked keys, values cut at 2000 characters                                        |
| A10 | `id`           | New UUID; an existing row keeps its ID                                                                                              |
| A11 | `parentId`     | Always `null` in the current pipeline                                                                                               |
| A12 | `title`        | Mapped `title`, else source title, else extracted title, else file name; max 500                                                    |
| A13 | `summary`      | Mapped `summary`/`description`, else LLM summary (2-3 sentences), else the first 300 characters                                     |
| A14 | `language`     | Mapped `language`/`lang` if two letters, else detected                                                                              |
| A15 | `mimeType`     | Found in the content by the file validation, never the type the source declared                                                     |
| A16 | `modifiedBy`   | From the source                                                                                                                     |
| A17 | `owner`        | Mapped `owner`                                                                                                                      |
| A18 | `createdAt`    | From the source                                                                                                                     |
| A19 | `indexedAt`    | Time of indexing                                                                                                                    |
| A20 | `validUntil`   | Mapped `validUntil`/`valid_until`/`gültig bis`; `YYYY-MM-DD` or `DD.MM.YYYY`                                                        |
| A21 | `workspaceIds` | Workspaces of the source                                                                                                            |
| A22 | `documentType` | Mapped `documentType`/`type` if in the instance list, else LLM classification from the list, else `Sonstiges` (also without an LLM) |
| A23 | `status`       | Mapped `status` if `active`, `draft` or `archived`, else `active`                                                                   |
| A24 | `contentHash`  | SHA-256 of the text (or raw body)                                                                                                   |
| A25 | `chunking`     | Strategy, `size`/`overlap`/`unit`, `chosenBy`                                                                                       |

The default mapping (`DEFAULT_MAPPING` in [pipeline.ts](../../packages/core/src/pipeline.ts)) applies to frontmatter keys first, then to metatags:

| Key in frontmatter or metatags            | Attribute               |
| ----------------------------------------- | ----------------------- |
| `title`                                   | `title`                 |
| `tags`                                    | `tags` (as source tags) |
| `keywords`                                | `keywords`              |
| `owner`                                   | `owner`                 |
| `author`, `authors`                       | `author`                |
| `validUntil`, `valid_until`, `gültig bis` | `validUntil`            |
| `documentType`, `type`                    | `documentType`          |
| `status`                                  | `status`                |
| `summary`, `description`                  | `summary`               |
| `language`, `lang`                        | `language`              |

The instance settings (Administration, `AdminService.settings()` in [admin.ts](../../packages/services/src/admin.ts)) add `documentTypes` (allowed A22 values; labels per UI language in `documentTypeLabels` are display only and never reach the pipeline) and `metatagBlocklist` (keys never stored, case-insensitive, FR-ATT-09).

Note: The pipeline also merges a per-source mapping from `config.mapping` (FR-ATT-02). But none of the config schemas in [connector-config.ts](../../packages/shared/src/connector-config.ts) has a `mapping` field, and unknown keys are dropped on save. So only the default mapping applies today.

Note: The default document type list in `SETTINGS_DEFAULTS` (`Richtlinie, Prozess, Anleitung, Protokoll, Vertrag, Präsentation, Bericht, Sonstiges`) differs from the PRD start list (A22) and from `DEFAULT_DOCUMENT_TYPES` in `packages/shared/src/enums.ts`. The pipeline uses the settings list.

Manual changes (FR-ATT-03, FR-ATT-10) are kept in the `manual` column. On every re-import `title`, `summary`, `language`, `owner`, `validUntil`, `keywords`, `documentType`, `status`, `tags` and `chunking` from `manual` win over the new values.

## Chunking

Strategies (FR-ING-02), implemented in [chunk.ts](../../packages/core/src/chunk.ts). The chunking editor in the web app shows readable names, explains the chosen strategy (what it does, what it suits, which parameters count) and has a collapsible overview of all strategies ([chunking-info.tsx](../../apps/web/src/components/admin/chunking-info.tsx)); keep those texts in step with this table.

| Strategy       | What it does                                                                                                                                                         | Fallback                                     |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `auto`         | Picks a strategy by file type (below)                                                                                                                                | -                                            |
| `structure`    | Groups blocks with the same heading path (and page); packs them up to `size`; long blocks split at sentences; heading path `A › B` is put in front of the chunk text | `fixed` if there are no sections             |
| `fixed`        | Windows of `size` with `overlap`, cut at a space where possible                                                                                                      | -                                            |
| `sentence`     | Packs sentences up to `size`                                                                                                                                         | -                                            |
| `semantic`     | Embeds every sentence; starts a new chunk when `1 - cosine` to the previous sentence exceeds `threshold`, or at `size`                                               | `sentence` with fewer than 3 sentences       |
| `page`         | One chunk per page or slide; a page over `2 × size` is windowed and keeps its page number                                                                            | `fixed` if there are no pages                |
| `table`        | Packs rows up to `size`, repeats the header row in every chunk, never mixes sheets                                                                                   | `structure` if there are no rows             |
| `time`         | Groups timed sections into spans of `seconds`                                                                                                                        | `sentence` if there are no time stamps       |
| `whole`        | The whole text as one chunk                                                                                                                                          | `fixed` if longer than `max(4 × size, 8000)` |
| `hierarchical` | Parents: `structure` chunks of `4 × size`; children: windows of `size` inside each parent. The parent text is stored as the chunk `context` for answers              | -                                            |

Defaults (`DEFAULT_PARAMS`): `size` 1500, `overlap` 200, `unit` `chars`, `threshold` 0.25, `seconds` 60. With `unit: tokens`, one token counts as 4 characters. Validation (FR-ING-02c): size at least 100 characters or 25 tokens, overlap from 0 to below size, `semantic` threshold between 0 and 1, `time` at least 5 seconds. Invalid parameters make the document fail with "Chunking <strategy>: <reason>".

How `auto` resolves (`DEFAULT_AUTO_MAP`, FR-ING-02a):

| File type                   | Strategy                                             |
| --------------------------- | ---------------------------------------------------- |
| `md`, `html`, `docx`        | `structure`                                          |
| `pdf`                       | `structure`; `page` if no section has a heading path |
| `pptx`                      | `page`                                               |
| `xlsx`, `csv`               | `table`                                              |
| `mp3`, `mp4`                | `time`                                               |
| `png`, `jpg`, `gif`, `webp` | `whole`                                              |
| `txt`, `other`              | `sentence`                                           |

### Where the strategy is chosen

`chooseChunking` applies four levels; a later level overrides an earlier one (FR-ING-02b):

1. Instance default: `chunking` in the instance settings.
2. Source: `chunking` of the connector.
3. Rule: the first entry in the connector's `chunkingRules` whose `match.filetype` and `match.pathGlob` (with `*`, `**`, `?`) fit the document.
4. Document: a chunking set by hand on the document.

A25 `chosenBy` records the level: `auto` (nothing set, or the instance default is `auto`), `instance`, `source`, `rule` or `document`. A source or rule that sets `strategy: auto` keeps `source` or `rule`.

Note: The worker never passes a document-level chunking or a per-tenant `autoMap` into the pipeline (`documentChunking` and `autoMap` are not set in [indexer.ts](../../apps/worker/src/indexer.ts)). A chunking patched on a document is stored in `manual` and shown as A25, but chunks are still built with the source, rule or instance choice. The `auto` map cannot be changed per tenant yet.

Changing a strategy does not re-chunk existing documents by itself (FR-ING-02d is not implemented as a separate job). Documents get the new chunking when they are processed again: a changed version, a source whose versions never match (see above), or a forced run from a re-tag task.

Every chunk keeps its position for citations (FR-ING-02e): `headingPath`, `page`, `slide`, `rows` or `timeStart`/`timeEnd`.

## Embeddings

`createEmbedder` in [ai.ts](../../packages/core/src/ai.ts):

| `EMBEDDING_PROVIDER` | Embedder                                                                                                   |
| -------------------- | ---------------------------------------------------------------------------------------------------------- |
| `openai`             | Vercel AI SDK, OpenAI, `EMBEDDING_MODEL` (default `text-embedding-3-small`), optional `EMBEDDING_BASE_URL` |
| `openai-compatible`  | Any OpenAI-compatible endpoint, `EMBEDDING_BASE_URL` (default `http://localhost:11434/v1`)                 |
| `hash`               | Feature hashing, model name `hash-dev`; development only, refused on `staging` and `productive`            |

Texts are sent in batches of 64 with up to 3 retries. Every vector must have `EMBEDDING_DIMENSIONS` (default 1536) values, otherwise the document fails. Each chunk stores its vector as `halfvec` and the model name in `embedding_model`.

**Reuse.** Before processing, the indexer loads the document's stored chunk vectors made with the current `EMBEDDING_MODEL`, keyed by chunk text (`DocumentStore.embeddingsOf`). `embedReusing` in [pipeline.ts](../../packages/core/src/pipeline.ts) takes those for chunks whose text is unchanged and sends only new or changed chunks to the embedding API. So a document that is processed again (changed page, version formats that never match) costs embeddings only for what changed. Vectors of another model are never reused; a model change re-embeds everything. The `semantic` strategy embeds every sentence once more during chunking. See [03-configuration.md](03-configuration.md).

## Tagging with keywords

Tags are free keywords; there is no controlled vocabulary any more. `KeywordTagger` ([ai.ts](../../packages/core/src/ai.ts)):

1. Source tags (frontmatter `tags`, inline `#tags`, SharePoint and BookStack tags, push metadata `tags`) are kept as they are (`cleanTag`: no leading `#`, quotes or list marks, at most 60 characters). Origin `source`.
2. If an LLM is configured, it adds up to 5 keywords (1–3 words) that are a main topic of the document (title and first 6000 characters). The prompt lists up to 150 tags already used in the source's workspaces, so the model reuses their spelling. The instruction is the setting `prompts.keywords`; the limit and the one-per-line format are appended by the code. `parseKeywords` maps a keyword to an existing tag when they differ only in case or accents. Origin `auto`. If the call fails, the source tags stand.
3. Without an LLM only the source tags remain.

Tags set by hand (origin `manual`) survive re-tagging because they live in `manual`. "Re-tag everything" on the keywords page runs a forced sync of every source (`retag` task), which assigns keywords and document types anew.

## Writing to the RAG database

`DocumentStore.upsert` ([documents.ts](../../packages/db-rag/src/documents.ts)) runs inside one transaction per document:

1. `SELECT … FOR UPDATE` the existing row by `(connector_id, external_id)` and read `manual`.
2. `INSERT … ON CONFLICT (connector_id, external_id) DO UPDATE` the `documents` row with all attributes, `manual`, and the processing data: `processing_status` (`indexed` or `skipped`), `processing_message`, `extractor`, `embedding_model`, `chunk_count`.
3. Replace `document_tags`.
4. Replace `chunks`, each with content, context, position, language, text search config (`ts_config` by language) and the copied filter fields (`workspace_ids`, `connector_id`, `source_type`, `path`, `filetype`, `document_type`, `status`, `ts`, `tags`) so search can filter before ranking (FR-SEA-04).

Processing data is never part of REST or MCP payloads (FR-ATT-01a). See [04-data-model.md](04-data-model.md).

## Deletes

- **Delta sources** (SharePoint) send `delete` events; the worker deletes the document in its own transaction.
- **Snapshot sources and full runs**: after a complete listing, every stored document of the source that was not listed is deleted.
- **Ingest jobs** with `op: 'delete'` (wiki page deleted, push `DELETE`, agent `DELETE`) delete one document.

A delete removes the `documents` row; chunks, tags and child documents go with it through `ON DELETE CASCADE`.

### Unreachable is not a delete

Connectors throw `SourceUnreachableError` when the source cannot be reached: missing folder, S3 listing error, Git clone/fetch error, network failure after retries, HTTP error on an API call (FR-CON-09). The run then ends with status `unreachable` (or `reauth_required` when the error is 401/403 or an invalid Graph grant), and no delete sweep runs because the listing was not complete. Such a run is not retried; the next schedule tries again.

A connector can also emit `keep` for a document it could not check in this run. The worker counts it as seen, so the delete sweep leaves it alone, and does not re-index it. The web crawl uses this for pages that fail with a timeout, network error, 5xx or size limit; only 404 and 410 count as deleted. Pages beyond `maxPages` are not listed and are deleted.

## Status of a document and of a run

| Outcome                                           | Where it shows                                                                            | Counted as              |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------- |
| Indexed                                           | `documents.processing_status = indexed`                                                   | `added` or `updated`    |
| No text, no chunks                                | Document stored with `processing_status = skipped`; processing log `warn`                 | not counted (`skipped`) |
| Blocked by the file validation                    | Document stored with `processing_status = blocked` and the reason; processing log `warn`  | not counted (`blocked`) |
| Error (fetch, extraction, too large, embedding …) | Processing log `error` with the message (max 1000 characters); no document row is written | `failed`                |
| Unchanged version                                 | nothing                                                                                   | `checked` only          |

One failed document never stops the run. A run that had failures finishes as `ok` with the message "N Dokument(e) fehlgeschlagen, siehe Verarbeitungslog".

Sync state per connector (`sync_state`): `status` (`running`, `ok`, `unreachable`, `reauth_required`, `error`), `started_at`, `finished_at`, counters `added`, `updated`, `deleted`, `failed`, `checked`, `expected` (documents before a full run, as a size estimate), `skipped_runs`, `message`. Progress is written at most every 2 seconds. Every run also gets a row in `sync_runs`. The admin detail page shows the last 20 runs and the last 100 processing log lines (`processing_log`: time, external ID, level, message).

## Limits

| Limit                  | Value                                                                                                        | Where                                                                                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Document size          | `MAX_DOCUMENT_MB`, default 25, range 1-1024                                                                  | Connectors stop reading at the limit (`readFileLimited`, `readBodyLimited`, `collectLimited`); the pipeline refuses larger bodies before extraction (`DocumentTooLargeError`) |
| Push and agent upload  | 25 MB fixed (`PUSH_MAX_BYTES`), HTTP body limit 26 MB, `413 too_large`                                       | [routes-content.ts](../../apps/api/src/routes-content.ts)                                                                                                                     |
| ZIP entries            | 10,000                                                                                                       | `checkZip` in [limits.ts](../../packages/core/src/limits.ts)                                                                                                                  |
| ZIP unpacked size      | 200 MB in total                                                                                              | same                                                                                                                                                                          |
| ZIP ratio              | 100:1 for entries of 5 MB or more; every entry is also inflated once with an output cap of its declared size | same                                                                                                                                                                          |
| Office properties      | first 256 KiB of `core.xml`, 200 tags                                                                        | `corePropsOf` in [extract.ts](../../packages/core/src/extract.ts)                                                                                                             |
| Extraction             | `EXTRACT_TIMEOUT_SECONDS`, `EXTRACT_MEMORY_MB` per document                                                  | [extract-pool.ts](../../packages/core/src/extract-pool.ts)                                                                                                                    |
| Sync run               | 2 hours                                                                                                      | `SYNC_TIMEOUT_SECONDS` in [jobs.ts](../../packages/db-rag/src/jobs.ts)                                                                                                        |
| Metatag value          | 2000 characters                                                                                              | [pipeline.ts](../../packages/core/src/pipeline.ts)                                                                                                                            |
| Processing log message | 2000 characters                                                                                              | [documents.ts](../../packages/db-rag/src/documents.ts)                                                                                                                        |

A document over the limit fails with "Dokument zu groß, übersprungen: …" in the processing log; the run goes on. Connector-specific limits (Git timeouts, robots.txt and sitemap caps) are in [06-connectors.md](06-connectors.md).
