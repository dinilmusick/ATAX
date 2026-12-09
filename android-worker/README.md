# ATAX Worker for Android Phones

Turn any Android phone (Android 8.0 / API 26+) into an ATAX local compute node (`platform: "android"`) alongside your macOS and Linux workers—no root, port forwarding, or Supabase credentials on the phone required.

## What It Does

- **Zero-polling Supabase Realtime push events**: Subscribes over SSE (`GET /api/local-workers/events?workerId=...`) across your ATAX Cloudflare Worker fleet (`https://atax.dextro1n1laevo.workers.dev`, `https://atax.todadjp.workers.dev`) and auto-discovers new Cloudflare Workers pushed via `fleet_event`.
- **Foreground service + persistent notification**: Stays connected reliably in the background with an ongoing notification and a one-tap **Graceful Stop** action.
- **Graceful drain**: Stopping finishes any currently running task & logs cleanly, marks the phone `offline` on ATAX, and skips claiming new queued jobs.
- **Zero-dependency repo checkout + shell runner**: Uses a system `git` binary if installed (e.g. Termux) or natively downloads & extracts GitHub/ZIP archives safely inside app-private storage (`filesDir/atax-workspaces`), then runs steps via `/system/bin/sh` with real-time log streaming back to ATAX.
- **Encrypted token storage**: Encrypts `ATAX_WORKER_TOKEN` locally using Android Keystore (`AES-256-GCM`).
- **Auto-start on boot** (optional): Dedicated toggle to rejoin the ATAX worker pool automatically after a phone reboot.

## Install Prebuilt Debug APK on a Phone

After building, the installable APK is at:

```text
android-worker/app/build/outputs/apk/debug/app-debug.apk
```

### Option A: USB Debugging (`adb`)

```bash
adb install -r android-worker/app/build/outputs/apk/debug/app-debug.apk
```

### Option B: Direct Transfer (Phone Browser / AirDrop / Drive / USB File Transfer)

1. Copy `android-worker/app/build/outputs/apk/debug/app-debug.apk` to your phone (or serve over Wi-Fi temporarily from this Mac with `python3 -m http.server 8090 --directory android-worker/app/build/outputs/apk/debug` and open `http://<mac-ip>:8090/app-debug.apk` on the phone).
2. Tap the `.apk` file on Android and allow installation from your browser/Files app.

## Phone Setup After Installing (Zero Manual Token Needed)

1. Open **ATAX Worker** on the phone.
2. Tap **Pair & Start Automatically** (leave the seed Cloudflare Worker URLs as-is).
3. The app opens `/worker/pair` in your phone browser and listens via zero-polling Realtime push events. Tap **Continue with Google** -> **Approve Device**.
4. Your phone receives a freshly minted per-device token (`atw_...`) encrypted into Android Keystore (`AES-256-GCM`), switches back to the app, and starts **Online · Idle (Realtime SSE)** automatically!
5. *(Recommended)* Tap **Allow** on the **Background execution** row to exempt the app from battery optimization (Doze).
6. *(Optional)* Manual tokens are still supported under **Advanced: Enter Token Manually**, or an ATAX MCP agent can approve your displayed pairing code via `atax_compute_local_worker_enroll_approve`.

## Building & Testing Locally

```bash
cd android-worker
./gradlew testDebugUnitTest assembleDebug
```
