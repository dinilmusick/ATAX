/**
 * Real provider-native direct execution grant adapters.
 *
 * Each adapter enforces the actual security boundary of its provider and NEVER
 * fabricates provider capabilities or exposes master/service-role credentials.
 */

import {
  DirectGrantError,
  type DirectExecutionGrant,
  type DurableGrantRecord,
  type ProviderDirectGrantAdapter,
} from "./delegated-execution.ts";

export interface SupabaseAdapterConfig {
  projectUrl: string;
  publishableKey: string;
  resolveUserJwt: (ownerSubject: string) => Promise<string | null>;
}

/**
 * Mode A: Direct delegated execution for Supabase PostgREST.
 * Enforces authenticated-user JWT + PostgreSQL Row Level Security.
 * Never delegates service_role or anon keys.
 */
export function createSupabaseDirectGrantAdapter(
  config: SupabaseAdapterConfig
): ProviderDirectGrantAdapter {
  const origin = new URL(config.projectUrl).origin;
  return {
    provider: "supabase",
    allowedOrigins: [origin],
    executionMode: "direct_delegated",
    providerEnforcesUseLimit: false,
    revocationSupported: false,
    corsBrowserCompatible: true,
    async issueGrant(request) {
      const match = /^table:([a-zA-Z_][a-zA-Z0-9_]{0,62})$/.exec(request.resource);
      if (!match) {
        throw new DirectGrantError(
          "Supabase direct grants require a concrete table:<table_name> resource.",
          "SUPABASE_RESOURCE_INVALID"
        );
      }
      const userJwt = await config.resolveUserJwt(request.ownerSubject);
      if (!userJwt) {
        throw new DirectGrantError(
          "Authenticated user JWT is unavailable for Supabase direct RLS delegation.",
          "SUPABASE_USER_JWT_MISSING",
          401
        );
      }
      const tableName = match[1];
      return {
        endpoint: `${origin}/rest/v1/${encodeURIComponent(tableName)}`,
        method: request.method,
        resource: request.resource,
        expiresAt: new Date(Date.now() + request.ttlSeconds * 1000).toISOString(),
        maxUses: request.maxUses,
        executionMode: "direct_delegated",
        providerEnforcesUseLimit: false,
        revocationSupported: false,
        authorization: {
          kind: "supabase_rls",
          publishableKey: config.publishableKey,
          userJwt,
        },
        executionInstructions: {
          headers: {
            apikey: "<authorization.publishableKey>",
            Authorization: "Bearer <authorization.userJwt>",
            "Content-Type": "application/json",
          },
          securityBoundary: "Enforced by Supabase PostgREST + PostgreSQL Row Level Security.",
        },
      };
    },
  };
}

export interface GitHubInstallationAdapterConfig {
  /** Returns a GitHub App JWT + installationId for the given repo, or null if only a broad PAT exists. */
  resolveInstallation: (
    ownerSubject: string,
    repository: string,
    accountAlias?: string
  ) => Promise<{ installationId: string; appJwt: string } | null>;
  fetcher?: typeof fetch;
}

/**
 * Mode A: Direct delegated execution for GitHub via repository-scoped GitHub App
 * installation tokens (`POST /app/installations/{id}/access_tokens`).
 * Refuses to leak broad PATs; falls back cleanly to Mode C mediated execution when
 * no GitHub App installation is configured.
 */
export function createGitHubDirectGrantAdapter(
  config: GitHubInstallationAdapterConfig
): ProviderDirectGrantAdapter {
  const fetcher = config.fetcher ?? fetch;
  return {
    provider: "github",
    allowedOrigins: ["https://api.github.com"],
    executionMode: "direct_delegated",
    providerEnforcesUseLimit: false,
    revocationSupported: true,
    corsBrowserCompatible: true,
    async issueGrant(request) {
      const match = /^repo:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?::path:([^\*{}\n\r]+))?$/.exec(request.resource);
      if (!match) {
        throw new DirectGrantError(
          "GitHub direct grants require a concrete repo:<owner>/<repo>[:path:<path>] resource.",
          "GITHUB_RESOURCE_INVALID"
        );
      }
      const repository = match[1];
      const pathPart = match[2] ?? "";
      const repoName = repository.split("/")[1];

      const installation = await config.resolveInstallation(
        request.ownerSubject,
        repository,
        request.accountAlias
      );
      if (!installation) {
        throw new DirectGrantError(
          "No repository-scoped GitHub App installation is configured; broad PATs are not delegated. Use mediated execution.",
          "DIRECT_DELEGATION_UNAVAILABLE",
          501
        );
      }

      const permissions =
        request.operation === "contents.write"
          ? { contents: "write" }
          : { contents: "read" };

      const res = await fetcher(
        `https://api.github.com/app/installations/${encodeURIComponent(installation.installationId)}/access_tokens`,
        {
          method: "POST",
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${installation.appJwt}`,
            "Content-Type": "application/json",
            "User-Agent": "ATAX-Delegation-Broker",
          },
          body: JSON.stringify({
            repositories: [repoName],
            permissions,
          }),
        }
      );

      if (!res.ok) {
        throw new DirectGrantError(
          `GitHub installation token minting failed (HTTP ${res.status}).`,
          "GITHUB_TOKEN_MINT_FAILED",
          502
        );
      }
      const data = (await res.json()) as { token?: string; expires_at?: string };
      if (!data.token) {
        throw new DirectGrantError("GitHub did not return an installation token.", "PROVIDER_GRANT_INVALID", 502);
      }

      const boundedExpiryMs = Math.min(
        Date.now() + request.ttlSeconds * 1000,
        data.expires_at ? Date.parse(data.expires_at) : Date.now() + request.ttlSeconds * 1000
      );

      const encodedPath = pathPart
        ? "/" + pathPart.split("/").map(encodeURIComponent).join("/")
        : "";

      return {
        endpoint: `https://api.github.com/repos/${repository}/contents${encodedPath}`,
        method: request.method,
        resource: request.resource,
        expiresAt: new Date(boundedExpiryMs).toISOString(),
        maxUses: request.maxUses,
        executionMode: "direct_delegated",
        providerEnforcesUseLimit: false,
        revocationSupported: true,
        authorization: {
          kind: "bearer",
          headerName: "Authorization",
          value: data.token,
        },
        executionInstructions: {
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: "Bearer <authorization.value>",
          },
          securityBoundary: `GitHub enforces single-repository (${repository}) + ${JSON.stringify(permissions)} scope.`,
        },
      };
    },
    async revokeGrant(grant: DirectExecutionGrant | DurableGrantRecord) {
      if (!("authorization" in grant) || grant.authorization.kind !== "bearer") return false;
      const res = await fetcher("https://api.github.com/installation/token", {
        method: "DELETE",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${grant.authorization.value}`,
          "User-Agent": "ATAX-Delegation-Broker",
        },
      });
      return res.status === 204 || res.ok;
    },
  };
}

export interface BackblazeB2AdapterConfig {
  resolveB2Session: (
    ownerSubject: string,
    bucketName: string,
    accountAlias?: string
  ) => Promise<{
    apiUrl: string;
    downloadUrl: string;
    authorizationToken: string;
    bucketId: string;
  } | null>;
  allowedOrigins: readonly string[];
  fetcher?: typeof fetch;
}

/**
 * Mode B: Direct signed-operation execution for Backblaze B2.
 * Uses `b2_get_download_authorization` for prefix-scoped download URLs and
 * `b2_get_upload_url` for bucket-scoped direct uploads.
 */
export function createBackblazeB2DirectGrantAdapter(
  config: BackblazeB2AdapterConfig
): ProviderDirectGrantAdapter {
  const fetcher = config.fetcher ?? fetch;
  return {
    provider: "backblaze_b2",
    allowedOrigins: config.allowedOrigins,
    executionMode: "direct_signed_operation",
    providerEnforcesUseLimit: false,
    revocationSupported: false,
    corsBrowserCompatible: true,
    async issueGrant(request) {
      const match = /^bucket:([a-zA-Z0-9-]+):key:([^\*{}\n\r]+)$/.exec(request.resource);
      if (!match) {
        throw new DirectGrantError(
          "Backblaze B2 direct grants require bucket:<bucket>:key:<object_key>.",
          "B2_RESOURCE_INVALID"
        );
      }
      const [, bucketName, objectKey] = match;
      const session = await config.resolveB2Session(
        request.ownerSubject,
        bucketName,
        request.accountAlias
      );
      if (!session) {
        throw new DirectGrantError(
          "Backblaze B2 session unavailable; use mediated execution.",
          "DIRECT_DELEGATION_UNAVAILABLE",
          501
        );
      }

      if (request.operation === "object.download" && request.method === "GET") {
        const res = await fetcher(`${session.apiUrl.replace(/\/+$/, "")}/b2api/v3/b2_get_download_authorization`, {
          method: "POST",
          headers: {
            Authorization: session.authorizationToken,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            bucketId: session.bucketId,
            fileNamePrefix: objectKey,
            validDurationInSeconds: request.ttlSeconds,
          }),
        });
        if (!res.ok) {
          throw new DirectGrantError(`Backblaze B2 download authorization failed (HTTP ${res.status}).`, "B2_AUTH_FAILED", 502);
        }
        const data = (await res.json()) as { authorizationToken?: string };
        if (!data.authorizationToken) {
          throw new DirectGrantError("Backblaze B2 returned empty download authorization token.", "PROVIDER_GRANT_INVALID", 502);
        }
        const baseDownload = `${session.downloadUrl.replace(/\/+$/, "")}/file/${encodeURIComponent(bucketName)}/${objectKey
          .split("/")
          .map(encodeURIComponent)
          .join("/")}`;
        const signedUrl = `${baseDownload}?Authorization=${encodeURIComponent(data.authorizationToken)}`;
        return {
          endpoint: baseDownload,
          method: "GET",
          resource: request.resource,
          expiresAt: new Date(Date.now() + request.ttlSeconds * 1000).toISOString(),
          maxUses: request.maxUses,
          executionMode: "direct_signed_operation",
          providerEnforcesUseLimit: false,
          revocationSupported: false,
          authorization: { kind: "signed_url", value: signedUrl },
          executionInstructions: {
            securityBoundary: "Backblaze B2 enforces bucket, exact fileNamePrefix, and validDurationInSeconds.",
          },
        };
      }

      if (request.operation === "object.upload" && request.method === "POST") {
        const res = await fetcher(`${session.apiUrl.replace(/\/+$/, "")}/b2api/v3/b2_get_upload_url`, {
          method: "POST",
          headers: {
            Authorization: session.authorizationToken,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ bucketId: session.bucketId }),
        });
        if (!res.ok) {
          throw new DirectGrantError(`Backblaze B2 upload URL request failed (HTTP ${res.status}).`, "B2_UPLOAD_URL_FAILED", 502);
        }
        const data = (await res.json()) as { uploadUrl?: string; authorizationToken?: string };
        if (!data.uploadUrl || !data.authorizationToken) {
          throw new DirectGrantError("Backblaze B2 returned incomplete upload grant.", "PROVIDER_GRANT_INVALID", 502);
        }
        return {
          endpoint: data.uploadUrl,
          method: "POST",
          resource: request.resource,
          expiresAt: new Date(Date.now() + request.ttlSeconds * 1000).toISOString(),
          maxUses: request.maxUses,
          executionMode: "direct_signed_operation",
          providerEnforcesUseLimit: false,
          revocationSupported: false,
          authorization: {
            kind: "header",
            headerName: "Authorization",
            value: data.authorizationToken,
          },
          executionInstructions: {
            headers: {
              Authorization: "<authorization.value>",
              "X-Bz-File-Name": encodeURIComponent(objectKey),
              "X-Bz-Content-Sha1": "do_not_verify",
            },
            securityBoundary: "Backblaze B2 upload token is scoped to a single bucket and storage pod.",
          },
        };
      }

      throw new DirectGrantError(`Unsupported Backblaze B2 direct operation: ${request.operation}`, "UNSUPPORTED_OPERATION");
    },
  };
}

export interface GoogleOAuthAdapterConfig {
  resolveAccessToken: (
    ownerSubject: string,
    requiredScope: string,
    accountAlias?: string
  ) => Promise<{ accessToken: string; grantedScopes: string[]; expiresInSeconds: number } | null>;
  fetcher?: typeof fetch;
}

/**
 * Mode A: Direct delegated execution for Google APIs (Gmail, Drive, Cloud).
 * Verifies exact required OAuth scope; refresh tokens stay in ATAX Vault.
 * Supports real revocation via `https://oauth2.googleapis.com/revoke`.
 */
export function createGoogleOAuthDirectGrantAdapter(
  config: GoogleOAuthAdapterConfig
): ProviderDirectGrantAdapter {
  const fetcher = config.fetcher ?? fetch;
  return {
    provider: "google",
    allowedOrigins: ["https://gmail.googleapis.com", "https://www.googleapis.com"],
    executionMode: "direct_delegated",
    providerEnforcesUseLimit: false,
    revocationSupported: true,
    corsBrowserCompatible: true,
    async issueGrant(request) {
      let endpoint = "";
      let requiredScope = "";
      if (request.operation === "gmail.read") {
        requiredScope = "https://www.googleapis.com/auth/gmail.readonly";
        const msgMatch = /:messages\/([a-zA-Z0-9_-]+)$/.exec(request.resource);
        endpoint = msgMatch
          ? `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(msgMatch[1])}`
          : "https://gmail.googleapis.com/gmail/v1/users/me/messages";
      } else if (request.operation === "drive.read") {
        requiredScope = "https://www.googleapis.com/auth/drive.readonly";
        const fileMatch = /^drive:file:([a-zA-Z0-9_-]+)$/.exec(request.resource);
        if (!fileMatch) {
          throw new DirectGrantError("Google Drive direct grant requires drive:file:<fileId>.", "GOOGLE_RESOURCE_INVALID");
        }
        endpoint = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileMatch[1])}`;
      } else {
        throw new DirectGrantError(`Unsupported Google direct operation: ${request.operation}`, "UNSUPPORTED_OPERATION");
      }

      const tokenInfo = await config.resolveAccessToken(
        request.ownerSubject,
        requiredScope,
        request.accountAlias
      );
      if (!tokenInfo || !tokenInfo.grantedScopes.includes(requiredScope)) {
        throw new DirectGrantError(
          `No narrowly scoped Google OAuth token (${requiredScope}) available; use mediated execution.`,
          "DIRECT_DELEGATION_UNAVAILABLE",
          501
        );
      }

      const boundedTtl = Math.min(request.ttlSeconds, Math.max(15, tokenInfo.expiresInSeconds));
      return {
        endpoint,
        method: request.method,
        resource: request.resource,
        expiresAt: new Date(Date.now() + boundedTtl * 1000).toISOString(),
        maxUses: request.maxUses,
        executionMode: "direct_delegated",
        providerEnforcesUseLimit: false,
        revocationSupported: true,
        authorization: {
          kind: "bearer",
          headerName: "Authorization",
          value: tokenInfo.accessToken,
        },
        executionInstructions: {
          headers: { Authorization: "Bearer <authorization.value>" },
          securityBoundary: `Google OAuth enforces ${requiredScope} and token expiry; refresh token never leaves ATAX Vault.`,
        },
      };
    },
    async revokeGrant(grant: DirectExecutionGrant | DurableGrantRecord) {
      if (!("authorization" in grant) || grant.authorization.kind !== "bearer") return false;
      const body = new URLSearchParams({ token: grant.authorization.value });
      const res = await fetcher("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
      return res.ok;
    },
  };
}

export interface CloudflareScopedAdapterConfig {
  resolveScopedToken: (
    ownerSubject: string,
    accountId: string,
    scriptId: string,
    accountAlias?: string
  ) => Promise<{ token: string; readOnlyScoped: boolean } | null>;
}

/**
 * Cloudflare adapter: NEVER delegates account-wide master tokens.
 * Only delegates when a dedicated read-only narrowly scoped token is explicitly provisioned;
 * otherwise fails closed so ExecutionRouter routes to Mode C mediated execution.
 */
export function createCloudflareDirectGrantAdapter(
  config: CloudflareScopedAdapterConfig
): ProviderDirectGrantAdapter {
  return {
    provider: "cloudflare",
    allowedOrigins: ["https://api.cloudflare.com"],
    executionMode: "direct_delegated",
    providerEnforcesUseLimit: false,
    revocationSupported: false,
    corsBrowserCompatible: false,
    async issueGrant(request) {
      const match = /^account:([a-f0-9]{32}):worker:([a-z0-9-]+)$/.exec(request.resource);
      if (!match || request.method !== "GET") {
        throw new DirectGrantError(
          "Cloudflare direct grants only support read-only account:<id>:worker:<script> resources.",
          "DIRECT_DELEGATION_UNAVAILABLE",
          501
        );
      }
      const [, accountId, scriptId] = match;
      const scoped = await config.resolveScopedToken(
        request.ownerSubject,
        accountId,
        scriptId,
        request.accountAlias
      );
      if (!scoped || !scoped.readOnlyScoped) {
        throw new DirectGrantError(
          "Cloudflare account-wide tokens cannot be delegated directly. Use mediated execution.",
          "DIRECT_DELEGATION_UNAVAILABLE",
          501
        );
      }
      return {
        endpoint: `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${encodeURIComponent(scriptId)}/deployments`,
        method: "GET",
        resource: request.resource,
        expiresAt: new Date(Date.now() + request.ttlSeconds * 1000).toISOString(),
        maxUses: request.maxUses,
        executionMode: "direct_delegated",
        providerEnforcesUseLimit: false,
        revocationSupported: false,
        authorization: { kind: "bearer", headerName: "Authorization", value: scoped.token },
      };
    },
  };
}

export interface MetaAdapterConfig {
  resolveUserToken: (
    ownerSubject: string,
    accountAlias?: string
  ) => Promise<{ accessToken: string; requiresAppSecretProof: boolean } | null>;
}

/**
 * Meta / Instagram Graph API adapter:
 * Never exposes `app_secret`. If the app enforces `appsecret_proof`, fails closed
 * so ExecutionRouter routes to Mode C mediated execution.
 */
export function createMetaDirectGrantAdapter(config: MetaAdapterConfig): ProviderDirectGrantAdapter {
  return {
    provider: "meta",
    allowedOrigins: ["https://graph.facebook.com", "https://graph.instagram.com"],
    executionMode: "direct_delegated",
    providerEnforcesUseLimit: false,
    revocationSupported: false,
    corsBrowserCompatible: true,
    async issueGrant(request) {
      const match = /^(ig|fb|meta):([a-zA-Z0-9_.-]+)$/.exec(request.resource);
      if (!match || request.method !== "GET") {
        throw new DirectGrantError(
          "Meta direct grants only support read-only ig/fb/meta:<nodeId> resources.",
          "DIRECT_DELEGATION_UNAVAILABLE",
          501
        );
      }
      const [, prefix, nodeId] = match;
      const token = await config.resolveUserToken(request.ownerSubject, request.accountAlias);
      if (!token || token.requiresAppSecretProof) {
        throw new DirectGrantError(
          "Meta operation requires server-side appsecret_proof; use mediated execution.",
          "DIRECT_DELEGATION_UNAVAILABLE",
          501
        );
      }
      const origin = prefix === "ig" ? "https://graph.instagram.com" : "https://graph.facebook.com";
      return {
        endpoint: `${origin}/v21.0/${encodeURIComponent(nodeId)}`,
        method: "GET",
        resource: request.resource,
        expiresAt: new Date(Date.now() + request.ttlSeconds * 1000).toISOString(),
        maxUses: request.maxUses,
        executionMode: "direct_delegated",
        providerEnforcesUseLimit: false,
        revocationSupported: false,
        authorization: { kind: "bearer", headerName: "Authorization", value: token.accessToken },
      };
    },
  };
}
