# ATAX Remote Android Automation

## Objective

Promote the Android ATAX Remote worker from a message/job endpoint into a controllable, user-authorized phone automation runtime driven through the ATAX control plane. Command execution happens strictly on-device; ATAX issues typed, short-lived, idempotent, auditable commands and receives structured execution receipts.

## Architecture Overview

- **Authenticated SSE Transport (`WorkerRuntimeCoordinator`)**: Reuses the existing authenticated event-driven SSE stream (`/api/local-workers/events`), handling `remote_message`, `android_app_install`, and the new `android_automation_command` event.
- **On-Device Execution & Safety (`AndroidAutomationExecutor`, `AndroidAutomationGuard`, `AndroidAppCatalog`)**: Validates command expiry, idempotency, action allowlist, package/URL safety, and user confirmation requirements before executing.
- **Opt-In Accessibility Runtime (`AtaxAccessibilityService`)**: Properly declared Android `AccessibilityService` (`res/xml/atax_accessibility_service_config.xml`) that is disabled by default until the user completes the disclosure flow and manually enables it in Android Accessibility Settings.
- **Persistent Transparency (`AtaxWorkerService`, `AutomationTab`)**: Persistent foreground notification shows whether accessibility automation is active, which operation is currently running, and provides a one-tap **Stop Automation** action alongside a dedicated **Automation** tab in the app UI.
- **Control Plane & Persistence (`shared/atax-remote-contracts.mjs`, `tools/atax-mcp/*`, Supabase)**: Durable Supabase tables (`atax_remote_android_commands`, `atax_remote_android_capabilities`) with deny-all-public RLS policies, Realtime broadcast, worker REST routes, and 6 owner-authorized MCP operations.

## Implemented Capabilities

### 1. Rich Remote Messages (`plain_text`, `markdown`, `html`)

- Extended the remote message contract (`remote_messages.content_format`, `atax_compute_remote_message_send`, `RemoteMessageDto`, `SendMessageRequest`) with optional `contentFormat` (`plain_text`, `markdown`, `html`), preserving `plain_text` as the backward-compatible default.
- **`RichMessageSanitizer.kt`**:
  - `SafeUrlValidator`: Accepts only validated `https://` URLs; rejects `javascript:`, `file:`, `content:`, `data:`, `intent:`, `http:`, and malformed URIs.
  - `HtmlSanitizer`: Strict element/attribute allowlist (`p`, `br`, `strong`, `em`, `code`, `pre`, `ul`, `ol`, `li`, `blockquote`, `h1`–`h6`, `a[href]`, `table`, `thead`, `tbody`, `tr`, `th`, `td`, `hr`, `span`, `div`); strips `<script>`, `<style>`, `<iframe>`, `<object>`, `<embed>`, `<form>`, `<input>`, inline `on*` event handlers, and unsafe `href`/`src` URLs.
  - `MarkdownParser`: Parses headings, bold/italic/inline-code, fenced code blocks, blockquotes, ordered/unordered lists, and validated HTTPS links.
- **`RichMessageRenderer.kt`**:
  - Renders `plain_text` (with auto-linked HTTPS URLs), `markdown`, and sanitized `html` inside a hardened `WebView` (`javaScriptEnabled = false`, `allowFileAccess = false`, `allowContentAccess = false`, `allowFileAccessFromFileURLs = false`, `allowUniversalAccessFromFileURLs = false`, mixed content disabled, network loads blocked, external HTTPS link interception).
  - Falls back cleanly to readable plain text if rich rendering encounters an error.

### 2. Installed-App Discovery (`list_apps`)

- `AndroidAppCatalog.kt` enumerates launchable installed applications via `PackageManager` using `ACTION_MAIN` + `CATEGORY_LAUNCHER` (declared in `AndroidManifest.xml` `<queries>` without requesting `QUERY_ALL_PACKAGES`).
- Returns deduplicated, deterministically sorted entries with `packageName`, `label`, `versionName`, `versionCode`, `launchable`, and `enabled`, supporting case-insensitive query filtering and bounded pagination (`limit` / `offset`).
- Kept strictly separate from `atax_compute_remote_apps_list` (which tracks supervised server/desktop app instances).

### 3. Application Launching (`launch_app`) & Browser URL Opening (`open_url`)

- **`launch_app`**: Validates exact package name against the live `PackageManager` catalog; distinguishes `APP_NOT_FOUND`, `APP_DISABLED`, and `APP_NOT_LAUNCHABLE`.
- **`open_url`**: Validates HTTPS-only URLs via `SafeUrlValidator`, resolves an external browser via `<queries>` (`ACTION_VIEW` + `https`), and returns `NO_BROWSER_AVAILABLE` if none is installed.
- **Android Background Activity Launch Compliance**: When the worker is backgrounded and Android restricts direct Activity starts, both operations post a high-priority notification with a user-tap `PendingIntent` and report status `requires_user_action` (never false `succeeded`).

### 4. Full AccessibilityService Interaction (`ui_*` commands)

- Typed action allowlist (12 total commands: `list_apps`, `launch_app`, `open_url`, `accessibility_status`, plus 8 accessibility actions: `ui_inspect`, `ui_click`, `ui_scroll`, `ui_swipe`, `ui_input_text`, `ui_focus`, `ui_navigate`, `ui_wait_for`).
- **Semantic-first execution**: Uses `AccessibilityNodeInfo` semantic actions (`ACTION_CLICK`, `ACTION_SCROLL_FORWARD`/`BACKWARD`, `ACTION_SET_TEXT`, `ACTION_FOCUS`, `performGlobalAction`) wherever supported, falling back to bounded `dispatchGesture` only for explicit swipes or when semantic click is unavailable.
- **Mandatory user-consent onboarding (`AutomationTab.kt`)**:
  - Explains what Accessibility access enables, what UI content may be sent to ATAX on request, and that the service is disabled by default.
  - Opens Android Accessibility Settings (`Settings.ACTION_ACCESSIBILITY_SETTINGS`) for manual user enablement; never simulates consent or uses hidden settings APIs.
  - Detects enablement and revocation live, reflects status accurately in the UI, reports capabilities to ATAX (`/api/local-workers/android/capabilities`), and rejects accessibility commands with `ACCESSIBILITY_NOT_ENABLED` when disabled or revoked.
- **Action Safety (`AndroidAutomationGuard.kt`)**:
  - Enforces expiry checks, bounded idempotency cache, bounded timeouts, bounded text input length, bounded swipe durations/coordinates, and bounded wait polling.
  - Masks password fields (`isPassword`) during `ui_inspect` so secrets are never leaked.
  - Blocks interaction with Android system security/permission/device-admin settings packages (`com.android.settings`, `com.google.android.permissioncontroller`, etc.) to prevent permission-grant bypasses.
  - Requires explicit in-app/notification user confirmation (`requires_user_action` / `USER_CONFIRMATION_REQUIRED`) for potentially destructive or sensitive actions (e.g., delete, pay, purchase, send, confirm, uninstall, reset, grant, allow, transfer, submit).

### 5. Control Plane, Supabase Persistence & MCP Operations

- **Supabase Migration (`supabase/migrations/20261213120000_atax_remote_android_automation.sql`)**:
  - `atax_remote_android_commands`: Durable command & receipt ledger (`command_id`, `worker_id`, `action`, `args`, `issuer`, `status`, `idempotency_key`, `expires_at`, `timeout_ms`, `requires_confirmation`, `result`, `error_code`, `error_message`, timestamps). Added to `supabase_realtime`.
  - `atax_remote_android_capabilities`: Per-worker reported capability snapshot (accessibility enabled/connected, foreground state, supported actions, Android SDK).
  - Strict deny-all-public RLS policies (`service_role` control plane access only) and `prune_expired_atax_remote_android_commands()` helper.
- **Worker HTTP/SSE Routes (`tools/atax-mcp/local-worker-routes.mjs`)**:
  - SSE events: `android_automation_command`, `remote_message` (with `contentFormat`).
  - `GET /api/local-workers/android/commands` (poll pending commands for authenticated worker).
  - `POST /api/local-workers/android/commands/:commandId/result` (worker-scoped receipt submission; 403 on cross-worker mismatch, 409 on terminal overwrite).
  - `POST /api/local-workers/android/capabilities` (report accessibility & runtime capability state).
- **Owner-Authorized MCP Tools (`tools/atax-mcp/local-worker-tools.mjs`)**:
  - `atax_compute_remote_message_send` (extended with optional `contentFormat`)
  - `atax_compute_remote_android_apps_list`
  - `atax_compute_remote_android_app_launch`
  - `atax_compute_remote_android_open_url`
  - `atax_compute_remote_android_accessibility_status`
  - `atax_compute_remote_android_accessibility_command`
  - `atax_compute_remote_android_command_inspect`

## Implementation Layout

- **Shared Contracts**: `shared/atax-remote-contracts.mjs`
- **Supabase Migration**: `supabase/migrations/20261213120000_atax_remote_android_automation.sql`
- **Control Plane & MCP**: `tools/atax-mcp/remote-control-store.mjs`, `tools/atax-mcp/local-worker-routes.mjs`, `tools/atax-mcp/local-worker-tools.mjs`
- **Control Plane Tests**: `tools/atax-mcp/atax-remote-android-automation.test.mjs`
- **Android Models & Network**: `model/AndroidAutomationModels.kt`, `model/WorkerModels.kt`, `network/AtaxWorkerApiClient.kt`
- **Android Automation Runtime**: `worker/AndroidAppCatalog.kt`, `worker/AndroidAutomationGuard.kt`, `worker/AndroidAutomationExecutor.kt`, `accessibility/AtaxAccessibilityService.kt`, `res/xml/atax_accessibility_service_config.xml`
- **Android Rich Messaging**: `message/RichMessageSanitizer.kt`, `message/RichMessageRenderer.kt`
- **Android Service & UI**: `worker/WorkerRuntimeCoordinator.kt`, `service/WorkerController.kt`, `service/AtaxWorkerService.kt`, `ui/main/AutomationTab.kt`, `ui/main/MainScreenViewModel.kt`, `ui/main/MainScreen.kt`
- **Android Unit Tests & CI**: `test/.../AndroidAppCatalogTest.kt`, `test/.../RichMessageSanitizerTest.kt`, `test/.../AndroidAutomationGuardTest.kt`, `.github/workflows/android-worker-ci.yml`

## Security & Permission Boundaries

- No `QUERY_ALL_PACKAGES`, no root access, no arbitrary shell execution, no silent Accessibility enablement, no covert screen capture or keylogging.
- Accessibility automation is opt-in via Android Settings, visibly disclosed in-app and in the persistent foreground notification, and immediately stoppable by the user.
- Every command is worker-scoped, authenticated, short-lived, idempotent, schema-validated, and audited in Supabase.
- Background-blocked launches and sensitive actions truthfully report `requires_user_action` rather than false success.
