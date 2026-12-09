/**
 * Browser pairing approval UI at `GET /worker/pair` for Desktop CLI and Android APK
 * auto-enrollment. Supports owner verification via Supabase Google Auth or Dashboard
 * Instance Passkey without exposing raw Supabase secret keys to browsers.
 */

function resolveSupabaseUrl(env: Record<string, unknown>): string {
  return String(env.ATAX_SUPABASE_URL || env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
}

export function renderWorkerPairPage(env: Record<string, unknown>): Response {
  const supabaseUrl = resolveSupabaseUrl(env);
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ATAX — Pair Local Worker Device</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 20px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #0b0d12; color: #e6e9ef;
    }
    .card {
      width: 100%; max-width: 460px; padding: 26px; border-radius: 16px;
      background: #141821; border: 1px solid #262c3a; box-shadow: 0 20px 50px rgba(0,0,0,0.45);
    }
    h1 { margin: 0 0 8px; font-size: 20px; font-weight: 600; }
    p { margin: 0 0 16px; font-size: 14px; line-height: 1.5; color: #9aa4b8; }
    .code-pill {
      display: inline-block; padding: 6px 12px; border-radius: 999px;
      background: #1b283f; border: 1px solid #35507d; color: #93c5fd;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 700;
      letter-spacing: 0.08em; margin-bottom: 14px;
    }
    .meta {
      padding: 14px; border-radius: 10px; background: #0e1118; border: 1px solid #222836;
      margin-bottom: 18px; font-size: 13px;
    }
    .meta div { margin-bottom: 6px; word-break: break-word; }
    .meta div:last-child { margin-bottom: 0; }
    .label { color: #7e889b; display: inline-block; min-width: 86px; }
    .actions { display: flex; gap: 10px; flex-wrap: wrap; }
    button {
      flex: 1; min-width: 120px; padding: 12px 16px; border-radius: 10px; border: 1px solid transparent;
      font-size: 14px; font-weight: 600; cursor: pointer;
    }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    .primary { background: #3b82f6; color: #fff; }
    .primary:hover:not(:disabled) { background: #2563eb; }
    .secondary { background: #1e2430; color: #d6dce8; border-color: #2f3749; }
    .secondary:hover:not(:disabled) { background: #272f3f; }
    .link-btn {
      background: none; border: none; color: #8b95aa; font-size: 12px;
      padding: 12px 0 0; cursor: pointer; text-decoration: underline; width: 100%;
    }
    input[type="password"], input[type="text"] {
      width: 100%; padding: 11px 12px; border-radius: 9px;
      border: 1px solid #2e3647; background: #0e1118; color: #e6e9ef;
      font-size: 14px; margin-bottom: 10px;
    }
    .box {
      padding: 12px; border-radius: 9px; font-size: 13px; margin-bottom: 16px;
    }
    .error { background: rgba(239,68,68,0.12); border: 1px solid rgba(239,68,68,0.35); color: #fca5a5; }
    .success { background: rgba(34,197,94,0.12); border: 1px solid rgba(34,197,94,0.35); color: #86efac; }
    .hidden { display: none; }
  </style>
</head>
<body>
  <main class="card">
    <h1>Pair ATAX Local Worker</h1>
    <div id="codeBadge" class="code-pill hidden"></div>
    <p id="subtitle">Loading device pairing request…</p>
    <div id="errorBox" class="box error hidden"></div>
    <div id="successBox" class="box success hidden"></div>

    <div id="manualCodeBox" class="hidden">
      <input id="codeInput" type="text" placeholder="Enter pairing code (e.g. ABCD-EFGH)" />
      <div class="actions">
        <button id="loadCodeBtn" class="primary" type="button">Find Device</button>
      </div>
    </div>

    <div id="deviceMeta" class="meta hidden">
      <div><span class="label">Worker ID:</span> <strong id="metaWorkerId">—</strong></div>
      <div><span class="label">Device:</span> <span id="metaHostname">—</span></div>
      <div><span class="label">Platform:</span> <span id="metaPlatform">—</span></div>
      <div><span class="label">Status:</span> <span id="metaStatus">pending</span></div>
    </div>

    <div id="authGate" class="hidden">
      <p>Verify your ATAX owner identity to mint a scoped token for this device.</p>
      <div class="actions">
        <button id="googleBtn" class="primary" type="button">Continue with Google</button>
      </div>
      <button id="togglePasskeyBtn" class="link-btn" type="button">Or unlock with Dashboard Passkey</button>
      <div id="passkeyPanel" class="hidden" style="margin-top: 14px;">
        <input id="passkeyInput" type="password" placeholder="Dashboard Settings Passkey" />
        <div class="actions">
          <button id="passkeySubmitBtn" class="secondary" type="button">Unlock &amp; Continue</button>
        </div>
      </div>
    </div>

    <div id="approveActions" class="hidden">
      <div class="actions">
        <button id="denyBtn" class="secondary" type="button">Deny</button>
        <button id="approveBtn" class="primary" type="button">Approve Device</button>
      </div>
      <button id="switchBtn" class="link-btn" type="button">Switch Google account</button>
    </div>
  </main>

  <script>
    const SUPABASE_URL = ${JSON.stringify(supabaseUrl)};
    const CODE_KEY = 'atax_pair_user_code';
    const REDIRECT_KEY = 'atax_pair_app_redirect';
    const TOKEN_KEY = 'atax_oauth_access_token';
    const $ = id => document.getElementById(id);

    function showError(msg) {
      $('errorBox').textContent = msg;
      $('errorBox').classList.remove('hidden');
    }

    function clearError() {
      $('errorBox').classList.add('hidden');
    }

    function readParams() {
      const qp = new URLSearchParams(window.location.search);
      const qCode = (qp.get('code') || '').trim().toUpperCase();
      if (qCode) sessionStorage.setItem(CODE_KEY, qCode);
      const qRedirect = (qp.get('app_redirect') || '').trim();
      if (qRedirect === 'ataxworker://paired') sessionStorage.setItem(REDIRECT_KEY, qRedirect);

      const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
      if (hash) {
        const hp = new URLSearchParams(hash);
        const err = hp.get('error_description') || hp.get('error');
        if (err) showError(err);
        const tok = hp.get('access_token');
        if (tok) {
          sessionStorage.setItem(TOKEN_KEY, tok);
          history.replaceState(null, '', window.location.pathname + (sessionStorage.getItem(CODE_KEY) ? '?code=' + encodeURIComponent(sessionStorage.getItem(CODE_KEY)) : ''));
        }
      }

      return {
        code: qCode || sessionStorage.getItem(CODE_KEY) || '',
        appRedirect: sessionStorage.getItem(REDIRECT_KEY) || '',
        token: sessionStorage.getItem(TOKEN_KEY) || ''
      };
    }

    async function checkPasskeySession() {
      const res = await fetch('/api/settings/status', { credentials: 'include' });
      const data = await res.json().catch(() => ({}));
      return Boolean(res.ok && data?.authentication?.authenticated);
    }

    function startGoogleLogin() {
      if (!SUPABASE_URL) {
        showError('Supabase URL is not configured on this Worker.');
        return;
      }
      const redirectTo = window.location.origin + '/worker/pair';
      window.location.href = SUPABASE_URL + '/auth/v1/authorize?provider=google&redirect_to=' + encodeURIComponent(redirectTo);
    }

    async function init() {
      const { code, appRedirect, token } = readParams();
      if (!code) {
        $('subtitle').textContent = 'Enter the pairing code displayed by your desktop or phone installer.';
        $('manualCodeBox').classList.remove('hidden');
        $('loadCodeBtn').onclick = () => {
          const val = ($('codeInput').value || '').trim().toUpperCase();
          if (!val) return;
          sessionStorage.setItem(CODE_KEY, val);
          window.location.href = '/worker/pair?code=' + encodeURIComponent(val);
        };
        return;
      }

      $('codeBadge').textContent = code;
      $('codeBadge').classList.remove('hidden');

      const infoRes = await fetch('/api/local-workers/enroll/info?code=' + encodeURIComponent(code));
      const infoData = await infoRes.json().catch(() => ({}));
      if (!infoRes.ok || !infoData.enrollment) {
        $('subtitle').textContent = 'Pairing request unavailable.';
        showError(infoData.error || 'Code not found or expired.');
        return;
      }

      const envInfo = infoData.enrollment;
      $('metaWorkerId').textContent = envInfo.workerId || '—';
      $('metaHostname').textContent = envInfo.hostname || 'Unknown device';
      $('metaPlatform').textContent = [envInfo.platform, envInfo.arch].filter(Boolean).join(' / ') || '—';
      $('metaStatus').textContent = envInfo.status;
      $('deviceMeta').classList.remove('hidden');

      if (envInfo.status === 'claimed' || envInfo.status === 'approved') {
        $('subtitle').textContent = 'This device has already been approved!';
        $('successBox').textContent = 'Approved! You can close this tab — your worker will connect automatically.';
        $('successBox').classList.remove('hidden');
        if (appRedirect === 'ataxworker://paired') {
          setTimeout(() => { window.location.href = appRedirect; }, 400);
        }
        return;
      }
      if (envInfo.status !== 'pending') {
        $('subtitle').textContent = 'Pairing request is no longer active.';
        showError('Status: ' + envInfo.status + '. Please start pairing again from the device.');
        return;
      }

      const passkeyAuthed = await checkPasskeySession().catch(() => false);
      if (!token && !passkeyAuthed) {
        $('subtitle').textContent = 'Sign in as the ATAX owner to approve this worker.';
        $('authGate').classList.remove('hidden');
        $('googleBtn').onclick = startGoogleLogin;
        $('togglePasskeyBtn').onclick = () => $('passkeyPanel').classList.toggle('hidden');
        $('passkeySubmitBtn').onclick = async () => {
          clearError();
          const passkey = $('passkeyInput').value || '';
          const r = await fetch('/api/settings/auth/unlock', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ passkey })
          });
          const body = await r.json().catch(() => ({}));
          if (!r.ok) {
            showError(body.error || 'Passkey unlock failed');
            return;
          }
          window.location.reload();
        };
        return;
      }

      $('subtitle').textContent = 'Confirm granting this device compute access to your ATAX worker fleet.';
      $('approveActions').classList.remove('hidden');
      $('switchBtn').onclick = () => {
        sessionStorage.removeItem(TOKEN_KEY);
        startGoogleLogin();
      };

      async function submitDecision(action) {
        clearError();
        $('approveBtn').disabled = true;
        $('denyBtn').disabled = true;
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers['Authorization'] = 'Bearer ' + token;
        const res = await fetch('/api/local-workers/enroll/' + action, {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({ userCode: code })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          $('approveBtn').disabled = false;
          $('denyBtn').disabled = false;
          if (res.status === 401 || res.status === 403) {
            sessionStorage.removeItem(TOKEN_KEY);
            $('approveActions').classList.add('hidden');
            $('authGate').classList.remove('hidden');
            $('googleBtn').onclick = startGoogleLogin;
          }
          showError(data.error || ('Request failed (' + res.status + ')'));
          return;
        }
        $('approveActions').classList.add('hidden');
        $('metaStatus').textContent = data.status || action;
        sessionStorage.removeItem(CODE_KEY);
        sessionStorage.removeItem(REDIRECT_KEY);
        if (action === 'approve') {
          $('subtitle').textContent = 'Device paired! Token delivered automatically over Realtime.';
          $('successBox').textContent = 'Approved! Your worker has fetched its token and is starting now.';
          $('successBox').classList.remove('hidden');
          if (appRedirect === 'ataxworker://paired') {
            setTimeout(() => { window.location.href = appRedirect; }, 350);
          }
        } else {
          $('subtitle').textContent = 'Pairing request denied.';
        }
      }

      $('approveBtn').onclick = () => submitDecision('approve');
      $('denyBtn').onclick = () => submitDecision('deny');
    }

    init();
  </script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}
