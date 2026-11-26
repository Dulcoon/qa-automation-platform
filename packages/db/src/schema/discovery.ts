import {
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { users } from './tenancy';
import { projectEnvironments, projects, targetAccounts, targetRoleProfiles } from './projects';

export const discoveryRuns = pgTable(
  'discovery_runs',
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
    status: varchar('status', { length: 32 }).notNull().default('queued'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    configSnapshot: jsonb('config_snapshot').$type<Record<string, unknown>>().default({}).notNull(),
    summary: jsonb('summary').$type<Record<string, unknown>>().default({}).notNull(),
    errorCode: varchar('error_code', { length: 64 }),
    errorMessageSafe: text('error_message_safe'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('discovery_runs_proj_created_idx').on(t.projectId, t.createdAt)],
);

export const discoveryRoleRuns = pgTable(
  'discovery_role_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    discoveryRunId: uuid('discovery_run_id')
      .notNull()
      .references(() => discoveryRuns.id, { onDelete: 'cascade' }),
    roleProfileId: uuid('role_profile_id')
      .notNull()
      .references(() => targetRoleProfiles.id, { onDelete: 'restrict' }),
    targetAccountId: uuid('target_account_id').references(() => targetAccounts.id, {
      onDelete: 'set null',
    }),
    status: varchar('status', { length: 32 }).notNull().default('queued'),
    pagesVisited: integer('pages_visited').default(0).notNull(),
    actionsAttempted: integer('actions_attempted').default(0).notNull(),
    actionsBlocked: integer('actions_blocked').default(0).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    summary: jsonb('summary').$type<Record<string, unknown>>().default({}).notNull(),
  },
  (t) => [index('discovery_role_runs_run_role_idx').on(t.discoveryRunId, t.roleProfileId)],
);

export const knowledgeBaseVersions = pgTable(
  'knowledge_base_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'restrict' }),
    discoveryRunId: uuid('discovery_run_id')
      .notNull()
      .unique()
      .references(() => discoveryRuns.id, { onDelete: 'restrict' }),
    versionNumber: integer('version_number').notNull(),
    status: varchar('status', { length: 24 }).notNull().default('ready'),
    coverageSummary: jsonb('coverage_summary').$type<Record<string, unknown>>().default({}).notNull(),
    generatedAt: timestamp('generated_at', { withTimezone: true }).defaultNow().notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
  },
  (t) => [uniqueIndex('kb_versions_proj_ver_uq').on(t.projectId, t.versionNumber)],
);

export const discoveredRoutes = pgTable(
  'discovered_routes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    knowledgeBaseVersionId: uuid('knowledge_base_version_id')
      .notNull()
      .references(() => knowledgeBaseVersions.id, { onDelete: 'cascade' }),
    normalizedPath: varchar('normalized_path', { length: 512 }).notNull(),
    exampleUrl: text('example_url').notNull(),
    routeType: varchar('route_type', { length: 32 }).notNull().default('page'),
    firstSeenRoleId: uuid('first_seen_role_id').references(() => targetRoleProfiles.id, {
      onDelete: 'set null',
    }),
    visitStatus: varchar('visit_status', { length: 32 }).notNull().default('discovered'),
    source: varchar('source', { length: 32 }).notNull().default('dom'),
    confidence: real('confidence').default(1).notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}).notNull(),
  },
  (t) => [index('discovered_routes_kb_path_idx').on(t.knowledgeBaseVersionId, t.normalizedPath)],
);

export const discoveredPages = pgTable('discovered_pages', {
  id: uuid('id').defaultRandom().primaryKey(),
  knowledgeBaseVersionId: uuid('knowledge_base_version_id')
    .notNull()
    .references(() => knowledgeBaseVersions.id, { onDelete: 'cascade' }),
  routeId: uuid('route_id')
    .notNull()
    .references(() => discoveredRoutes.id, { onDelete: 'cascade' }),
  roleProfileId: uuid('role_profile_id')
    .notNull()
    .references(() => targetRoleProfiles.id, { onDelete: 'restrict' }),
  title: varchar('title', { length: 255 }),
  pageFingerprint: varchar('page_fingerprint', { length: 128 }).notNull(),
  screenshotArtifactId: uuid('screenshot_artifact_id'),
  visitedAt: timestamp('visited_at', { withTimezone: true }).defaultNow().notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}).notNull(),
});

export const discoveredUiElements = pgTable('discovered_ui_elements', {
  id: uuid('id').defaultRandom().primaryKey(),
  discoveredPageId: uuid('discovered_page_id')
    .notNull()
    .references(() => discoveredPages.id, { onDelete: 'cascade' }),
  elementType: varchar('element_type', { length: 48 }).notNull(),
  accessibleName: varchar('accessible_name', { length: 255 }),
  textExcerptRedacted: varchar('text_excerpt_redacted', { length: 500 }),
  locatorHint: jsonb('locator_hint').$type<Record<string, unknown>>().default({}).notNull(),
  visualMetadata: jsonb('visual_metadata').$type<Record<string, unknown>>().default({}).notNull(),
  source: varchar('source', { length: 32 }).notNull().default('accessibility_tree'),
  confidence: real('confidence').default(1).notNull(),
});

export const observedApiEndpoints = pgTable(
  'observed_api_endpoints',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    knowledgeBaseVersionId: uuid('knowledge_base_version_id')
      .notNull()
      .references(() => knowledgeBaseVersions.id, { onDelete: 'cascade' }),
    method: varchar('method', { length: 16 }).notNull(),
    normalizedPath: varchar('normalized_path', { length: 512 }).notNull(),
    host: varchar('host', { length: 255 }).notNull(),
    contentType: varchar('content_type', { length: 120 }),
    observedStatusCodes: jsonb('observed_status_codes').$type<number[]>().default([]).notNull(),
    initiatingRouteId: uuid('initiating_route_id').references(() => discoveredRoutes.id, {
      onDelete: 'set null',
    }),
    roleProfileId: uuid('role_profile_id').references(() => targetRoleProfiles.id, {
      onDelete: 'set null',
    }),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).defaultNow().notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
    occurrenceCount: integer('occurrence_count').default(1).notNull(),
    redactedSample: jsonb('redacted_sample').$type<Record<string, unknown>>(),
  },
  (t) => [
    index('observed_api_kb_method_path_idx').on(
      t.knowledgeBaseVersionId,
      t.method,
      t.normalizedPath,
    ),
  ],
);

export const roleAccessObservations = pgTable('role_access_observations', {
  id: uuid('id').defaultRandom().primaryKey(),
  knowledgeBaseVersionId: uuid('knowledge_base_version_id')
    .notNull()
    .references(() => knowledgeBaseVersions.id, { onDelete: 'cascade' }),
  roleProfileId: uuid('role_profile_id')
    .notNull()
    .references(() => targetRoleProfiles.id, { onDelete: 'restrict' }),
  routeId: uuid('route_id').references(() => discoveredRoutes.id, { onDelete: 'cascade' }),
  uiElementId: uuid('ui_element_id').references(() => discoveredUiElements.id, {
    onDelete: 'cascade',
  }),
  actionKey: varchar('action_key', { length: 160 }),
  accessObservation: varchar('access_observation', { length: 32 }).notNull(),
  evidenceArtifactId: uuid('evidence_artifact_id'),
  observedAt: timestamp('observed_at', { withTimezone: true }).defaultNow().notNull(),
});

