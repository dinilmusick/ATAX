/**
 * Provider Onboarding & Official OAuth Service (Google First-Class + Meta/Instagram/WhatsApp).
 *
 * - Google (Priority 1):
 *     Base Google identity OAuth establishes a verified `sub` + `email` group container,
 *     with separate, incremental least-privilege service connections for:
 *     `gmail`, `drive`, `calendar`, `google_cloud`, and `google_ai_studio`.
 * - Meta (Priority 2):
 *     Official OAuth & Graph API onboarding for `meta`, `instagram` (Instagram Graph API),
 *     and `whatsapp` (WhatsApp Business Cloud API), with explicit API boundary documentation.
 * - Preserves GitHub and existing provider accounts without modification.
 */

import type { AccountGroupsService, ProviderServiceConnection } from "./accountGroupsService.ts";
import type { CredentialVaultService } from "./credentialVaultService.ts";

export interface ProviderServiceOnboardingSpec {
  provider: "google" | "meta";
  serviceKey: string;
  displayLabel: string;
  authMode: "oauth" | "api_key";
  defaultScopes: string[];
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  officialApiBoundary: string;
  requiresBusinessOrAppReview?: boolean;
}

export const GOOGLE_SERVICE_SPECS: Record<string, ProviderServiceOnboardingSpec> = {
  google_identity: {
    provider: "google",
    serviceKey: "google_identity",
    displayLabel: "Google Account Identity",
    authMode: "oauth",
    defaultScopes: ["openid", "email", "profile"],
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
    officialApiBoundary: "Google OIDC base identity establishing verified canonical subject (sub).",
  },
  gmail: {
    provider: "google",
    serviceKey: "gmail",
    displayLabel: "Gmail",
    authMode: "oauth",
    defaultScopes: ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.send"],
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
    officialApiBoundary: "Official Gmail REST API via least-privilege incremental OAuth consent.",
  },
  drive: {
    provider: "google",
    serviceKey: "drive",
    displayLabel: "Google Drive",
    authMode: "oauth",
    defaultScopes: ["https://www.googleapis.com/auth/drive.file", "https://www.googleapis.com/auth/drive.metadata.readonly"],
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
    officialApiBoundary: "Official Google Drive API v3 via incremental OAuth consent.",
  },
  calendar: {
    provider: "google",
    serviceKey: "calendar",
    displayLabel: "Google Calendar",
    authMode: "oauth",
    defaultScopes: ["https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.readonly"],
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
    officialApiBoundary: "Official Google Calendar API v3 via incremental OAuth consent.",
  },
  google_cloud: {
    provider: "google",
    serviceKey: "google_cloud",
    displayLabel: "Google Cloud",
    authMode: "oauth",
    defaultScopes: ["https://www.googleapis.com/auth/cloud-platform"],
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
    officialApiBoundary: "Official Google Cloud Resource Manager & IAM OAuth or Service Account.",
  },
  google_ai_studio: {
    provider: "google",
    serviceKey: "google_ai_studio",
    displayLabel: "Google AI Studio / Gemini",
    authMode: "api_key",
    defaultScopes: ["https://www.googleapis.com/auth/generative-language.retriever"],
    officialApiBoundary: "Official Gemini Developer API key (stored in Vault) or Google AI OAuth.",
  },
};

export const META_SERVICE_SPECS: Record<string, ProviderServiceOnboardingSpec> = {
  meta: {
    provider: "meta",
    serviceKey: "meta",
    displayLabel: "Meta Account",
    authMode: "oauth",
    defaultScopes: ["public_profile", "email"],
    authorizationEndpoint: "https://www.facebook.com/v21.0/dialog/oauth",
    tokenEndpoint: "https://graph.facebook.com/v21.0/oauth/access_token",
    officialApiBoundary: "Official Meta Graph API OAuth; consumer scraping is not used where Graph APIs apply.",
    requiresBusinessOrAppReview: true,
  },
  instagram: {
    provider: "meta",
    serviceKey: "instagram",
    displayLabel: "Instagram (Graph API)",
    authMode: "oauth",
    defaultScopes: ["instagram_basic", "instagram_content_publish", "pages_show_list"],
    authorizationEndpoint: "https://www.facebook.com/v21.0/dialog/oauth",
    tokenEndpoint: "https://graph.facebook.com/v21.0/oauth/access_token",
    officialApiBoundary: "Official Instagram Graph API (requires Professional/Business/Creator account linked to Meta App).",
    requiresBusinessOrAppReview: true,
  },
  whatsapp: {
    provider: "meta",
    serviceKey: "whatsapp",
    displayLabel: "WhatsApp Business Cloud API",
    authMode: "oauth",
    defaultScopes: ["whatsapp_business_messaging", "whatsapp_business_management"],
    authorizationEndpoint: "https://www.facebook.com/v21.0/dialog/oauth",
    tokenEndpoint: "https://graph.facebook.com/v21.0/oauth/access_token",
    officialApiBoundary: "Official WhatsApp Business Cloud API (requires Meta Business Portfolio, WABA ID, and phone number ID).",
    requiresBusinessOrAppReview: true,
  },
};

export const ALL_ONBOARDING_SPECS: Record<string, ProviderServiceOnboardingSpec> = {
  ...GOOGLE_SERVICE_SPECS,
  ...META_SERVICE_SPECS,
};

export interface OAuthStartResult {
  provider: "google" | "meta";
  serviceKey: string;
  authorizationUrl: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  scopes: string[];
  officialApiBoundary: string;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export class ProviderOnboardingService {
  private readonly vault: CredentialVaultService;
  private readonly groups: AccountGroupsService;
  private readonly env: Record<string, string | undefined>;
  private readonly pendingStates = new Map<
    string,
    {
      ownerSubject: string;
      provider: "google" | "meta";
      serviceKey: string;
      groupId: string | null;
      scopes: string[];
      codeVerifier: string;
      expiresAt: number;
    }
  >();

  constructor(options: {
    vault: CredentialVaultService;
    groups: AccountGroupsService;
    env?: Record<string, string | undefined>;
  }) {
    this.vault = options.vault;
    this.groups = options.groups;
    this.env = options.env || {};
  }

  getOnboardingCatalog(): {
    google: ProviderServiceOnboardingSpec[];
    meta: ProviderServiceOnboardingSpec[];
    configured: {
      googleOAuthConfigured: boolean;
      metaOAuthConfigured: boolean;
    };
  } {
    return {
      google: Object.values(GOOGLE_SERVICE_SPECS),
      meta: Object.values(META_SERVICE_SPECS),
      configured: {
        googleOAuthConfigured: Boolean(this.env.GOOGLE_OAUTH_CLIENT_ID),
        metaOAuthConfigured: Boolean(this.env.META_OAUTH_APP_ID),
      },
    };
  }

  async startOAuthFlow(input: {
    ownerSubject: string;
    serviceKey: string;
    redirectUri: string;
    groupId?: string | null;
    scopes?: string[];
  }): Promise<OAuthStartResult> {
    const spec = ALL_ONBOARDING_SPECS[input.serviceKey];
    if (!spec) {
      throw new Error(`Unknown onboarding serviceKey: ${input.serviceKey}`);
    }
    if (spec.authMode !== "oauth" || !spec.authorizationEndpoint) {
      throw new Error(`Service "${spec.serviceKey}" uses ${spec.authMode} onboarding rather than browser OAuth.`);
    }

    const clientId =
      spec.provider === "google"
        ? this.env.GOOGLE_OAUTH_CLIENT_ID || "atax-google-oauth-client-unconfigured"
        : this.env.META_OAUTH_APP_ID || "atax-meta-app-unconfigured";

    const verifierBytes = new Uint8Array(32);
    crypto.getRandomValues(verifierBytes);
    const codeVerifier = toBase64Url(verifierBytes);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier)));
    const codeChallenge = toBase64Url(digest);

    const stateBytes = new Uint8Array(24);
    crypto.getRandomValues(stateBytes);
    const state = `oas_${toBase64Url(stateBytes)}`;

    const scopes = Array.from(new Set(input.scopes && input.scopes.length > 0 ? input.scopes : spec.defaultScopes));
    this.pendingStates.set(state, {
      ownerSubject: input.ownerSubject,
      provider: spec.provider,
      serviceKey: spec.serviceKey,
      groupId: input.groupId ?? null,
      scopes,
      codeVerifier,
      expiresAt: Date.now() + 10 * 60_000,
    });

    const url = new URL(spec.authorizationEndpoint);
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", input.redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", scopes.join(" "));
    url.searchParams.set("state", state);
    if (spec.provider === "google") {
      url.searchParams.set("access_type", "offline");
      url.searchParams.set("include_granted_scopes", "true");
      url.searchParams.set("prompt", "consent");
      url.searchParams.set("code_challenge", codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");
    }

    return {
      provider: spec.provider,
      serviceKey: spec.serviceKey,
      authorizationUrl: url.toString(),
      state,
      codeChallenge,
      codeChallengeMethod: "S256",
      scopes,
      officialApiBoundary: spec.officialApiBoundary,
    };
  }

  /**
   * Complete an OAuth connection after verifying state + provider identity subject (`sub` / Meta user ID).
   * Persists OAuth tokens strictly in Vault and attaches the service connection to the verified group.
   */
  async completeOAuthCallback(input: {
    ownerSubject: string;
    state: string;
    verifiedSubject: string;
    email?: string | null;
    tokenPayload: { accessToken: string; refreshToken?: string; expiresIn?: number; tokenType?: string };
    metadata?: Record<string, string | number | boolean | null>;
  }): Promise<{
    groupId: string;
    connection: ProviderServiceConnection;
    credentialRef: string;
  }> {
    const pending = this.pendingStates.get(input.state);
    if (!pending) {
      throw new Error("Invalid or expired OAuth state.");
    }
    this.pendingStates.delete(input.state);
    if (pending.ownerSubject !== input.ownerSubject) {
      throw new Error("OAuth state owner mismatch.");
    }
    if (pending.expiresAt <= Date.now()) {
      throw new Error("OAuth state expired.");
    }
    if (!input.verifiedSubject || !input.verifiedSubject.trim()) {
      throw new Error("Verified provider subject identifier is required.");
    }

    const spec = ALL_ONBOARDING_SPECS[pending.serviceKey];
    const displayName = input.email?.trim() || `${spec.provider}:${input.verifiedSubject.slice(0, 12)}`;

    const { group } = pending.groupId
      ? {
          group: this.groups
            .listAccountGroupsView(input.ownerSubject)
            .groups.find((g) => g.groupId === pending.groupId) ||
            this.groups.createOrResolveVerifiedGroup({
              ownerSubject: input.ownerSubject,
              displayName,
              primaryProvider: spec.provider,
              canonicalSubject: input.verifiedSubject,
              emailHint: input.email,
            }).group,
        }
      : this.groups.createOrResolveVerifiedGroup({
          ownerSubject: input.ownerSubject,
          displayName,
          primaryProvider: spec.provider,
          canonicalSubject: input.verifiedSubject,
          emailHint: input.email,
        });

    const credential = await this.vault.createCredential({
      ownerSubject: input.ownerSubject,
      provider: spec.provider,
      alias: `${spec.serviceKey}_${input.verifiedSubject.slice(0, 12)}`,
      credentialType: "oauth",
      secretValue: JSON.stringify(input.tokenPayload),
      groupId: group.groupId,
      allowedScopes: pending.scopes,
      metadata: {
        serviceKey: spec.serviceKey,
        verifiedSubject: input.verifiedSubject,
        ...(input.email ? { emailHint: input.email } : {}),
      },
    });

    const connection = this.groups.attachServiceConnection({
      ownerSubject: input.ownerSubject,
      groupId: group.groupId,
      provider: spec.provider,
      serviceKey: spec.serviceKey,
      displayLabel: spec.displayLabel,
      authMode: "oauth",
      grantedScopes: pending.scopes,
      status: "connected",
      credentialRef: credential.credentialRef,
      verifiedProviderSubject: input.verifiedSubject,
      emailHint: input.email ?? null,
      metadata: {
        officialApiBoundary: spec.officialApiBoundary,
        ...(input.metadata || {}),
      },
    });

    return {
      groupId: group.groupId,
      connection,
      credentialRef: credential.credentialRef,
    };
  }
}
