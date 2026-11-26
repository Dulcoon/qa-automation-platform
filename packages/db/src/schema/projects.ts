import {
  type AnyPgColumn,
  boolean,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { users, workspaces } from './tenancy';

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    name: varchar('name', { length: 160 }).notNull(),
    description: text('description'),
    defaultEnvironmentId: uuid('default_environment_id').references(
      (): AnyPgColumn => projectEnvironments.id,
      { onDelete: 'set null' },
    ),
    status: varchar('status', { length: 20 }).notNull().default('active'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('projects_ws_status_idx').on(t.workspaceId, t.status)],
);

export const projectEnvironments = pgTable(
  'project_environments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 80 }).notNull(),
    environmentType: varchar('environment_type', { length: 20 }).notNull().default('staging'),
    baseUrl: text('base_url').notNull(),
    allowedHosts: jsonb('allowed_hosts').$type<string[]>().default([]).notNull(),
    isDefault: boolean('is_default').default(false).notNull(),
    status: varchar('status', { length: 20 }).notNull().default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('project_environments_proj_name_uq').on(t.projectId, t.name),
    index('project_environments_proj_default_idx').on(t.projectId, t.isDefault),
  ],
);

export const targetRoleProfiles = pgTable(
  'target_role_profiles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 80 }).notNull(),
    roleType: varchar('role_type', { length: 20 }).notNull().default('authenticated'),
    description: text('description'),
    isEnabled: boolean('is_enabled').default(true).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('target_role_profiles_proj_name_uq').on(t.projectId, t.name),
    index('target_role_profiles_proj_enabled_idx').on(t.projectId, t.isEnabled),
  ],
);

export const targetAccounts = pgTable('target_accounts', {
  id: uuid('id').defaultRandom().primaryKey(),
  roleProfileId: uuid('role_profile_id')
    .notNull()
    .references(() => targetRoleProfiles.id, { onDelete: 'cascade' }),
  label: varchar('label', { length: 120 }).notNull(),
  usernameCiphertext: text('username_ciphertext').notNull(),
  passwordCiphertext: text('password_ciphertext').notNull(),
  secretKeyVersion: varchar('secret_key_version', { length: 20 }).notNull().default('v1'),
  loginStrategy: jsonb('login_strategy').$type<Record<string, unknown>>().default({}).notNull(),
  status: varchar('status', { length: 30 }).notNull().default('pending_verification'),
  lastVerifiedAt: timestamp('last_verified_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const testFixtures = pgTable(
  'test_fixtures',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    environmentId: uuid('environment_id').references(() => projectEnvironments.id, {
      onDelete: 'cascade',
    }),
    fixtureKey: varchar('fixture_key', { length: 120 }).notNull(),
    valueType: varchar('value_type', { length: 32 }).notNull().default('static_safe'),
    valuePlaintextOrTemplate: text('value_plaintext_or_template'),
    valueCiphertext: text('value_ciphertext'),
    secretKeyVersion: varchar('secret_key_version', { length: 20 }),
    description: text('description'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('test_fixtures_proj_env_key_uq').on(t.projectId, t.environmentId, t.fixtureKey)],
);

