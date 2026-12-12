#!/usr/bin/env python3
"""
ATAX Remote Desktop UI for Linux (Zero external pip dependencies — uses stdlib tkinter).

Provides parity with the macOS Menu Bar + Message Board and Android Worker + Messages UI:
- Worker status, Trusted Machine indicator, Start / Stop / Restart controls, Dashboard & Logs
- Single unified 30-day rolling Message Board synced with ATAX Remote (/api/remote/messages)
  and the local worker's ~/.atax-remote-messages.json cache, with instant reply box.
"""
import json
import os
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from datetime import datetime, timezone
from pathlib import Path

try:
    import tkinter as tk
    from tkinter import messagebox, scrolledtext, ttk
except ImportError as exc:
    raise SystemExit(
        "tkinter is required for the Linux desktop UI. Install with: sudo apt-get install -y python3-tk"
    ) from exc


DEFAULT_FLEET_URL = os.environ.get("ATAX_URL", "https://atax-mcp.dinilmusick.workers.dev").rstrip("/")
HOME = Path.home()
TOKEN_FILE = Path(os.environ.get("ATAX_TOKEN_FILE", str(HOME / ".atax-worker-token")))
LOCAL_POLICY_FILE = Path(os.environ.get("ATAX_LOCAL_POLICY_FILE", str(HOME / ".atax-remote-local-policy.json")))
WORKSPACE_ROOT = Path(os.environ.get("ATAX_WORKSPACE_ROOT", str(HOME / "atax-workspaces")))
MESSAGES_FILE = Path(os.environ.get("ATAX_MESSAGES_FILE", str(WORKSPACE_ROOT / ".atax-remote-messages.json")))
WORKER_CTL = Path(__file__).resolve().parent.parent / "worker-ctl.sh"
DEFAULT_WORKER_ID = os.environ.get("ATAX_WORKER_ID") or f"{socket.gethostname()}-linux-{os.uname().machine.replace('x86_64', 'x64').replace('aarch64', 'arm64')}"


def read_token() -> str:
    try:
        return TOKEN_FILE.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def read_local_policy() -> dict:
    try:
        return json.loads(LOCAL_POLICY_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {}


def read_cached_messages() -> list:
    try:
        data = json.loads(MESSAGES_FILE.read_text(encoding="utf-8"))
        msgs = data.get("messages", [])
        return msgs if isinstance(msgs, list) else []
    except Exception:
        return []


def api_request(method: str, path: str, payload: dict | None = None) -> dict:
    token = read_token()
    if not token:
        raise RuntimeError(f"Worker token not found at {TOKEN_FILE}")
    url = f"{DEFAULT_FLEET_URL}{path}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "User-Agent": "ATAX-Linux-Desktop-UI/1.0",
        },
    )
    with urllib.request.urlopen(req, timeout=12) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
        return json.loads(raw) if raw.strip() else {}


def format_timestamp(iso_str: str) -> str:
    if not iso_str:
        return ""
    try:
        dt = datetime.fromisoformat(iso_str.replace("Z", "+00:00"))
        local_dt = dt.astimezone()
        return local_dt.strftime("%b %d, %H:%M")
    except Exception:
        return iso_str[:16]


class AtaxLinuxApp(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("ATAX Remote — Linux Desktop")
        self.geometry("760x600")
        self.minsize(640, 480)
        self.configure(bg="#0f172a")

        self.worker_id = DEFAULT_WORKER_ID
        self.messages: list[dict] = []
        self.last_file_mtime = 0.0
        self.sending = False

        self._build_ui()
        self._load_cached_first()
        self.after(200, self._poll_status_and_messages)

    def _build_ui(self):
        # Top status & controls bar
        top = tk.Frame(self, bg="#1e293b", padx=14, pady=10)
        top.pack(fill=tk.X)

        left = tk.Frame(top, bg="#1e293b")
        left.pack(side=tk.LEFT, fill=tk.X, expand=True)

        self.title_lbl = tk.Label(
            left,
            text=f"ATAX Remote  ·  {self.worker_id}",
            fg="#f8fafc",
            bg="#1e293b",
            font=("Sans", 12, "bold"),
            anchor="w",
        )
        self.title_lbl.pack(fill=tk.X)

        self.status_lbl = tk.Label(
            left,
            text="Checking worker status…",
            fg="#94a3b8",
            bg="#1e293b",
            font=("Sans", 9),
            anchor="w",
        )
        self.status_lbl.pack(fill=tk.X, pady=(2, 0))

        btns = tk.Frame(top, bg="#1e293b")
        btns.pack(side=tk.RIGHT)

        def mk_btn(text, cmd, bg="#334155"):
            return tk.Button(
                btns,
                text=text,
                command=cmd,
                bg=bg,
                fg="#f8fafc",
                activebackground="#475569",
                activeforeground="#ffffff",
                relief=tk.FLAT,
                padx=9,
                pady=4,
                font=("Sans", 9),
                cursor="hand2",
            )

        mk_btn("Start", lambda: self._run_ctl("start"), "#059669").pack(side=tk.LEFT, padx=3)
        mk_btn("Restart", lambda: self._run_ctl("restart"), "#2563eb").pack(side=tk.LEFT, padx=3)
        mk_btn("Stop", lambda: self._run_ctl("stop"), "#dc2626").pack(side=tk.LEFT, padx=3)
        mk_btn("Dashboard", lambda: webbrowser.open(DEFAULT_FLEET_URL)).pack(side=tk.LEFT, padx=3)

        # Subtitle bar for the unified 30-day Message Board
        sub = tk.Frame(self, bg="#0f172a", padx=14, pady=8)
        sub.pack(fill=tk.X)

        tk.Label(
            sub,
            text="Message Board (30-Day Rolling History)",
            fg="#e2e8f0",
            bg="#0f172a",
            font=("Sans", 11, "bold"),
        ).pack(side=tk.LEFT)

        self.refresh_btn = tk.Button(
            sub,
            text="Refresh",
            command=self._fetch_messages_async,
            bg="#1e293b",
            fg="#cbd5e1",
            activebackground="#334155",
            activeforeground="#ffffff",
            relief=tk.FLAT,
            padx=10,
            pady=3,
            font=("Sans", 9),
            cursor="hand2",
        )
        self.refresh_btn.pack(side=tk.RIGHT)

        # Scrollable transcript
        body_frame = tk.Frame(self, bg="#0f172a", padx=14)
        body_frame.pack(fill=tk.BOTH, expand=True)

        self.transcript = scrolledtext.ScrolledText(
            body_frame,
            wrap=tk.WORD,
            state=tk.DISABLED,
            bg="#111827",
            fg="#f1f5f9",
            insertbackground="#f1f5f9",
            relief=tk.FLAT,
            padx=12,
            pady=10,
            font=("Sans", 10),
        )
        self.transcript.pack(fill=tk.BOTH, expand=True)
        self.transcript.tag_configure("agent_header", foreground="#38bdf8", font=("Sans", 9, "bold"))
        self.transcript.tag_configure("user_header", foreground="#34d399", font=("Sans", 9, "bold"))
        self.transcript.tag_configure("timestamp", foreground="#64748b", font=("Sans", 8))
        self.transcript.tag_configure("body", foreground="#f1f5f9", font=("Sans", 10))
        self.transcript.tag_configure("empty", foreground="#94a3b8", font=("Sans", 10, "italic"))

        # Reply bar
        footer = tk.Frame(self, bg="#1e293b", padx=14, pady=10)
        footer.pack(fill=tk.X, pady=(10, 0))

        self.reply_entry = tk.Entry(
            footer,
            bg="#0f172a",
            fg="#f8fafc",
            insertbackground="#f8fafc",
            relief=tk.FLAT,
            font=("Sans", 10),
        )
        self.reply_entry.pack(side=tk.LEFT, fill=tk.X, expand=True, ipady=7, padx=(0, 8))
        self.reply_entry.bind("<Return>", lambda _e: self._send_reply())

        self.send_btn = tk.Button(
            footer,
            text="Send Reply",
            command=self._send_reply,
            bg="#2563eb",
            fg="#ffffff",
            activebackground="#1d4ed8",
            activeforeground="#ffffff",
            relief=tk.FLAT,
            padx=14,
            pady=6,
            font=("Sans", 10, "bold"),
            cursor="hand2",
        )
        self.send_btn.pack(side=tk.RIGHT)

    def _run_ctl(self, action: str):
        if not WORKER_CTL.exists():
            messagebox.showwarning("ATAX Remote", f"worker-ctl.sh not found at {WORKER_CTL}")
            return

        def worker():
            try:
                subprocess.run([str(WORKER_CTL), action], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            finally:
                self.after(500, self._refresh_status_label)

        threading.Thread(target=worker, daemon=True).start()

    def _refresh_status_label(self):
        policy = read_local_policy()
        trusted = "Trusted Machine (Full Control)" if policy.get("allowTrustedMachine") else "Restricted Mode"
        native = "Native Apps: On" if policy.get("allowNativeApps") else "Native Apps: Off"
        running = False
        try:
            out = subprocess.run(["pgrep", "-f", "atax-local-worker.mjs"], capture_output=True, text=True, check=False)
            running = out.returncode == 0 and bool(out.stdout.strip())
        except Exception:
            pass
        state_txt = "Online" if running else "Stopped"
        color = "#34d399" if running else "#fbbf24"
        self.status_lbl.configure(text=f"● {state_txt}  ·  {trusted}  ·  {native}", fg=color)

    def _load_cached_first(self):
        cached = read_cached_messages()
        if cached:
            self.messages = cached
            self._render_messages()
        self._refresh_status_label()
        self._fetch_messages_async()

    def _render_messages(self):
        self.transcript.configure(state=tk.NORMAL)
        self.transcript.delete("1.0", tk.END)
        if not self.messages:
            self.transcript.insert(
                tk.END,
                "No messages in the last 30 days.\nMessages pushed by ATAX MCP clients or agents will appear here and you can reply directly below.",
                "empty",
            )
        else:
            for msg in self.messages:
                sender_type = msg.get("senderType", "agent")
                label = "You" if sender_type == "device_user" else (msg.get("senderLabel") or "ATAX Agent")
                ts = format_timestamp(msg.get("createdAt", ""))
                tag = "user_header" if sender_type == "device_user" else "agent_header"
                self.transcript.insert(tk.END, f"{label}  ", tag)
                if ts:
                    self.transcript.insert(tk.END, f"{ts}\n", "timestamp")
                else:
                    self.transcript.insert(tk.END, "\n")
                self.transcript.insert(tk.END, f"{msg.get('body', '').strip()}\n\n", "body")
        self.transcript.configure(state=tk.DISABLED)
        self.transcript.see(tk.END)

    def _fetch_messages_async(self):
        def worker():
            try:
                q = urllib.parse.urlencode({"workerId": self.worker_id, "limit": 100})
                res = api_request("GET", f"/api/remote/messages?{q}")
                msgs = res.get("messages", [])
                if isinstance(msgs, list):
                    self.messages = msgs
                    self.after(0, self._render_messages)
            except Exception:
                # Fallback to local cache updated by worker SSE stream
                cached = read_cached_messages()
                if cached:
                    self.messages = cached
                    self.after(0, self._render_messages)

        threading.Thread(target=worker, daemon=True).start()

    def _send_reply(self):
        text = self.reply_entry.get().strip()
        if not text or self.sending:
            return
        self.sending = True
        self.send_btn.configure(state=tk.DISABLED, text="Sending…")

        def worker():
            try:
                res = api_request(
                    "POST",
                    "/api/remote/messages",
                    {
                        "workerId": self.worker_id,
                        "body": text,
                        "senderType": "device_user",
                        "senderLabel": os.environ.get("USER") or socket.gethostname(),
                    },
                )
                created = res.get("message")
                if isinstance(created, dict):
                    self.messages.append(created)
                self.after(0, lambda: self.reply_entry.delete(0, tk.END))
                self.after(0, self._render_messages)
            except Exception as err:
                self.after(0, lambda: messagebox.showerror("Send Failed", str(err)))
            finally:
                self.sending = False
                self.after(0, lambda: self.send_btn.configure(state=tk.NORMAL, text="Send Reply"))

        threading.Thread(target=worker, daemon=True).start()

    def _poll_status_and_messages(self):
        self._refresh_status_label()
        try:
            if MESSAGES_FILE.exists():
                mtime = MESSAGES_FILE.stat().st_mtime
                if mtime > self.last_file_mtime:
                    self.last_file_mtime = mtime
                    cached = read_cached_messages()
                    if cached:
                        self.messages = cached
                        self._render_messages()
        except OSError:
            pass
        self.after(4000, self._poll_status_and_messages)


if __name__ == "__main__":
    app = AtaxLinuxApp()
    app.mainloop()
