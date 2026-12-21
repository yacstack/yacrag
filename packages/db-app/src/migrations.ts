import type { Dialect, SqlClient } from './sql.ts';

/**
 * Migrations of the app database, once per dialect (D3). Both lists must create the same tables and columns;
 * `test/schema.test.ts` compares them. Same rules as the RAG side: backwards compatible steps only.
 */
type Types = { id: string; text: string; json: string; ts: string; bool: string; serial: string; mediumtext: string };

const T: Record<Dialect, Types> = {
  pg: {
    id: 'varchar(36)',
    text: 'text',
    json: 'jsonb',
    ts: 'timestamptz',
    bool: 'boolean',
    serial: 'bigserial',
    mediumtext: 'text',
  },
  mysql: {
    id: 'varchar(36)',
    text: 'text',
    json: 'json',
    ts: 'datetime(3)',
    bool: 'tinyint(1)',
    serial: 'bigint AUTO_INCREMENT',
    mediumtext: 'mediumtext',
  },
};

const base = (d: Dialect): string[] => {
  const t = T[d];
  const tail = d === 'mysql' ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci' : '';
  return [
    `CREATE TABLE users (
      id varchar(191) PRIMARY KEY,
      name varchar(200) NOT NULL,
      email varchar(320),
      method varchar(20) NOT NULL,
      created_at ${t.ts} NOT NULL,
      last_login_at ${t.ts},
      disabled ${t.bool} NOT NULL DEFAULT ${d === 'pg' ? 'false' : '0'}
    )${tail}`,
    `CREATE TABLE workspaces (
      id ${t.id} PRIMARY KEY,
      name varchar(200) NOT NULL,
      description ${t.text},
      created_at ${t.ts} NOT NULL
    )${tail}`,
    `CREATE TABLE group_mappings (
      id ${t.id} PRIMARY KEY,
      idp_group varchar(500) NOT NULL,
      workspace_id ${t.id},
      workspace_role varchar(20),
      tenant_role varchar(30)
    )${tail}`,
    `CREATE TABLE user_groups (
      user_id varchar(191) NOT NULL,
      idp_group varchar(500) NOT NULL,
      synced_at ${t.ts} NOT NULL,
      PRIMARY KEY (user_id, idp_group)
    )${tail}`,
    `CREATE TABLE memberships (
      user_id varchar(191) NOT NULL,
      workspace_id ${t.id} NOT NULL,
      role varchar(20) NOT NULL,
      synced_at ${t.ts} NOT NULL,
      PRIMARY KEY (user_id, workspace_id)
    )${tail}`,
    `CREATE TABLE user_tenant_roles (
      user_id varchar(191) NOT NULL,
      role varchar(30) NOT NULL,
      PRIMARY KEY (user_id, role)
    )${tail}`,
    `CREATE TABLE connectors (
      id ${t.id} PRIMARY KEY,
      name varchar(200) NOT NULL,
      type varchar(30) NOT NULL,
      config ${t.json} NOT NULL,
      secrets_enc ${t.text},
      workspace_ids ${t.json} NOT NULL,
      schedule_minutes integer NOT NULL,
      chunking ${t.json},
      chunking_rules ${t.json} NOT NULL,
      paused ${t.bool} NOT NULL,
      created_at ${t.ts} NOT NULL
    )${tail}`,
    `CREATE TABLE service_keys (
      id ${t.id} PRIMARY KEY,
      name varchar(200) NOT NULL,
      prefix varchar(20) NOT NULL,
      hash varchar(64) NOT NULL UNIQUE,
      workspace_ids ${t.json} NOT NULL,
      all_workspaces ${t.bool} NOT NULL,
      scopes ${t.json} NOT NULL,
      expires_at ${t.ts} NOT NULL,
      created_at ${t.ts} NOT NULL,
      created_by varchar(191) NOT NULL,
      last_used_at ${t.ts},
      revoked_at ${t.ts}
    )${tail}`,
    `CREATE TABLE wiki_spaces (
      id ${t.id} PRIMARY KEY,
      workspace_id ${t.id} NOT NULL,
      name varchar(200) NOT NULL,
      slug varchar(100) NOT NULL,
      created_at ${t.ts} NOT NULL,
      UNIQUE (workspace_id, slug)
    )${tail}`,
    `CREATE TABLE wiki_pages (
      id ${t.id} PRIMARY KEY,
      space_id ${t.id} NOT NULL,
      path varchar(500) NOT NULL,
      title varchar(500) NOT NULL,
      version integer NOT NULL,
      etag varchar(64) NOT NULL,
      updated_at ${t.ts} NOT NULL,
      updated_by varchar(191) NOT NULL,
      deleted_at ${t.ts},
      UNIQUE (space_id, path)
    )${tail}`,
    `CREATE TABLE wiki_page_versions (
      page_id ${t.id} NOT NULL,
      version integer NOT NULL,
      path varchar(500) NOT NULL,
      title varchar(500) NOT NULL,
      s3_key varchar(1000) NOT NULL,
      author varchar(191) NOT NULL,
      created_at ${t.ts} NOT NULL,
      deleted ${t.bool} NOT NULL,
      PRIMARY KEY (page_id, version)
    )${tail}`,
    `CREATE TABLE wiki_links (
      from_page_id ${t.id} NOT NULL,
      target varchar(500) NOT NULL,
      to_page_id ${t.id},
      PRIMARY KEY (from_page_id, target)
    )${tail}`,
    `CREATE TABLE chats (
      id ${t.id} PRIMARY KEY,
      user_id varchar(191) NOT NULL,
      title varchar(300) NOT NULL,
      pinned ${t.bool} NOT NULL,
      created_at ${t.ts} NOT NULL,
      updated_at ${t.ts} NOT NULL
    )${tail}`,
    `CREATE TABLE chat_messages (
      id ${t.id} PRIMARY KEY,
      chat_id ${t.id} NOT NULL,
      role varchar(20) NOT NULL,
      content ${t.mediumtext} NOT NULL,
      citations ${t.json} NOT NULL,
      created_at ${t.ts} NOT NULL
    )${tail}`,
    `CREATE TABLE drafts (
      id ${t.id} PRIMARY KEY,
      user_id varchar(191) NOT NULL,
      chat_id ${t.id},
      title varchar(500) NOT NULL,
      version integer NOT NULL,
      wiki_page_id ${t.id},
      adopted_version integer,
      updated_at ${t.ts} NOT NULL,
      expires_at ${t.ts} NOT NULL
    )${tail}`,
    `CREATE TABLE draft_versions (
      draft_id ${t.id} NOT NULL,
      version integer NOT NULL,
      s3_key varchar(1000) NOT NULL,
      created_at ${t.ts} NOT NULL,
      PRIMARY KEY (draft_id, version)
    )${tail}`,
    `CREATE TABLE preferences (
      user_id varchar(191) PRIMARY KEY,
      data ${t.json} NOT NULL
    )${tail}`,
    `CREATE TABLE audit_log (
      id ${t.serial} PRIMARY KEY,
      at ${t.ts} NOT NULL,
      actor varchar(191) NOT NULL,
      actor_type varchar(20) NOT NULL,
      action varchar(100) NOT NULL,
      target varchar(500),
      details ${t.json} NOT NULL
    )${tail}`,
    `CREATE TABLE auth_handoff (
      id varchar(64) PRIMARY KEY,
      data ${t.json} NOT NULL,
      expires_at ${t.ts} NOT NULL
    )${tail}`,
    `CREATE TABLE concepts (
      id ${t.id} PRIMARY KEY,
      pref_label varchar(200) NOT NULL UNIQUE,
      alt_labels ${t.json} NOT NULL,
      labels ${t.json} NOT NULL,
      broader_id ${t.id},
      created_at ${t.ts} NOT NULL
    )${tail}`,
    `CREATE TABLE settings (
      name varchar(100) PRIMARY KEY,
      value ${t.json} NOT NULL
    )${tail}`,
    `CREATE INDEX memberships_workspace ON memberships (workspace_id)`,
    `CREATE INDEX chats_user ON chats (user_id, updated_at)`,
    `CREATE INDEX chat_messages_chat ON chat_messages (chat_id, created_at)`,
    `CREATE INDEX drafts_user ON drafts (user_id, updated_at)`,
    `CREATE INDEX audit_at ON audit_log (at)`,
    `CREATE INDEX wiki_pages_space ON wiki_pages (space_id)`,
    `CREATE INDEX wiki_links_to ON wiki_links (to_page_id)`,
  ];
};

export interface AppMigration {
  id: string;
  statements: (d: Dialect) => string[];
}

/** Built-in connector IDs (`wiki-<uuid>`, `api-<uuid>`) are longer than a UUID. */
const connectorIds = (d: Dialect): string[] =>
  d === 'pg'
    ? ['ALTER TABLE connectors ALTER COLUMN id TYPE varchar(64)']
    : ['ALTER TABLE connectors MODIFY id varchar(64) NOT NULL'];

/** Wiki folders exist on their own, so a folder can be empty (like in Obsidian). */
const wikiFolders = (d: Dialect): string[] => {
  const t = T[d];
  const tail = d === 'mysql' ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci' : '';
  return [
    `CREATE TABLE wiki_folders (
      space_id ${t.id} NOT NULL,
      path varchar(500) NOT NULL,
      created_at ${t.ts} NOT NULL,
      created_by varchar(191) NOT NULL,
      PRIMARY KEY (space_id, path)
    )${tail}`,
  ];
};

/** Personal MCP keys: one person, their own rights, MCP only. */
const personalKeys = (d: Dialect): string[] => {
  const t = T[d];
  const tail = d === 'mysql' ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci' : '';
  return [
    `CREATE TABLE personal_keys (
      id ${t.id} PRIMARY KEY,
      user_id varchar(191) NOT NULL,
      name varchar(100) NOT NULL,
      prefix varchar(20) NOT NULL,
      hash varchar(64) NOT NULL UNIQUE,
      expires_at ${t.ts} NOT NULL,
      created_at ${t.ts} NOT NULL,
      last_used_at ${t.ts},
      revoked_at ${t.ts}
    )${tail}`,
    `CREATE INDEX personal_keys_user ON personal_keys (user_id)`,
  ];
};

/** Grants by e-mail (invitations, instance roles, SUPERADMIN_EMAILS) and whether a user's e-mail is verified. */
const emailGrants = (d: Dialect): string[] => {
  const t = T[d];
  const tail = d === 'mysql' ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci' : '';
  return [
    `CREATE TABLE email_grants (
      id ${t.id} PRIMARY KEY,
      email varchar(320) NOT NULL,
      workspace_id ${t.id} NULL,
      workspace_role varchar(20) NULL,
      tenant_role varchar(30) NULL,
      source varchar(20) NOT NULL,
      invited_by varchar(191) NOT NULL,
      created_at ${t.ts} NOT NULL
    )${tail}`,
    `CREATE INDEX email_grants_email ON email_grants (email)`,
    `CREATE INDEX email_grants_workspace ON email_grants (workspace_id)`,
    `ALTER TABLE users ADD COLUMN email_verified ${t.bool} NOT NULL DEFAULT ${d === 'pg' ? 'false' : '0'}`,
  ];
};

/** Knowledge bases: named parts of a workspace (sources and wiki spaces) that the chat switches on and off. */
const knowledgeBases = (d: Dialect): string[] => {
  const t = T[d];
  const tail = d === 'mysql' ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci' : '';
  return [
    `CREATE TABLE knowledge_bases (
      id ${t.id} PRIMARY KEY,
      workspace_id ${t.id} NOT NULL,
      name varchar(100) NOT NULL,
      source_ids ${t.json} NOT NULL,
      wiki_space_ids ${t.json} NOT NULL,
      created_at ${t.ts} NOT NULL
    )${tail}`,
    `CREATE INDEX knowledge_bases_workspace ON knowledge_bases (workspace_id)`,
  ];
};

/**
 * Accounts with e-mail address and password. The tables belong to better-auth (`packages/auth/src/local.ts` maps its
 * names to these); `packages/auth/test/local.test.ts` compares them with what the installed version expects. MySQL
 * compares them byte by byte, so an address or a token never matches a similar one.
 */
const localAccounts = (d: Dialect): string[] => {
  const t = T[d];
  const no = d === 'pg' ? 'false' : '0';
  const tail = d === 'mysql' ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin' : '';
  return [
    `CREATE TABLE auth_users (
      id ${t.id} PRIMARY KEY,
      name varchar(200) NOT NULL,
      email varchar(320) NOT NULL,
      email_verified ${t.bool} NOT NULL DEFAULT ${no},
      image ${t.text} NULL,
      created_at ${t.ts} NOT NULL,
      updated_at ${t.ts} NOT NULL,
      CONSTRAINT auth_users_email_uidx UNIQUE (email)
    )${tail}`,
    `CREATE TABLE auth_sessions (
      id ${t.id} PRIMARY KEY,
      user_id ${t.id} NOT NULL,
      token varchar(255) NOT NULL,
      expires_at ${t.ts} NOT NULL,
      ip_address ${t.text} NULL,
      user_agent ${t.text} NULL,
      created_at ${t.ts} NOT NULL,
      updated_at ${t.ts} NOT NULL,
      CONSTRAINT auth_sessions_token_uidx UNIQUE (token),
      CONSTRAINT auth_sessions_user FOREIGN KEY (user_id) REFERENCES auth_users (id) ON DELETE CASCADE
    )${tail}`,
    `CREATE TABLE auth_accounts (
      id ${t.id} PRIMARY KEY,
      user_id ${t.id} NOT NULL,
      account_id varchar(191) NOT NULL,
      provider_id varchar(191) NOT NULL,
      password ${t.text} NULL,
      access_token ${t.text} NULL,
      refresh_token ${t.text} NULL,
      id_token ${t.text} NULL,
      access_token_expires_at ${t.ts} NULL,
      refresh_token_expires_at ${t.ts} NULL,
      scope ${t.text} NULL,
      created_at ${t.ts} NOT NULL,
      updated_at ${t.ts} NOT NULL,
      CONSTRAINT auth_accounts_user FOREIGN KEY (user_id) REFERENCES auth_users (id) ON DELETE CASCADE
    )${tail}`,
    `CREATE TABLE auth_verifications (
      id ${t.id} PRIMARY KEY,
      identifier varchar(255) NOT NULL,
      value varchar(400) NOT NULL,
      expires_at ${t.ts} NOT NULL,
      created_at ${t.ts} NOT NULL,
      updated_at ${t.ts} NOT NULL
    )${tail}`,
    'CREATE INDEX auth_sessions_user_id_idx ON auth_sessions (user_id)',
    'CREATE INDEX auth_accounts_user_id_idx ON auth_accounts (user_id)',
    'CREATE INDEX auth_verifications_identifier_idx ON auth_verifications (identifier)',
    'CREATE INDEX auth_verifications_value_idx ON auth_verifications (value)',
    // The kind of account an invitation is for: `local` or `idp`; null = from before local accounts.
    'ALTER TABLE email_grants ADD COLUMN account varchar(10) NULL',
  ];
};

export const APP_MIGRATIONS: AppMigration[] = [
  { id: '0001_base', statements: base },
  { id: '0002_connector_ids', statements: connectorIds },
  { id: '0003_connector_color', statements: () => ['ALTER TABLE connectors ADD COLUMN color varchar(7) NULL'] },
  { id: '0004_wiki_folders', statements: wikiFolders },
  // Chats and drafts remember the workspace chosen in the top bar when they were created (null = all workspaces).
  {
    id: '0005_chat_workspace',
    statements: () => [
      'ALTER TABLE chats ADD COLUMN workspace_id varchar(36) NULL',
      'ALTER TABLE drafts ADD COLUMN workspace_id varchar(36) NULL',
    ],
  },
  // Instructions of a workspace: added to the system prompt of every chat in it.
  {
    id: '0006_workspace_instructions',
    statements: (d) => [`ALTER TABLE workspaces ADD COLUMN instructions ${T[d].text} NULL`],
  },
  { id: '0007_personal_keys', statements: personalKeys },
  { id: '0008_email_grants', statements: emailGrants },
  { id: '0009_knowledge_bases', statements: knowledgeBases },
  // Folders of sources in a knowledge base; SHA-256 of a source's webhook token (null = no webhook).
  {
    id: '0010_kb_folders_webhooks',
    statements: (d) => [
      `ALTER TABLE knowledge_bases ADD COLUMN folders ${T[d].json} NULL`,
      'ALTER TABLE connectors ADD COLUMN webhook_hash varchar(64) NULL',
    ],
  },
  // Keep a copy of every original of the source in the platform's S3 (`copies/<id>/`).
  {
    id: '0011_connector_keep_copy',
    statements: (d) => [
      `ALTER TABLE connectors ADD COLUMN keep_copy ${T[d].bool} NOT NULL DEFAULT ${d === 'pg' ? 'false' : '0'}`,
    ],
  },
  // Background colour of a knowledge base's chip.
  { id: '0012_kb_color', statements: () => ['ALTER TABLE knowledge_bases ADD COLUMN color varchar(7) NULL'] },
  {
    id: '0013_connector_public_only',
    statements: (d) => [
      `ALTER TABLE connectors ADD COLUMN public_only ${T[d].bool} NOT NULL DEFAULT ${d === 'pg' ? 'false' : '0'}`,
    ],
  },
  {
    // Thumbs up/down on answers, the analytics category of the question, and the index the analytics read answers by time with.
    id: '0014_chat_feedback',
    statements: (d) => [
      'ALTER TABLE chat_messages ADD COLUMN rating varchar(4) NULL',
      'ALTER TABLE chat_messages ADD COLUMN feedback_comment varchar(1000) NULL',
      `ALTER TABLE chat_messages ADD COLUMN rated_at ${T[d].ts} NULL`,
      'CREATE INDEX chat_messages_role_time ON chat_messages (role, created_at)',
      'ALTER TABLE chat_messages ADD COLUMN category varchar(100) NULL',
      // Analytics is off by default: an answer only counts when it was asked with analytics switched on.
      `ALTER TABLE chat_messages ADD COLUMN analytics ${T[d].bool} NOT NULL DEFAULT ${d === 'pg' ? 'false' : '0'}`,
      `ALTER TABLE chat_messages ADD COLUMN kb_ids ${T[d].json} NULL`,
      `ALTER TABLE workspaces ADD COLUMN analytics ${T[d].bool} NOT NULL DEFAULT ${d === 'pg' ? 'false' : '0'}`,
      `ALTER TABLE knowledge_bases ADD COLUMN analytics ${T[d].bool} NOT NULL DEFAULT ${d === 'pg' ? 'false' : '0'}`,
    ],
  },
  {
    // Tags are free keywords of the AI now: the taxonomist role goes. Mappings and grants that gave only that role are
    // removed; those that also give a workspace role keep it. The table `concepts` is no longer read; it is dropped in
    // a later release, because a container of the previous version still reads it while the new one starts.
    id: '0015_drop_taxonomy',
    statements: () => [
      "DELETE FROM user_tenant_roles WHERE role = 'taxonomist'",
      "DELETE FROM group_mappings WHERE tenant_role = 'taxonomist' AND workspace_id IS NULL",
      "UPDATE group_mappings SET tenant_role = NULL WHERE tenant_role = 'taxonomist'",
      "DELETE FROM email_grants WHERE tenant_role = 'taxonomist' AND workspace_id IS NULL",
      "UPDATE email_grants SET tenant_role = NULL WHERE tenant_role = 'taxonomist'",
    ],
  },
  {
    // Title and primary colours (light, dark theme) a knowledge base gives the interface while it is active.
    id: '0016_kb_branding',
    statements: () => [
      'ALTER TABLE knowledge_bases ADD COLUMN title varchar(100) NULL',
      'ALTER TABLE knowledge_bases ADD COLUMN accent_light varchar(7) NULL',
      'ALTER TABLE knowledge_bases ADD COLUMN accent_dark varchar(7) NULL',
    ],
  },
  {
    // Language model chosen in the chat: the chat keeps the last one, every answer the one that wrote it.
    id: '0017_chat_model',
    statements: () => [
      'ALTER TABLE chats ADD COLUMN model varchar(200) NULL',
      'ALTER TABLE chat_messages ADD COLUMN model varchar(200) NULL',
    ],
  },
  {
    // Cron schedule of a source (5 fields, instance time zone); when set it replaces schedule_minutes.
    id: '0018_connector_schedule_cron',
    statements: () => ['ALTER TABLE connectors ADD COLUMN schedule_cron varchar(100) NULL'],
  },
  {
    // Facts of an answer instead of reading its text: "nothing found" as a flag, the searches of the search tool.
    // Older answers get the flag from the fixed text they were stored with.
    id: '0019_chat_answer_facts',
    statements: (d) => [
      `ALTER TABLE chat_messages ADD COLUMN not_found ${T[d].bool} NULL`,
      `ALTER TABLE chat_messages ADD COLUMN searches ${T[d].json} NULL`,
      "UPDATE chat_messages SET not_found = (content LIKE 'Dazu habe ich in den Quellen, auf die du Zugriff hast, nichts%') WHERE role = 'assistant'",
    ],
  },
  { id: '0020_local_accounts', statements: localAccounts },
];

/** Applies pending migrations; MySQL DDL is not transactional, so each statement is recorded as it succeeds. */
export async function migrateApp(db: SqlClient, log: (m: string) => void = () => undefined): Promise<void> {
  const d = db.dialect;
  if (d === 'pg') {
    const schema = (db as SqlClient & { schema?: string }).schema ?? 'public';
    await db.exec(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
  }
  await db.exec(
    `CREATE TABLE IF NOT EXISTS kb_app_migrations (id varchar(100) PRIMARY KEY, step integer NOT NULL, applied_at ${T[d].ts} NOT NULL)`,
  );
  const lockName = 'kb_migrate_app';
  // One connection for the whole run: the lock is per session (MySQL) or per transaction (Postgres).
  await db.tx(async (r) => {
    if (d === 'pg') await r.query(`SELECT pg_advisory_xact_lock(hashtext(?))`, [lockName]);
    else await r.query(`SELECT GET_LOCK(?, 60)`, [lockName]);
    try {
      const rows = await r.query<{ id: string; step: number }>('SELECT id, step FROM kb_app_migrations');
      const done = new Map(rows.map((x) => [x.id, Number(x.step)]));
      for (const m of APP_MIGRATIONS) {
        const stmts = m.statements(d);
        const from = done.get(m.id) ?? 0;
        if (from >= stmts.length) continue;
        for (let i = from; i < stmts.length; i++) {
          await r.exec(stmts[i]!);
          await r.exec(
            d === 'pg'
              ? 'INSERT INTO kb_app_migrations (id, step, applied_at) VALUES (?, ?, now()) ON CONFLICT (id) DO UPDATE SET step = EXCLUDED.step'
              : 'INSERT INTO kb_app_migrations (id, step, applied_at) VALUES (?, ?, now(3)) AS new ON DUPLICATE KEY UPDATE step = new.step',
            [m.id, i + 1],
          );
        }
        log(`app migration applied (${d}): ${m.id}`);
      }
    } finally {
      if (d === 'mysql') await r.query(`SELECT RELEASE_LOCK(?)`, [lockName]);
    }
  });
}
