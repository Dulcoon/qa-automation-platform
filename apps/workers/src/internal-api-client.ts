import type { ApiSuccessResponse } from '@qa-platform/shared-types';

export interface ScopedJobCredentials {
  jobId: string;
  jobType: 'discovery' | 'execution';
  targetAccount: {
    username: string;
    password: string;
    loginStrategy: Record<string, unknown>;
  } | null;
  aiSecrets: Record<
    string,
    { provider: string; apiKey: string; baseUrl?: string; modelIdentifier: string }
  >;
}

export interface DiscoveryWorkerContext {
  discoveryId: string;
  projectId: string;
  cancelRequested: boolean;
  configSnapshot: {
    limits?: {
      maxPages?: number;
      maxDepth?: number;
      maxDurationSeconds?: number;
      maxActions?: number;
    };
    safetyPolicy?: {
      allowSyntheticCreate?: boolean;
      allowUpdate?: boolean;
      allowDelete?: boolean;
    };
    seedPaths?: string[];
  };
  environment: {
    id: string;
    name: string;
    baseUrl: string;
    allowedHosts: string[];
  };
  roles: Array<{
    roleRunId: string;
    roleProfileId: string;
    roleName: string;
    roleType: 'authenticated' | 'guest' | string;
    targetAccount: {
      id: string;
      label: string;
      username: string;
      password: string;
      loginStrategy: Record<string, unknown>;
    } | null;
  }>;
}

export interface ExecutionWorkerContext {
  executionId: string;
  projectId: string;
  cancelRequested: boolean;
  baseUrl: string;
  allowedHosts: string[];
  fixtures: Record<string, string>;
  items: Array<{
    executionItemId: string;
    status: string;
    caseKey: string;
    versionNumber: number;
    title: string;
    category: string;
    priority: string;
    preconditions: Array<{ type: string; value: string }>;
    roleProfile: { id: string; name: string; roleType: string } | null;
    targetAccount: {
      username: string;
      password: string;
      loginStrategy: Record<string, unknown>;
    } | null;
    steps: Array<Record<string, unknown>>;
    assertions: Array<Record<string, unknown>>;
  }>;
}

export class InternalWorkerApiClient {
  private readonly baseUrl: string;
  private readonly token: string;

  constructor(
    baseUrl = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:3001',
    token = process.env.WORKER_INTERNAL_TOKEN ?? '',
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.token = token;
  }

  private async post<T>(path: string, body: unknown, timeoutMs = 20000): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Worker-Token': this.token,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      throw new Error(`Internal API ${path} failed with HTTP ${res.status}`);
    }

    const parsed = (await res.json()) as ApiSuccessResponse<T>;
    return parsed.data;
  }

  sendHeartbeat(payload: {
    workerId: string;
    workerKind: 'discovery' | 'execution';
    activeJobs: number;
    memoryMb: number;
  }) {
    return this.post<{ accepted: boolean }>('/internal/v1/workers/heartbeat', payload, 8000);
  }

  fetchScopedCredentials(jobId: string, jobType: 'discovery' | 'execution') {
    return this.post<ScopedJobCredentials>(
      `/internal/v1/workers/jobs/${encodeURIComponent(jobId)}/credentials`,
      { jobType },
    );
  }

  fetchDiscoveryContext(discoveryId: string) {
    return this.post<DiscoveryWorkerContext>(
      `/internal/v1/workers/discoveries/${encodeURIComponent(discoveryId)}/context`,
      {},
    );
  }

  reportDiscoveryProgress(discoveryId: string, payload: Record<string, unknown>) {
    return this.post<{
      accepted: boolean;
      cancelRequested: boolean;
      screenshotArtifactId?: string | null;
    }>(`/internal/v1/workers/discoveries/${encodeURIComponent(discoveryId)}/progress`, payload);
  }

  completeDiscovery(discoveryId: string, payload: Record<string, unknown>) {
    return this.post<{
      accepted: boolean;
      status: string;
      knowledgeBaseVersionId?: string | null;
      versionNumber?: number | null;
    }>(
      `/internal/v1/workers/discoveries/${encodeURIComponent(discoveryId)}/complete`,
      payload,
      30000,
    );
  }

  fetchExecutionContext(executionId: string, workerId: string) {
    return this.post<ExecutionWorkerContext>(
      `/internal/v1/workers/executions/${encodeURIComponent(executionId)}/context`,
      { workerId },
    );
  }

  reportExecutionProgress(executionId: string, payload: Record<string, unknown>) {
    return this.post<{ accepted: boolean; cancelRequested: boolean }>(
      `/internal/v1/workers/executions/${encodeURIComponent(executionId)}/progress`,
      payload,
    );
  }

  completeExecutionItem(executionId: string, payload: Record<string, unknown>) {
    return this.post<{ accepted: boolean; cancelRequested: boolean }>(
      `/internal/v1/workers/executions/${encodeURIComponent(executionId)}/item-complete`,
      payload,
      30000,
    );
  }

  completeExecution(executionId: string, payload: { browserVersion?: string; workerId?: string }) {
    return this.post<{ status: string }>(
      `/internal/v1/workers/executions/${encodeURIComponent(executionId)}/complete`,
      payload,
    );
  }
}
