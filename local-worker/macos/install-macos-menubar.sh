#!/usr/bin/env bash
# Compiles and installs the single native macOS Menu Bar app (`ATAX Remote.app`).
# Automatically removes any legacy `ATAX Worker.app` or `Toggle ATAX Worker.app`
# bundles so only one unified app exists on the Mac.
#
# Usage:
#   ./local-worker/macos/install-macos-menubar.sh [--uninstall | --bundle-only <out_dir>]

set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Skipping macOS toolbar install on non-Darwin host ($(uname -s))."
  exit 0
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOCAL_WORKER_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_DIR="$(cd "${LOCAL_WORKER_DIR}/.." && pwd)"
WORKSPACE_DIR="${ATAX_WORKSPACE_DIR:-${HOME}/atax-workspaces}"

MENUBAR_LABEL="com.atax.remote.menubar"
LEGACY_LABEL="com.atax.local-worker.menubar"
PLIST_DIR="${HOME}/Library/LaunchAgents"
MENUBAR_PLIST="${PLIST_DIR}/${MENUBAR_LABEL}.plist"
LEGACY_PLIST="${PLIST_DIR}/${LEGACY_LABEL}.plist"

cleanup_legacy_apps() {
  launchctl unload -w "${LEGACY_PLIST}" 2>/dev/null || true
  rm -f "${LEGACY_PLIST}"
  pkill -f "ATAXWorkerMenuBar" 2>/dev/null || true
  pkill -f "ATAXWorkerToggle" 2>/dev/null || true
  rm -rf \
    "/Applications/ATAX Worker.app" \
    "${HOME}/Applications/ATAX Worker.app" \
    "/Applications/Toggle ATAX Worker.app" \
    "${HOME}/Applications/Toggle ATAX Worker.app"
}

BUNDLE_ONLY=0
APP_DIR="/Applications"
if [[ "${1:-}" == "--bundle-only" ]]; then
  BUNDLE_ONLY=1
  APP_DIR="${2:-$(pwd)/dist}"
  mkdir -p "${APP_DIR}"
elif [[ ! -w "${APP_DIR}" ]]; then
  APP_DIR="${HOME}/Applications"
  mkdir -p "${APP_DIR}"
fi

MENUBAR_APP="${APP_DIR}/ATAX Remote.app"

if [[ "${1:-}" == "--uninstall" ]]; then
  launchctl unload -w "${MENUBAR_PLIST}" 2>/dev/null || true
  rm -f "${MENUBAR_PLIST}"
  pkill -f "ATAXRemoteMenuBar" 2>/dev/null || true
  cleanup_legacy_apps
  rm -rf "${MENUBAR_APP}" "${HOME}/Applications/ATAX Remote.app"
  echo "Uninstalled ATAX Remote macOS Menu Bar app."
  exit 0
fi

if ! command -v swiftc >/dev/null 2>&1; then
  echo "Warning: swiftc not found; skipping native macOS Menu Bar app install (run 'xcode-select --install' to enable)." >&2
  exit 0
fi

echo "==> Building ATAX Remote.app into ${APP_DIR}..."

ICON_TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${ICON_TMP_DIR}"' EXIT
ICONSET_DIR="${ICON_TMP_DIR}/AppIcon.iconset"
ICNS_PATH="${ICON_TMP_DIR}/AppIcon.icns"
mkdir -p "${ICONSET_DIR}"

if command -v iconutil >/dev/null 2>&1; then
  swift - "${ICONSET_DIR}" <<'SWIFT_ICON' >/dev/null 2>&1 || true
import Cocoa
let outDir = CommandLine.arguments[1]
let sizes: [(Int, String)] = [
    (16, "icon_16x16.png"), (32, "icon_16x16@2x.png"),
    (32, "icon_32x32.png"), (64, "icon_32x32@2x.png"),
    (128, "icon_128x128.png"), (256, "icon_128x128@2x.png"),
    (256, "icon_256x256.png"), (512, "icon_256x256@2x.png"),
    (512, "icon_512x512.png"), (1024, "icon_512x512@2x.png"),
]
for (px, name) in sizes {
    let s = CGFloat(px)
    let img = NSImage(size: NSSize(width: s, height: s))
    img.lockFocus()
    let rect = NSRect(x: s * 0.08, y: s * 0.08, width: s * 0.84, height: s * 0.84)
    let bg = NSBezierPath(roundedRect: rect, xRadius: s * 0.22, yRadius: s * 0.22)
    NSColor(calibratedRed: 0.07, green: 0.11, blue: 0.19, alpha: 1.0).setFill()
    bg.fill()
    NSColor(calibratedRed: 0.23, green: 0.51, blue: 0.96, alpha: 0.55).setStroke()
    bg.lineWidth = max(1, s * 0.03)
    bg.stroke()
    if let bolt = NSImage(systemSymbolName: "bolt.fill", accessibilityDescription: nil)?
        .withSymbolConfiguration(
            NSImage.SymbolConfiguration(pointSize: s * 0.48, weight: .bold)
                .applying(NSImage.SymbolConfiguration(paletteColors: [NSColor(calibratedRed: 0.29, green: 0.87, blue: 0.50, alpha: 1.0)]))
        ) {
        let bs = bolt.size
        let bRect = NSRect(x: (s - bs.width) / 2, y: (s - bs.height) / 2, width: bs.width, height: bs.height)
        bolt.draw(in: bRect)
    }
    img.unlockFocus()
    if let tiff = img.tiffRepresentation,
       let rep = NSBitmapImageRep(data: tiff),
       let png = rep.representation(using: .png, properties: [:]) {
        try? png.write(to: URL(fileURLWithPath: "\(outDir)/\(name)"))
    }
}
SWIFT_ICON
  iconutil -c icns "${ICONSET_DIR}" -o "${ICNS_PATH}" >/dev/null 2>&1 || true
fi

rm -rf "${MENUBAR_APP}"
mkdir -p "${MENUBAR_APP}/Contents/MacOS" "${MENUBAR_APP}/Contents/Resources"
[[ -f "${ICNS_PATH}" ]] && cp "${ICNS_PATH}" "${MENUBAR_APP}/Contents/Resources/AppIcon.icns"

BIN_PATH="${MENUBAR_APP}/Contents/MacOS/ATAXRemoteMenuBar"
if [[ "${ATAX_UNIVERSAL_MACOS:-0}" == "1" ]]; then
  swiftc -O -framework Cocoa -target arm64-apple-macos12.0 "${SCRIPT_DIR}/AtaxWorkerMenuBar.swift" -o "${ICON_TMP_DIR}/bin-arm64"
  swiftc -O -framework Cocoa -target x86_64-apple-macos12.0 "${SCRIPT_DIR}/AtaxWorkerMenuBar.swift" -o "${ICON_TMP_DIR}/bin-x86_64"
  lipo -create "${ICON_TMP_DIR}/bin-arm64" "${ICON_TMP_DIR}/bin-x86_64" -output "${BIN_PATH}"
else
  swiftc -O -framework Cocoa "${SCRIPT_DIR}/AtaxWorkerMenuBar.swift" -o "${BIN_PATH}"
fi

cat > "${MENUBAR_APP}/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>ATAXRemoteMenuBar</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>${MENUBAR_LABEL}</string>
  <key>CFBundleName</key>
  <string>ATAX Remote</string>
  <key>CFBundleDisplayName</key>
  <string>ATAX Remote</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleVersion</key>
  <string>4</string>
  <key>CFBundleShortVersionString</key>
  <string>1.2.1</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
EOF

if command -v codesign >/dev/null 2>&1; then
  codesign --force --deep --sign - "${MENUBAR_APP}" >/dev/null 2>&1 || true
fi

if [[ "${BUNDLE_ONLY}" == "1" ]]; then
  echo "==> Built standalone bundle: ${MENUBAR_APP}"
  exit 0
fi

# Remove legacy toggle and old worker apps so only ATAX Remote.app exists
mkdir -p "${PLIST_DIR}" "${HOME}/Library/Logs"
cleanup_legacy_apps

cat > "${MENUBAR_PLIST}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${MENUBAR_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${BIN_PATH}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <false/>
  <key>StandardOutPath</key>
  <string>${HOME}/Library/Logs/atax-menubar.log</string>
  <key>StandardErrorPath</key>
  <string>${HOME}/Library/Logs/atax-menubar.err.log</string>
</dict>
</plist>
EOF

chmod 600 "${MENUBAR_PLIST}"
launchctl unload "${MENUBAR_PLIST}" 2>/dev/null || true
pkill -f "ATAXRemoteMenuBar" 2>/dev/null || true
launchctl load -w "${MENUBAR_PLIST}"

echo "==> Installed ATAX Remote.app: ${MENUBAR_APP} (removed legacy apps; running in Menu Bar)"
