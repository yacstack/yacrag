---
title: Connectors and sources
summary: The Connector interface and every source type (folder and Obsidian, Git, S3, BookStack, Moodle, WebDAV/Nextcloud, SharePoint, web, wiki, push API, sync agent) with config fields, secrets, change detection, limits, schedules and admin rights.
tags: [yacrag, connectors, sources, sync]
language: en
---

# Connectors and sources

A source ("Quelle") connects one external system to the platform. Each source has a type, a config, optional encrypted secrets, one or more workspaces, a schedule, a chunking setting and a colour. A connector is the code that reads one source type. All connectors implement the same interface, so the core has no source-specific logic (FR-CON-01).

| Part                                           | File                                                                                                                                           |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Connector interface                            | [types.ts](../../packages/core/src/types.ts)                                                                                                   |
| Connector factory, built-in IDs, S3 prefixes   | [index.ts](../../packages/connectors/src/index.ts)                                                                                             |
| Config schemas per type (source of truth)      | [connector-config.ts](../../packages/shared/src/connector-config.ts)                                                                           |
| Source fields (schedule, workspaces, colour …) | [api.ts](../../packages/shared/src/api.ts) (`ConnectorInput`, `Connector`)                                                                     |
| Rights and admin actions                       | [admin.ts](../../packages/services/src/admin.ts)                                                                                               |
| Secret encryption                              | [crypto.ts](../../packages/core/src/crypto.ts)                                                                                                 |
| Hardening tests                                | [hardening.test.ts](../../packages/connectors/test/hardening.test.ts), [connectors.test.ts](../../packages/connectors/test/connectors.test.ts) |

What happens with the documents after a connector delivers them is described in [05-ingest-pipeline.md](05-ingest-pipeline.md).

## The Connector interface

```ts
interface Connector {
  readonly id: string;
  readonly type: SourceType;
  readonly mode: 'snapshot' | 'delta';
  listChanges(cursor: string | null, opts: { full: boolean; signal?: AbortSignal }): AsyncIterable<ChangeEvent>;
  fetchDocument(ref: SourceRef): Promise<RawDocument>;
  test?(): Promise<{ ok: boolean; message: string }>;
}
```

- `listChanges` yields events: `{ op: 'upsert', ref, version? }`, `{ op: 'delete', ref }`, `{ op: 'keep', ref }` (still there, not checked this run, so not deleted) and `{ op: 'cursor', cursor }`. A `SourceRef` is an `externalId` plus an optional `hint` for `fetchDocument` (path, ETag, drive item).
- `mode: 'snapshot'`: every run lists everything; what is not listed after a complete run was deleted. The worker passes no cursor to snapshot connectors. `mode: 'delta'`: the source reports deletions itself (SharePoint, WebDAV); a full run (`full`, cursor `null`) lists everything and the worker removes what was not listed.
- `fetchDocument` returns a `RawDocument` (bytes, name, URI, version, dates, authors, source tags, metatags).
- `test` checks access for the "Test connection" button (FR-ADM-01). Without `test`, the admin service lists up to 5 documents with a 30-second timeout.
- A connector throws `SourceUnreachableError` (with a `reauth` flag) when the source cannot be reached. That is never treated as a deletion (FR-CON-09).

Source types (`SOURCE_TYPES` in `packages/shared/src/enums.ts`): `sharepoint`, `bookstack`, `moodle`, `webdav`, `web`, `s3`, `wiki`, `folder`, `git`, `agent`, `api`, `upload`. Admins create all except `wiki` and `api`, which are built in.

## Overview

| Type         | Reads                                                                                             | Mode     | Change detection                                                                  | Secrets                                                |
| ------------ | ------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `folder`     | Server path (network drive, volume), also Obsidian vaults                                         | snapshot | size + mtime when listing; full listing for deletes                               | none                                                   |
| `git`        | Git repository the server clones                                                                  | snapshot | blob SHA; commit as cursor                                                        | `token`                                                |
| `s3`         | S3-compatible bucket and prefix                                                                   | snapshot | ETag (plus sidecar ETag for images)                                               | `accessKeyId`, `secretAccessKey`                       |
| `bookstack`  | BookStack pages via REST API                                                                      | snapshot | `updated_at#revision_count`                                                       | `tokenId`, `tokenSecret`                               |
| `moodle`     | Moodle courses via the REST web services (experimental)                                           | snapshot | `timemodified-filesize`; discussions `timemodified-numreplies`; text fields hash  | `token`                                                |
| `webdav`     | Folder on a WebDAV server: Nextcloud, ownCloud, Sciebo, ILIAS, any other (experimental)           | delta    | ETag (else `lastmodified-size`); unchanged folder ETags skip subtrees (Nextcloud) | `username`, `password` (app password)                  |
| `sharepoint` | SharePoint/OneDrive document libraries via Microsoft Graph                                        | delta    | Graph delta query, `cTag`/`eTag`                                                  | `clientId`, `clientSecret`, `refreshToken` (delegated) |
| `web`        | Website by sitemap or crawl                                                                       | snapshot | ETag, trusted Last-Modified, content hash; sitemap `lastmod`                      | none                                                   |
| `wiki`       | Built-in wiki of a workspace                                                                      | snapshot | page version                                                                      | none                                                   |
| `api`        | Items pushed before the push API got targets (platform S3); new pushes go to `upload` or the wiki | snapshot | S3 ETag                                                                           | none                                                   |
| `upload`     | Files uploaded on the media page (platform S3)                                                    | snapshot | S3 ETag                                                                           | none                                                   |
| `agent`      | Files uploaded by the sync agent (platform S3)                                                    | snapshot | S3 ETag; the agent itself compares SHA-256                                        | none                                                   |

External sources (`s3`, `sharepoint`, `folder`, `git`, `bookstack`, `moodle`, `webdav`, `web`) are read where they are; the platform keeps no copy of their files. The index holds what search needs: text chunks, vectors and metadata. Citations open the original through its `uri`. Only `api`, `agent` and the wiki live in the platform's own S3, because they have no other home. The one write into an external source is the OCR sidecar next to an S3 image. A knowledge base can take a whole source or single folders of it ([knowledge bases](07-search.md)).

## Config fields per type

The server validates `config` with Zod per type before storing or testing it. Unknown keys are dropped. Paths must be absolute without `..`; URLs must be `http(s)`; Git URLs only `https://`, `ssh://` or `user@host:path` without a leading `-`; an `https://` URL holds only host and port before the path (no `\`, user info or `%` escapes), so the address check and git/curl read the same host (`plainHttpsUrl` in [connector-config.ts](../../packages/shared/src/connector-config.ts); see CHANGELOG, "Sicherheit"). Pattern lists (`include`, `exclude`, `followOnly`) hold at most 200 globs of up to 500 characters; globs support `*`, `**` and `?`.

### folder (incl. Obsidian)

[folder.ts](../../packages/connectors/src/folder.ts). Decision G2: a path the server can read.

| Field      | Type                    | Meaning                                     |
| ---------- | ----------------------- | ------------------------------------------- |
| `path`     | absolute path, required | Root folder                                 |
| `include`  | globs                   | Only these files                            |
| `exclude`  | globs                   | Skip these files                            |
| `uriBase`  | http(s) URL             | Base for citation links; else `file://` URL |
| `obsidian` | boolean                 | Marks the folder as an Obsidian vault       |

- Always skipped: `**/.git/**`, `**/node_modules/**`, `**/.obsidian/**`, `**/.trash/**`, `**/.DS_Store`, `**/~$*` (Office lock files).
- Listing version: `<size>-<mtime>`. The stored version is the SHA-1 of the file. These never match, so every file is re-processed on every run (see the note in [05-ingest-pipeline.md](05-ingest-pipeline.md#3-version-check-unchanged)).
- Deletes: snapshot. A file that is gone after a complete listing is removed from the index.
- A missing or non-directory root throws `SourceUnreachableError`: nothing is deleted.
- Reads refuse non-regular files (FIFOs) and stop one byte after the limit; `externalId` paths outside the root are refused.
- Obsidian support comes from the Markdown extractor, not from the connector: frontmatter is mapped to attributes, `tags` and inline `#tags` become source tags, `[[Wikilinks]]` become references (FR-CON-08).

Note: The `obsidian` flag is stored but the connector does not read it. `.obsidian/` is excluded for every folder source.

### git

[git.ts](../../packages/connectors/src/git.ts). Decision G3: the server pulls a repository.

| Field                | Type                                               | Meaning                                                                                              |
| -------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `url`                | `https://`, `ssh://` or `user@host:path`, required | Remote                                                                                               |
| `branch`             | valid branch name                                  | Default `main`                                                                                       |
| `include`, `exclude` | globs                                              | File filter (same default excludes as folder)                                                        |
| `webBase`            | http(s) URL                                        | Base for citation links, e.g. `https://git.example/repo/blob/main`; else `<url without .git>#<path>` |

- Secret `token`: put into the remote URL as `oauth2:<token>` and masked in error messages.
- First run: `git clone --depth 1 --branch <branch>`; later runs: `remote set-url`, `fetch --depth 1`, `reset --hard origin/<branch>`. Work dir: `<tmp>/yacrag-work/<connectorId>/git-<connectorId>`.
- Listing: `git ls-files -s -z`; version = blob SHA. Only regular files (modes `100644`, `100755`); symlinks and submodules are skipped. The cursor is the HEAD commit.
- Reads: only files inside the clone, never a symlink out of it (`lstat`, `realpath`), with `O_NOFOLLOW`. Author and date come from `git log -1`.
- Hardening: `--` before positional arguments, stdin closed, `GIT_TERMINAL_PROMPT=0`, `GIT_LITERAL_PATHSPECS=1`, time limits of 10 minutes for network calls and 60 seconds for local calls, output buffer 64 MB.
- A clone or fetch error is `SourceUnreachableError`; messages with `auth`, `401` or `403` set `reauth_required`.

### s3

[s3.ts](../../packages/connectors/src/s3.ts). FR-CON-06.

| Field                 | Type                  | Meaning                                                                                                                                                                                          |
| --------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bucket`              | bucket name, required |                                                                                                                                                                                                  |
| `prefix`              | text                  | Only keys under this prefix                                                                                                                                                                      |
| `endpoint`            | http(s) URL           | For non-AWS S3 (SeaweedFS, Garage …)                                                                                                                                                             |
| `region`              | text                  | Default `us-east-1`                                                                                                                                                                              |
| `forcePathStyle`      | boolean               | Default: true when `endpoint` is set                                                                                                                                                             |
| `include`, `exclude`  | globs                 | Matched against the key relative to `prefix`                                                                                                                                                     |
| `uriBase`             | http(s) URL           | Base for citation links; else `s3://bucket/key`                                                                                                                                                  |
| `platformCredentials` | boolean               | Use the platform's S3 access (`S3_ACCESS_KEY`, `S3_SECRET_KEY`) instead of own keys; empty `endpoint`, `region` and `forcePathStyle` come from `S3_ENDPOINT`, `S3_REGION`, `S3_FORCE_PATH_STYLE` |

- Secrets `accessKeyId`, `secretAccessKey`; not needed with `platformCredentials` (stored keys are then ignored).
- With `platformCredentials` the platform bucket itself (`S3_BUCKET`, compared by name whatever the endpoint) is refused when the source is saved and when it is built: it holds wiki originals, uploads and possibly other instances' prefixes. Other buckets reachable with the platform key (e.g. in the same Hetzner project, or another bucket of the local SeaweedFS) work; a bucket of the same name on another endpoint does not. Logic: `resolveS3Source` in [index.ts](../../packages/connectors/src/index.ts).
- Listing with `ListObjectsV2`, version = ETag. Sidecars (`*.png.md`, `*.jpg.md`, …, `*.mp4.md`) are not listed as documents; an image's version is `<etag>+<sidecar etag>` so a corrected sidecar re-indexes the image.
- Writes: the only write into any source is the OCR sidecar `<key>.md` next to an image (FR-MED-01). A sidecar marked `edited: true` is not overwritten; new OCR goes to `<key>.ocr-neu.md`.
- Object user metadata becomes metatags; no EXIF (FR-ATT-09).
- Size: refused by `ContentLength`, and the stream stops at the limit.
- A listing error is `SourceUnreachableError`; HTTP 403 sets `reauth_required`.

### bookstack

[bookstack.ts](../../packages/connectors/src/bookstack.ts). FR-CON-04: a wiki interface (`listBooks`, `listPages`, `getPage`) with BookStack as the first adapter; more wiki adapters can implement the same three steps (FR-CON-13).

| Field     | Type                  | Meaning                                          |
| --------- | --------------------- | ------------------------------------------------ |
| `baseUrl` | http(s) URL, required | BookStack address                                |
| `books`   | list of book slugs    | Only these books; empty = all the token can read |

- Secrets `tokenId`, `tokenSecret`, sent as `Authorization: Token <id>:<secret>`.
- Pages are read in batches of 500; drafts are skipped. Version = `updated_at#revision_count`.
- The page is fetched as Markdown if BookStack has it, else as HTML. Path = book / chapter / page. BookStack tags become source tags and metatags; `owned_by` becomes `owner`.
- API responses are capped at the document size limit.

### moodle

[moodle.ts](../../packages/connectors/src/moodle.ts). Experimental: only super admins see and set it up.

| Field        | Type                  | Meaning                                                                                                                    |
| ------------ | --------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `baseUrl`    | http(s) URL, required | Start page of the Moodle site                                                                                              |
| `courses`    | list of course IDs    | Only these courses (ID from `…/course/view.php?id=42`)                                                                     |
| `categories` | list of category IDs  | All courses of these categories                                                                                            |
| `files`      | boolean               | Files of "Datei" (resource) and "Verzeichnis" (folder); default on                                                         |
| `pages`      | boolean               | Text pages, books (one document per chapter) and text fields (labels); default on                                          |
| `forums`     | boolean               | Forum discussions, one document per discussion with all posts and the authors' names; default off (the form preselects it) |

- Secret `token`: web service token of an own Moodle account. Web service calls go as `POST /webservice/rest/server.php` with the token in the body, never in the URL. Files come from `webservice/pluginfile.php?token=…`, but only from the host of `baseUrl`; a file address on another host is refused, so the token never leaves the site. The token is masked in every error text.
- Courses: `courses` and `categories` together (`core_course_get_courses_by_field`); neither set: every course the account is enrolled in (`core_enrol_get_users_courses`). The front page (course 1) and hidden courses are skipped.
- Per course `core_course_get_contents`. Hidden sections and activities are left out, as are hidden book chapters. Pages and books: only their `index.html` files (pictures stay out), wrapped as HTML with title and `<main>`. URL activities and other types are not read.
- Forums: `mod_forum_get_forums_by_courses`, `mod_forum_get_forum_discussions` (100 per page), `mod_forum_get_discussion_posts`; only forums visible in the course.
- `externalId`: `<course>/<cmid><filepath><filename>` for files, `<course>/<cmid>/label`, `<course>/<cmid>/d/<discussion>`. Path = course / section / activity / file. Metatags `course`, `courseShortname`, `courseCategory` (only with `courses`/`categories`), `section`, `activity`, `activityType`.
- Citation links: files open as `pluginfile.php/…` (after the Moodle login), pages and book chapters as `mod/page/view.php`, `mod/book/view.php?…&chapterid=`, text fields in the course, discussions as `mod/forum/discuss.php?d=`.
- Errors: Moodle answers errors with HTTP 200 and `errorcode`. `invalidtoken` sets `reauth_required`; a function missing from the external service ends as unreachable with its name. Nothing is deleted.
- "Test connection" reads `core_webservice_get_site_info`, names missing functions and a switched-off "Download files", and counts the visible courses.
- Rights: like every source, all members of its workspaces read everything the account sees; Moodle enrolments are not mapped. Use one source per audience (course or category filter → workspace).

Setup in Moodle (site administration):

1. Advanced features → enable web services; Server → Web services → Manage protocols → enable REST.
2. An own account (e.g. `kb-sync`) with read access to the wanted courses, e.g. enrolled as non-editing teacher, or a role on the category; plus the capability `webservice/rest:use`.
3. Server → Web services → External services: add a service with "Download files" on and the functions `core_webservice_get_site_info`, `core_course_get_contents`, `core_enrol_get_users_courses` (without course filter) or `core_course_get_courses_by_field` (with courses or categories), and for forums `mod_forum_get_forums_by_courses`, `mod_forum_get_forum_discussions`, `mod_forum_get_discussion_posts`. Authorise the account for it.
4. Server → Web services → Manage tokens: create a token for the account and this service; enter it in the source.

Local test Moodle: `docker compose -f docker-compose.moodle.yml up -d --build` starts Moodle 4.5 at `http://localhost:8088` (`admin` / `Admin-1234`). `docker compose -f docker-compose.moodle.yml exec -u www-data moodle php /opt/seed/seed.php` sets up steps 1 to 4 (account `kb-sync`, service `yacRag`), creates demo courses with pages, books, PDFs, a folder and forums, plus hidden content and a course without enrolment that must stay out of the index, and prints the token. Files: [docker/moodle](../../docker/moodle). Only a super admin may enter `localhost` as address.

### webdav

[webdav.ts](../../packages/connectors/src/webdav.ts). Experimental: only super admins see and set it up. One connector for every WebDAV server; Nextcloud and ownCloud extras are used when the server sends them.

| Field     | Type                | Meaning                                                                                                                                                      |
| --------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `baseUrl` | https URL, required | WebDAV address of the account: Nextcloud/ownCloud/Sciebo `https://<host>/remote.php/dav/files/<user>/`, ILIAS `https://<host>/webdav.php/<client>/ref_<id>/` |
| `path`    | folder path         | Start folder below `baseUrl` (`Abteilungen/Lehre`); no empty parts, `.` or `..`; empty = everything below `baseUrl`                                          |
| `include` | globs               | Relative to the start folder, as for `folder`                                                                                                                |
| `exclude` | globs               | As for `folder`, plus the same defaults (`.git`, `.DS_Store`, `~$*` …); a pattern ending in `/**` stops reading the folder at all                            |
| `uriBase` | http(s) URL         | Citation links for servers without their own file view: `uriBase` + path                                                                                     |

- Secrets `username` and `password`: Basic auth. For Nextcloud and ownCloud an app password (Settings → Security), which can be revoked and does not get around 2FA; for ILIAS the account's password. https only, so the password never travels in clear.
- Listing: `PROPFIND` with `Depth: 1` per folder (Nextcloud has `Depth: infinity` switched off), properties `resourcetype`, `getetag`, `getlastmodified`, `creationdate`, `getcontentlength`, `getcontenttype`, `oc:fileid`, `oc:owner-display-name`. The XML is read by a small parser in the connector by local name, so `d:`, `D:` and Apache's `lp1:` all work; a DOCTYPE is refused. Files come with `GET`.
- Mode `delta`. The cursor (gzip + base64, prefix `z1:`) keeps per folder its ETag, the files handed on and the subfolders. Deletions: every file of the last run that is in no folder now. A full run lists everything and the worker sweeps.
- Skipping: if the server sends `oc:fileid` (Nextcloud, ownCloud, Sciebo), a folder whose ETag is unchanged is not read again, with everything below it; an unchanged start folder means one request per run. Other servers (ILIAS, Apache) do not change a folder's ETag when something below changes, so every folder is read on every run. Even with skipping, every folder is read once a day, and always after a change of `baseUrl`, `path`, `include` or `exclude`.
- Paths: hrefs are decoded, NFC-normalised and must lie below the start folder on the same host; anything else (other host, `..`, `%2F` in a name) is ignored. The listing's own href is used for the download, so names a macOS client stored decomposed (NFD) still load. An answer that does not name the requested folder (wrong user in the address, a login page of a proxy) is an error, never an empty folder.
- Redirects are refused (`redirect: 'manual'`, also in `publicFetch`), so the password is never sent to another address. Enter the WebDAV address the server really answers on.
- `externalId` and path: the path relative to the start folder (`Kurs A/skript.pdf`). Metatag `folder`. `author` from `oc:owner-display-name` (FR-ATT-02), `timestamp` from `getlastmodified`, `createdAt` from `creationdate`.
- Citation links: Nextcloud/ownCloud `<host>/index.php/f/<fileid>` (opens the file in the Files app, with and without pretty URLs); else `uriBase` + path; else the WebDAV address (the browser asks for the login).
- Errors: 401/403 set `reauth_required`; 404 of the start folder and any other failure end as unreachable, nothing is deleted. A subfolder that disappears between two requests keeps its last known content until the next run.
- "Test connection" reads the start folder and counts its folders and files, and says whether Nextcloud/ownCloud was recognised.
- Rights: all members of its workspaces read everything the account sees in the start folder; shares and permissions of the server are not mapped. Use one source per audience.

ILIAS: the ILIAS administrator switches WebDAV on (Administration → Dateien → WebDAV). Files and folders of the repository (categories, courses, groups, folders) are reachable, rights follow the account. Learning modules and ILIAS wikis are not files and stay out.

### sharepoint

[sharepoint.ts](../../ee/src/sharepoint.ts). FR-CON-02, FR-CON-03. Part of the `ee/` folder; a build without it has no SharePoint sources, see [The ee/ folder](02-repository.md#the-ee-folder). Organizations with more than 10 users need a commercial license for it ([LICENSE-COMMERCIAL.md](../../LICENSE-COMMERCIAL.md)).

| Field      | Type                                   | Meaning                                                                                                                                                                                 |
| ---------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenantId` | Entra tenant ID, required              |                                                                                                                                                                                         |
| `site`     | text, required                         | e.g. `contoso.sharepoint.com:/sites/hr` or a site ID; a pasted address of the site or of a page or library in it (`https://contoso.sharepoint.com/sites/hr/...`) is stored in that form |
| `drives`   | list of library names                  | Empty = all document libraries of the site                                                                                                                                              |
| `auth`     | `application` or `delegated`, required | Login type                                                                                                                                                                              |
| `push`     | boolean                                | Graph change notifications: a change starts a delta sync at once (see [Webhooks and push](#webhooks-and-push))                                                                          |

- Secrets `clientId`, `clientSecret`; with `delegated` also `refreshToken`.
- `application`: client credentials with scope `https://graph.microsoft.com/.default` (app permission `Sites.Read.All` or `Sites.Selected`). `delegated`: refresh token of one account, scope `offline_access Sites.Read.All Files.Read.All`; the sync sees what that account sees. When Entra rotates the refresh token, the new one is encrypted and saved.
- Change detection: Graph delta query per drive (`/drives/{id}/root/delta`). The cursor is a JSON object with one `deltaLink` per drive. Delta items with `deleted` become `delete` events; folders are ignored. Version = `cTag`, else `eTag`. `externalId` = `<driveId>:<itemId>`.
- A manual full resync ignores the cursor, starts the delta from scratch and removes documents that were not listed.
- `.aspx` site pages are read through the Graph pages API; the web parts' HTML is indexed instead of the raw file.
- SharePoint columns of the list item become metatags (for example "Gültig bis").
- Token errors (`invalid_grant`, HTTP 400 or 401) set `reauth_required` ("Anmeldung erneuern"); content is not deleted (FR-CON-03).

### web

[web.ts](../../packages/connectors/src/web.ts). FR-CON-05.

| Field                | Type                  | Meaning                                                                                                   |
| -------------------- | --------------------- | --------------------------------------------------------------------------------------------------------- |
| `startUrl`           | http(s) URL, required | Crawl: the start page. Sitemap: the address of an `.xml` file (`…/sitemap.xml`); anything else gets `400` |
| `mode`               | `sitemap` or `crawl`  | Default `crawl`; the admin form shows both side by side, crawl first                                      |
| `depth`              | 0-3                   | Link hops in crawl mode; a new source gets 1                                                              |
| `maxPages`           | 1-100,000             | Documents per run; a new source gets 10. More than 250 only for super admins                              |
| `include`, `exclude` | globs on the URL path |                                                                                                           |
| `followOnly`         | globs on the URL path | Pages read for their links but not indexed (crawl mode)                                                   |
| `delayMs`            | 0-60,000              | Pause before each request, default 300 ms                                                                 |

Limits (`webLimits` in [admin.ts](../../packages/services/src/admin.ts), constants in [connector-config.ts](../../packages/shared/src/connector-config.ts)):

- A new website source without `depth` (crawl) or `maxPages` gets 1 and 10.
- `maxPages` above 250 (`WEB_MAX_PAGES`) only for super admins (`400` otherwise). Someone else may still edit a source a super admin set higher, as long as the number does not grow.
- Sources from before these limits may have no `depth` or `maxPages`; the connector then reads 2 and 500 as before, and the edit form leaves both fields empty so a save does not cut the source down.
- A sitemap source from before may name the site root (the connector then reads the sitemap from robots.txt or the usual names). Saving its settings needs the `.xml` address.

- Only pages on the same host as `startUrl`, allowed by robots.txt and not excluded.
- robots.txt: groups for `yacRag-Crawler` (or the old `KB-Crawler`) or `*`, longest match wins, `Allow` beats `Disallow` of equal length. Google semantics with `*` and `$`, matched without regex. Caps: 500 KiB of robots.txt, 500 rules per group, 512 characters per rule. A missing or failing robots.txt allows everything.
- Sitemap mode: sitemap indexes are followed up to 3 levels, at most 50 sub-sitemaps per run, 4 at a time, 50,000 URLs in total. Version = `<lastmod>`. URLs matching `followOnly` are skipped.
- Crawl mode: breadth-first from the start page. `followOnly` pages (for example news lists with `?start=` paging) are followed but not indexed and do not count towards `maxPages` (CHANGELOG). Only the fetched page is kept in memory until the pipeline has read it.
- Version: ETag, else a Last-Modified that is not within 2 minutes of the response time (CMS pages often send "now"), else SHA-1 of `<main>` (or `<article>`, or the page). The page date comes from `article:modified_time`, `dateModified`, `article:published_time`, `datePublished`, else the first `<time datetime>` in the main content.
- PDFs linked from the site are indexed as PDFs.
- User agent `yacRag-Crawler/1.0 (+yacRag)`.

In crawl mode only a failing start page makes the source unreachable. Another page that answers 404 or 410 is not listed, so its document is deleted at the end of the run. A page that fails for any other reason (timeout, network error, 5xx, too large) is reported as `keep`: its indexed document stays unchanged, and its links are not followed in this run. Pages beyond `maxPages` are not listed and are deleted.

### HTTP helpers

[http.ts](../../packages/connectors/src/http.ts), used by BookStack, Moodle, WebDAV, SharePoint and web (FR-CON-12):

| Helper            | Behaviour                                                                                                                                                                                                      |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fetchWithRetry`  | 60-second timeout per request; up to 5 retries; waits for `Retry-After` (max 120 s) on 429, 502, 503, else backoff from 1 s doubling to 60 s; a network error after the last retry is `SourceUnreachableError` |
| `readBodyLimited` | Refuses early by `Content-Length`, stops the stream past the limit (counts decoded bytes, so gzip bombs stop too); `truncate` mode for robots.txt                                                              |
| `readJsonLimited` | JSON with the same cap                                                                                                                                                                                         |
| `ensureOk`        | A non-2xx answer becomes `SourceUnreachableError`; 401/403 set `reauth`                                                                                                                                        |

### Built-in sources: wiki, push API and uploads

These have fixed IDs per workspace and live in the platform's own S3 ([storage-prefix.ts](../../packages/connectors/src/storage-prefix.ts)).

| Source         | ID                     | Created                                                               | Content                                                                            | Indexing                                         |
| -------------- | ---------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------ |
| Wiki           | `wiki-<workspaceId>`   | When the first wiki space or page of the workspace is saved           | Wiki pages (Markdown in S3)                                                        | `ingest` job on every save or delete (FR-WIK-06) |
| Push API (old) | `api-<workspaceId>`    | No longer created; holds items pushed before the push API got targets | `api/<workspaceId>/<base64url(externalId)>/file` plus `meta.json`                  | `ingest` job on `DELETE`                         |
| Uploads        | `upload-<workspaceId>` | On the first upload or push                                           | `uploads/<workspaceId>/<base64url(file name or externalId)>/file` plus `meta.json` | `ingest` job on every upload, push or delete     |

All three are created with schedule 0 and paused, so the scheduler never runs them. Admins can start a full sync for them (a plain sync is refused with "Eingebaute Quellen werden beim Speichern indexiert"). Only their colour can be changed; they are deleted with their workspace. People upload into „Uploads“ in the web app; other systems use the push API (service keys), which writes into „Uploads“ or the wiki and has no source of its own. Details: [11-rest-api.md](11-rest-api.md); wiki: [09-wiki.md](09-wiki.md).

### Sync agent sources (agent)

Type `agent`, config `{}` (no fields), no secrets. The sync agent CLI on a user's computer uploads files to `PUT /api/agent/<connectorId>/items/<path>`; the API stores them under `agent/<connectorId>/<base64url(path)>/file` with `meta.json` and queues an `ingest` job. The connector (`StoragePrefixConnector`) lists that prefix with the S3 ETag as version. Scheduled runs of an agent source reconcile the index with the stored files. The agent itself decides deletes: it calls `DELETE` for files gone locally. An offline agent changes nothing (FR-CON-09). Details: [15-sync-agent.md](15-sync-agent.md).

## Schedules

| Field             | Default | Range                                                                 |
| ----------------- | ------- | --------------------------------------------------------------------- |
| `scheduleMinutes` | 15      | `0` (once) or 5-10,080 (one week)                                     |
| `scheduleCron`    | `null`  | Cron expression with 5 fields; when set it replaces `scheduleMinutes` |

`scheduleMinutes: 0` means **once**: the source syncs when it is created and when started by hand, never on a schedule.

Website sources fetch once by default (the form preselects „einmalig“, a `POST` without `scheduleMinutes` gets `0`) and run at most hourly: interval `0` or at least 60 minutes, cron runs at least 60 minutes apart; otherwise `400`. A shorter schedule stored before this rule stays until someone changes it.

The admin form ("Zeitplan") switches between **Intervall** (5, 15, 30, 60, 240, 1440 and 10,080 minutes; for website sources „einmalig“ and 60 minutes or more; plus the stored value if it is another one) and **Cron (crontab)**: one input per field (minute, hour, day, month, weekday, Sunday = 0), presets (daily 03:00, weekdays 06:00, every 6 hours, Mondays 03:00, 1st of the month 03:00), a check while typing and the next three run times. A whole expression pasted into one field fills all five. Code: [schedule-field.tsx](../../apps/web/src/components/admin/schedule-field.tsx), [schedule.ts](../../packages/shared/src/schedule.ts) (library `croner`).

Cron rules (`cronProblem`): exactly 5 fields (no seconds), standard syntax (`*`, `*/15`, `1-5`, `1,15`; day of month and weekday combine with OR as in crontab), and two runs at least 5 minutes apart (`* * * * *` is refused). Invalid expressions get `422`. Cron times are evaluated in the instance time zone, setting `scheduleTimezone` (IANA name, default `Europe/Berlin`, `PUT /api/admin/settings`); summer and winter time are handled. A PATCH without `scheduleCron` keeps it; `null` switches back to the interval. Column `connectors.schedule_cron`, app migration `0018_connector_schedule_cron`.

The worker's `sync-tick` runs every minute and queues a `sync` job for every source that is not paused and not `wiki`/`api`. With a cron, a source is due when a fire time lies after its last start and is not in the future (a source that never ran is due at once). Otherwise it needs `scheduleMinutes > 0` and a last start at least `scheduleMinutes` ago. The job is sent with `singletonKey = connectorId`, so a slow run is not queued twice. If a run is still active when the next one starts, the new one is skipped and counted (FR-CON-14).

Note: FR-CON-10 and the README say websites sync daily by default. In the code every type, including `web`, defaults to 15 minutes; there is no per-type default.

## Webhooks and push

Polling on the schedule stays the base and the fallback. Two ways start a sync at once ([hooks.ts](../../packages/services/src/hooks.ts), [routes-hooks.ts](../../apps/api/src/routes-hooks.ts)):

**Webhook of a source** (every type except `wiki` and `api`):

- Source detail → "Webhook anlegen" creates a token `kbwh_…` (32 random bytes). It is shown once; only its SHA-256 is stored (`connectors.webhook_hash`). "Token erneuern" replaces it at once, "Entfernen" turns the webhook off. Audit `connector.webhook` (`create`, `rotate`, `delete`).
- Call: `POST <PUBLIC_URL>/api/hooks/sources/<id>` with `Authorization: Bearer <token>` (the bare token is accepted too, as MinIO sends it). Answer `202 {"queued":true}`; `queued:false` for a paused source; `401` for a wrong token, an unknown source or a source without webhook (indistinguishable); 20 failures per client block it for 15 minutes (`429`). The body is ignored (max 256 KB).
- Uses: S3 bucket notifications (MinIO `notify_webhook` with `auth_token`), CI pipelines after a push, n8n, cron jobs elsewhere.
- Who may: whoever may start a sync of the source (tenant admins, workspace admins of every workspace of the source).

**SharePoint push** (`push: true`):

- The `push` job of the worker subscribes to `/drives/<id>/root` of every synced library (`changeType: updated`, 28 days) with `notificationUrl = <PUBLIC_URL>/api/hooks/graph/<id>` and a random `clientState`. It runs every 6 hours (`41 */6 * * *`) and after a SharePoint source with push is created or changed; it renews subscriptions with less than 3 days left, subscribes again when Graph lost one (404), and removes all subscriptions when push is switched off or the source is paused. Deleting the source cancels its subscriptions first (in the API, while the credentials still exist; best effort, a failure is logged as `push.remove_failed`).
- Graph validates the URL when subscribing: `POST …?validationToken=…` is answered with the token as plain text, but only for SharePoint sources with push.
- A notification counts only when its `subscriptionId` is one of the source's subscriptions and its `clientState` matches (constant-time compare). One valid item queues a delta sync; the answer is always `202`, so Graph does not retry or throttle.
- Needs a public `https://` `PUBLIC_URL` and, for the subscription, the Graph permission `Files.ReadWrite.All` (application) or the delegated equivalent. Without it the subscription fails, the error shows on the source ("SharePoint-Benachrichtigungen") and the schedule keeps syncing.
- Deleting a source leaves its subscriptions at Graph until they expire; their notifications get `404`.

**Debounce**: both send the `sync` job with `singletonKey = connectorId` (`trigger: webhook`), so a burst of events becomes one run. A webhook run that finds the source busy queues itself again 30 s later instead of being skipped, because the busy run may have listed past the change.

## Workspaces, colours, pause, manual sync

- **Workspaces**: a source belongs to one or more workspaces (`workspaceIds`, at least one). Every member of these workspaces can read all its documents. Creating a source or changing its workspaces requires `confirmReadableByAll: true` (FR-ADM-03). Changing the workspaces queues a `cleanup` job that rewrites `workspace_ids` on all documents and chunks of the source (FR-ADM-04).
- **Colour**: `color` as `#rrggbb` or `null` for the default. It is shown in lists, citations and source cards in the chat; the text on it is black or white depending on brightness (CHANGELOG). Built-in sources have a colour too.
- **Keep copy in S3** (`keepCopy`, form „Kopie im System speichern“): for `sharepoint`, `bookstack`, `moodle`, `webdav`, `web`, `s3`, `folder` and `git`. Every original the worker fetches is also stored in the platform's S3 under `copies/<connectorId>/<segment>/file` with a `meta.json` (external ID, name, URI, path, MIME type, version, time of the copy). The copy is a mirror: it is replaced when the document changes and deleted when the document is deleted. Switching it on starts a sync, and every unchanged document without a copy gets one (one S3 listing per run finds them). Switching it off or deleting the source deletes `copies/<connectorId>/` through the `cleanup` job. A failed copy is logged as a warning; the document is still indexed. `GET /api/documents/:id/file` serves the copy. Code: [indexer.ts](../../apps/worker/src/indexer.ts), `copyKeys` in [connectors/src/index.ts](../../packages/connectors/src/index.ts).
- **Pause**: `paused: true` stops scheduled runs. A new source that is not paused gets a first sync right away. Manual syncs still work on a paused source.
- **Manual sync**: `POST /api/admin/connectors/<id>/sync` (`?full=true` for a full resync). A full resync lists everything from scratch and removes what is gone; it still skips documents whose version is unchanged.
- **Test**: `POST /api/admin/connectors/test` (new config, nothing stored) or `POST /api/admin/connectors/<id>/test`.
- **Chunking**: `chunking` (strategy and parameters; `null` = instance default) and `chunkingRules` (path glob or file type → chunking). See [05-ingest-pipeline.md](05-ingest-pipeline.md#chunking).

All changes are audited (`connector.create`, `connector.update`, `connector.delete`, `connector.sync`).

## Who may do what

Rules from `canManage`, `canConfigure` and `checkPublic` in [admin.ts](../../packages/services/src/admin.ts) (FR-IAM-05). Workspace admins connect external sources of their workspaces themselves. A source reaches out from the server, so sources a workspace admin sets up reach **public addresses only** (`publicOnly`, see below). Server folders read the server's own disk and stay with tenant admins. Service keys get `403 user_required` on all admin routes.

| Action                                         | Tenant admin              | Workspace admin                                                                        |
| ---------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------- |
| List sources                                   | All                       | Sources assigned to at least one workspace they administer                             |
| Open a source (detail, runs, log)              | Yes                       | Only if they administer every workspace of the source                                  |
| Create a source                                | Every type                | Every type except `folder`, only for workspaces they administer, public addresses only |
| Change `config` or secrets                     | Yes (clears `publicOnly`) | Every type except `folder` (sets `publicOnly`)                                         |
| Test with a new config                         | Yes                       | Every type except `folder`; internal addresses are refused without a request           |
| Change name, schedule, pause, colour, chunking | Yes                       | Yes, if they administer every workspace of the source                                  |
| Change workspaces                              | Yes                       | Yes, if they administer the current and the new workspaces                             |
| Start a sync or full resync                    | Yes                       | Yes, if they administer every workspace of the source                                  |
| Create, rotate or remove the webhook           | Yes                       | Yes, if they administer every workspace of the source                                  |
| Delete a source                                | Yes (not built-ins)       | Every type except `folder`, if they administer every workspace of the source           |

An unchanged `config` sent with a form (key order ignored) needs no extra right. Details of roles: [10-auth-and-permissions.md](10-auth-and-permissions.md).

### Switching source types off

The super admin switches source types off for the whole instance under Einstellungen → Quelltypen (setting `sourceTypesDisabled`; types in `SWITCHABLE_SOURCE_TYPES`: sharepoint, s3, bookstack, moodle, web, folder, git, agent). For a switched-off type the wizard no longer offers it, and the API refuses creating, reconfiguring, testing and syncing such sources (409 `source_type_disabled`), as well as uploads of sync agents. The worker skips existing sources of that type, also for webhooks and jobs queued before. Their documents stay in the index and remain searchable; switching the type on again resumes the sync. The source page shows a notice.

### Experimental types

New connector types start as experimental (`EXPERIMENTAL_SOURCE_TYPES` in [enums.ts](../../packages/shared/src/enums.ts)) until they have been proven in production. Only super admins see them in the wizard and may create or configure such sources; the API refuses everyone else. The admin UI marks them with an "Experimental" chip. Experimental at the moment: `moodle`, `webdav`.

### Public addresses only (`publicOnly`)

Whoever last set up the connection (config or secrets) decides the network rule, stored in `connectors.public_only` (migration `0013_connector_public_only`, field `publicOnly` of the API). A workspace admin's change sets it; a tenant admin's change clears it. Existing sources keep `false`.

With `publicOnly` the server reaches only public addresses ([net-guard.ts](../../packages/connectors/src/net-guard.ts)):

- **Blocked:** loopback, private networks (10/8, 172.16/12, 192.168/16), link-local and cloud metadata (169.254/16), carrier-grade NAT, documentation and multicast ranges, the IPv6 equivalents and IPv4-mapped addresses, `localhost` and single-label names such as `postgres` or `keycloak` (container names).
- **The platform's own server:** its public addresses only on ports 80 and 443, i.e. what Traefik serves to everyone. Other ports (Coolify dashboard, exposed databases) are refused, because traffic from the server to itself passes a firewall that only filters outside traffic. Own addresses: what the hosts of `PUBLIC_URL`, `API_PUBLIC_URL` and `MCP_PUBLIC_URL` resolve to (refreshed every 10 minutes), plus `SOURCE_OWN_ADDRESSES`.
- **Web, BookStack, Moodle:** every request is checked before it is sent; redirects are followed by hand and checked on each hop.
- **WebDAV:** `https://` only; every request is checked before it is sent; redirects are refused (the Basic auth header must not follow them).
- **Git:** `https://` only, no redirects, and the host is pinned to the checked address (`http.curloptResolve`), so DNS tricks cannot reach the internal network.
- **S3:** the endpoint is checked, and every connection resolves through a lookup that refuses internal addresses. The platform's own S3 keys (`platformCredentials`) are refused.
- **Domain lists** (optional, settings `sourceDomainAllow` and `sourceDomainDeny`, super admin only, Administration → Einstellungen): an entry covers the domain and every subdomain; scheme, path, port and `*.` are stripped when saved. Blocked domains win; a non-empty allow list refuses every other host. Checked on every address before the address rules (also on each redirect hop, the Git URL and the S3 endpoint), read once per run in the worker. They never open internal addresses. Code: `checkDomain` in [net-guard.ts](../../packages/connectors/src/net-guard.ts).
- **SharePoint** only talks to Microsoft's fixed hosts; the domain lists do not apply.
- **Server folder** (`folder`) cannot be built at all.

The API checks this when a source is saved or tested (readable `400`); the worker checks again on every request, so a value changed in the database does not get around it. A blocked run ends as `unreachable` ("Adresse nicht erlaubt: … ist eine interne Adresse"), nothing is deleted. A tenant admin who wants an internal source (e.g. an internal BookStack) saves its connection once.

## Secrets

Secrets are sent once in `secrets` and never returned; the API only shows `hasSecrets`. On update, new secret fields are merged into the stored ones, so empty fields keep their old value.

They are encrypted at rest in the app database (`secrets_enc`) with AES-256-GCM (NFR-06), format `v1:<iv>:<tag>:<data>` in base64 ([crypto.ts](../../packages/core/src/crypto.ts)). The key comes from `SECRETS_KEY` (at least 32 characters): 64 hex characters are used directly, a base64 value of 32 bytes too, anything else is hashed with SHA-256. The worker decrypts secrets when it builds a connector. The code has no re-encryption step, so changing `SECRETS_KEY` makes stored secrets unreadable until they are entered again.

## Limits and hardening

| Limit            | Value                                                                                                                         |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Document size    | `MAX_DOCUMENT_MB` (default 25); enforced while reading in folder, git, S3, web, BookStack, Moodle, WebDAV and Graph responses |
| Folder/Git reads | `fstat` before reading, stop one byte past the size, no FIFOs, Git without following symlinks                                 |
| Git              | 10 min network, 60 s local, no symlinks or submodules, files only inside the clone                                            |
| HTTP             | 60 s timeout, 5 retries, `Retry-After` up to 120 s                                                                            |
| robots.txt       | 500 KiB, 500 rules, 512 characters per rule, linear matcher                                                                   |
| Sitemaps         | 50 sub-sitemaps, 4 in parallel, 50,000 URLs, 3 levels                                                                         |

The tests in [hardening.test.ts](../../packages/connectors/test/hardening.test.ts) cover: pathological robots.txt rules finish at once and match like the old regex; rule length and count caps; `pageDate` stays fast on crafted HTML; web pages over the limit are refused by `Content-Length` and by streamed size; sub-sitemaps are fetched with bounded parallelism, capped and same host only; the folder connector lists a big file but refuses to read it; the Git connector lists regular files only (no submodule, odd names like `--stdin`) and reads without `hash-object`; the S3 connector refuses by `ContentLength` and by streamed size.
