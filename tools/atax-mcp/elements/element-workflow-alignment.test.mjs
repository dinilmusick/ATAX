import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HYDRA_DRIVE_NODE_KIND,
  HYDRA_DRIVE_OPERATIONS,
} from '../../../shared/elements/hydra/contract.mjs';
import {
  FERNA_FURNACE_NODE_KIND,
  FERNA_FURNACE_NODE_OPERATIONS,
} from '../../../shared/elements/ferna/contract.mjs';
import {
  TERRA_BURROW_NODE_KIND,
  TERRA_BURROW_NODE_OPERATIONS,
} from '../../../shared/elements/terra/contract.mjs';
import {
  HYDRA_WORKFLOW_NODE_EXTENSION,
  resolveHydraEmittedPortTypes,
  validateHydraWorkflowNode,
  executeHydraWorkflowNode,
} from '../../../shared/elements/hydra/workflow-node-adapter.mjs';
import {
  FERNA_WORKFLOW_NODE_EXTENSION,
  hasForbiddenFernaCredentials,
  validateFernaWorkflowNode,
  executeFernaWorkflowNode,
} from '../../../shared/elements/ferna/workflow-node-adapter.mjs';
import { fernaTools } from './ferna-tools.mjs';
import { terraTools } from './terra-tools.mjs';
import {
  TERRA_WORKFLOW_NODE_EXTENSION,
  hasForbiddenTerraCredentials,
  validateTerraWorkflowNode,
  executeTerraWorkflowNode,
} from '../../../shared/elements/terra/workflow-node-adapter.mjs';
import {
  ELEMENT_WORKFLOW_EXTENSION_CONTRACT_VERSION,
  ELEMENT_WORKFLOW_EXTENSION_LIST,
  ELEMENT_WORKFLOW_NODE_EXTENSIONS,
  getElementWorkflowExtension,
  isElementWorkflowNodeKind,
  validateElementWorkflowNode,
  validateElementWorkflowEdge,
  executeElementWorkflowNode,
} from '../../../shared/elements/workflow-extensions.mjs';
import {
  BRAIN_CONTEXT_NODE_KIND,
  redactSecretFields,
  validateWorkflowDefinition,
} from '../../../shared/capability-workflow-contract.mjs';

test('Element workflow extension registry exposes Hydra, Ferna, and Terra with canonical contract metadata and operation parity', () => {
  assert.equal(ELEMENT_WORKFLOW_EXTENSION_CONTRACT_VERSION, '3.0.0');
  assert.equal(ELEMENT_WORKFLOW_EXTENSION_LIST.length, 3);
  assert.equal(isElementWorkflowNodeKind(HYDRA_DRIVE_NODE_KIND), true);
  assert.equal(isElementWorkflowNodeKind(FERNA_FURNACE_NODE_KIND), true);
  assert.equal(isElementWorkflowNodeKind(TERRA_BURROW_NODE_KIND), true);
  assert.equal(isElementWorkflowNodeKind('unknown_node'), false);

  assert.equal(getElementWorkflowExtension(HYDRA_DRIVE_NODE_KIND), HYDRA_WORKFLOW_NODE_EXTENSION);
  assert.equal(getElementWorkflowExtension(FERNA_FURNACE_NODE_KIND), FERNA_WORKFLOW_NODE_EXTENSION);
  assert.equal(getElementWorkflowExtension(TERRA_BURROW_NODE_KIND), TERRA_WORKFLOW_NODE_EXTENSION);

  assert.deepEqual(
    Object.keys(HYDRA_WORKFLOW_NODE_EXTENSION.operationSpecs).sort(),
    [...HYDRA_DRIVE_OPERATIONS].sort(),
  );
  assert.deepEqual(
    Object.keys(FERNA_WORKFLOW_NODE_EXTENSION.operationSpecs).sort(),
    [...FERNA_FURNACE_NODE_OPERATIONS].sort(),
  );
  assert.deepEqual(
    Object.keys(TERRA_WORKFLOW_NODE_EXTENSION.operationSpecs).sort(),
    [...TERRA_BURROW_NODE_OPERATIONS].sort(),
  );
  assert.deepEqual(Object.keys(ELEMENT_WORKFLOW_NODE_EXTENSIONS).sort(), [
    FERNA_FURNACE_NODE_KIND,
    HYDRA_DRIVE_NODE_KIND,
    TERRA_BURROW_NODE_KIND,
  ]);
});

test('Hydra adapter validates schemas, normalizes mandatory primary drive, and blocks private_local_only cloud routing & raw credentials', () => {
  const validWrite = validateHydraWorkflowNode({
    id: 'hydra_save_repo',
    kind: HYDRA_DRIVE_NODE_KIND,
    operation: 'write',
    driveId: 'default',
    shardCategory: 'git',
    assetKind: 'folder_repo',
    logicalPath: 'repos/atax-core/README.md',
  });
  assert.equal(validWrite.valid, true);
  assert.equal(validWrite.normalizedNode.driveId, 'primary');
  assert.equal(validWrite.normalizedNode.mandatoryPrimaryDrive, true);
  assert.equal(validWrite.normalizedNode.autoMirrorBackup, true);

  const invalidKind = validateHydraWorkflowNode({
    id: 'hydra_bad_kind',
    kind: HYDRA_DRIVE_NODE_KIND,
    operation: 'read',
    logicalPath: 'docs/spec.md',
    assetKind: 'not_a_kind',
  });
  assert.equal(invalidKind.valid, false);
  assert.match(invalidKind.errors.join(' '), /assetKind/i);

  const invalidPrivate = validateHydraWorkflowNode({
    id: 'hydra_private_cloud',
    kind: HYDRA_DRIVE_NODE_KIND,
    operation: 'write',
    shardCategory: 'bucket',
    sensitivity: 'private_local_only',
    logicalPath: 'secrets/vault.bin',
  });
  assert.equal(invalidPrivate.valid, false);
  assert.match(invalidPrivate.errors.join(' '), /private_local_only/i);

  const missingPathWarn = validateHydraWorkflowNode({
    id: 'hydra_read_missing',
    kind: HYDRA_DRIVE_NODE_KIND,
    operation: 'read',
  });
  assert.equal(missingPathWarn.valid, true);
  assert.ok(missingPathWarn.warnings.some((w) => w.includes('logicalPath')));
});

test('Ferna adapter validates schemas, stackProfile, repoUrl, and rejects embedded credentials', () => {
  const validBuild = validateFernaWorkflowNode({
    id: 'ferna_build',
    kind: FERNA_FURNACE_NODE_KIND,
    operation: 'build',
    furnaceId: 'furnace-node-ts',
    stackProfile: 'node_ts',
    repoUrl: 'https://github.com/dinilmusick/ATAX',
    command: 'npm run build',
  });
  assert.equal(validBuild.valid, true);
  assert.equal(validBuild.normalizedNode.repoBranch, 'main');
  assert.equal(validBuild.normalizedNode.fmrlPolicy, 'last_resort_only');

  const badStack = validateFernaWorkflowNode({
    id: 'ferna_bad_stack',
    kind: FERNA_FURNACE_NODE_KIND,
    operation: 'run',
    furnaceId: 'furnace-1',
    stackProfile: 'cobol_mainframe',
  });
  assert.equal(badStack.valid, false);
  assert.match(badStack.errors.join(' '), /stackProfile/i);

  const badRepo = validateFernaWorkflowNode({
    id: 'ferna_bad_repo',
    kind: FERNA_FURNACE_NODE_KIND,
    operation: 'attach_repo',
    furnaceId: 'furnace-1',
    repoUrl: 'ftp://example.com/repo.git',
  });
  assert.equal(badRepo.valid, false);
  assert.match(badRepo.errors.join(' '), /repoUrl/i);

  const leakedSecret = validateFernaWorkflowNode({
    id: 'ferna_secret',
    kind: FERNA_FURNACE_NODE_KIND,
    operation: 'run',
    furnaceId: 'furnace-1',
    apiKey: 'ghp_1234567890abcdefghijklmnop',
  });
  assert.equal(hasForbiddenFernaCredentials({ token: 'sk-1234567890abcdefghijklmnop' }), true);
  assert.equal(leakedSecret.valid, false);
  assert.match(leakedSecret.errors.join(' '), /credential|secret/i);
});

test('Terra adapter validates schemas, linkMode, endpointPath, appUrl, and rejects embedded credentials', () => {
  const validInvoke = validateTerraWorkflowNode({
    id: 'terra_invoke',
    kind: TERRA_BURROW_NODE_KIND,
    operation: 'invoke',
    burrowId: 'burrow-prod-api',
    appUrl: 'https://api.atax.example.com',
    linkMode: 'mcp',
    endpointPath: '/mcp',
  });
  assert.equal(validInvoke.valid, true);
  assert.equal(validInvoke.normalizedNode.burrowAction, null);

  const validRedeploy = validateTerraWorkflowNode({
    id: 'terra_redeploy',
    kind: TERRA_BURROW_NODE_KIND,
    operation: 'redeploy',
    burrowId: 'burrow-prod-api',
  });
  assert.equal(validRedeploy.valid, true);
  assert.equal(validRedeploy.normalizedNode.burrowAction, 'redeploy');

  const badEndpoint = validateTerraWorkflowNode({
    id: 'terra_bad_ep',
    kind: TERRA_BURROW_NODE_KIND,
    operation: 'invoke',
    burrowId: 'burrow-1',
    endpointPath: 'no-leading-slash',
    linkMode: 'invalid_mode',
    appUrl: 'not-a-url',
  });
  assert.equal(badEndpoint.valid, false);
  assert.equal(badEndpoint.errors.length, 3);

  const leakedSecret = validateTerraWorkflowNode({
    id: 'terra_secret',
    kind: TERRA_BURROW_NODE_KIND,
    operation: 'deploy',
    burrowId: 'burrow-1',
    authorization: 'Bearer supersecretvalue12345',
  });
  assert.equal(hasForbiddenTerraCredentials({ bearer: 'Bearer supersecretvalue12345' }), true);
  assert.equal(leakedSecret.valid, false);
  assert.match(leakedSecret.errors.join(' '), /credential|secret/i);
});

test('Ferna and Terra adapters fail closed instead of fabricating successful execution', async () => {
  await assert.rejects(
    () => executeFernaWorkflowNode({
      node: {
        id: 'ferna_missing_executor',
        kind: FERNA_FURNACE_NODE_KIND,
        operation: 'build',
        furnaceId: 'furnace-1',
        stackProfile: 'node_ts',
        repoUrl: 'https://github.com/dinilmusick/ATAX',
      },
      nodeInput: {
        repoUrl: 'https://github.com/dinilmusick/ATAX',
        repoBranch: 'main',
        command: 'npm run build',
      },
      redactSecrets: redactSecretFields,
    }),
    (error) => error?.code === 'FERNA_EXECUTOR_UNAVAILABLE',
  );

  await assert.rejects(
    () => executeTerraWorkflowNode({
      node: {
        id: 'terra_missing_executor',
        kind: TERRA_BURROW_NODE_KIND,
        operation: 'deploy',
        burrowId: 'burrow-1',
      },
      nodeInput: { coreRepoUrl: 'https://github.com/dinilmusick/ATAX' },
      redactSecrets: redactSecretFields,
    }),
    (error) => error?.code === 'TERRA_DEPLOY_EXECUTOR_UNAVAILABLE',
  );

  const inspected = await executeTerraWorkflowNode({
    node: {
      id: 'terra_inspect_without_status',
      kind: TERRA_BURROW_NODE_KIND,
      operation: 'inspect',
      burrowId: 'burrow-1',
    },
    invokeTool: async () => ({ ok: true, burrowId: 'burrow-1' }),
    redactSecrets: redactSecretFields,
  });
  assert.equal(inspected.terraDeployment.status, 'unknown');
});

test('Ferna and Terra API tools use the Worker-provided app origin when explicit origins are absent', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ id: 'record-1', name: 'test-record' }), {
      status: 201,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const furnaceTool = fernaTools.find((item) => item.name === 'atax_ferna_furnace_upsert');
    const burrowTool = terraTools.find((item) => item.name === 'atax_terra_burrow_upsert');
    assert.ok(furnaceTool);
    assert.ok(burrowTool);

    const furnaceResult = await furnaceTool.invoke(
      { name: 'Origin fallback Furnace' },
      { env: { __appOrigin: 'https://atax-worker.example.test' } },
    );
    const burrowResult = await burrowTool.invoke(
      { name: 'Origin fallback Burrow', appUrl: 'https://calculator.pages.dev', uiEnabled: true },
      { env: { __appOrigin: 'https://atax-worker.example.test' } },
    );

    assert.equal(furnaceResult.ok, true);
    assert.equal(burrowResult.ok, true);
    assert.equal(calls[0].url, 'https://atax-worker.example.test/api/ferna/furnaces');
    assert.equal(calls[1].url, 'https://atax-worker.example.test/api/terra/burrows');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Typed port compatibility validates cross-module edges across Hydra, Ferna, and Terra', () => {
  const hydraRepo = {
    id: 'h_repo',
    kind: HYDRA_DRIVE_NODE_KIND,
    operation: 'search',
    assetKind: 'folder_repo',
    tags: ['repo'],
  };
  const hydraMedia = {
    id: 'h_media',
    kind: HYDRA_DRIVE_NODE_KIND,
    operation: 'read',
    assetKind: 'media',
    tags: ['media'],
    logicalPath: 'media/hero.png',
  };
  const fernaBuild = {
    id: 'f_build',
    kind: FERNA_FURNACE_NODE_KIND,
    operation: 'build',
    furnaceId: 'furnace-web',
  };
  const fernaAttach = {
    id: 'f_attach',
    kind: FERNA_FURNACE_NODE_KIND,
    operation: 'attach_repo',
    furnaceId: 'furnace-web',
  };
  const terraDeploy = {
    id: 't_deploy',
    kind: TERRA_BURROW_NODE_KIND,
    operation: 'deploy',
    burrowId: 'burrow-web',
  };

  assert.ok(resolveHydraEmittedPortTypes(hydraRepo).includes('hydra_repo'));
  assert.ok(resolveHydraEmittedPortTypes(hydraMedia).includes('hydra_media'));

  // Compatible cross-module edges
  assert.equal(validateElementWorkflowEdge(hydraRepo, fernaBuild).compatible, true);
  assert.equal(validateElementWorkflowEdge(fernaBuild, terraDeploy).compatible, true);
  assert.equal(validateElementWorkflowEdge(hydraRepo, terraDeploy).compatible, true);

  // Incompatible cross-module edges
  const mediaToTerra = validateElementWorkflowEdge(hydraMedia, terraDeploy);
  assert.equal(mediaToTerra.compatible, false);
  assert.match(mediaToTerra.warning, /not directly deployable to Terra Burrow/i);

  const mediaToFerna = validateElementWorkflowEdge(hydraMedia, fernaBuild);
  assert.equal(mediaToFerna.compatible, false);
  assert.match(mediaToFerna.warning, /not a valid source for Ferna Furnace/i);

  const terraToFernaAttach = validateElementWorkflowEdge(terraDeploy, fernaAttach);
  assert.equal(terraToFernaAttach.compatible, false);
  assert.match(terraToFernaAttach.warning, /attach_repo/i);

  // Unknown node kind rejected by unified element validator
  const unknownCheck = validateElementWorkflowNode({ id: 'x', kind: 'unknown' });
  assert.equal(unknownCheck.valid, false);
});

test('End-to-end module-owned adapter execution chains Hydra -> Ferna Furnace -> Terra Burrow with typed envelopes and secret redaction', async () => {
  const workflowDef = {
    name: 'Canonical Hydra -> Ferna -> Terra Pipeline',
    nodes: [
      { id: 'ctx', kind: BRAIN_CONTEXT_NODE_KIND, operation: 'get_context', brainId: 'working-hiu5mrhk' },
      { id: 'h_search', kind: HYDRA_DRIVE_NODE_KIND, operation: 'search', query: 'atax-web', tags: ['repo'] },
      { id: 'f_build', kind: FERNA_FURNACE_NODE_KIND, operation: 'build', furnaceId: 'furnace-node-ts', command: 'npm run build' },
      { id: 't_deploy', kind: TERRA_BURROW_NODE_KIND, operation: 'deploy', burrowId: 'burrow-prod-web' },
    ],
    edges: [
      { source: 'ctx', target: 'f_build' },
      { source: 'h_search', target: 'f_build' },
      { source: 'f_build', target: 't_deploy' },
    ],
    outputNodeId: 't_deploy',
  };

  // Verified compatible with current Techne workflow validator
  const coreValidation = validateWorkflowDefinition(workflowDef);
  assert.equal(coreValidation.valid, true, coreValidation.errors.join('; '));

  const hydraOut = await executeElementWorkflowNode({
    node: workflowDef.nodes[1],
    redactSecrets: redactSecretFields,
    hydraDriveExecutor: async (payload) => {
      assert.equal(payload.driveId, 'primary');
      assert.equal(payload.mandatoryPrimaryDrive, true);
      assert.equal(payload.autoMirrorBackup, true);
      return {
        ok: true,
        driveId: 'primary',
        hits: [
          {
            assetId: 'hass_repo_42',
            logicalPath: 'repos/atax-web',
            assetKind: 'folder_repo',
            tags: ['repo', 'folder'],
            primaryUrl: 'https://github.com/dinilmusick/ATAX',
            mirrorUrl: 'https://gitlab.com/dinilmusick/ATAX',
          },
        ],
      };
    },
  });
  assert.equal(hydraOut.moduleId, 'hydra');
  assert.equal(hydraOut.nodeKind, HYDRA_DRIVE_NODE_KIND);
  assert.equal(hydraOut.assetHandle.primaryUrl, 'https://github.com/dinilmusick/ATAX');

  const fernaOut = await executeElementWorkflowNode({
    node: workflowDef.nodes[2],
    nodeInput: { assetHandle: hydraOut.assetHandle, brainContext: { summary: 'ATAX 3.0' } },
    redactSecrets: redactSecretFields,
    fernaFurnaceExecutor: async (payload) => {
      assert.equal(payload.repoUrl, 'https://github.com/dinilmusick/ATAX');
      assert.equal(payload.ciPreferenceOrder[0], 'local_runtime');
      assert.equal(payload.ciPreferenceOrder[payload.ciPreferenceOrder.length - 1], 'fmrl_disposable_public_bridge');
      return {
        ok: true,
        furnaceId: payload.furnaceId,
        artifactRef: 'furnace://furnace-node-ts/dist.tar.gz',
        repoRef: payload.repoUrl,
        api_key: 'sk-shouldberedacted1234567890',
      };
    },
  });
  assert.equal(fernaOut.moduleId, 'ferna');
  assert.equal(fernaOut.furnaceOutput.artifactRef, 'furnace://furnace-node-ts/dist.tar.gz');
  assert.equal(fernaOut.api_key, '[REDACTED]');

  const terraOut = await executeElementWorkflowNode({
    node: workflowDef.nodes[3],
    nodeInput: { furnaceOutput: fernaOut.furnaceOutput, assetHandle: hydraOut.assetHandle },
    redactSecrets: redactSecretFields,
    terraBurrowExecutor: async (payload) => {
      assert.equal(payload.furnaceOutput.artifactRef, 'furnace://furnace-node-ts/dist.tar.gz');
      assert.equal(payload.coreRepoUrl, 'https://github.com/dinilmusick/ATAX');
      return {
        ok: true,
        burrowId: payload.burrowId,
        appUrl: 'https://atax-web.example.com',
        status: 'active',
      };
    },
  });
  assert.equal(terraOut.moduleId, 'terra');
  assert.equal(terraOut.terraDeployment.appUrl, 'https://atax-web.example.com');
  assert.equal(terraOut.terraDeployment.status, 'active');

  // Verify tool-dispatch fallback path for inspect operations across all 3 modules
  const invoked = [];
  const invokeTool = async (name, args) => {
    invoked.push({ name, args });
    return { ok: true, tool: name };
  };
  await executeHydraWorkflowNode({ node: { id: 'h_ov', kind: HYDRA_DRIVE_NODE_KIND, operation: 'overview' }, invokeTool });
  await executeFernaWorkflowNode({ node: { id: 'f_in', kind: FERNA_FURNACE_NODE_KIND, operation: 'inspect' }, invokeTool });
  await executeTerraWorkflowNode({ node: { id: 't_in', kind: TERRA_BURROW_NODE_KIND, operation: 'inspect' }, invokeTool });
  assert.deepEqual(
    invoked.map((i) => i.name),
    ['atax_hydra_overview', 'atax_ferna_overview', 'atax_terra_overview'],
  );
});
