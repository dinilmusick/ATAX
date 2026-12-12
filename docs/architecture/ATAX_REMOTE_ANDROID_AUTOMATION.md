# ATAX Remote Android Automation

## Objective

Promote the Android ATAX Remote worker from a message/job endpoint into a phone automation runtime controlled through the ATAX control plane. Keep command execution on-device; ATAX issues typed, auditable commands and receives structured results.

## Existing implementation discovered

- The Android worker already maintains an authenticated, event-driven SSE connection in `WorkerRuntimeCoordinator`.
- It handles `remote_message` and `android_app_install` events.
- Messages currently carry a plain `body` and are rendered as text; APK installs are downloaded and handed to Android's system installer.
- The Android manifest currently has no launcher-app package visibility query.
- The current MCP remote app inventory concerns persistent supervised app instances, not ordinary Android packages. These are separate concepts and must remain separate.

## Scope

### 1. Rich remote messages

Extend the remote-message contract with an optional `contentFormat` (`plain_text`, `markdown`, or `html`) while preserving existing clients and plain-text defaults.

- Plain text: detect safe clickable URLs.
- Markdown: render CommonMark content, including headings, emphasis, lists, fenced code, blockquotes, tables where supported, and links.
- HTML: render only sanitized HTML. Use an allowlist of safe elements and attributes; remove scripts, event handlers, forms, frames, object/embed, remote active content, and unsafe URL schemes.
- WebView must have JavaScript, file access, content access, mixed content, and universal file URL access disabled. Open approved external links through Android's external browser after validating the scheme and URI. Never allow `javascript:`, `file:`, `content:`, `data:`, or arbitrary `intent:` navigation.
- Preserve readable plain-text fallback if rich rendering fails.

### 2. Installed-app discovery

Add a device-local app catalog that enumerates launchable apps through `PackageManager` using `ACTION_MAIN` + `CATEGORY_LAUNCHER`.

Return structured app entries:
- package name (stable identifier)
- user-visible label
- version name/code where available
- launchable state
- optional icon reference for the local UI only

Add the matching launcher intent query to AndroidManifest.xml for Android 11+ package visibility. Do not request `QUERY_ALL_PACKAGES` by default; inventory is intentionally limited to apps visible through launcher intents. Sort deterministically and support bounded pagination.

### 3. App launch and URL open

Support typed commands:
- `list_apps`
- `launch_app` by exact package name (never fuzzy-launch an ambiguous label)
- `open_url` for validated HTTPS URLs

Resolve package names against the current installed-app catalog before launching. Use the package manager launch intent and return a structured result. Android background-activity launch restrictions mean a command received while ATAX Remote is backgrounded may need to surface a notification / user-tap PendingIntent instead of silently starting another app. Represent this as `requires_user_action`, not false success.

### 4. Command protocol and ATAX control plane

Add durable command records with:
- command ID, worker ID, command type, typed arguments
- issuer, creation/expiry time, idempotency key
- status: queued, accepted, running, succeeded, failed, expired, requires_user_action
- structured result/error and timestamps

Push commands over the existing worker SSE stream as `android_automation_command`. The Android worker validates the command, executes it on a bounded executor, and posts a result receipt to the authenticated control plane. Commands must be worker-scoped, short-lived, idempotent, auditable, and rejected when expired or malformed.

Expose owner-authorized MCP operations:
- `atax_compute_remote_android_apps_list`
- `atax_compute_remote_android_app_launch`
- `atax_compute_remote_android_open_url`
- `atax_compute_remote_android_command_inspect`

The app list and launch APIs must target an explicitly selected Android worker; do not reuse `atax_compute_remote_apps_list`, which lists supervised server/desktop app instances.

## Suggested implementation layout

- Android models: `AndroidAutomationModels.kt` (typed command, inventory, and receipt contracts)
- Android runtime: `worker/AndroidAppCatalog.kt`, `worker/AndroidAutomationExecutor.kt`
- Android message UI: `ui/messages/RichMessageRenderer.kt` and a safe HTML sanitizer
- Runtime integration: `WorkerRuntimeCoordinator.handleSseEvent` and `WorkerServiceController`
- Control plane: `tools/atax-mcp/remote-control-store.mjs`, `local-worker-routes.mjs`, and the corresponding MCP operation definitions in `local-worker-tools.mjs`
- Persistence: new Supabase migration for Android automation command/receipt records, with RLS and Realtime publication
- Tests: Kotlin unit/instrumentation tests, control-plane store/route tests, MCP schema/auth tests, and end-to-end worker event/receipt tests

## Safety and permission boundaries

- App inventory and app launching use Android's normal package/intent APIs; no root is required.
- Do not silently enable Accessibility, capture screen contents, read notifications, intercept input, or perform arbitrary taps/typing.
- Broader UI automation (tap, swipe, type, screen inspection) is a separate opt-in phase requiring a clearly disclosed, user-enabled AccessibilityService, an always-visible status indicator, a strict action allowlist, and per-command audit records.
- Do not expose arbitrary shell execution as a substitute for app automation.
- Never report a launch as successful merely because the command was queued or accepted.

## Acceptance criteria

1. Existing plain-text messages and existing Android workers remain backward compatible.
2. Markdown links are clickable and supported Markdown constructs render correctly.
3. HTML is sanitized and unsafe navigation/scripts are blocked by tests.
4. ATAX can list the phone's launchable apps and receive package names and labels.
5. ATAX can request launch by exact package name and receives a truthful result, including the Android background-launch/user-action case.
6. ATAX can request opening a validated HTTPS URL.
7. Every command is worker-scoped, expires, is idempotent, and has an inspectable result receipt.
8. No broad package, accessibility, screen-capture, or root permissions are requested in the baseline implementation.
9. Android build/tests and control-plane tests pass; a real-device smoke test verifies app listing, launch, URL open, and rich message rendering on an enrolled Android worker.
