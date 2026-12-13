import test from "node:test";
import assert from "node:assert/strict";
import { CredentialVaultService } from "./credentialVaultService.ts";
import { AccountGroupsService } from "./accountGroupsService.ts";
import { ProviderOnboardingService } from "./providerOnboardingService.ts";
import {
  createBrowserAndAccountsRuntime,
  dispatchBrowserAndAccountsRequest,
} from "./browserControlPlane.ts";
import { createSettingsControlPlane } from "./settingsControlPlane.ts";
import { createRateLimiter } from "../browser/security.ts";

test("Credential Vault: create, write-only readback, update, rotate, revoke, delete, and scoped delivery", async () => {
  const vault = new CredentialVaultService();

  const created = await vault.createCredential({
    ownerSubject: "op-1",
    provider: "google",
    alias: "WORK_LOGIN",
    credentialType: "password",
    secretValue: "S3cur3-P@ssword!",
    allowedScopes: ["browser:login:google"],
    metadata: { username: "alice@example.com", password: "should-be-stripped" },
  });

  assert.ok(created.credentialRef.startsWith("cred_"));
  assert.equal(created.version, 1);
  assert.equal(created.status, "active");
  // Raw secret never appears in metadata or list readback
  assert.equal(JSON.stringify(created).includes("S3cur3-P@ssword!"), false);
  assert.equal("password" in created.metadata, false);

  const listed = vault.listCredentials("op-1");
  assert.equal(listed.length, 1);
  assert.equal(JSON.stringify(listed).includes("S3cur3-P@ssword!"), false);

  // Auditable minimum-necessary scoped delivery succeeds for allowed scope
  const delivered = await vault.deliverScopedCredential({
    credentialRef: created.credentialRef,
    ownerSubject: "op-1",
    requiredScope: "browser:login:google",
    actorId: "browser-worker-1",
    purpose: "authenticate google session",
  });
  assert.equal(delivered.secretValue, "S3cur3-P@ssword!");

  // Disallowed scope denied & audited
  await assert.rejects(
    () =>
      vault.deliverScopedCredential({
        credentialRef: created.credentialRef,
        ownerSubject: "op-1",
        requiredScope: "admin:all",
        actorId: "browser-worker-1",
        purpose: "unauthorized scope",
      }),
    /not permitted/i
  );

  // Cross-owner denied
  await assert.rejects(
    () =>
      vault.deliverScopedCredential({
        credentialRef: created.credentialRef,
        ownerSubject: "op-2",
        requiredScope: "browser:login:google",
        actorId: "browser-worker-1",
        purpose: "cross-owner",
      }),
    /Forbidden/i
  );

  // Rotate bumps version and updates delivered secret
  const rotated = await vault.rotateCredential({
    credentialRef: created.credentialRef,
    ownerSubject: "op-1",
    newSecretValue: "N3w-Rot@ted-Pass!",
  });
  assert.equal(rotated.version, 2);
  const deliveredV2 = await vault.deliverScopedCredential({
    credentialRef: created.credentialRef,
    ownerSubject: "op-1",
    requiredScope: "browser:login:google",
    actorId: "browser-worker-1",
    purpose: "verify rotated password",
  });
  assert.equal(deliveredV2.secretValue, "N3w-Rot@ted-Pass!");
  assert.equal(deliveredV2.version, 2);

  // Revoke blocks future deliveries
  await vault.revokeCredential({
    credentialRef: created.credentialRef,
    ownerSubject: "op-1",
    reason: "compromised",
  });
  await assert.rejects(
    () =>
      vault.deliverScopedCredential({
        credentialRef: created.credentialRef,
        ownerSubject: "op-1",
        requiredScope: "browser:login:google",
        actorId: "browser-worker-1",
        purpose: "after revoke",
      }),
    /not active/i
  );

  // Delete removes credential from active listings
  const del = await vault.deleteCredential({ credentialRef: created.credentialRef, ownerSubject: "op-1" });
  assert.equal(del.deleted, true);
  assert.equal(vault.listCredentials("op-1").length, 0);
  assert.ok(vault.listAuditEvents("op-1", created.credentialRef).length >= 5);
});

test("Account Groups: create, rename, attach, move, explicit delete modes, and non-merging by email alone", async () => {
  const vault = new CredentialVaultService();
  const groups = new AccountGroupsService({ vault });

  // Non-merging invariant: two distinct unverified accounts sharing only an email string MUST NOT merge!
  const g1 = groups.createOrResolveVerifiedGroup({
    ownerSubject: "op-1",
    displayName: "xyz@gmail.com (Personal)",
    primaryProvider: "google",
    canonicalSubject: null,
    emailHint: "xyz@gmail.com",
  });
  const g2 = groups.createOrResolveVerifiedGroup({
    ownerSubject: "op-1",
    displayName: "xyz@gmail.com (Separate Service)",
    primaryProvider: "google",
    canonicalSubject: null,
    emailHint: "xyz@gmail.com",
  });
  assert.notEqual(g1.group.groupId, g2.group.groupId);
  assert.equal(g2.matchedExistingVerifiedIdentity, false);

  // Verified provider subject DOES resolve to the same canonical group
  const v1 = groups.createOrResolveVerifiedGroup({
    ownerSubject: "op-1",
    displayName: "xyz@gmail.com",
    primaryProvider: "google",
    canonicalSubject: "google-sub-998877",
    emailHint: "xyz@gmail.com",
  });
  const v2 = groups.createOrResolveVerifiedGroup({
    ownerSubject: "op-1",
    displayName: "xyz@gmail.com",
    primaryProvider: "google",
    canonicalSubject: "google-sub-998877",
    emailHint: "xyz@gmail.com",
  });
  assert.equal(v1.group.groupId, v2.group.groupId);
  assert.equal(v2.matchedExistingVerifiedIdentity, true);

  // Rename group
  const renamed = groups.renameGroup({
    groupId: v1.group.groupId,
    ownerSubject: "op-1",
    displayName: "Primary Google (xyz@gmail.com)",
  });
  assert.equal(renamed.displayName, "Primary Google (xyz@gmail.com)");

  // Attach service, move service between groups
  const cred = await vault.createCredential({
    ownerSubject: "op-1",
    provider: "google",
    alias: "GMAIL_OAUTH",
    credentialType: "oauth",
    secretValue: '{"accessToken":"tok"}',
  });
  const svc = groups.attachServiceConnection({
    ownerSubject: "op-1",
    groupId: v1.group.groupId,
    provider: "google",
    serviceKey: "gmail",
    displayLabel: "Gmail",
    authMode: "oauth",
    credentialRef: cred.credentialRef,
    verifiedProviderSubject: "google-sub-998877",
  });
  assert.equal(svc.groupId, v1.group.groupId);

  const moved = groups.moveServiceConnection({
    connectionId: svc.connectionId,
    ownerSubject: "op-1",
    targetGroupId: g1.group.groupId,
  });
  assert.equal(moved.groupId, g1.group.groupId);

  // Ambiguous delete without explicit deleteMode rejected
  await assert.rejects(
    () =>
      groups.deleteGroup({
        groupId: g1.group.groupId,
        ownerSubject: "op-1",
        deleteMode: "invalid" as never,
      }),
    /Explicit deleteMode is required/i
  );

  // Delete with keep_services_ungrouped preserves service connection
  const kept = await groups.deleteGroup({
    groupId: g1.group.groupId,
    ownerSubject: "op-1",
    deleteMode: "keep_services_ungrouped",
  });
  assert.deepEqual(kept.ungroupedConnections, [svc.connectionId]);
  assert.equal(groups.listAccountGroupsView("op-1").ungroupedServices.length, 1);

  // Move into g2 and delete with revoke_and_delete_services -> revokes Vault credential & removes connection
  groups.moveServiceConnection({
    connectionId: svc.connectionId,
    ownerSubject: "op-1",
    targetGroupId: g2.group.groupId,
  });
  const revoked = await groups.deleteGroup({
    groupId: g2.group.groupId,
    ownerSubject: "op-1",
    deleteMode: "revoke_and_delete_services",
  });
  assert.deepEqual(revoked.revokedConnections, [svc.connectionId]);
  assert.equal(groups.listAccountGroupsView("op-1").ungroupedServices.length, 0);
  const credsAfter = vault.listCredentials("op-1");
  assert.equal(credsAfter[0].status, "revoked");
});

test("Google multi-service onboarding and Meta/Instagram/WhatsApp official API boundaries", async () => {
  const vault = new CredentialVaultService();
  const groups = new AccountGroupsService({ vault });
  const onboarding = new ProviderOnboardingService({
    vault,
    groups,
    env: { GOOGLE_OAUTH_CLIENT_ID: "google-cid-1", META_OAUTH_APP_ID: "meta-app-1" },
  });

  // Google multi-service onboarding under one verified sub -> separate service connections in same group
  const gmailStart = await onboarding.startOAuthFlow({
    ownerSubject: "op-1",
    serviceKey: "gmail",
    redirectUri: "https://atax.example.com/api/accounts/oauth/callback",
  });
  assert.ok(gmailStart.authorizationUrl.includes("accounts.google.com"));
  assert.equal(gmailStart.codeChallengeMethod, "S256");

  const gmailDone = await onboarding.completeOAuthCallback({
    ownerSubject: "op-1",
    state: gmailStart.state,
    verifiedSubject: "google-sub-12345",
    email: "xyz@gmail.com",
    tokenPayload: { accessToken: "ya29.gmail_secret", refreshToken: "1//ref_gmail" },
  });

  const driveStart = await onboarding.startOAuthFlow({
    ownerSubject: "op-1",
    serviceKey: "drive",
    redirectUri: "https://atax.example.com/api/accounts/oauth/callback",
  });
  const driveDone = await onboarding.completeOAuthCallback({
    ownerSubject: "op-1",
    state: driveStart.state,
    verifiedSubject: "google-sub-12345",
    email: "xyz@gmail.com",
    tokenPayload: { accessToken: "ya29.drive_secret", refreshToken: "1//ref_drive" },
  });

  assert.equal(gmailDone.groupId, driveDone.groupId);
  assert.notEqual(gmailDone.connection.connectionId, driveDone.connection.connectionId);
  assert.equal(gmailDone.connection.serviceKey, "gmail");
  assert.equal(driveDone.connection.serviceKey, "drive");

  // Meta / Instagram / WhatsApp onboarding boundaries
  const catalog = onboarding.getOnboardingCatalog();
  assert.equal(catalog.configured.googleOAuthConfigured, true);
  assert.equal(catalog.configured.metaOAuthConfigured, true);
  assert.ok(catalog.meta.some((m) => m.serviceKey === "instagram" && /Graph API/i.test(m.officialApiBoundary)));
  assert.ok(catalog.meta.some((m) => m.serviceKey === "whatsapp" && /Business Cloud API/i.test(m.officialApiBoundary)));

  const waStart = await onboarding.startOAuthFlow({
    ownerSubject: "op-1",
    serviceKey: "whatsapp",
    redirectUri: "https://atax.example.com/api/accounts/oauth/callback",
  });
  assert.ok(waStart.authorizationUrl.includes("facebook.com"));
  assert.ok(waStart.scopes.includes("whatsapp_business_messaging"));
});

test("HTTP control plane security (401 auth, 403 CSRF, 429 rate limit) and GitHub account regression", async () => {
  // 1. Existing GitHub settings catalog regression check
  const settings = createSettingsControlPlane({});
  const cat = settings.catalog();
  assert.equal(cat.status, 200);
  assert.ok((cat.body.providerIds as string[]).includes("github"));

  // 2. Unauthenticated request rejected with 401
  const runtime = createBrowserAndAccountsRuntime({}, {
    authenticate: async (req) => {
      const user = req.headers.get("x-test-user");
      return user ? { authenticated: true, ownerSubject: user } : { authenticated: false };
    },
  });
  runtime.rateLimiter = createRateLimiter({ maxRequests: 10, windowMs: 60_000 });

  const unauth = await dispatchBrowserAndAccountsRequest(
    new Request("https://atax.example.com/api/browser/sessions"),
    runtime
  );
  assert.equal(unauth?.status, 401);

  // 3. Cross-origin mutating request rejected with 403 CSRF
  const csrf = await dispatchBrowserAndAccountsRequest(
    new Request("https://atax.example.com/api/accounts/groups", {
      method: "POST",
      headers: {
        "x-test-user": "op-1",
        origin: "https://evil.attacker.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ displayName: "Blocked" }),
    }),
    runtime
  );
  assert.equal(csrf?.status, 403);

  // 4. Authenticated same-origin request succeeds & enforces owner isolation
  const created = await dispatchBrowserAndAccountsRequest(
    new Request("https://atax.example.com/api/accounts/groups", {
      method: "POST",
      headers: {
        "x-test-user": "op-1",
        origin: "https://atax.example.com",
        "content-type": "application/json",
      },
      body: JSON.stringify({ displayName: "Work Group", primaryProvider: "google" }),
    }),
    runtime
  );
  assert.equal(created?.status, 201);
  const groupId = (created?.body.group as { groupId: string }).groupId;

  const crossOwnerRename = await dispatchBrowserAndAccountsRequest(
    new Request(`https://atax.example.com/api/accounts/groups/${groupId}`, {
      method: "PATCH",
      headers: {
        "x-test-user": "op-2",
        origin: "https://atax.example.com",
        "content-type": "application/json",
      },
      body: JSON.stringify({ displayName: "Hijacked" }),
    }),
    runtime
  );
  assert.equal(crossOwnerRename?.status, 403);

  // 5. Rate limit enforcement (429)
  runtime.rateLimiter = createRateLimiter({ maxRequests: 1, windowMs: 60_000 });
  const r1 = await dispatchBrowserAndAccountsRequest(
    new Request("https://atax.example.com/api/accounts/groups", { headers: { "x-test-user": "op-rate" } }),
    runtime
  );
  assert.equal(r1?.status, 200);
  const r2 = await dispatchBrowserAndAccountsRequest(
    new Request("https://atax.example.com/api/accounts/groups", { headers: { "x-test-user": "op-rate" } }),
    runtime
  );
  assert.equal(r2?.status, 429);
});

test("Cloudflare vault credential resolution, Live View stream resolution, and session reattach", async () => {
  let nextTabNum = 2;
  const cfFetcher: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || "GET").toUpperCase();
    if (method === "GET" && url.endsWith("/devtools/session")) {
      return new Response(JSON.stringify([{ sessionId: "cf_live_1" }]), { status: 200 });
    }
    if (method === "POST" && url.includes("/devtools/browser?")) {
      return new Response(
        JSON.stringify({ sessionId: "cf_live_1", targets: [{ id: "t1", type: "page", url: "about:blank" }] }),
        { status: 200 }
      );
    }
    if (method === "GET" && url.includes("/json/list")) {
      return new Response(
        JSON.stringify([{ id: "t2", type: "page", url: "https://github.com/dinilsmobileapps/atax-remote-android/settings/secrets/actions", title: "Actions secrets" }]),
        { status: 200 }
      );
    }
    if (method === "PUT" && url.includes("/json/new")) {
      const targetId = `t${nextTabNum++}`;
      const rawUrl = url.includes("?") ? decodeURIComponent(url.split("?")[1]) : "about:blank";
      return new Response(JSON.stringify({ id: targetId, url: rawUrl, title: "Opened Tab" }), { status: 200 });
    }
    if (method === "POST" && url.endsWith("/live_view")) {
      return new Response(
        JSON.stringify({ devtoolsFrontendUrl: "https://browser-run.cloudflare.com/live/ephemeral-jwt-token" }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const runtime = createBrowserAndAccountsRuntime(
    {
      CF_KEY_TODADJP: "cf-vault-token-todadjp",
      CLOUDFLARE_ACCOUNT_ID_TODADJP: "66d0445d1a4373ff430e092c2ffb8f87",
    },
    {
      fetcher: cfFetcher,
      authenticate: async () => ({ authenticated: true, ownerSubject: "atax-operator" }),
    }
  );
  assert.equal(runtime.cloudflareAccountAlias, "TODADJP");
  assert.equal(runtime.coordinator.hasCloudflareAdapter(), true);

  const createRes = await dispatchBrowserAndAccountsRequest(
    new Request("https://atax.local/api/browser/sessions", {
      method: "POST",
      headers: { Origin: "https://atax.local", "Content-Type": "application/json" },
      body: JSON.stringify({
        startUrl: "https://github.com/dinilsmobileapps/atax-remote-android/settings/secrets/actions",
        currentIntent: "Open GitHub Actions secrets page",
        requirements: { preferredPlatform: "cloudflare", requireLiveView: true },
      }),
    }),
    runtime
  );
  assert.equal(createRes?.status, 201);
  const sessionId = (createRes?.body.session as { sessionId: string }).sessionId;

  const lvRes = await dispatchBrowserAndAccountsRequest(
    new Request(`https://atax.local/api/browser/sessions/${sessionId}/live-view`, {
      method: "POST",
      headers: { Origin: "https://atax.local", "Content-Type": "application/json" },
      body: JSON.stringify({ scope: "interact", ttlSeconds: 300 }),
    }),
    runtime
  );
  assert.equal(lvRes?.status, 200);
  const grant = lvRes?.body.grant as { capabilityToken: string; viewerEndpoint: string };
  assert.ok(grant.capabilityToken.startsWith("vcap."));

  const badStream = await dispatchBrowserAndAccountsRequest(
    new Request(`https://atax.local${grant.viewerEndpoint}?token=invalid`, { method: "GET" }),
    runtime
  );
  assert.equal(badStream?.status, 403);

  const goodStream = await dispatchBrowserAndAccountsRequest(
    new Request(`https://atax.local${grant.viewerEndpoint}?token=${encodeURIComponent(grant.capabilityToken)}`, {
      method: "GET",
    }),
    runtime
  );
  assert.equal(goodStream?.status, 200);
  const stream = goodStream?.body.stream as { embedUrl: string; readonly: boolean };
  assert.equal(stream.embedUrl, "https://browser-run.cloudflare.com/live/ephemeral-jwt-token");
  assert.equal(stream.readonly, false);

  const redirectStream = await dispatchBrowserAndAccountsRequest(
    new Request(
      `https://atax.local${grant.viewerEndpoint}?token=${encodeURIComponent(grant.capabilityToken)}&redirect=1`,
      { method: "GET" }
    ),
    runtime
  );
  assert.equal(redirectStream?.status, 302);
  assert.equal(redirectStream?.headers?.Location, "https://browser-run.cloudflare.com/live/ephemeral-jwt-token");

  const coldRuntime = createBrowserAndAccountsRuntime(
    {
      CF_KEY_TODADJP: "cf-vault-token-todadjp",
      CLOUDFLARE_ACCOUNT_ID_TODADJP: "66d0445d1a4373ff430e092c2ffb8f87",
    },
    {
      fetcher: cfFetcher,
      authenticate: async () => ({ authenticated: true, ownerSubject: "atax-operator" }),
    }
  );
  const reattachRes = await dispatchBrowserAndAccountsRequest(
    new Request(`https://atax.local/api/browser/sessions/${sessionId}/reattach`, {
      method: "POST",
      headers: { Origin: "https://atax.local", "Content-Type": "application/json" },
      body: JSON.stringify({ providerSessionId: "cf_live_1" }),
    }),
    coldRuntime
  );
  assert.equal(reattachRes?.status, 200);
  assert.equal((reattachRes?.body.session as { sessionId: string }).sessionId, sessionId);
});
