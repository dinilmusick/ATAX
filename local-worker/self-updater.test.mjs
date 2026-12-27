import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createSelfUpdater, loadSupabaseDirectConfig } from './self-updater.mjs';

function makeTempDir(prefix = 'atax-self-updater-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('1. loadSupabaseDirectConfig reads env vars and falls back to config file', () => {
  const dir = makeTempDir();
  const cfgPath = path.join(dir, '.atax-remote-supabase.json');
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({ supabaseUrl: 'https://demo.supabase.co/', supabaseAnonKey: 'anon-from-file', channel: 'beta' }),
    'utf8'
  );

  const fromFile = loadSupabaseDirectConfig({ env: {}, configFile: cfgPath });
  assert.equal(fromFile.enabled, true);
  assert.equal(fromFile.url, 'https://demo.supabase.co');
  assert.equal(fromFile.anonKey, 'anon-from-file');
  assert.equal(fromFile.channel, 'beta');

  const fromEnv = loadSupabaseDirectConfig({
    env: { ATAX_SUPABASE_URL: 'https://env.supabase.co/', ATAX_SUPABASE_ANON_KEY: 'anon-env' },
    configFile: cfgPath,
  });
  assert.equal(fromEnv.enabled, true);
  assert.equal(fromEnv.url, 'https://env.supabase.co');
  assert.equal(fromEnv.anonKey, 'anon-env');

  const disabled = loadSupabaseDirectConfig({
    env: { ATAX_AUTO_UPDATE: 'false', ATAX_SUPABASE_URL: 'https://env.supabase.co', ATAX_SUPABASE_ANON_KEY: 'anon-env' },
    configFile: cfgPath,
  });
  assert.equal(disabled.enabled, false);
});

test('2. Supabase-direct check detects newer release, runs pre-flight, and triggers restart', async () => {
  const dir = makeTempDir();
  const stateFile = path.join(dir, 'state.json');
  let currentSha = 'aaaaaaa111111111111111111111111111111111';
  const targetSha = 'bbbbbbb222222222222222222222222222222222';
  const gitCalls = [];
  const nodeCalls = [];
  const postedEvents = [];
  let restartedReason = null;

  const fetcher = async (url, opts = {}) => {
    if (opts.method === 'POST' && url.includes('/rest/v1/atax_remote_update_events')) {
      postedEvents.push(JSON.parse(opts.body));
      return new Response('', { status: 201 });
    }
    assert.ok(url.includes('/rest/v1/atax_remote_releases'));
    assert.equal(opts.headers.apikey, 'anon-key-123');
    return new Response(
      JSON.stringify([
        {
          version: 'main-20261212-bbbbbbb',
          git_ref: 'main',
          commit_sha: targetSha,
          min_node_major: 18,
          platform: 'all',
        },
      ]),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  const updater = createSelfUpdater({
    repoDir: dir,
    workerId: 'todadjp-hunter-linux-x64',
    platform: 'linux',
    stateFile,
    supabaseConfig: { enabled: true, url: 'https://demo.supabase.co', anonKey: 'anon-key-123', channel: 'stable' },
    fetcher,
    execGit: (args) => {
      gitCalls.push(args);
      if (args[0] === 'rev-parse') return currentSha;
      if (args[0] === 'reset' && args[1] === '--hard') currentSha = args[2];
      return '';
    },
    execNode: (args) => {
      nodeCalls.push(args);
      return 'OK';
    },
    restartFn: (reason) => {
      restartedReason = reason;
    },
    verifyWindowMs: 0,
    logger: { log() {}, error() {} },
  });

  const res = await updater.checkAndApplyUpdate();
  assert.equal(res.updated, true);
  assert.equal(res.fromSha, 'aaaaaaa111111111111111111111111111111111');
  assert.equal(res.toSha, targetSha);
  assert.equal(currentSha, targetSha);
  assert.ok(nodeCalls.some((c) => c.includes('--self-test')));
  assert.ok(restartedReason.includes('bbbbbbb'));
  assert.equal(updater.readState().status, 'pending_verification');
  assert.ok(postedEvents.some((e) => e.status === 'started'));
  assert.ok(postedEvents.some((e) => e.status === 'pending_verification'));

  // Simulate successful boot on new version -> markBootHealthy confirms lastGoodSha
  const boot = updater.handleStartupBootCheck();
  assert.equal(boot.action, 'verifying');
  assert.equal(boot.bootAttempts, 1);
  updater.markBootHealthy();
  const finalState = updater.readState();
  assert.equal(finalState.status, 'healthy');
  assert.equal(finalState.lastGoodSha, targetSha);
});

test('3. Pre-flight failure rolls back immediately, blacklists bad SHA, and skips it on next check', async () => {
  const dir = makeTempDir();
  const stateFile = path.join(dir, 'state.json');
  const goodSha = '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const badSha = '9999999bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  let currentSha = goodSha;
  let restarted = false;

  const fetcher = async (url, opts = {}) => {
    if (opts.method === 'POST') return new Response('', { status: 201 });
    return new Response(
      JSON.stringify([{ version: 'bad-1', git_ref: 'main', commit_sha: badSha, min_node_major: 18, platform: 'all' }]),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  const updater = createSelfUpdater({
    repoDir: dir,
    workerId: 'todadjp-hunter-linux-x64',
    platform: 'linux',
    stateFile,
    supabaseConfig: { enabled: true, url: 'https://demo.supabase.co', anonKey: 'anon-key', channel: 'stable' },
    fetcher,
    execGit: (args) => {
      if (args[0] === 'rev-parse') return currentSha;
      if (args[0] === 'reset' && args[1] === '--hard') currentSha = args[2];
      return '';
    },
    execNode: () => {
      throw new Error('SyntaxError: Unexpected token');
    },
    restartFn: () => {
      restarted = true;
    },
    logger: { log() {}, error() {} },
  });

  const first = await updater.checkAndApplyUpdate();
  assert.equal(first.updated, false);
  assert.equal(first.rolledBack, true);
  assert.equal(first.reason, 'preflight_failed');
  assert.equal(currentSha, goodSha);
  assert.equal(restarted, false);
  assert.equal(updater.readState().status, 'rolled_back');
  assert.ok(updater.readState().blacklistedShas[badSha]);

  // Next check must skip the blacklisted SHA
  const second = await updater.checkAndApplyUpdate();
  assert.equal(second.updated, false);
  assert.equal(second.reason, 'target_sha_blacklisted');
});

test('4. Crash-loop during pending_verification automatically rolls back to previousSha', () => {
  const dir = makeTempDir();
  const stateFile = path.join(dir, 'state.json');
  const goodSha = '2222222aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const crashSha = '8888888ccccccccccccccccccccccccccccccccc';
  let currentSha = crashSha;
  let restartedReason = null;

  fs.writeFileSync(
    stateFile,
    JSON.stringify({
      status: 'pending_verification',
      previousSha: goodSha,
      lastGoodSha: goodSha,
      targetSha: crashSha,
      bootAttempts: 2,
      blacklistedShas: {},
    }),
    'utf8'
  );

  const updater = createSelfUpdater({
    repoDir: dir,
    workerId: 'todadjp-hunter-linux-x64',
    platform: 'linux',
    stateFile,
    supabaseConfig: { enabled: false, url: '', anonKey: '', channel: 'stable' },
    execGit: (args) => {
      if (args[0] === 'rev-parse') return currentSha;
      if (args[0] === 'reset' && args[1] === '--hard') currentSha = args[2];
      return '';
    },
    restartFn: (reason) => {
      restartedReason = reason;
    },
    maxBootAttempts: 2,
    logger: { log() {}, error() {} },
  });

  const boot = updater.handleStartupBootCheck();
  assert.equal(boot.action, 'rolled_back');
  assert.equal(currentSha, goodSha);
  assert.equal(restartedReason, 'rollback_after_crash_loop');
  const st = updater.readState();
  assert.equal(st.status, 'rolled_back');
  assert.ok(st.blacklistedShas[crashSha]);
});

test('5. Defers update cleanly while a compute job is active', async () => {
  const dir = makeTempDir();
  const updater = createSelfUpdater({
    repoDir: dir,
    stateFile: path.join(dir, 'state.json'),
    supabaseConfig: { enabled: true, url: 'https://demo.supabase.co', anonKey: 'anon-key', channel: 'stable' },
    isBusy: () => true,
    fetcher: async () => {
      throw new Error('should not fetch while busy');
    },
    logger: { log() {}, error() {} },
  });

  const res = await updater.checkAndApplyUpdate();
  assert.equal(res.updated, false);
  assert.equal(res.reason, 'worker_busy');
});

test('6. Supabase release migration defines tables, anon read policy, and Realtime publication', () => {
  const sql = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261212150000_atax_remote_releases.sql'),
    'utf8'
  );
  assert.ok(sql.includes('create table if not exists public.atax_remote_releases'));
  assert.ok(sql.includes('create table if not exists public.atax_remote_update_events'));
  assert.ok(sql.includes('atax_remote_releases_anon_read_active'));
  assert.ok(sql.includes('alter publication supabase_realtime add table public.atax_remote_releases'));
});
