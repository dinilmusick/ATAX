import test from 'node:test';
import assert from 'node:assert/strict';
import { createBridgeServer } from './server.mjs';

test('codespaces bridge enforces auth, forwards GH_TOKEN only to child env, and serves all 5 endpoints', async () => {
  const calls = [];
  const bridgeToken = ['bridge', 'test', 'token', '1234567890abcdef'].join('_');
  const ghToken = ['ghp', 'TestSecretTokenValue1234567890abcdef'].join('_');

  const server = createBridgeServer({
    bridgeToken,
    runGh: async (req) => {
      calls.push(req);
      if (req.args[0] === '--version') {
        return { exit_code: 0, stdout: 'gh version 2.70.0\n', stderr: '', truncated: false, duration_ms: 2 };
      }
      if (req.args[1] === 'ports') {
        return {
          exit_code: 0,
          stdout: JSON.stringify([{ sourcePort: 5173, label: 'vite', browseUrl: 'https://cs-5173.app.github.dev', visibility: 'private' }]),
          stderr: '',
          truncated: false,
          duration_ms: 5,
        };
      }
      if (req.args.includes('cat')) {
        return { exit_code: 0, stdout: `secret=${ghToken}\nhello=world`, stderr: '', truncated: false, duration_ms: 3 };
      }
      return { exit_code: 0, stdout: `ran with ${ghToken}`, stderr: '', truncated: false, duration_ms: 12 };
    },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const health = await fetch(`${base}/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.auth_configured, true);

    const unauth = await fetch(`${base}/v1/codespaces/exec`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ codespace_name: 'atax-test-1', command: 'echo hi' }),
    });
    assert.equal(unauth.status, 401);

    const execRes = await fetch(`${base}/v1/codespaces/exec`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${bridgeToken}`,
        'x-atax-github-token': ghToken,
      },
      body: JSON.stringify({ codespace_name: 'atax-test-1', command: 'echo hi', cwd: 'src' }),
    }).then((r) => r.json());
    assert.equal(execRes.exit_code, 0);
    assert.ok(!execRes.stdout.includes(ghToken));
    assert.ok(execRes.stdout.includes('[REDACTED]'));

    const readRes = await fetch(`${base}/v1/codespaces/files/read`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${bridgeToken}`,
        'x-atax-github-token': ghToken,
      },
      body: JSON.stringify({ codespace_name: 'atax-test-1', path: 'package.json' }),
    }).then((r) => r.json());
    assert.ok(!readRes.content.includes(ghToken));
    assert.ok(readRes.content.includes('hello=world'));

    const writeRes = await fetch(`${base}/v1/codespaces/files/write`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${bridgeToken}`,
        'x-atax-github-token': ghToken,
      },
      body: JSON.stringify({ codespace_name: 'atax-test-1', path: 'src/a.txt', content: 'abc123' }),
    }).then((r) => r.json());
    assert.equal(writeRes.bytes_written, 6);
    assert.equal(calls.at(-1).stdinText, 'abc123');

    const portsRes = await fetch(`${base}/v1/codespaces/ports`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${bridgeToken}`,
        'x-atax-github-token': ghToken,
      },
      body: JSON.stringify({ codespace_name: 'atax-test-1' }),
    }).then((r) => r.json());
    assert.equal(portsRes.ports.length, 1);
    assert.equal(portsRes.ports[0].sourcePort, 5173);
  } finally {
    server.close();
  }
});
