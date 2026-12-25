export interface HostProxyResponse<T = Record<string, unknown>> {
  ok: boolean;
  status?: number;
  latencyMs?: number;
  transport?: 'mcp' | 'api';
  data?: T;
  error?: string;
  unauthorized?: boolean;
  [key: string]: unknown;
}

export interface CallHostProxyParams {
  hostId: string;
  token: string;
  action: string;
  payload?: Record<string, unknown>;
  signal?: AbortSignal;
  onUnauthorized?: () => void;
}

export async function callHostProxy<T = Record<string, unknown>>(
  params: CallHostProxyParams
): Promise<HostProxyResponse<T>> {
  const { hostId, token, action, payload = {}, signal, onUnauthorized } = params;

  const res = await fetch(`/api/hosts/${encodeURIComponent(hostId)}/proxy`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ action, payload }),
    signal,
  });

  if (res.status === 401) {
    onUnauthorized?.();
    return {
      ok: false,
      status: 401,
      unauthorized: true,
      error: 'Session expired. Please sign in again.',
    };
  }

  let parsed: Record<string, unknown> | null = null;
  try {
    const raw = await res.json();
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      parsed = raw as Record<string, unknown>;
    }
  } catch {
    parsed = null;
  }

  if (!parsed) {
    return {
      ok: false,
      status: res.status,
      error: `Invalid response from server (HTTP ${res.status}).`,
    };
  }

  return {
    ...(parsed as HostProxyResponse<T>),
    ok: Boolean(parsed.ok),
    status: typeof parsed.status === 'number' ? parsed.status : res.status,
  };
}
