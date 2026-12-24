# ATAX Unified Cross-Platform Appium Automation Architecture

## 1. Canonical Architecture

ATAX executes UI automation on the appropriate host machine while keeping Cloudflare ATAX as the thin orchestration and routing layer:

```text
Techne Workflow
  -> Selected macOS / Linux Host (ATAX Remote)
     -> Local Appium Server (127.0.0.1 loopback, version-pinned)
        -> Target-Specific Appium Driver (Mac2 / AT-SPI2 / UiAutomator2 / XCUITest)
           -> Host OS Desktop Apps OR Connected Android / iOS Device
```

Cloudflare ATAX never runs Appium directly. Desktop hosts (`atax-remote-macos` and `atax-remote-linux`) own the local Appium server lifecycle, driver inventory, target-specific device/app discovery, permission probing, and session cleanup.

## 2. Host-vs-Target Matrix

Driver selection is decoupled from `process.platform`. A host advertises every target platform for which a compatible driver is **actually installed and verified**, never merely because an adapter class exists.

| Host OS | Target OS | Target Device | Appium Driver | Pinned Driver Spec | Automation Name |
|---|---|---|---|---|---|
| macOS (`darwin`) | macOS | Local Mac | Mac2 | `appium-mac2-driver@4.5.1` | `Mac2` |
| macOS (`darwin`) | Android | Connected ADB device | UiAutomator2 | `appium-uiautomator2-driver@5.0.0` | `UiAutomator2` |
| macOS (`darwin`) | iOS | Connected iPhone or iOS Simulator | XCUITest | `appium-xcuitest-driver@12.13.3` | `XCUITest` |
| Linux (`linux`) | Linux | Local Desktop Session (X11/Wayland) | AT-SPI2 | `@itsmeaj/appium-linux-driver@0.0.55` | `atspi2` |
| Linux (`linux`) | Android | Connected ADB device | UiAutomator2 | `appium-uiautomator2-driver@5.0.0` | `UiAutomator2` |

## 3. Version-Pinned Provisioning

All host provisioning is pinned in `shared/appium-automation/driver-provisioning.mjs` and driven by `runtime/provision-appium.mjs`:

- **Appium Server**: `appium@3.9.1` (Appium 3.x line; Node.js >= 20.19, npm >= 10). Appium 4.x breaks Appium 3 drivers and is intentionally excluded.
- **Mac2**: `appium-mac2-driver@4.5.1` (Appium 3 compatible; v5.x requires Appium 4).
- **UiAutomator2**: `appium-uiautomator2-driver@5.0.0` (Appium 3 compatible **and** preserves Android 5.0 / API 21 support).
- **XCUITest**: `appium-xcuitest-driver@12.13.3` (Appium 3 compatible).
- **Linux AT-SPI2**: `@itsmeaj/appium-linux-driver@0.0.55` (`automationName: "atspi2"`, X11 + Wayland via AT-SPI2 + XDG portals).

Run provisioning or inspection on any desktop host:

```bash
node runtime/provision-appium.mjs --dry-run
node runtime/provision-appium.mjs --targets macos,android,ios
node runtime/provision-appium.mjs --check
```

## 4. Android 5.0.2 (API 21 / Moto G) Compatibility Report

Host-side Appium control and on-device ATAX Remote APK installation are **separate compatibility dimensions**:

1. **Host-side Appium Control of Android 5.0.2 (API 21): SUPPORTED (Pinned)**
   - `appium-uiautomator2-driver@6.0.0` (released 2025-10-24) dropped Android < 8.0 (API 26).
   - Pinning **`appium@3.9.1` + `appium-uiautomator2-driver@5.0.0`** preserves Android 5.0 (API 21) compatibility over USB/wireless ADB from a macOS or Linux host.
   - Host prerequisites: Android SDK Platform-Tools (`adb`), `ANDROID_HOME` configured, and a compatible JDK (Java 8 for legacy build-tools < 30; JDK 11+ for modern SDK tools).
   - Target discovery (`target-discovery.mjs`) automatically falls back from `cmd package query-activities` (Android 7+) to `pm list packages -3` / `dumpsys package` on API 21 devices.

2. **ATAX Remote Android APK Installation on Android 5.0.2 (API 21): NOT SUPPORTED ON `main`**
   - `dinilsmobileapps/atax-remote-android` on `main` declares `minSdk = 26` (`compileSdk = 36`, `targetSdk = 35`, v1.3.1). Therefore, the production ATAX Remote APK cannot be installed on Android 5.0.2.
   - An unmerged experimental branch (`feat/android-api21-legacy-worker`) lowers `minSdk = 21` with `coreLibraryDesugaring` and v1 JAR signing (`enableV1Signing = true`), but `main` intentionally remains at `minSdk = 26` until full Compose/OkHttp/runtime verification passes on physical API 21 hardware.
   - **Operational implication**: Control the Moto G (Android 5.0.2) via a macOS or Linux ATAX Remote host running pinned `appium@3.9.1` + `appium-uiautomator2-driver@5.0.0` over ADB — no ATAX Remote APK installation on the Moto G is required.

## 5. Confirmed Defects Fixed

- **Permission Reporting (`permission-checker.mjs`)**: Removed the false `granted: true, source: 'default_unprobed'` default. Production bootstrap injects real platform-specific probes returning `granted | denied | unverified | unavailable | user_action_required` across macOS (Accessibility + Screen Recording), Linux (desktop session + DBus + AT-SPI2), Android (ADB authorization + device state), and iOS (Developer Mode, UI Automation, signing, WebDriverAgent).
- **Session Lifecycle (`appium-session-manager.mjs`)**: Synchronous expiration no longer drops records before remote Appium cleanup. Expired sessions are queued for asynchronous `onTerminate` cleanup, a periodic async reaper runs in production, concurrent expiration is serialized, `shutdown()` terminates all owned sessions, and stale idempotency entries are never replayed.
- **Server Lifecycle (`appium-server-lifecycle.mjs`)**: Handles child-process `'error'` events (missing executable returns structured `AutomationError` instead of crashing the worker), early exits, startup timeout cleanup, strict `/status` validation (`data?.value?.ready === true`), target driver readiness verification, `restart()`, log redaction, and loopback (`127.0.0.1`) binding by default.
- **Target-Specific Discovery (`target-discovery.mjs`)**: Prevents macOS/Linux hosts from returning host desktop applications when the requested target is Android or iOS. Queries connected ADB devices + launchable packages for Android, `xcrun simctl` / connected device info respecting Apple sandboxing for iOS, and returns explicit structured errors for missing/disconnected targets.
- **Engine Accuracy (`appium-automation-engine.mjs`)**:
  - Viewport-aware `scroll` and `swipe` using live `/window/rect` dimensions (eliminating hardcoded `1000`px multiplication).
  - Targeted `wait_for` retry filtering: only retries transient / element-not-found errors and surfaces genuine server/driver failures immediately instead of converting them into `TIMEOUT`.
  - Structured `read_properties` error handling distinguishing `ATTRIBUTE_UNSUPPORTED` from server/session failures.
  - Application-agnostic execution with zero hardcoded app-specific coordinates or workflows.

## 6. Cross-Repository Parity

`dinilmusick/ATAX/shared/appium-automation/` is the canonical source of truth. Synchronize and verify parity against `atax-remote-macos` and `atax-remote-linux` (`runtime/appium-automation/`) using:

```bash
node scripts/sync-appium-automation.mjs --sync --target ../atax-remote-macos/runtime/appium-automation
node scripts/sync-appium-automation.mjs --check --target ../atax-remote-macos/runtime/appium-automation
```

## 7. Deferred Physical-Device E2E Verification Plan

Because physical macOS, Linux, Android (Moto G API 21), and iOS devices are offline in this environment, live hardware E2E verification is deferred. Run the following checklist once hosts are online:

1. **macOS Host -> macOS Target (`Mac2`)**:
   - Run `node runtime/provision-appium.mjs --targets macos,android,ios && node runtime/provision-appium.mjs --check`.
   - Confirm Accessibility and Screen Recording permissions report `granted` (and `denied`/`user_action_required` when revoked).
   - Run generic app discovery + launch + inspect + interaction on Apple Notes and a second app (e.g. Calculator or TextEdit).
2. **macOS Host -> Android Target (`UiAutomator2` on Moto G Android 5.0.2 / API 21)**:
   - Connect Moto G over USB ADB (`adb devices` shows `device`, not `unauthorized`).
   - Verify `appium@3.9.1` + `appium-uiautomator2-driver@5.0.0` starts a session on API 21.
   - Verify ADB target discovery lists launchable packages via API 21 fallback and never returns macOS apps.
   - Execute generic launch, viewport-aware scroll/swipe, `wait_for`, and `read_properties` on two apps (e.g. Settings + Calculator/Notes).
3. **macOS Host -> iOS Target (`XCUITest` on iPhone / Simulator)**:
   - Confirm Xcode, Developer Mode, signing identity, and WebDriverAgent readiness.
   - Verify `target-discovery` discovers the booted simulator or connected iPhone and respects Apple app-enumeration restrictions.
   - Execute generic launch + inspect + interaction on two built-in/signed apps (e.g. Notes + Reminders/Settings).
4. **Linux Host -> Linux Target (`AT-SPI2`)**:
   - Confirm active desktop session (`DISPLAY` / `WAYLAND_DISPLAY`), `DBUS_SESSION_BUS_ADDRESS`, and AT-SPI2 accessibility bus.
   - Verify `@itsmeaj/appium-linux-driver@0.0.55` starts and automates two desktop applications generically.
5. **Linux Host -> Android Target (`UiAutomator2`)**:
   - Connect an Android phone over USB ADB to the Linux host and verify `local.automation.*` routes `targetPlatform: "android"` to `UiAutomator2` without returning Linux desktop apps.
6. **Lifecycle Stress Checks (on Mac or Linux Host)**:
   - Trigger session idle TTL expiration and confirm the periodic reaper calls `DELETE /session/:id` on the live Appium server (zero leaked sessions).
   - Trigger graceful daemon shutdown and confirm `shutdown()` terminates all owned Appium sessions and stops the child Appium process cleanly.
