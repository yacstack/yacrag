import { migrateApp } from './migrations.ts';
import {
  AuditRepo,
  ChatRepo,
  ConnectorRepo,
  DraftRepo,
  GroupMappingRepo,
  HandoffRepo,
  KnowledgeBaseRepo,
  KeyValueRepo,
  LocalAccountRepo,
  MembershipRepo,
  EmailGrantRepo,
  PersonalKeyRepo,
  ServiceKeyRepo,
  UserRepo,
  WikiRepo,
  WorkspaceRepo,
} from './repos.ts';
import { createSqlClient, type SqlClient } from './sql.ts';

export * from './sql.ts';
export * from './migrations.ts';
export * from './repos.ts';

/** The app database (D3): MySQL or Postgres, reached only through these repositories. */
export interface AppDb {
  sql: SqlClient;
  users: UserRepo;
  workspaces: WorkspaceRepo;
  mappings: GroupMappingRepo;
  memberships: MembershipRepo;
  connectors: ConnectorRepo;
  keys: ServiceKeyRepo;
  personalKeys: PersonalKeyRepo;
  wiki: WikiRepo;
  kbs: KnowledgeBaseRepo;
  chats: ChatRepo;
  drafts: DraftRepo;
  preferences: KeyValueRepo;
  settings: KeyValueRepo;
  audit: AuditRepo;
  handoff: HandoffRepo;
  grants: EmailGrantRepo;
  /** Accounts with e-mail address and password (`LOCAL_ACCOUNTS`). */
  localAccounts: LocalAccountRepo;
  migrate(log?: (m: string) => void): Promise<void>;
  close(): Promise<void>;
}

export function createAppDb(url: string): AppDb {
  const sql = createSqlClient(url);
  return {
    sql,
    users: new UserRepo(sql),
    workspaces: new WorkspaceRepo(sql),
    mappings: new GroupMappingRepo(sql),
    memberships: new MembershipRepo(sql),
    grants: new EmailGrantRepo(sql),
    localAccounts: new LocalAccountRepo(sql),
    connectors: new ConnectorRepo(sql),
    keys: new ServiceKeyRepo(sql),
    personalKeys: new PersonalKeyRepo(sql),
    wiki: new WikiRepo(sql),
    kbs: new KnowledgeBaseRepo(sql),
    chats: new ChatRepo(sql),
    drafts: new DraftRepo(sql),
    preferences: new KeyValueRepo(sql, 'preferences'),
    settings: new KeyValueRepo(sql, 'settings'),
    audit: new AuditRepo(sql),
    handoff: new HandoffRepo(sql),
    migrate: (log) => migrateApp(sql, log),
    close: () => sql.close(),
  };
}
