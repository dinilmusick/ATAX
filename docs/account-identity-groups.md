# Provider identity, service connections and account groups

## Product model

The account tiles UI should display **groups first**, not a flat list of every provider credential.

An account group is a user-defined organization container anchored by a display name or primary email address (for example, `xyz@gmail.com`). Opening the group shows the verified base identity and its connected service tiles.

For Google, the group/base identity can contain:
- Gmail connection and mail scopes;
- Google Drive connection and file scopes;
- Google Calendar connection and calendar scopes;
- Google Cloud projects/organizations and their service credentials;
- Google AI Studio / Gemini API connection and its API key or OAuth grant.

These are not four unrelated Google accounts when they resolve to the same verified Google subject. They are distinct service connections and resource bindings under one base identity. Keep each service's scopes, API key, project ID, billing/resource context, status and rotation independently manageable.

## Canonical entities

- `account_groups`: owner-scoped group ID, label, primary email/identity label, ordering and timestamps.
- Existing `provider_accounts`: canonical base provider identity/account. Add an optional group relation only after reconciling the live schema and all existing RPCs.
- `provider_service_connections`: provider account relation, service key, verified provider subject, resource/project/org IDs, granted scopes, status and timestamps.
- `provider_credentials`: service-connection relation, credential kind, Vault secret reference, version, scopes, expiry, rotation/revocation metadata.

Do not assume the above table names exist or apply a migration without checking the actual schema. The existing provider account registry and Supabase Vault are canonical and must be extended rather than replaced. Use migrations/RPCs with backwards-compatible reads during transition.

## Security and lifecycle

- Passwords are allowed as a first-class encrypted credential kind, not silently discarded after login.
- OAuth remains the preferred Google integration; passwords are not a substitute for Google OAuth or a mechanism to bypass provider login protections.
- Credentials are write-only in the UI by default. Reveal/use is an explicit, authenticated, audited operation.
- The MCP agent sees account/service metadata and opaque credential references only. Raw secret delivery is restricted to the trusted auth/browser adapter for the one requested operation.
- Account group membership does not grant authorization. Every read/use/mutation still checks the owner, service scope and operation policy.
- Group deletion must require an explicit choice: remove the organizational group only, or also revoke/delete linked service connections and Vault secrets.
- Support moving service connections between groups without copying or re-encrypting the underlying credential unless ownership or key-domain changes.
- Preserve existing GitHub aliases and service behavior; no implicit account merging based on display name or email alone.

## Initial provider sequence

1. Google identity and OAuth connections (Gmail, Drive, Cloud and AI services).
2. Meta identity and official Meta app/API connections for Instagram and WhatsApp.
3. Keep the currently working GitHub connection unchanged; do not make it a blocker for the new architecture.
