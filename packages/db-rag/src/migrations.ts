import { ALL_TS_CONFIGS } from '@yacrag/shared';

/**
 * Migrations of the RAG database (Postgres, always). Hand-written SQL: the BM25 and HNSW indexes are not
 * something an ORM generates. Each migration runs once per schema, in order, inside a transaction.
 * Rules (ARCHITECTURE.md, Betrieb): stay backwards compatible with the running code — add columns nullable,
 * never rename or drop in the step that ships code depending on it.
 *
 * `{{dims}}` is replaced by the embedding dimension of the instance (EMBEDDING_DIMENSIONS).
 */
export interface Migration {
  id: string;
  sql: (ctx: { dims: number }) => string;
}

const bm25Indexes = () =>
  ALL_TS_CONFIGS.map(
    (cfg) =>
      `CREATE INDEX IF NOT EXISTS chunks_bm25_${cfg} ON chunks USING bm25(content) WITH (text_config='${cfg}') WHERE ts_config = '${cfg}';`,
  ).join('\n');

export const RAG_MIGRATIONS: Migration[] = [
  {
    id: '0001_base',
    sql: ({ dims }) => `
CREATE TABLE IF NOT EXISTS rag_meta (
  key text PRIMARY KEY,
  value text NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
  id uuid PRIMARY KEY,
  parent_id uuid REFERENCES documents(id) ON DELETE CASCADE,
  connector_id text NOT NULL,
  external_id text NOT NULL,
  source jsonb NOT NULL,
  source_type text NOT NULL,
  path text,
  title text NOT NULL,
  summary text,
  language text NOT NULL,
  mime_type text NOT NULL,
  filetype text NOT NULL,
  author jsonb NOT NULL DEFAULT '[]',
  modified_by text,
  owner text,
  version text NOT NULL,
  ts timestamptz NOT NULL,
  created_at_source timestamptz,
  indexed_at timestamptz NOT NULL DEFAULT now(),
  valid_until date,
  refs jsonb NOT NULL DEFAULT '[]',
  keywords text[] NOT NULL DEFAULT '{}',
  metatags jsonb NOT NULL DEFAULT '{}',
  workspace_ids uuid[] NOT NULL,
  document_type text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  content_hash text NOT NULL,
  chunking jsonb NOT NULL,
  -- Attributes changed by hand survive a re-import (FR-ATT-03).
  manual jsonb NOT NULL DEFAULT '{}',
  -- Processing data, internal only (FR-ATT-01a).
  processing_status text NOT NULL DEFAULT 'indexed',
  processing_message text,
  extractor text,
  embedding_model text,
  chunk_count integer NOT NULL DEFAULT 0,
  UNIQUE (connector_id, external_id)
);
CREATE INDEX IF NOT EXISTS documents_workspaces ON documents USING gin (workspace_ids);
CREATE INDEX IF NOT EXISTS documents_parent ON documents (parent_id);

CREATE TABLE IF NOT EXISTS document_tags (
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  concept text NOT NULL,
  origin text NOT NULL,
  PRIMARY KEY (document_id, concept)
);
CREATE INDEX IF NOT EXISTS document_tags_concept ON document_tags (concept);

CREATE TABLE IF NOT EXISTS chunks (
  id uuid PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  ord integer NOT NULL,
  content text NOT NULL,
  -- Larger parent section for answers (strategy hierarchical), else null.
  context text,
  position jsonb NOT NULL DEFAULT '{}',
  language text NOT NULL,
  ts_config text NOT NULL,
  -- Copies of document attributes, so the filter runs before ranking (FR-SEA-04, FR-ATT-08).
  workspace_ids uuid[] NOT NULL,
  connector_id text NOT NULL,
  source_type text NOT NULL,
  path text,
  filetype text NOT NULL,
  document_type text NOT NULL,
  status text NOT NULL,
  ts timestamptz NOT NULL,
  tags text[] NOT NULL DEFAULT '{}',
  embedding halfvec(${dims}),
  embedding_model text
);
CREATE INDEX IF NOT EXISTS chunks_document ON chunks (document_id);
CREATE INDEX IF NOT EXISTS chunks_workspaces ON chunks USING gin (workspace_ids);
CREATE INDEX IF NOT EXISTS chunks_tags ON chunks USING gin (tags);
CREATE INDEX IF NOT EXISTS chunks_embedding ON chunks USING hnsw (embedding halfvec_cosine_ops);
${bm25Indexes()}

CREATE TABLE IF NOT EXISTS sync_state (
  connector_id text PRIMARY KEY,
  cursor text,
  status text NOT NULL DEFAULT 'idle',
  started_at timestamptz,
  finished_at timestamptz,
  added integer NOT NULL DEFAULT 0,
  updated integer NOT NULL DEFAULT 0,
  deleted integer NOT NULL DEFAULT 0,
  failed integer NOT NULL DEFAULT 0,
  skipped_runs integer NOT NULL DEFAULT 0,
  message text
);

CREATE TABLE IF NOT EXISTS sync_runs (
  id bigserial PRIMARY KEY,
  connector_id text NOT NULL,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  status text NOT NULL,
  added integer NOT NULL DEFAULT 0,
  updated integer NOT NULL DEFAULT 0,
  deleted integer NOT NULL DEFAULT 0,
  failed integer NOT NULL DEFAULT 0,
  message text
);
CREATE INDEX IF NOT EXISTS sync_runs_connector ON sync_runs (connector_id, started_at DESC);

CREATE TABLE IF NOT EXISTS processing_log (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  connector_id text NOT NULL,
  external_id text,
  document_id uuid,
  level text NOT NULL,
  message text NOT NULL
);
CREATE INDEX IF NOT EXISTS processing_log_connector ON processing_log (connector_id, at DESC);

CREATE TABLE IF NOT EXISTS push_items (
  workspace_id uuid NOT NULL,
  external_id text NOT NULL,
  status text NOT NULL,
  content_hash text,
  job_id text,
  document_id uuid,
  message text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, external_id)
);

CREATE TABLE IF NOT EXISTS mcp_tasks (
  id uuid PRIMARY KEY,
  owner text NOT NULL,
  kind text NOT NULL,
  status text NOT NULL,
  status_message text,
  input jsonb NOT NULL DEFAULT '{}',
  result jsonb,
  error text,
  cancel_requested boolean NOT NULL DEFAULT false,
  job_id text,
  ttl_ms integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mcp_tasks_owner ON mcp_tasks (owner, created_at DESC);
`,
  },
  {
    // Live progress of a running sync: items listed so far and the document count before the run (estimate).
    id: '0002_sync_progress',
    sql: () => `
ALTER TABLE sync_state ADD COLUMN IF NOT EXISTS checked integer NOT NULL DEFAULT 0;
ALTER TABLE sync_state ADD COLUMN IF NOT EXISTS expected integer;
`,
  },
  {
    // Change-notification subscriptions of a source (SharePoint: one Graph subscription per library).
    id: '0003_sync_push',
    sql: () => `
ALTER TABLE sync_state ADD COLUMN IF NOT EXISTS push jsonb;
`,
  },
  {
    // An admin asked to stop the running sync; the worker stops after the current document.
    id: '0004_sync_cancel',
    sql: () => `
ALTER TABLE sync_state ADD COLUMN IF NOT EXISTS cancel_requested boolean NOT NULL DEFAULT false;
`,
  },
  {
    // Where a push item went: `dokumente`/`medien` (source „Uploads“), `wiki` (ref = page ID) or `api` (before targets).
    id: '0005_push_target',
    sql: () => `
ALTER TABLE push_items ADD COLUMN IF NOT EXISTS target text NOT NULL DEFAULT 'api';
ALTER TABLE push_items ADD COLUMN IF NOT EXISTS ref text;
`,
  },
];
