import test from "node:test";
import assert from "node:assert/strict";
import {
  DirectGrantError,
  DirectProviderExecutionBroker,
  type ProviderDirectGrantAdapter,
} from "./delegated-execution.ts";

function createAdapter(now: () => number, overrides: Record<string, unknown> = {}): ProviderDirectGrantAdapter {
  return {
    provider: "github",
    allowedOrigins: ["https://api.github.com"],
    async issueGrant(request) {
      return {
        endpoint: "https://api.github.com/repos/example/project/contents/README.md",
        method: request.method,
        resource: request.resource,
        expiresAt: new Date(now() + request.ttlSeconds * 1000).toISOString(),
        maxUses: request.maxUses,
        authorization: { kind: "bearer", headerName: "Authorization", value: "ghs_ephemeral_test_token" },
        ...overrides,
      } as never;
    },
  };
}

const request = {
  ownerSubject: "user-1",
  actorId: "agent-1",
  provider: "github",
  operation: "contents.read",
  resource: "repo:example/project:path:README.md",
  method: "GET" as const,
  ttlSeconds: 90,
  maxUses: 1,
  purpose: "Read one repository file",
};

test("issues a provider-native grant for direct client-to-provider execution", async () => {
  let clock = 1_800_000_000_000;
  const audit: unknown[] = [];
  const broker = new DirectProviderExecutionBroker({
    adapters: [createAdapter(() => clock)],
    now: () => clock,
    auditSink: (event) => { audit.push(event); },
  });

  const grant = await broker.issue(request);
  assert.equal(grant.delivery, "direct");
  assert.equal(grant.endpoint, "https://api.github.com/repos/example/project/contents/README.md");
  assert.equal(grant.method, "GET");
  assert.equal(grant.resource, request.resource);
  assert.equal(grant.maxUses, 1);
  assert.equal(Date.parse(grant.expiresAt), clock + 90_000);
  assert.equal(grant.authorization.kind, "bearer");
  if (grant.authorization.kind === "bearer") assert.equal(grant.authorization.value, "ghs_ephemeral_test_token");

  const auditText = JSON.stringify(audit);
  assert.equal(auditText.includes("ghs_ephemeral_test_token"), false);
  assert.equal(auditText.includes("authorization"), false);

  clock += 91_000;
  assert.equal(broker.listAudit("user-1").length, 1);
});

test("fails closed when no provider-native direct adapter exists", async () => {
  const broker = new DirectProviderExecutionBroker({ now: () => 1_800_000_000_000 });
  await assert.rejects(
    () => broker.issue(request),
    (error: unknown) => error instanceof DirectGrantError && error.code === "DIRECT_DELEGATION_UNAVAILABLE"
  );
});

test("rejects wildcard resources and excessive grant lifetimes", async () => {
  const now = () => 1_800_000_000_000;
  const broker = new DirectProviderExecutionBroker({ adapters: [createAdapter(now)], now });
  await assert.rejects(() => broker.issue({ ...request, resource: "repo:example/*" }), /concrete, bounded resource/);
  await assert.rejects(() => broker.issue({ ...request, ttlSeconds: 301 }), /TTL must be between/);
});

test("rejects provider adapters that widen resource or endpoint scope", async () => {
  const now = () => 1_800_000_000_000;
  const widenedResource = new DirectProviderExecutionBroker({
    adapters: [createAdapter(now, { resource: "repo:*" })],
    now,
  });
  await assert.rejects(() => widenedResource.issue(request), /widened or changed/);

  const wrongOrigin = new DirectProviderExecutionBroker({
    adapters: [createAdapter(now, { endpoint: "https://evil.example/collect" })],
    now,
  });
  await assert.rejects(() => wrongOrigin.issue(request), /outside its declared origin allowlist/);
});

test("Supabase direct grants reject service-role JWTs and require authenticated user JWTs", async () => {
  const now = () => 1_800_000_000_000;
  const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const jwt = (role: string) => `header.${encode({ role, sub: "user-123" })}.signature`;
  const makeSupabaseAdapter = (userJwt: string): ProviderDirectGrantAdapter => ({
    provider: "supabase",
    allowedOrigins: ["https://project.supabase.co"],
    async issueGrant(input) {
      return {
        endpoint: "https://project.supabase.co/rest/v1/documents?id=eq.1",
        method: input.method,
        resource: input.resource,
        expiresAt: new Date(now() + input.ttlSeconds * 1000).toISOString(),
        maxUses: input.maxUses,
        authorization: { kind: "supabase_rls", publishableKey: "sb_publishable_example", userJwt },
      };
    },
  });
  const supabaseRequest = { ...request, provider: "supabase", operation: "documents.read" };
  const unsafe = new DirectProviderExecutionBroker({ adapters: [makeSupabaseAdapter(jwt("service_role"))], now });
  await assert.rejects(() => unsafe.issue(supabaseRequest), /cannot be delegated as user grants/);

  const safe = new DirectProviderExecutionBroker({ adapters: [makeSupabaseAdapter(jwt("authenticated"))], now });
  const grant = await safe.issue(supabaseRequest);
  assert.equal(grant.authorization.kind, "supabase_rls");
});
