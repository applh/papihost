'use client';

import { useCallback, useEffect, useRef } from 'react';
import { callHostProxy, type HostProxyResponse } from '@/lib/client/hostProxy';

export interface UseHostProxyOptions {
  missingHostMessage?: string;
  onUnauthorized?: () => void;
}

export type HostProxyCall = <T = Record<string, unknown>>(
  action: string,
  payload?: Record<string, unknown>,
  signal?: AbortSignal
) => Promise<HostProxyResponse<T>>;

export function useHostProxy(
  hostId: string | null | undefined,
  token: string | null | undefined,
  options?: UseHostProxyOptions
): HostProxyCall {
  const missingHostMessage = options?.missingHostMessage ?? 'No active host selected';
  const onUnauthorizedRef = useRef(options?.onUnauthorized);

  useEffect(() => {
    onUnauthorizedRef.current = options?.onUnauthorized;
  });

  return useCallback<HostProxyCall>(
    async <T = Record<string, unknown>>(
      action: string,
      payload: Record<string, unknown> = {},
      signal?: AbortSignal
    ): Promise<HostProxyResponse<T>> => {
      if (!hostId || !token) {
        return { ok: false, error: missingHostMessage };
      }

      return callHostProxy<T>({
        hostId,
        token,
        action,
        payload,
        signal,
        onUnauthorized: () => onUnauthorizedRef.current?.(),
      });
    },
    [hostId, token, missingHostMessage]
  );
}
