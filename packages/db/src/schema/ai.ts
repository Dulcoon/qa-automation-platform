import {
  boolean,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { workspaces } from './tenancy';

export const aiProviderConnections = pgTable(
  'ai_provider_connections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    provider: varchar('provider', { length: 32 }).notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    apiKeyCiphertext: text('api_key_ciphertext').notNull(),
    maskedKey: varchar('masked_key', { length: 32 }).notNull(),
    secretKeyVersion: varchar('secret_key_version', { length: 20 }).notNull().default('v1'),
    baseUrl: text('base_url'),
    status: varchar('status', { length: 20 }).notNull().default('active'),
    lastConnectionTestAt: timestamp('last_connection_test_at', { withTimezone: true }),
    lastConnectionStatus: varchar('last_connection_status', { length: 30 }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('ai_provider_connections_ws_name_uq').on(t.workspaceId, t.name)],
);

export const aiModelProfiles = pgTable(
  'ai_model_profiles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    providerConnectionId: uuid('provider_connection_id')
      .notNull()
      .references(() => aiProviderConnections.id, { onDelete: 'cascade' }),
    modelIdentifier: varchar('model_identifier', { length: 120 }).notNull(),
    displayName: varchar('display_name', { length: 120 }).notNull(),
    capabilities: jsonb('capabilities')
      .$type<{ text: boolean; vision: boolean; structuredOutput: boolean; toolCalling?: boolean }>()
      .default({ text: true, vision: false, structuredOutput: false })
      .notNull(),
    isEnabled: boolean('is_enabled').default(true).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('ai_model_profiles_conn_model_uq').on(t.providerConnectionId, t.modelIdentifier)],
);

export const aiTaskBindings = pgTable(
  'ai_task_bindings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    taskType: varchar('task_type', { length: 32 }).notNull(),
    modelProfileId: uuid('model_profile_id')
      .notNull()
      .references(() => aiModelProfiles.id, { onDelete: 'restrict' }),
    config: jsonb('config').$type<Record<string, unknown>>().default({}).notNull(),
    isEnabled: boolean('is_enabled').default(true).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('ai_task_bindings_ws_task_uq').on(t.workspaceId, t.taskType)],
);

