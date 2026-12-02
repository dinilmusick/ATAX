import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeNodeTitleLayout,
  getNodeTitleWrapStyle,
  inferCapabilityVisualKind,
} from './nodeTypography';

test('computeNodeTitleLayout scales font down cleanly for long or narrow titles without overflow', () => {
  const shortLayout = computeNodeTitleLayout({
    title: 'Ship UI',
    widthPx: 320,
    heightPx: 140,
  });
  const longLayout = computeNodeTitleLayout({
    title: 'Coordinate end-to-end automated regression testing across distributed microservices',
    widthPx: 296,
    heightPx: 124,
  });
  const longWordLayout = computeNodeTitleLayout({
    title: 'SuperLongUnbrokenIdentifierNameForCapability',
    widthPx: 210,
    heightPx: 108,
    compact: true,
  });

  assert.ok(shortLayout.fontSizePx > longLayout.fontSizePx);
  assert.ok(longLayout.fontSizePx >= 9.25 && longLayout.fontSizePx <= 12);
  assert.ok(longWordLayout.fontSizePx <= 10.5);

  const wrapStyle = getNodeTitleWrapStyle('#F7F3EC', longLayout);
  assert.equal(wrapStyle.overflowWrap, 'anywhere');
  assert.equal(wrapStyle.wordBreak, 'break-word');
  assert.equal(wrapStyle.color, '#F7F3EC');
});

test('inferCapabilityVisualKind selects dominant category from counts or naming hints', () => {
  assert.equal(
    inferCapabilityVisualKind({
      slug: 'playwright-testing',
      name: 'Playwright Testing',
      scripts: [
        {
          id: 's1',
          name: 'run-e2e',
          path: 'scripts/run-e2e.sh',
          assetType: 'script',
          executable: true,
          inputs: [],
          outputs: [],
        },
        {
          id: 's2',
          name: 'smoke',
          path: 'scripts/smoke.ts',
          assetType: 'script',
          executable: true,
          inputs: [],
          outputs: [],
        },
      ],
      endpoints: [],
    }),
    'scripts'
  );
  assert.equal(
    inferCapabilityVisualKind({
      slug: 'supabase-mcp',
      name: 'Supabase',
      mcpServers: [
        {
          id: 'm1',
          slug: 'supabase',
          name: 'supabase',
          description: '',
          serverUri: 'https://mcp.supabase.com',
          transport: 'http',
          authReference: null,
          status: 'active',
          tools: [],
        },
      ],
    }),
    'mcp'
  );
  assert.equal(
    inferCapabilityVisualKind({
      kind: 'workflow',
      name: 'PR Release Pipeline',
    }),
    'workflow'
  );
  assert.equal(
    inferCapabilityVisualKind({
      slug: 'github-sync',
      name: 'GitHub Repo Sync',
    }),
    'repo'
  );
});
