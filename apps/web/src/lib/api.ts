export interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
    details?: Array<{ field?: string; reason: string }>;
  };
}

let csrfTokenStore = '';
let activeWorkspaceIdStore = '';

export function setApiAuthContext(csrfToken: string, workspaceId: string) {
  csrfTokenStore = csrfToken;
  activeWorkspaceIdStore = workspaceId;
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const method = (init.method ?? 'GET').toUpperCase();

  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (csrfTokenStore && method !== 'GET' && method !== 'HEAD') {
    headers.set('X-CSRF-Token', csrfTokenStore);
  }
  if (activeWorkspaceIdStore) {
    headers.set('X-Workspace-Id', activeWorkspaceIdStore);
  }

  const res = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const json = (await res.json().catch(() => ({}))) as { data?: T } & ApiErrorPayload;
  if (!res.ok) {
    const detailText = json.error?.details?.map((d) => d.reason).join('; ');
    throw new Error(detailText || json.error?.message || `Request failed (${res.status})`);
  }

  return json.data as T;
}

