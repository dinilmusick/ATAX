import { describe, it, test } from 'node:test';
import assert from 'node:assert/strict';

import { ATAX_MODULES } from '../../shared/atax-module-registry.mjs';
import {
  HANDOFF_CONTRACT_VERSION,
  buildHandoffReceiptEnvelope,
  normalizeAvailableModelsFilter,
  normalizeHandoffRequest,
  parseStructuredDecompositionContract,
} from '../../shared/agent-socket-handoff-contract.mjs';
import {
  agentHandoffTools,
  intelligenceHandoffTools,
  workSocketHandoffTools,
} from './agent-handoff-tools.mjs';
import {
  HandoffFoundationNotImplementedError,
  HandoffValidationError,
  attendPeriodicWorkSockets,
  getWorkSocketAgentStatus,
  handoffWorkSocketToAgent,
  listAvailableModelsForSocket,
} from './agent-handoff-service.mjs';

describe('MCP Agent WorkSocket Handoff Contract & Foundation', () => {
  it('routes all 4 handoff tool names cleanly inside existing ATAX_MODULES without adding a new module', () => {
    assert.equal(ATAX_MODULES.length, 7);
    assert.equal(agentHandoffTools.length, 4);

    const intelligenceModule = ATAX_MODULES.find((mod) => mod.toolName === 'atax_module_intelligence');
    const workSocketsModule = ATAX_MODULES.find((mod) => mod.toolName === 'atax_module_worksockets');

    assert.ok(intelligenceModule);
    assert.ok(workSocketsModule);

    for (const tool of intelligenceHandoffTools) {
      assert.ok(
        intelligenceModule.toolPrefixes.some((prefix) => tool.name.startsWith(prefix)),
        `Expected ${tool.name} to match atax_module_intelligence prefixes`,
      );
    }

    for (const tool of workSocketHandoffTools) {
      assert.ok(
        workSocketsModule.toolPrefixes.some((prefix) => tool.name.startsWith(prefix)),
        `Expected ${tool.name} to match atax_module_worksockets prefixes`,
      );
    }
  });

  it('normalizes available model query filters with safe defaults and bounds', () => {
    const normalized = normalizeAvailableModelsFilter({
      socketType: 'GOAL',
      providerId: 'Google',
      minConfidence: 2.5,
      minFitScore: -1,
      limit: 500,
    });

    assert.equal(normalized.socketType, 'goal');
    assert.equal(normalized.providerId, 'google');
    assert.equal(normalized.minConfidence, 1);
    assert.equal(normalized.minFitScore, 0);
    assert.equal(normalized.includeUnconfigured, false);
    assert.equal(normalized.includeZeroQuota, false);
    assert.equal(normalized.limit, 100);
  });

  it('validates existing-socket and inline-socket handoff requests accurately', () => {
    const existing = normalizeHandoffRequest({
      socketType: 'vision',
      socketId: 'vision-123',
      reason: 'Decompose product roadmap in background',
    });
    assert.equal(existing.ok, true);
    assert.equal(existing.value.targetSource, 'existing_socket');
    assert.equal(existing.value.executionMode, 'immediate_background');
    assert.equal(existing.value.modelSelection.selectionStrategy, 'auto_best_fit');
    assert.equal(existing.value.periodicAttendance.enabled, true);
    assert.equal(existing.value.periodicAttendance.cascadeChildren, true);

    const inline = normalizeHandoffRequest({
      inlineSocket: {
        socketType: 'goal',
        title: 'Implement auth endpoints',
        parentId: 'vision-123',
      },
      modelSelection: {
        providerId: 'groq',
        modelId: 'llama-3.3-70b-versatile',
      },
      executionMode: 'queue_periodic',
      periodicAttendance: {
        maxCycles: 99,
        maxAgents: 20,
        leaseSeconds: 5,
      },
    });
    assert.equal(inline.ok, true);
    assert.equal(inline.value.targetSource, 'inline_socket');
    assert.equal(inline.value.modelSelection.selectionStrategy, 'explicit_model');
    assert.equal(inline.value.periodicAttendance.maxCycles, 10);
    assert.equal(inline.value.periodicAttendance.maxAgents, 5);
    assert.equal(inline.value.periodicAttendance.leaseSeconds, 30);

    const invalidMissingId = normalizeHandoffRequest({ socketType: 'task' });
    assert.equal(invalidMissingId.ok, false);

    const invalidExplicitModel = normalizeHandoffRequest({
      socketType: 'task',
      socketId: 'task-1',
      modelSelection: { selectionStrategy: 'explicit_model', providerId: 'groq' },
    });
    assert.equal(invalidExplicitModel.ok, false);
  });

  it('parses valid structured decomposition JSON and rejects invalid parent-child types safely', () => {
    const fencedVisionJson = [
      'Here is the roadmap decomposition:',
      '```json',
      JSON.stringify({
        summary: 'Broken into 2 execution goals',
        childNodes: [
          { id: 'g-1', title: 'Build API schema', priority: 'high' },
          { id: 'g-2', title: 'Wire background workers', dependencies: ['g-1'] },
        ],
        decompositionFlow: { kind: 'sequence' },
      }),
      '```',
    ].join('\n');

    const parsedVision = parseStructuredDecompositionContract(fencedVisionJson, 'vision');
    assert.equal(parsedVision.ok, true);
    assert.equal(parsedVision.structured, true);
    assert.equal(parsedVision.childNodes.length, 2);
    assert.equal(parsedVision.childNodes[0].socketType, 'goal');
    assert.equal(parsedVision.decompositionFlow.kind, 'sequence');

    const invalidChildType = parseStructuredDecompositionContract(
      {
        summary: 'Bad child type under vision',
        childNodes: [{ title: 'Direct task', socketType: 'task' }],
      },
      'vision',
    );
    assert.equal(invalidChildType.ok, false);
    assert.match(invalidChildType.fallbackReason, /requires child socketType "goal"/);

    const plainProse = parseStructuredDecompositionContract('Completed analysis manually.', 'goal');
    assert.equal(plainProse.ok, false);
    assert.equal(plainProse.structured, false);
    assert.deepEqual(plainProse.childNodes, []);
  });

  it('enforces independent verification flags on handoff receipt envelopes', () => {
    const receipt = buildHandoffReceiptEnvelope({
      handoffId: 'handoff-1',
      triggerId: 'trigger-1',
      socketType: 'vision',
      socketId: 'vision-1',
      executionMode: 'immediate_background',
    });

    assert.equal(receipt.contractVersion, HANDOFF_CONTRACT_VERSION);
    assert.equal(receipt.nonBlocking, true);
    assert.equal(receipt.verification_status, 'pending_independent_verification');
    assert.equal(receipt.self_verification_allowed, false);
    assert.equal(receipt.nextActions.length, 2);
  });

  it('enforces validation and explicit foundation NotImplemented guards on service stubs', async () => {
    await assert.rejects(
      () => handoffWorkSocketToAgent({ socketType: 'task' }),
      (err) => err instanceof HandoffValidationError && err.code === 'HANDOFF_VALIDATION_ERROR',
    );

    await assert.rejects(
      () => getWorkSocketAgentStatus({}),
      (err) => err instanceof HandoffValidationError && err.code === 'HANDOFF_VALIDATION_ERROR',
    );

    await assert.rejects(
      () => attendPeriodicWorkSockets({ mode: 'invalid_mode' }),
      (err) => err instanceof HandoffValidationError && err.code === 'HANDOFF_VALIDATION_ERROR',
    );

    await assert.rejects(
      () => listAvailableModelsForSocket({ socketType: 'goal' }),
      (err) =>
        err instanceof HandoffFoundationNotImplementedError &&
        err.code === 'HANDOFF_FOUNDATION_NOT_IMPLEMENTED',
    );

    await assert.rejects(
      () => handoffWorkSocketToAgent({ socketType: 'goal', socketId: 'goal-1' }),
      (err) =>
        err instanceof HandoffFoundationNotImplementedError &&
        err.code === 'HANDOFF_FOUNDATION_NOT_IMPLEMENTED',
    );
  });

  // TODO(handoff): Replace these todo placeholders with real integration/mock tests as foundations are filled.
  test.todo('atax_intelligence_models_available excludes unconfigured providers and zero-quota accounts by default');
  test.todo('atax_intelligence_models_available ranks candidates using socket intelligence requirement fit');
  test.todo('atax_work_socket_agent_handoff upserts inlineSocket atomically and schedules immediate execution via ctx.waitUntil');
  test.todo('atax_work_socket_agent_handoff returns immediately without awaiting LLM inference completion');
  test.todo('atax_work_socket_agent_status aggregates handoff trigger state, attached agent info, and subtree children');
  test.todo('atax_work_socket_periodic_attend supports dry_run preview, enqueue_triggers, and immediate_waituntil subtree execution');
});
