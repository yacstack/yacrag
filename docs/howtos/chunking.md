---
title: Choose and change chunking
summary: Pick a chunking strategy for the instance, a source or single paths and file types, apply it to documents already indexed, and check the resulting chunks on the document page.
tags: [yacrag, howto, chunking, ingest]
language: en
---

# Choose and change chunking

This guide shows how to choose how documents are split into chunks, how to apply a change to documents already indexed, and how to check the result.

Chunks are what search finds and what the chat sends to the language model. A chunk that cuts a table row or mixes two chapters gives weak hits and weak answers.

## Before you start

- Instance default: tenant admin.
- Source and rules: workspace admin of every workspace of the source, or tenant admin.
- Chunk inspector on the document page: workspace admin.
- One or two typical documents of the source to compare before and after.

## Strategies

| Strategy (UI name) | Value          | What it does                                                                                                                                                                                                 | Suits                                                                      |
| ------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Automatic          | `auto`         | Picks by file type: Markdown, HTML, Word, PDF → Structure (PDF without headings → Page); PowerPoint → Page; Excel, CSV → Table; MP3, MP4 → Time windows; images → Whole document; text and other → Sentences | Mixed sources; the default                                                 |
| Structure          | `structure`    | Follows headings, packs sections up to the size, puts the heading path in front of each chunk                                                                                                                | Manuals, policies, wiki pages, documents with an outline                   |
| Fixed length       | `fixed`        | Windows of a fixed size with overlap                                                                                                                                                                         | Running text without structure, logs, exports                              |
| Sentences          | `sentence`     | Packs whole sentences up to the size                                                                                                                                                                         | Notes, e-mails, plain text                                                 |
| Semantic           | `semantic`     | Starts a new chunk when the topic changes (embedding distance above the threshold)                                                                                                                           | Long texts that mix topics, such as minutes; slower, embeds every sentence |
| Page               | `page`         | One chunk per page or slide, with the page number                                                                                                                                                            | Presentations, forms, PDFs without headings                                |
| Table              | `table`        | Packs rows up to the size, repeats the header row, never mixes sheets                                                                                                                                        | Excel, CSV, price and contact lists                                        |
| Time windows       | `time`         | Groups timed segments into windows of N seconds                                                                                                                                                              | Transcripts with time stamps                                               |
| Whole document     | `whole`        | The whole text as one chunk (falls back to Fixed length above `max(4 × size, 8000)` characters)                                                                                                              | Short texts: FAQ entries, image descriptions, profiles                     |
| Hierarchical       | `hierarchical` | Large parent sections (4 × size) and small child chunks (size); search ranks the child, chat and research get the parent section                                                                             | Long structured documents where small hits need more context               |

Parameters:

| Parameter              | Default    | Rule                                              |
| ---------------------- | ---------- | ------------------------------------------------- |
| Size                   | 1500       | At least 100; in characters or tokens             |
| Overlap                | 200        | 0 to below the size                               |
| Unit                   | characters | `tokens` counts 4 characters as one token         |
| Threshold (Semantic)   | 0.25       | Between 0 and 1; lower gives more, shorter chunks |
| Seconds (Time windows) | 60         | At least 5                                        |

Invalid parameters make the document fail with `Chunking <strategy>: <reason>` in the processing log.

## When to change it

| You see                                                   | Try                                                 |
| --------------------------------------------------------- | --------------------------------------------------- |
| Hits from a spreadsheet lack column names                 | Table for `xlsx` and `csv`                          |
| Slides or forms are cut into pieces or merged             | Page                                                |
| Long chapters give hits without enough context            | Larger size, or Hierarchical                        |
| A hit contains several unrelated topics                   | Smaller size, or Semantic for text without headings |
| FAQ entries or short notes are split                      | Whole document                                      |
| A PDF without headings becomes one long chunk per section | Page                                                |

Change one thing at a time and compare the same documents before and after.

## Steps

### 1. Look at the current chunks

1. Open a typical document (from a search hit, or from the document list of the source).
2. The attribute `A25 chunking` shows strategy, parameters and where it was chosen ("chosen: automatic", "instance", "source" or "rule").
3. The card "Chunks (n)" (workspace admins only) lists every chunk with its number, position (headings, page, slide, rows, time) and length.
4. Check: does each chunk stand on its own? Does it keep headings, the page number or the table header?

### 2. Set the instance default (optional)

Administration → Settings → Default chunking. "Automatic" (by file type) is the default. The instance default applies to every source that sets nothing itself.

### 3. Set the strategy of a source

1. Administration → Sources → open the source.
2. In the card "Chunking for …" choose the source strategy and its parameters. Leaving it on the default keeps the instance default.

The order is instance → source → rule; a later level wins.

### 4. Add rules for paths or file types

In the same card, under "Rules (override the source)":

1. "If": a file type, a path pattern, or both.
2. "Then": the strategy and parameters.
3. "Add rule". The first rule that matches a document wins, so put specific rules first.

Path patterns:

- They are matched against the document's path in the source, as the document page shows it under `A08 source` (for example `Sales/Presentations/Q3.pptx`). A leading `/` in the pattern or the path is ignored.
- `*` matches within one folder, `**` across folders, `?` one character. `**/` also matches no folder at all.
- The pattern must match the whole path.

Examples:

| Rule                           | Matches                                               |
| ------------------------------ | ----------------------------------------------------- |
| file type `xlsx` → Table       | Every Excel file of the source                        |
| `Presentations/**` → Page      | Everything below the top folder `Presentations`       |
| `**/FAQ/*.md` → Whole document | Markdown files directly inside any folder named `FAQ` |

### 5. Apply the change

The card offers two buttons:

- **Save only:** the new setting applies whenever a document is processed again (a changed document, a new document).
- **Apply and reindex:** saves and starts a full sync of the source that processes every document of the source again, changed or not (`POST /api/admin/connectors/:id/sync?full=true&reindex=true`).

To re-chunk the documents of every source at once, a tenant admin starts Administration → Keywords → "Re-tag everything". This also adds new keywords and summaries by the language model. It runs as a background task; progress is under "My tasks".

Embeddings are reused for chunks whose text did not change, so only new or changed chunks cost embedding calls.

### 6. Check the result

Open the same documents as in step 1 and compare the chunks.

## Known limits

- A chunking set by hand on a single document is stored and shown as `A25`, but chunks are still built with the source, rule or instance choice. Use a rule instead.
- The mapping of "Automatic" cannot be changed per instance.
- Time windows need time stamps. Audio and video have no transcript extractor yet; such files end as skipped.

## Check

| Check                                              | Expected                                            |
| -------------------------------------------------- | --------------------------------------------------- |
| Document page, `A25 chunking`                      | New strategy and `chosen: source` or `chosen: rule` |
| Document page, "Chunks (n)"                        | Chunk count and positions as intended               |
| Administration → Sources → "Sync history & errors" | Run without `Chunking …` errors                     |
| Search page                                        | Same test questions find the intended passages      |

## Troubleshooting

| Symptom                                      | Cause                                 | Fix                                                      |
| -------------------------------------------- | ------------------------------------- | -------------------------------------------------------- |
| A25 still shows the old strategy             | Document not processed again          | "Apply and reindex" on the source                        |
| A rule never applies (`chosen: source`)      | Pattern does not match the whole path | Copy the path from `A08 source`; use `**/` for any depth |
| A rule for a file type does not apply        | An earlier rule matched first         | Reorder the rules                                        |
| Documents fail with `Chunking <strategy>: …` | Invalid parameters                    | Fix size, overlap, threshold or seconds                  |
| Semantic chunking is slow and costly         | Every sentence is embedded            | Use it only for the sources that need it                 |
| PDF ends as skipped with "Kein Text erkannt" | Scanned PDF without text layer        | Not solved by chunking; OCR is not run on PDFs           |

## See also

- [Ingest pipeline: chunking](../kb/05-ingest-pipeline.md#chunking)
- [Connectors](../kb/06-connectors.md)
- [Search](../kb/07-search.md)
- [Data model](../kb/04-data-model.md)
- [Search and answers (RAG)](rag.md)
