import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGORA_BOUNDS,
  AGORA_MODULE_CATEGORY,
  AGORA_NODE_KIND,
  AGORA_NODE_OPERATIONS,
  AGORA_OPERATION_CATALOG,
  AGORA_PORT_COMPATIBILITY,
  boundAgoraOutput,
  evaluateAgoraSideEffectPolicy,
  normalizeAgoraFromNeuraInput,
  validateAgoraNode,
} from '../../../shared/elements/agora/contract.mjs';
import {
  createScopedMentionGrant,
  revokeMentionGrant,
} from '../../../shared/mention-authorization-contract.mjs';
import { gmailTools } from '../gmail-tools.mjs';
import { ataxRemoteTools } from '../local-worker-tools.mjs';
import {
  createAgoraExecutor,
  createAgoraWorkflowAdapter,
  listAgoraNodeDescriptors,
} from './agora-workflow-adapter.mjs';

const ownerPrincipal = {
  id: 'owner-sub-123',
  authMethod: 'jwt',
  scopes: new Set(['atax:read', 'atax:write']),
};

const readOnlyPrincipal = {
  id: 'owner-sub-123',
  authMethod: 'jwt',
  scopes: new Set(['atax:read']),
};

const singleGmailEnv = {
  MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-sub-123',
  GMAIL_TOKEN_PRIMARY: 'ya29.test-access-token-primary',
};

const multiGmailEnv = {
  MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-sub-123',
  GMAIL_TOKEN_PRIMARY: 'ya29.test-access-token-primary',
  GMAIL_TOKEN_WORK: 'ya29.test-access-token-work',
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('Every Agora operation maps 1:1 to a real implemented Gmail or ATAX Remote tool', () => {
  const realToolNames = new Set([
    ...gmailTools.map((t) => t.name),
    ...ataxRemoteTools.map((t) => t.name),
  ]);

  assert.equal(AGORA_NODE_OPERATIONS.length, 19);
  for (const op of AGORA_NODE_OPERATIONS) {
    const spec = AGORA_OPERATION_CATALOG[op];
    assert.ok(spec, `Expected spec for ${op}`);
    assert.ok(
      realToolNames.has(spec.underlyingTool),
      `Agora operation "${op}" must map to real tool "${spec.underlyingTool}"`,
    );
  }

  const descriptors = listAgoraNodeDescriptors();
  assert.equal(descriptors.length, 19);
  assert.equal(descriptors[0].category, AGORA_MODULE_CATEGORY);
  assert.equal(descriptors[0].nodeKind, AGORA_NODE_KIND);
  assert.ok(AGORA_PORT_COMPATIBILITY.accepts.includes('intelligence_output'));
  assert.ok(AGORA_PORT_COMPATIBILITY.accepts.includes('neura_output'));
});

test('validateAgoraNode rejects invented operations, raw secrets, policy bypasses, and out-of-bounds limits', () => {
  // Valid Gmail send node (static validation is pure and never sends)
  const validSend = validateAgoraNode({
    id: 'send_status',
    kind: AGORA_NODE_KIND,
    operation: 'gmail_message_send',
    account: 'WORK',
    idempotencyKey: 'run-42:send_status',
    params: { to: 'team@example.com', subject: 'Release Ready', body_text: 'All checks green.' },
  });
  assert.equal(validSend.valid, true);
  assert.equal(validSend.confirmationPolicy.required, true);

  // Invented operation rejected
  const invented = validateAgoraNode({
    id: 'bad_op',
    operation: 'slack_channel_broadcast',
    params: { text: 'hello' },
  });
  assert.equal(invented.valid, false);
  assert.match(invented.errors[0], /unsupported operation/i);

  // Raw embedded token rejected
  const secretLeak = validateAgoraNode({
    id: 'leak_node',
    operation: 'gmail_draft_create',
    params: {
      to: 'team@example.com',
      subject: 'Oops',
      body_text: 'Token is ya29.supersecrettokenvalue123456',
    },
  });
  assert.equal(secretLeak.valid, false);
  assert.match(secretLeak.errors.join(' '), /raw secret\/credential/i);

  // Policy bypass attempt rejected
  const bypassAttempt = validateAgoraNode({
    id: 'bypass_node',
    operation: 'gmail_message_send',
    allowUnconfirmedExternalSend: true,
    confirmationRequired: false,
    params: { to: 'a@b.com', subject: 'Hi' },
  });
  assert.equal(bypassAttempt.valid, false);
  assert.match(bypassAttempt.errors.join(' '), /allowUnconfirmedExternalSend/i);
  assert.match(bypassAttempt.errors.join(' '), /confirmationRequired=false/i);

  // Out-of-bounds limit rejected
  const outOfBounds = validateAgoraNode({
    id: 'oob_list',
    operation: 'gmail_messages_list',
    params: { max_results: AGORA_BOUNDS.MAX_GMAIL_LIST_RESULTS + 1 },
  });
  assert.equal(outOfBounds.valid, false);
  assert.match(outOfBounds.errors.join(' '), /max_results/i);

  // Invalid channel mismatch rejected
  const badChannel = validateAgoraNode({
    id: 'bad_ch',
    operation: 'remote_message_send',
    channel: 'gmail',
    params: { workerId: 'mac-studio', body: 'hi' },
  });
  assert.equal(badChannel.valid, false);
  assert.match(badChannel.errors.join(' '), /channel/i);
});

test('External side-effect confirmation policy blocks unconfirmed Gmail send and allows confirmed send via real gmailTools', async () => {
  const auditEvents = [];
  const adapter = createAgoraWorkflowAdapter({
    auditSink: (evt) => auditEvents.push(evt),
  });

  let fetchCalls = 0;
  const fetcher = async (url, init) => {
    fetchCalls += 1;
    if (url.endsWith('/users/me/messages/send') && init.method === 'POST') {
      return jsonResponse({ id: 'msg_sent_100', threadId: 'thr_100', labelIds: ['SENT'] });
    }
    return jsonResponse({ error: { message: 'Unexpected URL' } }, 404);
  };

  const sendNode = {
    id: 'notify_team',
    kind: AGORA_NODE_KIND,
    operation: 'gmail_message_send',
    idempotencyKey: 'wf-1:notify_team:v1',
    params: {
      to: 'team@example.com',
      subject: 'Deployment Complete',
      body_text: 'Service deployed cleanly.',
    },
  };

  // Unconfirmed execution MUST block without making any HTTP call
  const blocked = await adapter.executeNode({
    node: sendNode,
    confirmed: false,
    principal: ownerPrincipal,
    context: { env: singleGmailEnv, fetcher },
    workflowId: 'wf-1',
    runId: 'run-1',
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.code, 'CONFIRMATION_REQUIRED');
  assert.equal(blocked.confirmationRequired, true);
  assert.equal(fetchCalls, 0);

  // Confirmed execution delegates to real atax_gmail_message_send
  const sent = await adapter.executeNode({
    node: sendNode,
    confirmed: true,
    principal: ownerPrincipal,
    context: { env: singleGmailEnv, fetcher },
    workflowId: 'wf-1',
    runId: 'run-2',
  });
  assert.equal(sent.ok, true);
  assert.equal(sent.status, 'completed');
  assert.equal(sent.confirmationSatisfied, true);
  assert.equal(sent.idempotentReplay, false);
  assert.equal(sent.result.message_id, 'msg_sent_100');
  assert.equal(fetchCalls, 1);

  // Retry with same idempotencyKey MUST replay without re-sending
  const replayed = await adapter.executeNode({
    node: sendNode,
    confirmed: true,
    principal: ownerPrincipal,
    context: { env: singleGmailEnv, fetcher },
    workflowId: 'wf-1',
    runId: 'run-2-retry',
  });
  assert.equal(replayed.ok, true);
  assert.equal(replayed.idempotentReplay, true);
  assert.equal(replayed.result.message_id, 'msg_sent_100');
  assert.equal(fetchCalls, 1);

  assert.deepEqual(
    auditEvents.map((e) => e.outcome),
    ['blocked', 'completed', 'replayed'],
  );
});

test('Gmail draft creation and reversible trash work without external-send confirmation; permanent delete requires both confirmations', async () => {
  const adapter = createAgoraWorkflowAdapter();
  const requests = [];
  const fetcher = async (url, init) => {
    requests.push({ url, method: init?.method });
    if (url.endsWith('/users/me/drafts') && init.method === 'POST') {
      return jsonResponse({ id: 'draft_55', message: { id: 'msg_d55', threadId: 'thr_55' } });
    }
    if (url.endsWith('/users/me/messages/msg_1/trash') && init.method === 'POST') {
      return jsonResponse({ id: 'msg_1', labelIds: ['TRASH'] });
    }
    if (url.endsWith('/users/me/messages/msg_1') && init.method === 'DELETE') {
      return new Response(null, { status: 204 });
    }
    return jsonResponse({ error: { message: 'Unexpected URL' } }, 404);
  };

  // Unsent draft allowed without external-send confirmation
  const draftRes = await adapter.executeNode({
    node: {
      id: 'stage_draft',
      operation: 'gmail_draft_create',
      params: { to: 'reviewer@example.com', subject: 'Draft', body_text: 'Please review.' },
    },
    confirmed: false,
    principal: ownerPrincipal,
    context: { env: singleGmailEnv, fetcher },
  });
  assert.equal(draftRes.ok, true);
  assert.equal(draftRes.result.draft_id, 'draft_55');

  // Reversible trash allowed without external-send confirmation
  const trashRes = await adapter.executeNode({
    node: {
      id: 'trash_msg',
      operation: 'gmail_message_delete',
      params: { message_id: 'msg_1', action: 'trash' },
    },
    confirmed: false,
    principal: ownerPrincipal,
    context: { env: singleGmailEnv, fetcher },
  });
  assert.equal(trashRes.ok, true);
  assert.equal(trashRes.result.action, 'trashed');

  // Permanent delete blocked without workflow confirmation
  const blockedPerm1 = await adapter.executeNode({
    node: {
      id: 'perm_del',
      operation: 'gmail_message_delete',
      params: { message_id: 'msg_1', action: 'delete', confirm_permanent_delete: true },
    },
    confirmed: false,
    principal: ownerPrincipal,
    context: { env: singleGmailEnv, fetcher },
  });
  assert.equal(blockedPerm1.status, 'blocked');
  assert.equal(blockedPerm1.code, 'CONFIRMATION_REQUIRED');

  // Permanent delete blocked if confirm_permanent_delete is missing
  const blockedPerm2 = await adapter.executeNode({
    node: {
      id: 'perm_del',
      operation: 'gmail_message_delete',
      params: { message_id: 'msg_1', action: 'delete' },
    },
    confirmed: true,
    principal: ownerPrincipal,
    context: { env: singleGmailEnv, fetcher },
  });
  assert.equal(blockedPerm2.status, 'blocked');
  assert.equal(blockedPerm2.code, 'PERMANENT_DELETE_CONFIRMATION_REQUIRED');

  // Permanent delete succeeds only with BOTH confirmed=true and confirm_permanent_delete=true
  const permOk = await adapter.executeNode({
    node: {
      id: 'perm_del',
      operation: 'gmail_message_delete',
      params: { message_id: 'msg_1', action: 'delete', confirm_permanent_delete: true },
    },
    confirmed: true,
    principal: ownerPrincipal,
    context: { env: singleGmailEnv, fetcher },
  });
  assert.equal(permOk.ok, true);
  assert.equal(permOk.result.action, 'permanently_deleted');
  assert.equal(requests.filter((r) => r.method === 'DELETE').length, 1);
});

test('Multi-account Gmail routing refuses ambiguous defaults and routes explicit account aliases', async () => {
  const adapter = createAgoraWorkflowAdapter();
  let seenAuth = null;
  const fetcher = async (url, init) => {
    seenAuth = init?.headers?.authorization;
    return jsonResponse({
      emailAddress: 'work@example.com',
      messagesTotal: 12,
      threadsTotal: 4,
      historyId: '777',
    });
  };

  // Ambiguous multi-account without account alias fails with AGORA_ACCOUNT_ROUTING_ERROR
  await assert.rejects(
    () =>
      adapter.executeNode({
        node: { id: 'profile_ambiguous', operation: 'gmail_profile_get', params: {} },
        principal: ownerPrincipal,
        context: { env: multiGmailEnv, fetcher },
      }),
    (err) => err.code === 'AGORA_ACCOUNT_ROUTING_ERROR',
  );

  // Explicit account alias routes to WORK token
  const res = await adapter.executeNode({
    node: { id: 'profile_work', operation: 'gmail_profile_get', account: 'WORK', params: {} },
    principal: ownerPrincipal,
    context: { env: multiGmailEnv, fetcher },
  });
  assert.equal(res.ok, true);
  assert.equal(res.result.email_address, 'work@example.com');
  assert.equal(seenAuth, 'Bearer ya29.test-access-token-work');
});

test('Scope authorization and authentication are enforced before execution', async () => {
  const adapter = createAgoraWorkflowAdapter();

  await assert.rejects(
    () =>
      adapter.executeNode({
        node: { id: 'no_auth', operation: 'gmail_profile_get', params: {} },
        principal: null,
        context: { env: singleGmailEnv },
      }),
    (err) => err.code === 'AGORA_AUTHENTICATION_REQUIRED',
  );

  await assert.rejects(
    () =>
      adapter.executeNode({
        node: {
          id: 'read_only_write',
          operation: 'gmail_draft_create',
          params: { to: 'a@b.com', subject: 'Denied' },
        },
        principal: readOnlyPrincipal,
        context: { env: singleGmailEnv },
      }),
    (err) => err.code === 'AGORA_AUTHORIZATION_DENIED',
  );
});

test('ATAX Remote messaging enforces confirmation, idempotency, mention authorization, and Neura input consumption', async () => {
  const invoked = [];
  const fakeRemoteTools = ataxRemoteTools.map((t) => {
    if (t.name === 'atax_compute_remote_message_send') {
      return {
        ...t,
        invoke: async (args) => {
          invoked.push(args);
          return {
            ok: true,
            message: {
              id: `rmsg_${invoked.length}`,
              channelId: args.groupId || args.workerId,
              body: args.body,
            },
          };
        },
      };
    }
    if (t.name === 'atax_compute_remote_chat_group_delete') {
      return {
        ...t,
        invoke: async (args) => {
          invoked.push({ deleted: args.groupId });
          return { ok: true, deletedGroupId: args.groupId };
        },
      };
    }
    return t;
  });

  const executor = createAgoraExecutor({ remoteTools: fakeRemoteTools });

  const neuraOutput = {
    intelligenceOutput: {
      summary: 'Weekly synthesis ready for @Atax review.',
      groupId: 'grp_engineering',
    },
  };

  // Unconfirmed remote_message_send blocks
  const blocked = await executor({
    node: {
      id: 'post_neura_summary',
      kind: AGORA_NODE_KIND,
      operation: 'remote_message_send',
      idempotencyKey: 'neura-sync-01',
      consumeUpstream: true,
      params: {},
    },
    upstreamInput: neuraOutput,
    confirmed: false,
    principal: ownerPrincipal,
  });
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.code, 'CONFIRMATION_REQUIRED');
  assert.equal(invoked.length, 0);

  // Confirmed remote_message_send consumes Neura output and preserves mention policy invariant
  const sent = await executor({
    node: {
      id: 'post_neura_summary',
      kind: AGORA_NODE_KIND,
      operation: 'remote_message_send',
      idempotencyKey: 'neura-sync-01',
      consumeUpstream: true,
      params: {},
    },
    upstreamInput: neuraOutput,
    confirmed: true,
    principal: ownerPrincipal,
  });
  assert.equal(sent.ok, true);
  assert.equal(sent.result.message.channelId, 'grp_engineering');
  assert.equal(sent.result.message.body, 'Weekly synthesis ready for @Atax review.');
  assert.equal(sent.mentionPolicy.grantsAmbientPermissions, false);
  assert.equal(sent.mentionPolicy.grantsFullToolSurface, false);
  assert.equal(sent.mentionPolicy.exposesCredentials, false);
  assert.equal(invoked.length, 1);

  // Idempotent retry on remote_message_send does not re-invoke tool
  const replayed = await executor({
    node: {
      id: 'post_neura_summary',
      kind: AGORA_NODE_KIND,
      operation: 'remote_message_send',
      idempotencyKey: 'neura-sync-01',
      consumeUpstream: true,
      params: {},
    },
    upstreamInput: neuraOutput,
    confirmed: true,
    principal: ownerPrincipal,
  });
  assert.equal(replayed.ok, true);
  assert.equal(replayed.idempotentReplay, true);
  assert.equal(invoked.length, 1);

  // Revoked mention grant is rejected
  const activeGrant = createScopedMentionGrant({
    resourceKind: 'brain',
    resourceId: 'working-hiu5mrhk',
    operations: ['read'],
    actorId: 'owner-sub-123',
    runId: 'run-mention-1',
  });
  const revokedGrant = revokeMentionGrant(activeGrant, {
    revokedBy: 'owner-sub-123',
    reason: 'expired',
  });
  await assert.rejects(
    () =>
      executor({
        node: {
          id: 'post_revoked',
          operation: 'remote_message_send',
          params: { groupId: 'grp_engineering', body: 'Check @brain:working-hiu5mrhk' },
        },
        confirmed: true,
        principal: ownerPrincipal,
        mentionGrants: [revokedGrant],
      }),
    /Unauthorized: no active scoped mention grant/i,
  );

  // Destructive group delete requires confirmation
  const blockedDelete = await executor({
    node: {
      id: 'del_group',
      operation: 'remote_chat_group_delete',
      params: { groupId: 'grp_engineering' },
    },
    confirmed: false,
    principal: ownerPrincipal,
  });
  assert.equal(blockedDelete.status, 'blocked');
  assert.equal(blockedDelete.code, 'CONFIRMATION_REQUIRED');

  const okDelete = await executor({
    node: {
      id: 'del_group',
      operation: 'remote_chat_group_delete',
      params: { groupId: 'grp_engineering' },
    },
    confirmed: true,
    principal: ownerPrincipal,
  });
  assert.equal(okDelete.ok, true);
  assert.equal(okDelete.result.deletedGroupId, 'grp_engineering');
});

test('Neura normalization and bounded output redaction preserve overrides and hide secrets', () => {
  const normalized = normalizeAgoraFromNeuraInput(
    { neuraOutput: { subject: 'AI Brief', answer: 'Key takeaways here', to: 'ops@example.com' } },
    'gmail_draft_create',
  );
  assert.deepEqual(normalized, {
    to: 'ops@example.com',
    subject: 'AI Brief',
    body_text: 'Key takeaways here',
  });

  const redacted = boundAgoraOutput(
    {
      access_token: 'ya29.should-not-leak',
      message: 'Body with Bearer secret_token_1234567890 and long text ' + 'x'.repeat(200),
    },
    { maxChars: 64 },
  );
  assert.equal(redacted.access_token, '[REDACTED]');
  assert.doesNotMatch(redacted.message, /secret_token_1234567890/);
  assert.match(redacted.message, /\[truncated \d+ chars\]$/);

  const policy = evaluateAgoraSideEffectPolicy(
    { id: 'n1', operation: 'gmail_message_send', params: { to: 'a@b.com', subject: 'hi' } },
    { confirmed: false },
  );
  assert.equal(policy.allowed, false);
  assert.equal(policy.code, 'CONFIRMATION_REQUIRED');
});
