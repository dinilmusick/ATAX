import { inspectSupabaseConnection } from './supabaseVault.ts';

export const REALTIME_TABLES = [
  'atax_agent_instances',
  'atax_workers',
  'atax_local_workers',
  'atax_local_worker_jobs',
  'atax_work_triggers',
  'atax_work_sockets',
  'visions',
  'goals',
  'tasks',
  'work_nodes',
] as const;

interface PhoenixMessage {
  topic?: string;
  event?: string;
  payload?: {
    data?: {
      table?: string;
      type?: string;
      record?: Record<string, unknown>;
      old_record?: Record<string, unknown>;
      commit_timestamp?: string;
    };
  };
  ref?: string | null;
}

function encodeSse(event: string, data: unknown): Uint8Array {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  return new TextEncoder().encode(payload);
}

async function openRealtimeSocket(
  baseUrl: string,
  apiKey: string
): Promise<WebSocket> {
  const parsed = new URL(baseUrl);
  const wsProto = parsed.protocol === 'http:' ? 'ws:' : 'wss:';
  const wsUrl = `${wsProto}//${parsed.host}/realtime/v1/websocket?apikey=${encodeURIComponent(apiKey)}&vsn=1.0.0`;

  // In Cloudflare Workers, fetch() with Upgrade: websocket returns response.webSocket
  if (typeof WebSocket === 'undefined') {
    const httpProto = parsed.protocol === 'http:' ? 'http:' : 'https:';
    const httpUrl = `${httpProto}//${parsed.host}/realtime/v1/websocket?apikey=${encodeURIComponent(apiKey)}&vsn=1.0.0`;
    const resp = (await fetch(httpUrl, {
      headers: {
        Upgrade: 'websocket',
        apikey: apiKey,
        Authorization: `Bearer ${apiKey}`,
      },
    })) as Response & { webSocket?: WebSocket & { accept?: () => void } };
    if (!resp.webSocket) {
      throw new Error('Unable to establish Supabase Realtime WebSocket.');
    }
    resp.webSocket.accept?.();
    return resp.webSocket;
  }

  return new WebSocket(wsUrl);
}

export function createSubstrateEventsResponse(
  request: Request,
  env: Record<string, string | undefined>
): Response {
  const conn = inspectSupabaseConnection(env);
  if (!conn.configured || !conn.baseUrl || !conn.apiKey) {
    return new Response(
      JSON.stringify({ error: conn.error || 'Supabase backend is not configured.' }),
      {
        status: 503,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      }
    );
  }

  const baseUrl = conn.baseUrl;
  const apiKey = conn.apiKey;
  let ws: WebSocket | null = null;
  let heartbeatId: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (heartbeatId !== null) {
      clearInterval(heartbeatId);
      heartbeatId = null;
    }
    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore close errors
      }
      ws = null;
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const safeEnqueue = (chunk: Uint8Array) => {
        if (closed) return;
        try {
          controller.enqueue(chunk);
        } catch {
          cleanup();
        }
      };

      const onAbort = () => {
        cleanup();
        try {
          controller.close();
        } catch {
          // ignore
        }
      };

      request.signal?.addEventListener('abort', onAbort, { once: true });

      try {
        ws = await openRealtimeSocket(baseUrl, apiKey);

        const joinPayload = {
          topic: 'realtime:public',
          event: 'phx_join',
          payload: {
            config: {
              broadcast: { self: false },
              presence: { key: '' },
              postgres_changes: REALTIME_TABLES.map((table) => ({
                event: '*',
                schema: 'public',
                table,
              })),
            },
            access_token: apiKey,
          },
          ref: '1',
        };

        const sendJoin = () => {
          if (!ws || closed) return;
          ws.send(JSON.stringify(joinPayload));
          safeEnqueue(
            encodeSse('connected', {
              mode: 'supabase_realtime',
              tables: REALTIME_TABLES,
              ts: new Date().toISOString(),
            })
          );
        };

        if (ws.readyState === 1) {
          sendJoin();
        } else {
          ws.addEventListener('open', sendJoin, { once: true });
        }

        let hbRef = 2;
        heartbeatId = setInterval(() => {
          if (!ws || closed || ws.readyState !== 1) return;
          try {
            ws.send(
              JSON.stringify({
                topic: 'phoenix',
                event: 'heartbeat',
                payload: {},
                ref: String(hbRef++),
              })
            );
          } catch {
            cleanup();
          }
        }, 25_000);

        ws.addEventListener('message', (evt) => {
          if (closed) return;
          try {
            const raw = typeof evt.data === 'string' ? evt.data : String(evt.data);
            const msg = JSON.parse(raw) as PhoenixMessage;
            if (msg.event === 'postgres_changes' && msg.payload?.data) {
              const change = msg.payload.data;
              safeEnqueue(
                encodeSse('substrate_change', {
                  table: change.table || '',
                  eventType: change.type || 'UPDATE',
                  record: change.record ?? null,
                  oldRecord: change.old_record ?? null,
                  commitTimestamp: change.commit_timestamp ?? new Date().toISOString(),
                })
              );
            }
          } catch {
            // ignore malformed frame
          }
        });

        ws.addEventListener('close', () => {
          cleanup();
          try {
            controller.close();
          } catch {
            // ignore
          }
        });

        ws.addEventListener('error', () => {
          safeEnqueue(
            encodeSse('stream_error', {
              message: 'Supabase Realtime WebSocket error.',
              ts: new Date().toISOString(),
            })
          );
          cleanup();
          try {
            controller.close();
          } catch {
            // ignore
          }
        });
      } catch (err) {
        safeEnqueue(
          encodeSse('stream_error', {
            message: err instanceof Error ? err.message : 'Unable to connect to Supabase Realtime.',
            ts: new Date().toISOString(),
          })
        );
        cleanup();
        try {
          controller.close();
        } catch {
          // ignore
        }
      }
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    },
  });
}
