import test from "node:test";
import assert from "node:assert/strict";
import { isCurrentLease, isSafeBrowserCheckpoint } from "./contracts.ts";

test("accepts bounded non-secret browser checkpoints", () => {
  assert.equal(isSafeBrowserCheckpoint({
    url: "https://example.com/dashboard",
    title: "Dashboard",
    capturedAt: new Date().toISOString(),
    workflowState: { step: "profile", retries: 1, consentSeen: true },
  }), true);
});

test("rejects credential-bearing checkpoint fields", () => {
  assert.equal(isSafeBrowserCheckpoint({
    url: "https://example.com",
    capturedAt: new Date().toISOString(),
    workflowState: { accessToken: "must-not-persist" },
  }), false);
});

test("rejects URLs that could persist authentication material", () => {
  assert.equal(isSafeBrowserCheckpoint({ url: "https://example.com/callback?access_token=secret" }), false);
  assert.equal(isSafeBrowserCheckpoint({ url: "https://user:pass@example.com/" }), false);
  assert.equal(isSafeBrowserCheckpoint({ url: "https://example.com/#session-secret" }), false);
});

test("rejects unbounded or malformed checkpoint values", () => {
  assert.equal(isSafeBrowserCheckpoint({ url: "x".repeat(4097) }), false);
  assert.equal(isSafeBrowserCheckpoint({ url: "https://example.com", workflowState: { nested: {} } }), false);
});

test("fences commands from stale worker leases", () => {
  assert.equal(isCurrentLease(4, 4), true);
  assert.equal(isCurrentLease(3, 4), false);
  assert.equal(isCurrentLease(Number.NaN, 4), false);
});
