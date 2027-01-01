/**
 * TypeScript bridge for the Worker-only D1 transport implemented in the
 * zero-dependency MCP .mjs module. The repository's generic *.mjs declaration
 * does not expose named exports, so this keeps the server-side typing local.
 */
import * as runtimeModule from '../tools/atax-mcp/d1-ledger.mjs';

export type D1TransportEnv = Record<string, unknown>;

export function createD1Fetch(
  database: unknown,
  env: D1TransportEnv = {},
): (input: string | URL, options?: RequestInit) => Promise<Response> {
  const runtime = runtimeModule as unknown as {
    createD1Fetch: (db: unknown, runtimeEnv: D1TransportEnv) => (
      input: string | URL,
      options?: RequestInit,
    ) => Promise<Response>;
  };
  return runtime.createD1Fetch(database, env);
}
