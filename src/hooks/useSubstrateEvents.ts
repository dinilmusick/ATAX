import { useEffect, useRef, useState } from 'react';

export interface SubstrateChangeEvent {
  table: string;
  eventType: 'INSERT' | 'UPDATE' | 'DELETE' | string;
  record: Record<string, unknown> | null;
  oldRecord: Record<string, unknown> | null;
  commitTimestamp: string;
}

export function useSubstrateEvents(options: {
  tables: string[];
  enabled?: boolean;
  onEvent: (event: SubstrateChangeEvent) => void;
}): { connected: boolean } {
  const { tables, enabled = true, onEvent } = options;
  const [connected, setConnected] = useState(false);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const tablesKey = tables.join(',');

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof EventSource === 'undefined') {
      setConnected(false);
      return undefined;
    }

    const tableSet = new Set(tablesKey.split(',').filter(Boolean));
    const source = new EventSource('/api/substrate/events');

    const handleConnected = () => setConnected(true);
    const handleChange = (msg: MessageEvent<string>) => {
      try {
        const parsed = JSON.parse(msg.data) as SubstrateChangeEvent;
        if (tableSet.size === 0 || tableSet.has(parsed.table)) {
          onEventRef.current(parsed);
        }
      } catch {
        // ignore malformed event payload
      }
    };
    const handleError = () => setConnected(false);

    source.addEventListener('connected', handleConnected as EventListener);
    source.addEventListener('substrate_change', handleChange as EventListener);
    source.addEventListener('error', handleError);

    return () => {
      setConnected(false);
      source.removeEventListener('connected', handleConnected as EventListener);
      source.removeEventListener('substrate_change', handleChange as EventListener);
      source.removeEventListener('error', handleError);
      source.close();
    };
  }, [enabled, tablesKey]);

  return { connected };
}
