import {
  type AnyPgColumn,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { users } from './tenancy';
import { projects, targetRoleProfiles } from './projects';
import { aiModelProfiles, aiProviderConnections } from './ai';
import { knowledgeBaseVersions } from './discovery';

export const testCaseGenerations = pgTable(
  'test_case_generations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'restrict' }),
    knowledgeBaseVersionId: uuid('knowledge_base_version_id')
      .notNull()
      .references(() => knowledgeBaseVersions.id, { onDelete: 'restrict' }),
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    providerConnectionId: uuid('provider_connection_id').references(() => aiProviderConnections.id, {
      onDelete: 'set null',
    }),
    modelProfileId: uuid('model_profile_id').references(() => aiModelProfiles.id, {
      onDelete: 'set null',
    }),
    scope: varchar('scope', { length: 64 }).notNull().default('all_discovered_features'),
    categories: jsonb('categories').$type<string[]>().default([]).notNull(),
    prioritization: varchar('prioritization', { length: 32 }).notNull().default('risk_based'),
    status: varchar('status', { length: 24 }).notNull().default('queued'),
    generatedCount: integer('generated_count').default(0).notNull(),
    rejectedInvalidCount: integer('rejected_invalid_count').default(0).notNull(),
    errorCode: varchar('error_code', { length: 64 }),
    errorMessageSafe: text('error_message_safe'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('test_case_generations_proj_created_idx').on(t.projectId, t.createdAt)],
);

export const testCases = pgTable(
  'test_cases',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'restrict' }),
    caseKey: varchar('case_key', { length: 64 }).notNull(),
    source: varchar('source', { length: 20 }).notNull().default('manual'),
    generationId: uuid('generation_id').references(() => testCaseGenerations.id, {
      onDelete: 'set null',
    }),
    knowledgeBaseVersionId: uuid('knowledge_base_version_id').references(
      () => knowledgeBaseVersions.id,
      { onDelete: 'set null' },
    ),
    currentApprovedVersionId: uuid('current_approved_version_id').references(
      (): AnyPgColumn => testCaseVersions.id,
      { onDelete: 'set null' },
    ),
    latestVersionId: uuid('latest_version_id').references(
      (): AnyPgColumn => testCaseVersions.id,
      { onDelete: 'set null' },
    ),
    isDeprecated: boolean('is_deprecated').default(false).notNull(),
    deprecatedAt: timestamp('deprecated_at', { withTimezone: true }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('test_cases_proj_key_uq').on(t.projectId, t.caseKey),
    index('test_cases_proj_deprecated_idx').on(t.projectId, t.isDeprecated),
  ],
);

export const testCaseVersions = pgTable(
  'test_case_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    testCaseId: uuid('test_case_id')
      .notNull()
      .references(() => testCases.id, { onDelete: 'cascade' }),
    versionNumber: integer('version_number').notNull(),
    title: varchar('title', { length: 200 }).notNull(),
    description: text('description'),
    category: varchar('category', { length: 48 }).notNull(),
    priority: varchar('priority', { length: 20 }).notNull().default('medium'),
    roleProfileId: uuid('role_profile_id').references(() => targetRoleProfiles.id, {
      onDelete: 'set null',
    }),
    preconditions: jsonb('preconditions')
      .$type<Array<{ type: string; value: string }>>()
      .default([])
      .notNull(),
    expectedSummary: text('expected_summary'),
    changeSummary: text('change_summary'),
    status: varchar('status', { length: 24 }).notNull().default('draft'),
    reviewComment: text('review_comment'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    approvedBy: uuid('approved_by').references(() => users.id, { onDelete: 'restrict' }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('test_case_versions_case_ver_uq').on(t.testCaseId, t.versionNumber),
    index('test_case_versions_case_status_idx').on(t.testCaseId, t.status),
  ],
);

export const testSteps = pgTable(
  'test_steps',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    testCaseVersionId: uuid('test_case_version_id')
      .notNull()
      .references(() => testCaseVersions.id, { onDelete: 'cascade' }),
    sequence: integer('sequence').notNull(),
    actionType: varchar('action_type', { length: 32 }).notNull(),
    target: jsonb('target').$type<Record<string, unknown>>(),
    input: jsonb('input').$type<Record<string, unknown>>(),
    safetyClass: varchar('safety_class', { length: 32 }).notNull().default('read_only'),
    timeoutMs: integer('timeout_ms').notNull().default(10000),
    failurePolicy: varchar('failure_policy', { length: 32 }).notNull().default('abort_test'),
    description: text('description'),
  },
  (t) => [uniqueIndex('test_steps_ver_seq_uq').on(t.testCaseVersionId, t.sequence)],
);

export const testAssertions = pgTable(
  'test_assertions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    testCaseVersionId: uuid('test_case_version_id')
      .notNull()
      .references(() => testCaseVersions.id, { onDelete: 'cascade' }),
    sequence: integer('sequence').notNull(),
    assertionType: varchar('assertion_type', { length: 40 }).notNull(),
    target: jsonb('target').$type<Record<string, unknown>>().notNull(),
    expected: jsonb('expected').$type<Record<string, unknown>>().notNull(),
    required: boolean('required').default(true).notNull(),
    description: text('description'),
  },
  (t) => [uniqueIndex('test_assertions_ver_seq_uq').on(t.testCaseVersionId, t.sequence)],
);

export const testSuites = pgTable('test_suites', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  name: varchar('name', { length: 160 }).notNull(),
  description: text('description'),
  tags: jsonb('tags').$type<string[]>().default([]).notNull(),
  status: varchar('status', { length: 20 }).notNull().default('active'),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const testSuiteItems = pgTable(
  'test_suite_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    testSuiteId: uuid('test_suite_id')
      .notNull()
      .references(() => testSuites.id, { onDelete: 'cascade' }),
    testCaseId: uuid('test_case_id')
      .notNull()
      .references(() => testCases.id, { onDelete: 'cascade' }),
    sequence: integer('sequence').notNull(),
    isEnabled: boolean('is_enabled').default(true).notNull(),
  },
  (t) => [
    uniqueIndex('test_suite_items_suite_case_uq').on(t.testSuiteId, t.testCaseId),
    index('test_suite_items_suite_seq_idx').on(t.testSuiteId, t.sequence),
  ],
);

