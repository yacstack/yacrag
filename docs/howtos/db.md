---
title: Set up the database
summary: Why yacRag runs on Postgres, what the RAG database, pg-boss and the app database need, and how to set them up, check them, back them up and share one server between tenants.
tags: [yacrag, howto, database, postgres, pgvector, pg_textsearch, pg-boss, operations]
language: en
---

# Set up the database

This guide sets up the databases of an instance and explains why they look the way they do. Read it before you point an instance at your own Postgres server, put several tenants on one server, or change the embedding model.

## Before you start

An instance uses up to two databases:

|                | RAG database                                                                                                          | App database                                                                                                                         |
| -------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Engine         | Postgres 18 with pgvector and pg_textsearch, always                                                                   | Postgres 18 (recommended) or MySQL ≥ 9                                                                                               |
| Holds          | Documents, chunks, embeddings, BM25 and vector indexes, sync state, processing log, MCP tasks, the pg-boss job queues | Users, workspaces, group mappings, sources and their encrypted credentials, keys, wiki structure, chats, drafts, settings, audit log |
| Variable       | `RAG_DATABASE_URL`                                                                                                    | `APP_DATABASE_URL`                                                                                                                   |
| Can be rebuilt | Yes, from the sources (re-index)                                                                                      | No: back it up                                                                                                                       |

With Postgres for both, they are usually two schemas in one database. Files (wiki originals, drafts, uploads) are in S3, not in a database.

## Why Postgres

**One query does the whole search.** The hybrid search is one SQL statement in [retriever.ts](../../packages/db-rag/src/retriever.ts): it filters the chunks by the caller's workspaces and by attributes, takes the nearest vectors (pgvector) and the best BM25 hits (pg_textsearch), and fuses both lists with Reciprocal Rank Fusion. The workspace filter runs before ranking, in the same statement. A chunk from another workspace therefore never takes part, not even as a rank. With a separate vector store and a separate search engine, the filter would have to be kept in sync in three places.

**One transaction for a document.** A document, its chunks, embeddings and tags are written in one transaction. A crash in the middle leaves the old version, never half of the new one.

**Jobs live next to the data.** pg-boss keeps the job queues (sync, ingest, clean-up, group sync, research) as tables in the same database. There is no Redis or message broker to run, secure and back up. Postgres row locks (`FOR UPDATE SKIP LOCKED`) let several workers take jobs without handing one out twice. Advisory locks keep one sync run per source and one migrator per schema, even when several containers start at once.

**One system to operate.** One backup, one monitoring target, one set of credentials. Every tenant's data, including its jobs, sits in schemas named after the tenant.

What the alternatives would cost:

| Alternative                                                             | Why not                                                                                                                                                       |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vector database (Qdrant, Pinecone, Weaviate) plus a relational database | Second system with its own copy of workspace IDs and attributes; BM25 still needs a third place; no transaction across them                                   |
| Elasticsearch or OpenSearch                                             | Has BM25 and vectors, but is a heavy extra cluster (JVM, memory) and cannot share a transaction with the app data                                             |
| Postgres full-text search only (`tsvector`, `ts_rank`)                  | `ts_rank` is not BM25: it ignores how rare a word is across all documents and handles document length poorly. pg_textsearch adds real BM25 with its own index |
| Redis with BullMQ for jobs                                              | Extra service whose persistence must be configured; jobs and data could disagree after a crash                                                                |

### Why these extensions

- **pgvector (0.8.7):** embeddings are stored as `halfvec` (16-bit floats, half the memory of `vector`) with an HNSW index for cosine distance. From version 0.8 on, `hnsw.iterative_scan` keeps scanning the index until enough rows pass the workspace and attribute filter. Without it a filtered search could return too few hits.
- **pg_textsearch (1.6.1):** BM25 indexes (`chunks_bm25_<config>`), one per Postgres text search configuration (`german`, `english`, … and `simple`). Each chunk is indexed with the configuration of its language, so stemming fits the language. The library must be loaded at server start (`shared_preload_libraries`).
- **pg-boss (12):** a Node library, not an extension. It creates its own schema at start.

### Why the app database may be MySQL

The app database holds plain relational data with no vectors or jobs. Some operators already run MySQL and back it up, so it may be MySQL ≥ 9 (decision D3). Postgres is the default and the simpler choice: one server, one backup. The dialect is chosen once and cannot be switched later. MariaDB is not supported.

## Steps

### 1. Choose where Postgres runs

| Option                              | When                                                                                    | What you do                                                                                                                                                                                                                                                                                                     |
| ----------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Bundled container (recommended)** | Every Docker Compose setup                                                              | Nothing extra: `docker-compose.yml` builds [docker/postgres](../../docker/postgres/Dockerfile) (Postgres 18, pgvector and pg_textsearch compiled from source, `shared_preload_libraries=pg_textsearch`) and creates both extensions in the database on first start ([init.sql](../../docker/postgres/init.sql)) |
| **Own Postgres server**             | You already run Postgres 18 and want yacRag on it                                       | Install pgvector 0.8.7 and pg_textsearch 1.6.1 on the server, add `pg_textsearch` to `shared_preload_libraries` and restart, then do step 2                                                                                                                                                                     |
| **Managed Postgres (cloud)**        | Only if the provider offers both extensions and lets you set `shared_preload_libraries` | Most providers offer pgvector but not pg_textsearch. Check first. If it is missing, use the bundled container                                                                                                                                                                                                   |

### 2. Create the role, database and extensions (own server only)

The bundled container does this itself. On your own server, run as a superuser:

```sql
CREATE ROLE kb LOGIN PASSWORD '<random password>';
CREATE DATABASE kb OWNER kb;
\c kb
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pg_textsearch WITH SCHEMA public;
```

- Extensions are installed once per database, in `public`, and are usable from every schema. The app also runs `CREATE EXTENSION IF NOT EXISTS` at start; once they exist, that needs no superuser.
- The role needs to create schemas in the database (it owns it). The app creates the tenant schema, `<schema>_boss` for pg-boss and the app schema itself.
- Use a password without characters that need URL encoding, e.g. `openssl rand -hex 32`.

### 3. Set the connection URLs

```bash
RAG_DATABASE_URL=postgres://kb:<password>@postgres:5432/kb?schema=tenant_acme
APP_DATABASE_URL=postgres://kb:<password>@postgres:5432/kb?schema=tenant_acme_app
EMBEDDING_DIMENSIONS=1536
```

- `?schema=` picks the tenant schema. Names must match `^[a-z_][a-z0-9_]*$`; without one, `public` is used. Do not use `public` in production: a named schema keeps the tenant's tables, its pg-boss schema and its backups apart.
- Every connection sets `search_path=<schema>,public`, so queries see only the tenant schema plus the extensions.
- pg-boss uses `<schema>_boss`, here `tenant_acme_boss`. You do not configure it.
- `EMBEDDING_DIMENSIONS` must match the embedding model (e.g. 1536 for `text-embedding-3-small`). It is written into the schema at the first start and fixed from then on (step 6).
- With MySQL as app database: `APP_DATABASE_URL=mysql://kb:<password>@mysql:3306/kb_app` and the `mysql` compose profile. See [Configuration](../kb/03-configuration.md).

### 4. Start and let the API migrate

```bash
docker compose up -d --build
docker compose logs -f api
```

The API migrates both databases before it serves: it creates the schemas, tables and indexes, one BM25 index per text configuration and the HNSW index. An advisory lock makes sure only one container migrates a schema. The worker then starts pg-boss, which creates its schema, queues (with retries and a `dead-letter` queue) and schedules.

### 5. Check the database

```sql
-- Extensions, with versions
SELECT extname, extversion FROM pg_extension WHERE extname IN ('vector', 'pg_textsearch');

-- pg_textsearch is loaded at server start
SHOW shared_preload_libraries;

-- Schemas of the tenant: tenant_acme, tenant_acme_boss, tenant_acme_app
SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE 'tenant_acme%';

-- Migrations and the fixed embedding size
SELECT id, applied_at FROM tenant_acme.kb_migrations ORDER BY applied_at;
SELECT value FROM tenant_acme.rag_meta WHERE key = 'embedding_dims';

-- Search indexes: chunks_embedding (HNSW) and chunks_bm25_<config>
SELECT indexname FROM pg_indexes WHERE schemaname = 'tenant_acme' AND tablename = 'chunks';

-- Jobs: what is waiting, running, failed
SELECT name, state, count(*) FROM tenant_acme_boss.job GROUP BY 1, 2 ORDER BY 1, 2;
```

`GET /api/health` answers `{"ok":true,"rag":"fulfilled","app":"fulfilled"}` when both databases answer.

### 6. Change the embedding model (only when needed)

The vector column has the size of `EMBEDDING_DIMENSIONS` from the first start. A model with another size cannot share the schema: the API refuses to start with `EMBEDDING_DIMENSIONS=<n>, but schema <schema> was created with <m>`. Even a model with the same size gives vectors that do not match the stored ones.

To change the model:

1. Set a new RAG schema, e.g. `?schema=tenant_acme_v2`, the new `EMBEDDING_*` values and keep `APP_DATABASE_URL` as it is.
2. Start the stack. The API creates the new schema; the worker re-indexes every source on its next sync. Start a full resync per source under Administration → Sources to speed this up.
3. Check the search, then drop the old schemas: `DROP SCHEMA tenant_acme CASCADE; DROP SCHEMA tenant_acme_boss CASCADE;`. This cannot be undone; back them up first.

## pg-boss in short

pg-boss is the job queue. Everything that runs in the background is a job in Postgres:

| Queue        | What it does                                                                                 |
| ------------ | -------------------------------------------------------------------------------------------- |
| `sync-tick`  | Every minute: starts the syncs that are due                                                  |
| `sync`       | One sync run of one source (aborted after 2 hours)                                           |
| `ingest`     | One document: extract, OCR, chunk, embed, tag (5 retries)                                    |
| `group-sync` | Every 15 minutes: memberships from Entra ID or Keycloak                                      |
| `cleanup`    | Removes chunks and files after a workspace or source was deleted (retried until it succeeds) |
| `retention`  | Every night: deletes expired chats and drafts                                                |
| `task`       | Re-index, re-tag and research tasks                                                          |
| `push`       | Renews SharePoint change subscriptions                                                       |

Jobs that fail all their retries go to `dead-letter` and stay there 30 days. The worker consumes the queues; the API only adds jobs. If the worker is down, jobs wait and nothing is lost. Details: [Worker and jobs](../kb/14-worker-and-jobs.md).

## Several tenants on one Postgres server

Each tenant is a separate stack with its own schemas, so tenants can share one server.

- Give each tenant its own schema names (`tenant_a`, `tenant_b`). Their pg-boss schemas follow (`tenant_a_boss`, `tenant_b_boss`).
- Better: one database and one role per tenant. A schema alone is not a security boundary when all tenants connect with the same role. With one role per database, a tenant's credentials cannot read another tenant's data.
- Install the extensions in each database (step 2).
- Plan connections: each API, worker and MCP process opens up to 10 RAG connections plus the pool of pg-boss and the app database. Count about 60 per tenant and raise `max_connections` (default 100) when you add tenants.

## Connections and poolers

Connect yacRag to Postgres directly or through a pooler in **session** mode. Do not use PgBouncer or a managed pooler in **transaction** mode:

- Sync runs hold a session advisory lock on their connection for the whole run.
- The migrator holds a session advisory lock too.
- Each connection sets `search_path` as a startup option, which transaction pooling does not keep.

## Performance and memory

- The bundled container is limited to 2 GB (`POSTGRES_MEM_LIMIT`). Raise it for large instances: the HNSW index is fastest when it fits in memory. A rough guide is 2 bytes × dimensions per chunk, e.g. 1536 dimensions × 1 million chunks ≈ 3 GB for the vectors alone.
- For a big re-index, a higher `maintenance_work_mem` speeds up building the HNSW index.
- Searches use `hnsw.ef_search` of at least 100 and the iterative scan; you do not need to set these on the server.

## Backups

Back up per tenant. The RAG schema can be rebuilt from the sources; the app schema, the wiki originals and drafts in S3 cannot.

```bash
# Postgres: the tenant's three schemas (RAG, jobs, app)
pg_dump -Fc -n tenant_acme -n tenant_acme_boss -n tenant_acme_app -f tenant_acme.dump kb

# Restore into a database that already has both extensions (step 2)
pg_restore -d kb tenant_acme.dump
```

With MySQL as app database, back up `kb_app` with `mysqldump` as well. Back up the S3 prefix with the tool of your storage provider.

## Troubleshooting

| Symptom                                                                        | Cause                                                 | Fix                                                                     |
| ------------------------------------------------------------------------------ | ----------------------------------------------------- | ----------------------------------------------------------------------- |
| API does not start: extension `vector` or `pg_textsearch` is not available     | Postgres without the extensions                       | Use the bundled image or install both on the server (step 1)            |
| API does not start: error about `pg_textsearch` and `shared_preload_libraries` | Library not loaded at server start                    | Add `pg_textsearch` to `shared_preload_libraries` and restart Postgres  |
| `permission denied to create extension`                                        | The app role may not create extensions                | Create them once as superuser (step 2)                                  |
| `Invalid schema name in RAG_DATABASE_URL`                                      | Upper case, dash or other character in `?schema=`     | Use lower case letters, digits and `_` only                             |
| `EMBEDDING_DIMENSIONS=<n>, but schema … was created with <m>`                  | Embedding model or its size changed                   | Go back to the old value, or use a new schema (step 6)                  |
| Syncs and ingests stay queued                                                  | Worker not running, or it cannot reach the database   | `docker compose ps worker` and its logs; check the `job` table (step 5) |
| Sync runs show "skipped" again and again                                       | A previous run still holds the source's lock          | Wait for it (at most 2 hours) or check the worker log for a hanging run |
| `too many clients already`                                                     | Several tenants or processes exceed `max_connections` | Raise `max_connections`; use a pooler in session mode                   |
| Search very slow on a large instance                                           | HNSW index does not fit in memory                     | Raise `POSTGRES_MEM_LIMIT` and `shared_buffers`                         |

## See also

- [Set up an instance](setup.md)
- [Data model](../kb/04-data-model.md): every table of both databases, migrations, S3 keys
- [Configuration](../kb/03-configuration.md): `RAG_DATABASE_URL`, `APP_DATABASE_URL`, `EMBEDDING_*`
- [Search](../kb/07-search.md): the hybrid search query
- [Worker and jobs](../kb/14-worker-and-jobs.md): every queue, its retries and schedules
- [Operations](../kb/16-operations.md): containers, memory limits, backups
