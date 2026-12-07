import test from 'node:test';
import assert from 'node:assert/strict';
import {
  convertVisionHierarchyToSystem,
  normalizeLinkedRepo,
} from '../shared/vision-to-system.mjs';
import { validateVisionsGraphConnection } from '../src/utils/executionProjection.ts';
// @ts-expect-error visual-store.mjs is a runtime ESM module without ambient .d.mts declarations
import {
  addAttachedCapability,
  addCustomDomainNode,
  addCustomEdge,
  convertVisionToSystemInStore,
  getVisualState,
  resetVisualState,
} from '../tools/atax-mcp/visual-store.mjs';

test('normalizeLinkedRepo requires a non-empty base repository and normalizes fields', () => {
  assert.throws(() => normalizeLinkedRepo(''), /base repository/i);
  assert.throws(() => normalizeLinkedRepo({ repository: '   ' }), /base repository/i);

  const mono = normalizeLinkedRepo({
    repository: 'dinilmusick/billing-platform',
    branch: 'develop',
    topology: 'monorepo',
    path: '/apps/core/',
  });
  assert.deepEqual(mono, {
    repository: 'dinilmusick/billing-platform',
    branch: 'develop',
    topology: 'monorepo',
    path: 'apps/core',
  });

  const poly = normalizeLinkedRepo({
    repository: 'dinilmusick/billing-gateway',
    topology: 'polyrepo',
  });
  assert.deepEqual(poly, {
    repository: 'dinilmusick/billing-gateway',
    branch: 'main',
    topology: 'polyrepo',
  });
});

test('convertVisionHierarchyToSystem preserves name, functional description, typed I/O, and recursively converts Goals and Tasks in monorepo mode', () => {
  const vision = {
    id: 'vis-checkout',
    title: 'Autonomous Checkout Engine',
    description: 'Orchestrates cart pricing, payment authorization, and receipt generation.',
    inputType: 'json' as const,
    outputType: 'artifact' as const,
    inputFields: [{ id: 'f1', name: 'cart_payload', valueType: 'json' as const }],
    outputFields: [{ id: 'f2', name: 'receipt_pdf', valueType: 'artifact' as const }],
    domainTags: ['payments', 'commerce'],
    position: { x: 120, y: 180 },
  };
  const goals = [
    {
      id: 'goal-pricing',
      visionId: 'vis-checkout',
      title: 'Pricing Service',
      description: 'Computes taxes and discounts.',
      inputType: 'json' as const,
      outputType: 'number' as const,
      position: { x: 100, y: 100 },
    },
    {
      id: 'goal-payments',
      visionId: 'vis-checkout',
      title: 'Payment Processor',
      description: 'Authorizes and captures card payments.',
      inputType: 'number' as const,
      outputType: 'boolean' as const,
      position: { x: 460, y: 100 },
    },
  ];
  const tasks = [
    {
      id: 'task-tax',
      goalId: 'goal-pricing',
      title: 'Tax Calculator',
      description: 'Calculates regional VAT/GST.',
      inputType: 'json' as const,
      outputType: 'number' as const,
      position: { x: 80, y: 90 },
    },
  ];

  const customEdges = [
    // Typed edge between two goals -> should be remapped to subsystems
    {
      id: 'edge-typed-1',
      scopeKey: 'visions:vision:vis-checkout',
      source: 'goal-pricing',
      target: 'goal-payments',
      sourceHandle: 'out-typed:number',
      targetHandle: 'in-typed:number',
      label: 'number',
    },
    // Capability edge into vision -> should be removed and transferred
    {
      id: 'edge-cap-vision',
      scopeKey: 'visions:root',
      source: 'attcap-stripe',
      target: 'vis-checkout',
      sourceHandle: 'out-cap:capabilities',
      targetHandle: 'in-cap:capabilities',
      label: 'capability',
    },
    // Context edge into goal -> should be removed
    {
      id: 'edge-ctx-goal',
      scopeKey: 'visions:vision:vis-checkout',
      source: 'sticky-rules',
      target: 'goal-pricing',
      sourceHandle: 'out-ctx:context',
      targetHandle: 'in-ctx:context',
      label: 'context',
    },
  ];

  const attachedCapabilities = [
    {
      id: 'attcap-stripe',
      scopeKey: 'visions:root',
      kind: 'capability' as const,
      targetId: 'cap-stripe',
      targetSlug: 'stripe-payments',
      title: 'Stripe Payments',
      description: 'Stripe API integration',
      x: 10,
      y: 10,
    },
    {
      id: 'attcap-tax-api',
      scopeKey: 'visions:goal:goal-pricing',
      kind: 'capability' as const,
      targetId: 'cap-tax',
      targetSlug: 'avalara-tax',
      title: 'Avalara Tax',
      x: 20,
      y: 20,
    },
    {
      id: 'attcap-tax-inner',
      scopeKey: 'visions:task:task-tax',
      kind: 'workflow' as const,
      targetId: 'wf-vat',
      targetSlug: 'vat-lookup',
      title: 'VAT Lookup Workflow',
      x: 30,
      y: 30,
    },
  ];

  const capabilitiesCatalog = [
    {
      id: 'cap-stripe',
      slug: 'stripe-payments',
      name: 'Stripe Payments',
      description: 'Stripe API integration',
      status: 'active',
      skills: [],
      scripts: [{ id: 's1', name: 'charge.ts', path: 'scripts/charge.ts', assetType: 'script', executable: true, runtime: 'node', inputs: [], outputs: [] }],
      repos: [{ repository: 'dinilmusick/stripe-sdk', branch: 'main', path: 'sdk' }],
      endpoints: [{ id: 'e1', slug: 'charge', name: 'Create Charge', description: '', method: 'POST', urlTemplate: 'https://api.stripe.com/v1/charges', authReference: null, sideEffect: 'write', idempotent: false, mcpExposed: false, confirmationRequired: false }],
      mcpServers: [],
      mcpExports: [],
    },
  ];

  const result = convertVisionHierarchyToSystem({
    vision,
    goals,
    tasks,
    attachedCapabilities,
    customEdges,
    capabilitiesCatalog,
    linkedRepo: {
      repository: 'dinilmusick/checkout-monorepo',
      branch: 'main',
      topology: 'monorepo',
    },
    idPrefix: 'checkout',
  });

  // System identity, functional description, typed I/O, and linked repo
  assert.equal(result.systemNode.id, 'sys-checkout');
  assert.equal(result.systemNode.domainKind, 'system');
  assert.equal(result.systemNode.scopeKey, 'visions:root');
  assert.equal(result.systemNode.title, 'Autonomous Checkout Engine');
  assert.equal(result.systemNode.description, vision.description);
  assert.equal(result.systemNode.inputType, 'json');
  assert.equal(result.systemNode.outputType, 'artifact');
  assert.deepEqual(result.systemNode.inputFields, vision.inputFields);
  assert.deepEqual(result.systemNode.outputFields, vision.outputFields);
  assert.equal(result.systemNode.convertedFromVisionId, 'vis-checkout');
  assert.deepEqual(result.systemNode.linkedRepo, {
    repository: 'dinilmusick/checkout-monorepo',
    branch: 'main',
    topology: 'monorepo',
  });

  // Goals -> Subsystems with monorepo service paths
  assert.equal(result.subsystemNodes.length, 2);
  const pricingSub = result.subsystemNodes.find((s) => s.title === 'Pricing Service')!;
  const paymentSub = result.subsystemNodes.find((s) => s.title === 'Payment Processor')!;
  assert.equal(pricingSub.domainKind, 'subsystem');
  assert.equal(pricingSub.scopeKey, 'visions:system:sys-checkout');
  assert.equal(pricingSub.parentId, 'sys-checkout');
  assert.equal(pricingSub.linkedRepo?.repository, 'dinilmusick/checkout-monorepo');
  assert.equal(pricingSub.linkedRepo?.path, 'services/pricing-service');

  // Tasks -> Nested internal Subsystems inside their parent Goal Subsystem
  assert.equal(result.nestedSubsystemNodes.length, 1);
  const taxMod = result.nestedSubsystemNodes[0];
  assert.equal(taxMod.domainKind, 'subsystem');
  assert.equal(taxMod.subsystemRole, 'internal_subsystem');
  assert.equal(taxMod.scopeKey, `visions:subsystem:${pricingSub.id}`);
  assert.equal(taxMod.parentId, pricingSub.id);
  assert.equal(taxMod.linkedRepo?.path, 'services/pricing-service/modules/tax-calculator');

  // Edges: capability & context wires dropped; typed wire remapped to new subsystem IDs & scope
  assert.ok(result.removedEdgeIds.includes('edge-cap-vision'));
  assert.ok(result.removedEdgeIds.includes('edge-ctx-goal'));
  assert.equal(result.remappedEdges.length, 1);
  assert.equal(result.remappedEdges[0].scopeKey, 'visions:system:sys-checkout');
  assert.equal(result.remappedEdges[0].source, pricingSub.id);
  assert.equal(result.remappedEdges[0].target, paymentSub.id);

  // Native capability transfer manifests across all 3 levels
  assert.equal(result.capabilityTransferManifest.length, 3);
  const sysStripe = result.systemNode.transferredCapabilities?.[0];
  assert.equal(sysStripe?.capabilitySlug, 'stripe-payments');
  assert.equal(sysStripe?.targetRepo, 'dinilmusick/checkout-monorepo');
  assert.equal(sysStripe?.targetPath, 'capabilities/stripe-payments');
  assert.equal(sysStripe?.assets?.scripts?.length, 1);
  assert.equal(sysStripe?.assets?.repos?.length, 1);
  assert.equal(sysStripe?.assets?.endpoints?.length, 1);

  assert.equal(pricingSub.transferredCapabilities?.[0]?.targetPath, 'services/pricing-service/capabilities/avalara-tax');
  assert.equal(taxMod.transferredCapabilities?.[0]?.targetPath, 'services/pricing-service/modules/tax-calculator/capabilities/vat-lookup');
  assert.equal(result.removedAttachedCapabilityIds.length, 3);
});

test('convertVisionHierarchyToSystem supports polyrepo topology with per-subsystem repo overrides', () => {
  const result = convertVisionHierarchyToSystem({
    vision: { id: 'vis-poly', title: 'Poly Platform', description: 'Multi-repo app' },
    goals: [
      { id: 'g-auth', visionId: 'vis-poly', title: 'Auth Service' },
      { id: 'g-web', visionId: 'vis-poly', title: 'Web Frontend' },
    ],
    tasks: [{ id: 't-oauth', goalId: 'g-auth', title: 'OAuth Provider' }],
    linkedRepo: {
      repository: 'dinilmusick/poly-core',
      branch: 'main',
      topology: 'polyrepo',
    },
    subsystemRepoOverrides: {
      'g-auth': 'dinilmusick/auth-service',
    },
    idPrefix: 'poly',
  });

  const authSub = result.subsystemNodes.find((s) => s.title === 'Auth Service')!;
  const webSub = result.subsystemNodes.find((s) => s.title === 'Web Frontend')!;
  const oauthMod = result.nestedSubsystemNodes[0];

  assert.equal(authSub.linkedRepo?.repository, 'dinilmusick/auth-service');
  assert.equal(authSub.linkedRepo?.topology, 'polyrepo');
  assert.equal(authSub.linkedRepo?.path, undefined);

  // Un-overridden subsystem falls back to base repo + service path
  assert.equal(webSub.linkedRepo?.repository, 'dinilmusick/poly-core');
  assert.equal(webSub.linkedRepo?.path, 'services/web-frontend');

  // Task inside overridden subsystem inherits the subsystem's dedicated repo
  assert.equal(oauthMod.linkedRepo?.repository, 'dinilmusick/auth-service');
  assert.equal(oauthMod.linkedRepo?.path, 'modules/oauth-provider');
});

test('validateVisionsGraphConnection rejects in-cap and in-ctx on System/Subsystem nodes while allowing typed I/O', () => {
  const capRejected = validateVisionsGraphConnection({
    source: 'attcap-1',
    target: 'sys-1',
    sourceHandle: 'out-cap:capabilities',
    targetHandle: 'in-cap:capabilities',
    targetNodeType: 'systemNode',
  });
  assert.equal(capRejected.valid, false);
  assert.match(capRejected.reason || '', /natively/i);

  const ctxRejected = validateVisionsGraphConnection({
    source: 'sticky-1',
    target: 'sub-1',
    sourceHandle: 'out-ctx:context',
    targetHandle: 'in-ctx:context',
    targetNodeType: 'subsystemNode',
  });
  assert.equal(ctxRejected.valid, false);
  assert.match(ctxRejected.reason || '', /context/i);

  const typedAllowed = validateVisionsGraphConnection({
    source: 'sys-1',
    target: 'sub-1',
    sourceHandle: 'out-typed:json',
    targetHandle: 'in-typed:json',
    sourceNodeType: 'systemNode',
    targetNodeType: 'subsystemNode',
  });
  assert.equal(typedAllowed.valid, true);
  assert.equal(typedAllowed.sourceType, 'json');
  assert.equal(typedAllowed.targetType, 'json');
});

test('convertVisionToSystemInStore persists converted System/Subsystems, remaps edges, and removes transferred attached capabilities', () => {
  resetVisualState('all');

  const vision = addCustomDomainNode({
    id: 'custom-vision-store-1',
    scopeKey: 'visions:root',
    domainKind: 'vision',
    title: 'Inventory Engine',
    description: 'Tracks warehouse stock levels.',
    inputType: 'json',
    outputType: 'string',
  });
  const goal = addCustomDomainNode({
    id: 'custom-goal-store-1',
    scopeKey: `visions:vision:${vision.id}`,
    domainKind: 'goal',
    parentId: vision.id,
    title: 'Stock Sync',
    description: 'Synchronizes SKU counts.',
    inputType: 'json',
    outputType: 'number',
  });
  addCustomDomainNode({
    id: 'custom-task-store-1',
    scopeKey: `visions:goal:${goal.id}`,
    domainKind: 'task',
    parentId: goal.id,
    title: 'Ledger Writer',
    description: 'Writes stock deltas.',
    inputType: 'json',
    outputType: 'boolean',
  });
  const attCap = addAttachedCapability({
    id: 'attcap-store-1',
    scopeKey: 'visions:root',
    kind: 'capability',
    targetId: 'cap-postgres',
    targetSlug: 'postgres-sql',
    title: 'Postgres SQL',
  });
  addCustomEdge({
    id: 'edge-store-cap',
    scopeKey: 'visions:root',
    source: attCap.id,
    target: vision.id,
    sourceHandle: 'out-cap:capabilities',
    targetHandle: 'in-cap:capabilities',
    label: 'capability',
  });

  const conversion = convertVisionToSystemInStore(vision.id, {
    linkedRepo: {
      repository: 'dinilmusick/inventory-engine',
      branch: 'main',
      topology: 'monorepo',
    },
    idPrefix: 'inv',
  });

  const state = getVisualState();
  assert.equal(conversion.systemNode.id, 'sys-inv');
  assert.ok(state.customDomainNodes.some((n: { id: string }) => n.id === 'sys-inv'));
  assert.ok(!state.customDomainNodes.some((n: { id: string }) => n.id === vision.id));
  assert.equal(
    state.customDomainNodes.filter((n: { domainKind: string }) => n.domainKind === 'subsystem').length,
    2
  );
  assert.equal(state.attachedCapabilities.length, 0);
  assert.ok(!state.customEdges.some((e: { id: string }) => e.id === 'edge-store-cap'));

  resetVisualState('all');
});
