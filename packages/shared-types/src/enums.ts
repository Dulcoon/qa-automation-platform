export const WORKSPACE_ROLES = ['owner', 'admin', 'member', 'viewer'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

export const PERMISSIONS = [
  'workspace:read',
  'workspace:update',
  'workspace:delete',
  'workspace:members:manage_basic',
  'workspace:members:manage_privileged',
  'ai_config:read',
  'ai_config:write',
  'project:read',
  'project:write',
  'project:archive',
  'target_role:read',
  'target_role:write',
  'discovery:read',
  'discovery:execute',
  'test_generation:trigger',
  'test_case:read',
  'test_case:write',
  'test_case:approve',
  'test_suite:read',
  'test_suite:write',
  'execution:read',
  'execution:run',
  'artifact:read',
  'failure_analysis:read',
  'failure_analysis:trigger',
  'report:read',
  'report:generate',
  'audit:read',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const VIEWER_PERMISSIONS: readonly Permission[] = [
  'workspace:read',
  'ai_config:read',
  'project:read',
  'target_role:read',
  'discovery:read',
  'test_case:read',
  'test_suite:read',
  'execution:read',
  'artifact:read',
  'failure_analysis:read',
  'report:read',
];

const MEMBER_PERMISSIONS: readonly Permission[] = [
  ...VIEWER_PERMISSIONS,
  'project:write',
  'target_role:write',
  'discovery:execute',
  'test_generation:trigger',
  'test_case:write',
  'test_case:approve',
  'test_suite:write',
  'execution:run',
  'failure_analysis:trigger',
  'report:generate',
];

const ADMIN_PERMISSIONS: readonly Permission[] = [
  ...MEMBER_PERMISSIONS,
  'workspace:members:manage_basic',
  'ai_config:write',
  'project:archive',
  'audit:read',
];

export const ROLE_PERMISSIONS: Record<WorkspaceRole, readonly Permission[]> = {
  viewer: VIEWER_PERMISSIONS,
  member: MEMBER_PERMISSIONS,
  admin: ADMIN_PERMISSIONS,
  owner: PERMISSIONS,
};

export function hasPermission(role: WorkspaceRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export const ENVIRONMENT_TYPES = ['staging', 'testing'] as const;
export type EnvironmentType = (typeof ENVIRONMENT_TYPES)[number];

export const TARGET_ROLE_TYPES = ['authenticated', 'guest'] as const;
export type TargetRoleType = (typeof TARGET_ROLE_TYPES)[number];

export const DISCOVERY_RUN_STATUSES = [
  'queued',
  'preparing',
  'authenticating',
  'exploring',
  'processing',
  'completed',
  'completed_with_warnings',
  'failed',
  'cancelled',
] as const;
export type DiscoveryRunStatus = (typeof DISCOVERY_RUN_STATUSES)[number];

export const TEST_CASE_SOURCES = ['ai', 'manual', 'imported'] as const;
export type TestCaseSource = (typeof TEST_CASE_SOURCES)[number];

export const TEST_CASE_VERSION_STATUSES = [
  'draft',
  'in_review',
  'approved',
  'rejected',
  'superseded',
] as const;
export type TestCaseVersionStatus = (typeof TEST_CASE_VERSION_STATUSES)[number];

export const TEST_CASE_PRIORITIES = ['critical', 'high', 'medium', 'low'] as const;
export type TestCasePriority = (typeof TEST_CASE_PRIORITIES)[number];

export const EXECUTION_RUN_TYPES = ['single', 'suite', 'all'] as const;
export type ExecutionRunType = (typeof EXECUTION_RUN_TYPES)[number];

export const EXECUTION_RUN_STATUSES = [
  'queued',
  'preparing',
  'running',
  'validating',
  'completed',
  'completed_with_warnings',
  'failed_to_start',
  'cancelled',
] as const;
export type ExecutionRunStatus = (typeof EXECUTION_RUN_STATUSES)[number];

export const EXECUTION_ITEM_STATUSES = [
  'queued',
  'preparing',
  'running',
  'validating',
  'completed',
  'cancelled',
  'failed_to_start',
] as const;
export type ExecutionItemStatus = (typeof EXECUTION_ITEM_STATUSES)[number];

export const TEST_OUTCOMES = ['pass', 'fail', 'inconclusive', 'skipped'] as const;
export type TestOutcome = (typeof TEST_OUTCOMES)[number];

export const ARTIFACT_TYPES = [
  'screenshot',
  'trace',
  'video',
  'dom_snapshot',
  'network_log',
  'console_log',
  'report_file',
] as const;
export type ArtifactType = (typeof ARTIFACT_TYPES)[number];

export const AI_PROVIDER_TYPES = [
  'openai',
  'gemini',
  'anthropic',
  'openai_compatible',
] as const;
export type AiProviderType = (typeof AI_PROVIDER_TYPES)[number];

export const AI_TASK_TYPES = [
  'exploration',
  'test_generation',
  'failure_analysis',
  'test_repair',
] as const;
export type AiTaskType = (typeof AI_TASK_TYPES)[number];

export const SSE_RESOURCE_TYPES = ['discovery', 'execution', 'generation'] as const;
export type SseResourceType = (typeof SSE_RESOURCE_TYPES)[number];

export const SSE_EVENT_TYPES = [
  'discovery.status.changed',
  'discovery.role.started',
  'discovery.page.visited',
  'discovery.finding.created',
  'discovery.coverage.updated',
  'generation.status.changed',
  'generation.completed',
  'generation.failed',
  'execution.status.changed',
  'execution.item.started',
  'execution.step.started',
  'execution.step.completed',
  'execution.assertion.completed',
  'execution.artifact.created',
  'execution.item.completed',
  'execution.completed',
  'execution.cancelled',
] as const;
export type SseEventType = (typeof SSE_EVENT_TYPES)[number];

