import test from "node:test";
import assert from "node:assert/strict";
import { CloudflareBrowserRunAdapter } from "./cloudflareBrowserRunAdapter.ts";
import { RemoteWorkerBrowserAdapter } from "./remoteWorkerAdapter.ts";
import { BrowserSessionCoordinator } from "./sessionCoordinator.ts";
import {
  mintViewerCapabilityToken,
  redactSensitiveObject,
  redactSensitiveText,
  validateBrowserNavigationUrl,
  validateDownloadPolicy,
  validateRedirectTarget,
  verifyViewerCapabilityToken,
} from "./security.ts";

function createMockCloudflareFetcher() {
  const activeSessions = new Map<string, { tabs: Array<{ id: string; type: string; url: string; title: string }> }>();

  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();

    if (method === "GET" && url.endsWith("/devtools/session")) {
      const list = Array.from(activeSessions.keys()).map((sessionId) => ({ sessionId, startTime: Date.now() }));
      return new Response(JSON.stringify({ success: true, result: list }), { status: 200 });
    }

    if (method === "POST" && url.includes("/devtools/browser?")) {
      const sessionId = `cf_sess_${activeSessions.size + 1}`;
      const tabs = [{ id: "target_1", type: "page", url: "about:blank", title: "New Tab" }];
      activeSessions.set(sessionId, { tabs });
      return new Response(
        JSON.stringify({
          success: true,
          result: {
            sessionId,
            targets: tabs,
            webSocketDebuggerUrl: `wss://api.cloudflare.com/secret-cdp/${sessionId}`,
          },
        }),
        { status: 200 }
      );
    }

    const listTabsMatch = /\/devtools\/browser\/([^/]+)\/json\/list$/.exec(url);
    if (method === "GET" && listTabsMatch) {
      const sess = activeSessions.get(listTabsMatch[1]);
      if (!sess) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(sess.tabs), { status: 200 });
    }

    const newTabMatch = /\/devtools\/browser\/([^/]+)\/json\/new/.exec(url);
    if (method === "PUT" && newTabMatch) {
      const sess = activeSessions.get(newTabMatch[1]);
      if (!sess) return new Response("not found", { status: 404 });
      const tab = { id: `target_${sess.tabs.length + 1}`, type: "page", url: "https://example.org", title: "Tab 2" };
      sess.tabs.push(tab);
      return new Response(JSON.stringify(tab), { status: 200 });
    }

    const closeTabMatch = /\/devtools\/browser\/([^/]+)\/json\/close\/([^/]+)$/.exec(url);
    if (method === "DELETE" && closeTabMatch) {
      const sess = activeSessions.get(closeTabMatch[1]);
      if (sess) sess.tabs = sess.tabs.filter((t) => t.id !== closeTabMatch[2]);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }

    const liveViewMatch = /\/devtools\/browser\/([^/]+)\/live_view$/.exec(url);
    if (method === "POST" && liveViewMatch) {
      if (!activeSessions.has(liveViewMatch[1])) return new Response("not found", { status: 404 });
      return new Response(
        JSON.stringify({
          success: true,
          result: {
            id: "lv_1",
            devtoolsFrontendUrl: "https://live.cloudflare.example/viewer?jwt=eyJhbGciOiJIUzI1NiJ9.payload.sig",
          },
        }),
        { status: 200 }
      );
    }

    const closeSessMatch = /\/devtools\/browser\/([^/]+)$/.exec(url);
    if (method === "DELETE" && closeSessMatch) {
      activeSessions.delete(closeSessMatch[1]);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }

    return new Response(JSON.stringify({ error: "unhandled mock route" }), { status: 404 });
  };

  return { fetcher, activeSessions };
}

test("Cloudflare Browser Run lifecycle: create, tabs, reconnect, live view, handoff, quota, and cleanup", async () => {
  const mock = createMockCloudflareFetcher();
  const cdpCalls: string[] = [];
  const adapter = new CloudflareBrowserRunAdapter({
    accountId: "cf_acc_123",
    apiToken: "cf_secret_token_never_leak",
    maxConcurrentSessions: 1,
    fetcher: mock.fetcher,
    cdpCommandSender: async (_sid, method) => {
      cdpCalls.push(method);
      return { ok: true };
    },
  });

  const session = await adapter.createSession({
    sessionId: "bsess_cf_1",
    ownerSubject: "op-1",
    requirements: { requireLiveView: true },
    startUrl: "https://example.com",
    credentialRefs: [],
    leaseEpoch: 1,
  });
  assert.equal(session.provider, "cloudflare_browser_run");
  assert.equal(session.providerSessionId, "cf_sess_1");

  const quota = await adapter.getQuotaSnapshot();
  assert.equal(quota.throttled, true);
  await assert.rejects(
    () =>
      adapter.createSession({
        sessionId: "bsess_cf_2",
        ownerSubject: "op-1",
        requirements: {},
        credentialRefs: [],
        leaseEpoch: 1,
      }),
    /concurrency limit reached/i
  );

  const tab2 = await adapter.createTab(session, "https://example.org");
  assert.equal(tab2.targetId, "target_2");
  const tabs = await adapter.listTabs(session);
  assert.equal(tabs.length, 2);
  await adapter.closeTab(session, "target_2");

  const reconnected = await adapter.reconnectSession(session);
  assert.equal(reconnected.tabs?.length, 1);

  const lv = await adapter.createLiveView(session, { mode: "tab", readonly: true });
  assert.ok(lv.viewerCapabilityRef.startsWith("cf_lv_"));
  assert.equal(lv.viewerCapabilityRef.includes("eyJ"), false);
  const resolved = adapter.resolveEphemeralLiveView(lv.viewerCapabilityRef);
  assert.ok(resolved?.devtoolsFrontendUrl.includes("live.cloudflare.example"));

  const intervention = await adapter.requestIntervention(session, {
    sessionId: "bsess_cf_1",
    reason: "mfa",
    instructions: "Approve 2FA prompt",
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    viewerCapabilityRef: "",
  });
  assert.equal(intervention.status, "pending");
  assert.ok(cdpCalls.includes("Cloudflare.handoff"));

  await adapter.closeSession(session);
  assert.equal(adapter.resolveEphemeralLiveView(lv.viewerCapabilityRef), null);
  await assert.rejects(() => adapter.reconnectSession(session), /expired/i);
});

test("Worker disconnect, heartbeat loss, lease expiry, logical failover, safe replay, and stale worker fencing", async () => {
  let clock = 1_700_000_000_000;
  const remoteAdapter = new RemoteWorkerBrowserAdapter({ heartbeatTimeoutMs: 30_000 });
  const cfMock = createMockCloudflareFetcher();
  const cfAdapter = new CloudflareBrowserRunAdapter({
    accountId: "cf_acc_123",
    apiToken: "cf_secret_token",
    fetcher: cfMock.fetcher,
  });

  const coordinator = new BrowserSessionCoordinator({
    remoteAdapter,
    cloudflareAdapter: cfAdapter,
    viewerSigningSecret: "unit-test-signing-secret-0123456789",
    leaseDurationMs: 60_000,
    reconnectWindowMs: 15_000,
    now: () => clock,
  });

  coordinator.recordWorkerHeartbeat({
    workerId: "mac-worker-1",
    online: true,
    activeSessions: 0,
    observedAt: new Date(clock).toISOString(),
    capabilities: {
      platform: "macos",
      engines: ["chrome", "chromium"],
      headful: true,
      persistentProfile: true,
      liveView: true,
      inputControl: true,
      downloads: false,
      maxConcurrentSessions: 2,
    },
  });

  const session = await coordinator.createSession({
    ownerSubject: "user-1",
    startUrl: "https://app.example.com/start",
    currentIntent: "Checkout workflow",
    workflowSteps: [
      {
        stepKey: "step_open_dashboard",
        description: "Navigate to dashboard",
        idempotent: true,
        command: { type: "navigate", payload: { url: "https://app.example.com/dashboard" } },
      },
      {
        stepKey: "step_submit_payment",
        description: "Non-idempotent charge submission",
        idempotent: false,
        command: { type: "click", payload: { selector: "#pay-now" } },
      },
    ],
  });
  assert.equal(session.provider, "atax_remote");
  assert.equal(session.workerId, "mac-worker-1");
  assert.equal(session.lease?.epoch, 1);

  clock += 40_000;
  const tooEarly = await coordinator.evaluateAndFailover({
    sessionId: session.sessionId,
    ownerSubject: "user-1",
  });
  assert.equal(tooEarly.recovered, false);
  assert.match(tooEarly.reason, /reconnect window/i);

  clock += 40_000;
  const failover = await coordinator.evaluateAndFailover({
    sessionId: session.sessionId,
    ownerSubject: "user-1",
  });
  assert.equal(failover.recovered, true);
  assert.equal(failover.session.provider, "cloudflare_browser_run");
  assert.equal(failover.session.lease?.epoch, 2);
  assert.equal(failover.session.recoveryMetadata?.migrationMode, "logical_checkpoint_recovery");
  assert.deepEqual(failover.replayedSteps, ["step_open_dashboard"]);
  assert.deepEqual(failover.skippedNonIdempotentSteps, ["step_submit_payment"]);

  assert.throws(
    () =>
      coordinator.heartbeatSession({
        sessionId: session.sessionId,
        workerId: "mac-worker-1",
        leaseEpoch: 1,
      }),
    /Stale worker lease fenced/i
  );

  await assert.rejects(
    () =>
      coordinator.executeCommand("user-1", {
        commandId: "cmd_old",
        sessionId: session.sessionId,
        leaseEpoch: 1,
        type: "navigate",
        payload: { url: "https://app.example.com/evil" },
      }),
    /Stale lease epoch rejected/i
  );
});

test("Human intervention pause, scoped Live View grant security, Done verified resume, and Failed", async () => {
  const clock = 1_700_000_000_000;
  const remoteAdapter = new RemoteWorkerBrowserAdapter();
  const coordinator = new BrowserSessionCoordinator({
    remoteAdapter,
    viewerSigningSecret: "unit-test-signing-secret-0123456789",
    now: () => clock,
  });

  coordinator.recordWorkerHeartbeat({
    workerId: "linux-worker-1",
    online: true,
    activeSessions: 0,
    observedAt: new Date(clock).toISOString(),
    capabilities: {
      platform: "linux",
      engines: ["chromium"],
      headful: false,
      persistentProfile: true,
      liveView: true,
      inputControl: true,
      downloads: false,
      maxConcurrentSessions: 2,
    },
  });

  const session = await coordinator.createSession({
    ownerSubject: "user-a",
    startUrl: "https://portal.example.com/login",
  });

  const intervention = await coordinator.requestIntervention({
    sessionId: session.sessionId,
    ownerSubject: "user-a",
    reason: "captcha",
    instructions: "Solve the visual CAPTCHA challenge",
  });
  assert.equal(intervention.status, "pending");

  await assert.rejects(
    () =>
      coordinator.executeCommand("user-a", {
        commandId: "cmd_while_paused",
        sessionId: session.sessionId,
        leaseEpoch: 1,
        type: "click",
        payload: { selector: "#next" },
      }),
    /paused awaiting human intervention/i
  );

  const grant = await coordinator.mintLiveViewGrant({
    sessionId: session.sessionId,
    ownerSubject: "user-a",
    scope: "view",
    ttlSeconds: 120,
  });
  assert.equal((await coordinator.verifyViewerGrant(grant.capabilityToken, session.sessionId, "user-a", "view")).valid, true);
  assert.equal((await coordinator.verifyViewerGrant(grant.capabilityToken, session.sessionId, "user-b", "view")).valid, false);
  assert.equal((await coordinator.verifyViewerGrant(grant.capabilityToken, session.sessionId, "user-a", "interact")).valid, false);

  assert.equal(
    (
      await verifyViewerCapabilityToken(
        grant.capabilityToken.slice(0, -4) + "AAAA",
        "unit-test-signing-secret-0123456789",
        { sessionId: session.sessionId, ownerSubject: "user-a" }
      )
    ).valid,
    false
  );

  const expiring = await mintViewerCapabilityToken(
    { sessionId: session.sessionId, ownerSubject: "user-a", scope: "view", ttlSeconds: 30, nowMs: clock },
    "unit-test-signing-secret-0123456789"
  );
  assert.equal(
    (
      await verifyViewerCapabilityToken(expiring.token, "unit-test-signing-secret-0123456789", {
        sessionId: session.sessionId,
        ownerSubject: "user-a",
        nowMs: clock + 60_000,
      })
    ).valid,
    false
  );

  const resumed = await coordinator.resolveIntervention({
    sessionId: session.sessionId,
    interventionId: intervention.interventionId,
    ownerSubject: "user-a",
    action: "done",
    verifiedCheckpoint: {
      url: "https://portal.example.com/home",
      title: "Portal Home",
      capturedAt: new Date(clock).toISOString(),
    },
  });
  assert.equal(resumed.intervention.status, "completed");
  assert.equal(resumed.session.status, "active");

  const int2 = await coordinator.requestIntervention({
    sessionId: session.sessionId,
    ownerSubject: "user-a",
    reason: "mfa",
    instructions: "Enter SMS code",
  });
  const failed = await coordinator.resolveIntervention({
    sessionId: session.sessionId,
    interventionId: int2.interventionId,
    ownerSubject: "user-a",
    action: "failed",
    note: "SMS never arrived",
  });
  assert.equal(failed.intervention.status, "failed");
  assert.equal(failed.session.status, "failed");
});

test("Security guards: SSRF, redirect revalidation, download policy, and secret redaction", () => {
  assert.equal(validateBrowserNavigationUrl("https://example.com/app").allowed, true);
  assert.equal(validateBrowserNavigationUrl("http://127.0.0.1:8080/admin", { allowHttp: true }).allowed, false);
  assert.equal(validateBrowserNavigationUrl("http://169.254.169.254/latest/meta-data/", { allowHttp: true }).allowed, false);
  assert.equal(validateBrowserNavigationUrl("http://10.0.0.5/internal", { allowHttp: true }).allowed, false);
  assert.equal(validateBrowserNavigationUrl("file:///etc/passwd").allowed, false);
  assert.equal(validateBrowserNavigationUrl("javascript:alert(1)").allowed, false);

  assert.equal(validateRedirectTarget("https://example.com", "http://localhost:3000/secret", { allowHttp: true }).allowed, false);
  assert.equal(validateRedirectTarget("https://example.com", "/dashboard").allowed, true);

  assert.equal(validateDownloadPolicy({ filename: "report.pdf", downloadsEnabled: false }).allowed, false);
  assert.equal(validateDownloadPolicy({ filename: "malware.exe", downloadsEnabled: true }).allowed, false);
  assert.equal(validateDownloadPolicy({ filename: "report.pdf", sizeBytes: 1024, downloadsEnabled: true }).allowed, true);

  const redactedText = redactSensitiveText("Authorization: Bearer super_secret_tok and https://u:p@example.com?access_token=abc");
  assert.equal(redactedText.includes("super_secret_tok"), false);
  assert.equal(redactedText.includes("access_token=abc"), false);

  const redactedObj = redactSensitiveObject({
    url: "https://example.com",
    password: "my-password-123",
    cookie: "session=xyz",
    devtoolsFrontendUrl: "https://live.cf/jwt",
  });
  assert.equal(redactedObj.password, "[REDACTED]");
  assert.equal(redactedObj.cookie, "[REDACTED]");
  assert.equal(redactedObj.devtoolsFrontendUrl, "[REDACTED]");
});
