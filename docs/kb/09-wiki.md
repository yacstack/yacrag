---
title: Wiki
summary: 'How the built-in wiki works: spaces per workspace, pages and folders, versions, ETag/If-Match concurrency, frontmatter properties, wiki links, images, the editor, storage in S3 and the app database, and immediate indexing.'
tags: [yacrag, wiki, versioning, editor]
language: en
---

# Wiki

The built-in wiki holds knowledge that has no other source. People and AI agents can write there. It does not replace BookStack or Confluence; those stay sources (README). All access goes through one service, so the web UI, the REST API and the MCP tools follow the same rules ("one wiki path", [ARCHITECTURE.md](../ARCHITECTURE.md)).

| Part                | Files                                                                                                                                                                                                                                                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Service             | [wiki.ts](../../packages/services/src/wiki.ts)                                                                                                                                                                                                                                                                                                          |
| Repository (app DB) | `WikiRepo` in [repos.ts](../../packages/db-app/src/repos.ts)                                                                                                                                                                                                                                                                                            |
| Contract            | `WikiSpace`, `WikiPage`, `WikiPageInput`, `WikiMoveInput`, `WikiVersion` in [api.ts](../../packages/shared/src/api.ts)                                                                                                                                                                                                                                  |
| REST routes         | [routes-content.ts](../../apps/api/src/routes-content.ts)                                                                                                                                                                                                                                                                                               |
| Markdown helpers    | `parseFrontmatter`, `withFrontmatter`, `wikilinks` in [markdown.ts](../../packages/core/src/markdown.ts)                                                                                                                                                                                                                                                |
| Wiki connector      | `WikiConnector` in [storage-prefix.ts](../../packages/connectors/src/storage-prefix.ts)                                                                                                                                                                                                                                                                 |
| Web UI              | [components/wiki/](../../apps/web/src/components/wiki/), [wiki-links.ts](../../apps/web/src/lib/wiki-links.ts), [wiki-files.ts](../../apps/web/src/lib/wiki-files.ts), [frontmatter.ts](../../apps/web/src/lib/frontmatter.ts), [mermaid.ts](../../apps/web/src/lib/mermaid.ts), routes under [routes/_app/wiki/](../../apps/web/src/routes/_app/wiki/) |

## Structure

Space → folder → page (FR-WIK-02).

- **Space.** Belongs to exactly one workspace. Has a name and a slug (lowercase letters, digits, hyphens, max 100 characters). A duplicate gives `409 exists`.
- **Start page.** Every space has a page at path `index`, created with the space. It cannot be deleted or moved, and no folder can be created under it (`409 home_page`). Spaces from before start pages existed get one on the first visit by someone who may write.
- **Folder.** A path segment. Folders are stored in their own table, so empty folders exist. A folder also exists implicitly when a page lies in it. Folders stay when their last page goes, as in Obsidian.
- **Page.** Identified by space and path, e.g. `prozesse/urlaub`. The path segment of a new page follows its title (`wikiSlug`: `Urlaub & Reisen` → `urlaub-reisen`) until the path is edited by hand.

Path rules: segments must not be empty, must not contain `/` and must not start with `.`; the whole path is max 500 characters.

## Rights

| Action                                                        | Who                                                                           |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Read spaces and pages                                         | Every member of the workspace; service key with `wiki:read` or `wiki:write`   |
| Create, change, move, delete pages and folders; upload images | Every member of the workspace (Q17, FR-WIK-05); service key with `wiki:write` |
| Create and delete spaces                                      | Workspace admins only; never service keys                                     |

The scope `mcp` alone does not open the wiki (FR-IAM-14). A page or space the caller may not read returns `404`, so its existence does not leak.

Note: README says workspace admins "create, rename and delete spaces". There is no rename route; `WikiRepo.renameSpace` exists but nothing calls it.

## Storage

The wiki follows decision I1 and FR-WIK-01: the original is a Markdown file in S3, the structure is in the app database, the search index is in the RAG database.

| Where                                | What                                                                                           |
| ------------------------------------ | ---------------------------------------------------------------------------------------------- |
| S3 `wiki/<spaceId>/<pageId>/v<n>.md` | One object per page version: YAML frontmatter + Markdown body                                  |
| S3 `wiki/<spaceId>/files/<name>`     | Uploaded images                                                                                |
| App DB `wiki_spaces`                 | `id`, `workspace_id`, `name`, `slug`, `created_at`                                             |
| App DB `wiki_pages`                  | `id`, `space_id`, `path`, `title`, `version`, `etag`, `updated_at`, `updated_by`, `deleted_at` |
| App DB `wiki_page_versions`          | `page_id`, `version`, `path`, `title`, `s3_key`, `author`, `created_at`, `deleted`             |
| App DB `wiki_folders`                | `space_id`, `path`, `created_at`, `created_by`                                                 |
| App DB `wiki_links`                  | `from_page_id`, `target`, `to_page_id` (null if unresolved)                                    |
| RAG DB `documents`, `chunks`         | Search index, source `wiki-<workspaceId>`                                                      |

Deleting a space removes its rows, queues a delete ingest job for each page and deletes every S3 object under `wiki/<spaceId>/`.

## Saving a page

`WikiService.save(principal, spaceId, pageId | null, input, ifMatch)`:

1. Check write rights for the space's workspace.
2. For an update: the page must be in this space, `If-Match` must be present (`428 precondition_required` otherwise), and the start page cannot be moved.
3. Build the file text: `withFrontmatter({ title, ...attributes }, content)`.
4. ETag = `"` + first 32 hex characters of SHA-256 over `path + "\n" + text` + `"`.
5. `WikiRepo.writeVersion()` in one transaction with a row lock (`SELECT … FOR UPDATE`): compare the ETag, increase the version, update `wiki_pages`, insert into `wiki_page_versions`.
6. Write the S3 object for the new version.
7. Store the outgoing `[[links]]`, add missing parent folders.
8. Ensure the built-in source `wiki-<workspaceId>` exists.
9. Queue an ingest job (see [Indexing](#indexing)).
10. Audit entry `wiki.page.create` or `wiki.page.update` with version and path.

Creating a page at a path that is already taken gives `409 exists`. If the path belongs to a deleted page, the new page reuses that page's ID and continues its version history.

## Concurrency: ETag and If-Match

Writes never overwrite silently (FR-WIK-09).

- `GET` of a page returns the ETag in the `ETag` header and in the body (`etag`).
- `PUT`, `DELETE` and version restore need `If-Match: <etag>`.
- Missing header: `428 precondition_required`. Different ETag: `412 precondition_failed`.
- `GET /api/wiki/pages/:id` with a matching `If-None-Match` returns `304`.

```http
PUT /api/wiki/pages/3f0c…  HTTP/1.1
If-Match: "a41f…"
Content-Type: application/json

{ "path": "prozesse/urlaub", "title": "Urlaub", "content": "Urlaub wird im Portal beantragt.", "attributes": { "tags": ["Personal"] } }
```

In the web editor a `412` opens a conflict dialog. It shows who saved which version when, and offers: keep my text (and save over the new version), load the other version, or save mine as a new page.

Note: ARCHITECTURE.md (open point Q15) says the check uses ETags in the app database, with one S3 file per version, not S3 conditional writes. The code matches this.

## Versions

- Every save creates a version with author and time (FR-WIK-04).
- `GET /api/wiki/pages/:id/versions` lists them (`version`, `author`, `createdAt`, `title`, `deleted`).
- `GET /api/wiki/pages/:id/versions/:v` returns the text of one version.
- Restoring writes the old content, title, path and attributes as a new version. The history stays complete.
- Moving or renaming a page also creates a new version with the same content.
- Deleting a page writes a version marked `deleted` and sets `deleted_at`. The old versions stay.
- The versions view in the web app shows a diff against the previous version.

Note: FR-WIK-05 and the README say deleted pages can be restored through their versions. The service rejects every request on a deleted page with `404`, including version list and restore. Re-creating a page at the same path continues its history (see above).

## Frontmatter and properties

- A page file starts with YAML frontmatter. `title` is always written; further keys come from `attributes`.
- The API splits it: `content` is the body without frontmatter, `attributes` are the other keys (FR-WIK-01). Attribute names are the standard attribute names (FR-ATT), so `tags`, `documentType`, `owner`, `validUntil` and so on work as in other sources.
- At ingest the frontmatter is mapped to standard attributes, and frontmatter `tags` become source tags (see [05-ingest-pipeline.md](05-ingest-pipeline.md)).
- The web app shows attributes as a read-only "Properties" block like Obsidian: lists as chips, lists of objects as a table, dates formatted, booleans as checkboxes. Tags link to the search for that tag ([properties.tsx](../../apps/web/src/components/wiki/properties.tsx)).
- In the editor the title is its own field. The other properties are edited as YAML frontmatter at the top of the text ([frontmatter.ts](../../apps/web/src/lib/frontmatter.ts)). Broken YAML is reported before saving. YAML dates become ISO dates.

## Wiki links and backlinks

- `[[Target]]`, `[[Target|Label]]` and `[[Target#Heading]]` link to other pages (FR-WIK-02). The scanner is linear, without regex backtracking.
- On save, targets are stored in `wiki_links` and resolved to a page of the same space by path or title.
- `backlinks` of a page are the non-deleted pages that link to it. They are part of `WikiPage` and shown under the page.
- The renderer resolves links against the pages of the space and marks unknown targets. `![[Target]]` becomes a plain link for pages; for an uploaded image `![[name.png]]` embeds it.
- In the editor, typing `[[` opens a page picker.

## Images

- `POST /api/wiki/spaces/:id/files` (multipart field `file`) uploads an image. Max 10 MB (`413 too_large`).
- Allowed: PNG, JPEG, GIF, WebP. The type is checked from the first bytes, not from the browser's MIME type (`422 unsupported_type` otherwise).
- The file name is cleaned (letters, digits, `_`, `-`), gets the extension of the real type and a number if the name is taken.
- The answer is `{ name, url }` with `url = /api/wiki/spaces/<id>/files/<name>`. Pages embed it as `![](url)` or `![[name]]`.
- `GET …/files/:name` serves it to anyone who may read the space, with `ETag`, `Cache-Control: private, max-age=3600`, `nosniff` and a sandbox CSP.
- In the editor images can be uploaded with a button, by paste or by drag and drop.

Images are not indexed. Note: FR-WIK-01 says images and attachments get sidecars (FR-MED); the wiki upload path writes no sidecar, and only images are accepted, no other attachments.

## Editor

The page editor ([page-editor.tsx](../../apps/web/src/components/wiki/page-editor.tsx)) has two views; the choice is stored in the browser:

- **Visual** (WYSIWYG, [wysiwyg.tsx](../../apps/web/src/components/wiki/wysiwyg.tsx)): TipTap with Markdown in and out, so the stored format and the index stay Markdown. Toolbar: headings 1–3, bold, italic, strikethrough, highlight (`==text==`), inline code, link, bullet, numbered and task lists, quote, callout, code block, table, divider, image upload, Mermaid diagram, undo, redo.
- **Markdown**: the raw text with frontmatter.

Special nodes keep Obsidian syntax intact ([wiki-nodes.ts](../../apps/web/src/components/wiki/wiki-nodes.ts)):

- `WikiLink`: `[[…]]` as an inline chip, written back unchanged.
- `Callout`: `> [!type] Title` blocks; type and title are edited in Markdown mode.

### Code blocks and Mermaid

- Fenced code blocks are stored as standard Markdown.
- A ` ```mermaid ` block shows a live diagram below the code in the editor, redrawn 400 ms after the last change ([code-block.tsx](../../apps/web/src/components/wiki/code-block.tsx)).
- In the page view, Mermaid blocks are replaced by the rendered SVG. Mermaid loads on the first diagram only and runs with `securityLevel: 'strict'` (no HTML labels, no click handlers). A broken diagram stays as code with the error message ([mermaid.ts](../../apps/web/src/lib/mermaid.ts)).

```mermaid
flowchart LR
  A[Save page] --> B[New version in S3]
  B --> C[Ingest job]
  C --> D[Searchable]
```

### Page tree

[page-tree.tsx](../../apps/web/src/components/wiki/page-tree.tsx) shows folders (also empty ones) and pages like the sidebar in Obsidian or Notion: new page and new folder in the selected folder, rename in place, context menu, and drag and drop to move pages and folders.

## Move, rename, delete

- `POST /api/wiki/spaces/:id/move` with `{ from, to, title? }` moves or renames a page or folder with everything below it. Each moved page gets a new version. Nothing moves if any target path is taken (`409 exists`). A folder cannot move into itself (`409 into_itself`).
- `DELETE /api/wiki/pages/:id` (with `If-Match`) deletes a page.
- `DELETE /api/wiki/spaces/:id/folders?path=` deletes a folder and every page in it. The pages' versions stay.

All write actions are recorded in the audit log (`wiki.space.create`, `wiki.space.delete`, `wiki.page.create`, `wiki.page.update`, `wiki.page.delete`, `wiki.folder.create`, `wiki.folder.delete`, `wiki.move`, `wiki.file.upload`) with actor and actor type (FR-WIK-12).

## Indexing

The wiki is indexed like any other source, through the same connector interface (FR-WIK-06):

- Each workspace has a built-in source `wiki-<workspaceId>` of type `wiki`. It is created with the first space or page.
- Every save, move, restore and delete queues a job in the pg-boss queue `ingest` right away (`{ connectorId, externalId: pageId, op: 'upsert' | 'delete' }`), with a singleton key per page. The scheduled sync tick skips wiki sources.
- The worker reads the page through `WikiConnector`: the current version's S3 object, title, version, path, `updatedAt` and author. The document URI is `<PUBLIC_URL>/wiki/<spaceId>/<pageId>`.
- The pipeline then extracts, chunks, embeds and tags the page like any Markdown file (see [05-ingest-pipeline.md](05-ingest-pipeline.md), [14-worker-and-jobs.md](14-worker-and-jobs.md)).

Search hits and chat citations link to `/wiki/<spaceId>/<pageId>`. The web route [`$spaceId_.$pageId.tsx`](../../apps/web/src/routes/_app/wiki/$spaceId_.$pageId.tsx) resolves the page and redirects to the page view by path.

## Platform documentation

The API imports `docs/kb` into the wiki at every start ([docs-wiki.ts](../../packages/services/src/docs-wiki.ts), configuration in [Configuration](03-configuration.md#platform-docs-in-the-wiki)):

- Target: space `DOCS_WIKI_SPACE` (default `Plattform-Doku`) in the workspace `DOCS_WIKI_WORKSPACE` (default `DEFAULT_WORKSPACE`). The space is created if missing. Without that workspace the import logs `docs-wiki.no_workspace` and does nothing.
- `README.md` becomes the start page `index`; every other file `NN-name.md` becomes page `NN-name`. The title comes from the frontmatter; the other frontmatter keys become page attributes.
- Links to another doc file become `[[Title|Text]]` (`[[Title]]` in table rows, where `|` would split the cell). Links into the code point to `DOCS_WIKI_REPO_URL`, or become plain text.
- Only changes are written: a page whose ETag already matches gets no new version and no ingest job. A changed page is re-indexed, and the indexer reuses stored embeddings for its unchanged chunks ([Ingest pipeline](05-ingest-pipeline.md#embeddings)).
- Versions are written by the author `Plattform-Doku (Deploy)` (audit actor `system:docs-import`, type `system`). A page last saved by someone else is kept (`docs-wiki.kept`); pages of the import whose file is gone are deleted.
- A page whose stored file of the current version is missing in S3 (storage switched or emptied) is written again, even if its content did not change. The page view shows a warning for such pages (`fileMissing` in `GET` of a page) instead of an empty page.
- After creating or updating pages, the import re-resolves their links, so links to pages created later in the same run count as backlinks.
- Several API instances may import at the same time; a page that fails (`409`/`412`) is logged and caught up at the next start.
- Result in the log: `docs-wiki.imported` with `created`, `updated`, `unchanged`, `kept`, `deleted`.

## REST routes

All under `/api/wiki`. Full schemas: `/api/docs`. See also [11-rest-api.md](11-rest-api.md).

| Method and path                       | Purpose                                                                                |
| ------------------------------------- | -------------------------------------------------------------------------------------- |
| `GET /spaces`                         | Spaces the caller may read                                                             |
| `POST /spaces`                        | Create a space `{ workspaceId, name, slug }` (workspace admin)                         |
| `DELETE /spaces/:id`                  | Delete a space with all pages and files (workspace admin)                              |
| `GET /spaces/:id/pages`               | Page summaries (`id`, `spaceId`, `path`, `title`, `version`, `updatedAt`, `updatedBy`) |
| `GET /spaces/:id/folders`             | Folder paths                                                                           |
| `POST /spaces/:id/folders`            | Create a folder `{ path }`                                                             |
| `DELETE /spaces/:id/folders?path=`    | Delete a folder and its pages                                                          |
| `POST /spaces/:id/move`               | Move or rename `{ from, to, title? }`                                                  |
| `POST /spaces/:id/files`              | Upload an image                                                                        |
| `GET /spaces/:id/files/:name`         | Download an image                                                                      |
| `GET /spaces/:id/page?path=`          | Page by path                                                                           |
| `POST /spaces/:id/pages`              | Create a page `{ path, title, content, attributes? }`                                  |
| `GET /pages/:id`                      | Page by ID                                                                             |
| `PUT /pages/:id`                      | Update (needs `If-Match`)                                                              |
| `DELETE /pages/:id`                   | Delete (needs `If-Match`)                                                              |
| `GET /pages/:id/versions`             | Version list                                                                           |
| `GET /pages/:id/versions/:v`          | Text of one version                                                                    |
| `POST /pages/:id/versions/:v/restore` | Restore as new version (needs `If-Match`)                                              |

`WikiPage` = summary + `content`, `attributes`, `etag`, `backlinks`.

## Web routes

| Route                                                              | View                                                         |
| ------------------------------------------------------------------ | ------------------------------------------------------------ |
| `/wiki`                                                            | Spaces of the workspace; workspace admins create spaces here |
| `/wiki/<spaceId>?path=<path>&mode=view\|edit\|new\|versions&v=<n>` | Page tree and the page in the chosen mode                    |
| `/wiki/<spaceId>/<pageId>`                                         | Redirect to the page by path                                 |

## MCP

The MCP tools `wiki_list_spaces`, `wiki_list_pages`, `wiki_get_page` and `wiki_save_page` call the same `WikiService`. See [12-mcp.md](12-mcp.md).

Note: `wiki_save_page` has no `attributes` input. A save through MCP writes only the title into the frontmatter, so existing properties of the page are not kept. The same applies to adopting a draft ([08-chat-research-drafts.md](08-chat-research-drafts.md)).

Note: FR-WIK-11 names the tools `wiki_create_page` and `wiki_update_page` with an elicitation confirmation. The code has one tool `wiki_save_page` and no elicitation.

## Related

- Drafts adopted into the wiki: [08-chat-research-drafts.md](08-chat-research-drafts.md)
- Rights and scopes: [10-auth-and-permissions.md](10-auth-and-permissions.md)
- Data model: [04-data-model.md](04-data-model.md)
