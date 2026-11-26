import type { SseEventType, SseResourceType } from './enums.js';

export const API_ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'CSRF_INVALID',
  'WORKSPACE_ACCESS_DENIED',
  'PROJECT_NOT_FOUND',
  'ENVIRONMENT_NOT_ALLOWED',
  'TARGET_HOST_NOT_ALLOWED',
  'TARGET_UNREACHABLE',
  'TARGET_CREDENTIAL_INVALID',
  'AI_PROVIDER_NOT_CONFIGURED',
  'AI_MODEL_CAPABILITY_MISSING',
  'AI_PROVIDER_RATE_LIMITED',
  'DISCOVERY_LIMIT_EXCEEDED',
  'TEST_CASE_NOT_APPROVED',
  'EXECUTION_CONCURRENCY_LIMIT',
  'WORKER_UNAVAILABLE',
  'JOB_ALREADY_FINISHED',
  'ARTIFACT_EXPIRED',
  'INTERNAL_ERROR',
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export interface PaginationMeta {
  nextCursor: string | null;
  hasMore: boolean;
}

export interface ApiSuccessResponse<T> {
  data: T;
  meta: {
    requestId: string;
  };
}

export interface ApiListResponse<T> {
  data: T[];
  meta: {
    requestId: string;
    pagination: PaginationMeta;
  };
}

export interface ApiErrorDetail {
  field?: string;
  reason: string;
}

export interface ApiErrorResponse {
  error: {
    code: ApiErrorCode;
    message: string;
    details?: ApiErrorDetail[];
    requestId: string;
  };
}

export interface SseEventEnvelope<T = Record<string, unknown>> {
  eventId: string;
  resourceType: SseResourceType;
  resourceId: string;
  eventType: SseEventType;
  occurredAt: string;
  data: T;
}

export const QUEUE_NAMES = {
  DISCOVERY: 'qa-discovery-jobs',
  EXECUTION: 'qa-execution-jobs',
  GENERATION: 'qa-generation-jobs',
} as const;

export const REDIS_CHANNELS = {
  LIVE_EVENTS: 'qa-platform:live-events',
} as const;

