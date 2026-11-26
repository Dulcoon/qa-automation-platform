import { useEffect, useRef } from 'react';

export function useLiveResourceEvents(
  resourceType: 'discovery' | 'execution' | 'generation' | null,
  resourceId: string | null | undefined,
  onSignal: () => void,
) {
  const callbackRef = useRef(onSignal);
  callbackRef.current = onSignal;

  useEffect(() => {
    if (!resourceType || typeof window === 'undefined' || typeof EventSource === 'undefined') {
      return;
    }

    const params = new URLSearchParams({ resourceType });
    if (resourceId) params.set('resourceId', resourceId);
    const source = new EventSource(`/api/v1/events?${params.toString()}`, {
      withCredentials: true,
    });

    const handleMessage = (ev: MessageEvent) => {
      try {
        const parsed = JSON.parse(String(ev.data)) as { eventType?: string };
        if (parsed.eventType && parsed.eventType !== 'heartbeat') {
          callbackRef.current();
        }
      } catch {
        // Ignore non-JSON frames
      }
    };

    source.addEventListener('message', handleMessage);
    return () => {
      source.removeEventListener('message', handleMessage);
      source.close();
    };
  }, [resourceType, resourceId]);
}

