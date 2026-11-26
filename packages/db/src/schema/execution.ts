import {
  type AnyPgColumn,
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { users } from './tenancy';
import { projectEnvironments, projects, targetAccounts, targetRoleProfiles } from './projects';
import { aiModelProfiles, aiProviderConnections } from './ai';
import { discoveryRuns } from './discovery';
import { testAssertions, testCaseVersions, testCases, testSuites } from './testing';

export const executionRuns = pgTable(
  'execution_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'restrict' }),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => projectEnvironments.id, { onDelete: 'restrict' }),
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    runType: varchar('run_type', { length: 20 }).notNull(),
    suiteId: uuid('suite_id').references(() => testSuites.id, { onDelete: 'set null' }),
    parentExecutionRunId: uuid('parent_execution_run_id').references(
      (): AnyPgColumn => executionRuns.id,
      { onDelete: 'set null' },
    ),
    environmentSnapshot: jsonb('environment_snapshot')
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    status: varchar('status', { length: 32 }).notNull().default('queued'),
    outcomeSummary: jsonb('outcome_summary').$type<Record<string, unknown>>().default({}).notNull(),
    browserName: varchar('browser_name', { length: 32 }).notNull().default('chromium'),
    browserVersion: varchar('browser_version', { length: 64 }),
    workerId: varchar('worker_id', { length: 120 }),
    concurrencySnapshot: integer('concurrency_snapshot').default(1).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('execution_runs_proj_created_idx').on(t.projectId, t.createdAt)],
);

export const executionItems = pgTable(
  'execution_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    executionRunId: uuid('execution_run_id')
      .notNull()
      .references(() => executionRuns.id, { onDelete: 'cascade' }),
    testCaseId: uuid('test_case_id')
      .notNull()
      .references(() => testCases.id, { onDelete: 'restrict' }),
    testCaseVersionId: uuid('test_case_version_id')
      .notNull()
      .references(() => testCaseVersions.id, { onDelete: 'restrict' }),
    roleProfileId: uuid('role_profile_id').references(() => targetRoleProfiles.id, {
      onDelete: 'set null',
    }),
    targetAccountId: uuid('target_account_id').references(() => targetAccounts.id, {
      onDelete: 'set null',
    }),
    retryOfItemId: uuid('retry_of_item_id').references((): AnyPgColumn => executionItems.id, {
      onDelete: 'set null',
    }),
    status: varchar('status', { length: 32 }).notNull().default('queued'),
    outcome: varchar('outcome', { length: 24 }),
    attemptNumber: integer('attempt_number').default(1).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    durationMs: integer('duration_ms'),
    failureCode: varchar('failure_code', { length: 64 }),
    summary: jsonb('summary').$type<Record<string, unknown>>().default({}).notNull(),
  },
  (t) => [index('execution_items_run_outcome_idx').on(t.executionRunId, t.outcome)],
);

export const stepResults = pgTable('step_results', {
  id: uuid('id').defaultRandom().primaryKey(),
  executionItemId: uuid('execution_item_id')
    .notNull()
    .references(() => executionItems.id, { onDelete: 'cascade' }),
  sequence: integer('sequence').notNull(),
  status: varchar('status', { length: 24 }).notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  durationMs: integer('duration_ms'),
  safeOutput: jsonb('safe_output').$type<Record<string, unknown>>().default({}).notNull(),
  errorCode: varchar('error_code', { length: 64 }),
  errorMessageSafe: text('error_message_safe'),
});

export const artifacts = pgTable(
  'artifacts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    executionRunId: uuid('execution_run_id').references(() => executionRuns.id, {
      onDelete: 'cascade',
    }),
    executionItemId: uuid('execution_item_id').references(() => executionItems.id, {
      onDelete: 'cascade',
    }),
    discoveryRunId: uuid('discovery_run_id').references(() => discoveryRuns.id, {
      onDelete: 'cascade',
    }),
    artifactType: varchar('artifact_type', { length: 32 }).notNull(),
    storageKey: text('storage_key').notNull(),
    contentType: varchar('content_type', { length: 120 }).notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    sha256: varchar('sha256', { length: 64 }).notNull(),
    redactionStatus: varchar('redaction_status', { length: 32 }).notNull().default('redacted'),
    retentionUntil: timestamp('retention_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('artifacts_item_type_idx').on(t.executionItemId, t.artifactType)],
);

export const assertionResults = pgTable('assertion_results', {
  id: uuid('id').defaultRandom().primaryKey(),
  executionItemId: uuid('execution_item_id')
    .notNull()
    .references(() => executionItems.id, { onDelete: 'cascade' }),
  assertionId: uuid('assertion_id').references(() => testAssertions.id, {
    onDelete: 'set null',
  }),
  assertionSnapshot: jsonb('assertion_snapshot').$type<Record<string, unknown>>().notNull(),
  status: varchar('status', { length: 24 }).notNull(),
  expectedRedacted: jsonb('expected_redacted').$type<Record<string, unknown>>().notNull(),
  actualRedacted: jsonb('actual_redacted').$type<Record<string, unknown>>().default({}).notNull(),
  evidenceArtifactId: uuid('evidence_artifact_id').references(() => artifacts.id, {
    onDelete: 'set null',
  }),
  evaluatedAt: timestamp('evaluated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const failureAnalyses = pgTable('failure_analyses', {
  id: uuid('id').defaultRandom().primaryKey(),
  executionItemId: uuid('execution_item_id')
    .notNull()
    .unique()
    .references(() => executionItems.id, { onDelete: 'cascade' }),
  providerConnectionId: uuid('provider_connection_id').references(() => aiProviderConnections.id, {
    onDelete: 'set null',
  }),
  modelProfileId: uuid('model_profile_id').references(() => aiModelProfiles.id, {
    onDelete: 'set null',
  }),
  analysisStatus: varchar('analysis_status', { length: 24 }).notNull().default('pending'),
  classification: varchar('classification', { length: 48 }),
  likelyRootCause: text('likely_root_cause'),
  evidenceRefs: jsonb('evidence_refs').$type<Array<Record<string, unknown>>>().default([]).notNull(),
  recommendations: jsonb('recommendations').$type<string[]>().default([]).notNull(),
  confidence: varchar('confidence', { length: 16 }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const qaReports = pgTable('qa_reports', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  executionRunId: uuid('execution_run_id')
    .notNull()
    .references(() => executionRuns.id, { onDelete: 'restrict' }),
  reportType: varchar('report_type', { length: 32 }).notNull(),
  format: varchar('format', { length: 16 }).notNull().default('json'),
  storageArtifactId: uuid('storage_artifact_id').references(() => artifacts.id, {
    onDelete: 'set null',
  }),
  summary: jsonb('summary').$type<Record<string, unknown>>().default({}).notNull(),
  generatedBy: uuid('generated_by')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

