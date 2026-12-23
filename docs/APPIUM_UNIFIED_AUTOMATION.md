# Unified ATAX Remote Automation Architecture (Appium)

## 1. Discovered Repositories

| Component | Repository | Visibility | Account Alias | Current Automation State |
| :--- | :--- | :--- | :--- | :--- |
| Central ATAX + MCP | `dinilmusick/ATAX` | Public | `DINILMUSICK` | Defines `ANDROID_AUTOMATION_ACTIONS` (12 actions) in `shared/atax-remote-contracts.mjs` and MCP endpoints in `tools/atax-mcp/local-worker-tools.mjs` |
| macOS Remote | `dinilsdesktopapps/atax-remote-macos` | Private | `SUNILGOVINDA` | Shared Node runtime (`runtime/native-app-manager.mjs`, `runtime/atax-local-worker.mjs`) + Swift menu bar app |
| Linux Remote | `dinilsdesktopapps/atax-remote-linux` | Private | `SUNILGOVINDA` | Shared Node runtime (`runtime/native-app-manager.mjs`) + `desktop/adapters.mjs` and `desktop/server.mjs` |
| Desktop Apps Hub | `dinilsdesktopapps/atax-remote-apps` | Public | `SUNILGOVINDA` | Legacy installer (`cli/install-atax-remote.sh`) and older macOS menu bar source |
| Android Remote | `dinilsmobileapps/atax-remote-android` | Private | `RICHARDNALLASOPARA` | Native Android app (v1.3.1 release in `dinilsmobileapps/apps`) using opt-in `AccessibilityService` |
| iOS Remote | `dinilsmobileapps/atax-remote-ios` | Private | `RICHARDNALLASOPARA` | Swift/Xcode app (v1.0.20 unsigned IPA, iOS 17.0+) |

## 2. Target Execution Flow

```text
Techne -> ATAX MCP -> ATAX Remote -> Local Appium Server (127.0.0.1) -> Platform Driver -> OS
```

## 3. Platform Driver Matrix & Honest Limitations

| Platform | Driver | Maturity | Requirements & Permissions | Key Limitations |
| :--- | :--- | :--- | :--- | :--- |
| **Android** | `UiAutomator2` (`uiautomator2`) | GA Official | ADB authorization + owner consent (`autoGrantPermissions: false`) | Android 10+ background launch limits; `FLAG_SECURE` blocks screenshots |
| **iOS** | `XCUITest` (`xcuitest`) | GA Official | macOS + Xcode; Developer Mode ON, UI Automation ON, Trust This Computer, signed WDA profile (`autoAcceptAlerts: false`) | "Automation Running" overlay on iOS 15+; no public API for Wi-Fi/cellular toggles |
| **macOS** | `Mac2` (`mac2`) | GA Official | macOS 10.15+, Xcode 12+, Accessibility granted to `Xcode Helper.app` | Bundle ID launch only; XCTest may truncate attributes >512 chars; Screen Recording needed for screenshots |
| **Linux** | `Linux` (`linux` / AT-SPI2) | Emerging Official | Desktop session with DBus AT-SPI2 bus & `DISPLAY`/`WAYLAND_DISPLAY` | Less mature than mobile/Mac2; GTK/Qt/Electron work best; Wayland restricts global input; headless hosts need Xvfb |

## 4. Migration Strategy

`legacy-android-adapter.mjs` preserves compatibility with the 12 existing `ANDROID_AUTOMATION_ACTIONS`:
1. Route legacy commands through `translateLegacyAndroidCommand` into `AppiumAutomationEngine`.
2. Migrate MCP endpoints to emit unified Appium operations directly.
3. Emit deprecation warnings with telemetry for 30 days.
4. Remove the adapter once zero legacy calls remain.
