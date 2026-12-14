import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CHAT_CONTEXT_FORWARD_LIMIT,
  CHAT_CONTEXT_PRIOR_LIMIT,
  buildChatContextWindow,
  buildRichChatSystemPrompt,
  parseEntityMentions,
  listChatMentionModels,
  maybeInvokeMentionedModel,
  parseModelMention,
  parseRichAiResponse,
} from './remote-messaging-llm.mjs';
import { createRemoteControlStore } from './remote-control-store.mjs';

test('listChatMentionModels returns models for configured providers and supports filtering', async () => {
  const env = {
    __localWorkerMemoryStore: {},
    AI_KEY_groq__PRIMARY: ['test', 'groq', 'fixture', 'key'].join('-'),
    AI_KEY_google__PRIMARY: ['test', 'google', 'fixture', 'key'].join('-'),
  };

  const all = await listChatMentionModels(env);
  assert.ok(all.models.length >= 2);
  assert.ok(all.providers.includes('groq'));
  assert.ok(all.providers.includes('google'));

  const filtered = await listChatMentionModels(env, fetch, { query: 'groq' });
  assert.ok(filtered.models.length >= 1);
  assert.ok(filtered.models.every((m) => m.providerId === 'groq'));
});

test('parseModelMention resolves both explicit UI selection and inline @handle mentions', () => {
  const models = [
    {
      handle: 'gemini-2.5-flash',
      modelId: 'gemini-2.5-flash',
      providerId: 'google',
      providerLabel: 'Google AI Studio',
      displayName: 'Gemini 2.5 Flash',
      shortName: 'gemini-2.5-flash',
    },
    {
      handle: 'llama-3.3-70b-versatile',
      modelId: 'llama-3.3-70b-versatile',
      providerId: 'groq',
      providerLabel: 'Groq',
      displayName: 'Llama 3.3 70B',
      shortName: 'llama-3.3-70b-versatile',
    },
  ];

  const inline = parseModelMention('Hey @gemini-2.5-flash summarize the last discussion', models);
  assert.equal(inline.matched, true);
  assert.equal(inline.model.providerId, 'google');
  assert.equal(inline.question, 'Hey  summarize the last discussion'.replace(/\s+/g, ' ').trim());

  const explicit = parseModelMention('Compare our options and make a poll', models, {
    mentionModelId: 'llama-3.3-70b-versatile',
    mentionProviderId: 'groq',
  });
  assert.equal(explicit.matched, true);
  assert.equal(explicit.model.providerId, 'groq');
  assert.equal(explicit.question, 'Compare our options and make a poll');

  const none = parseModelMention('Just chatting with the remote device', models);
  assert.equal(none.matched, false);
});

test('buildChatContextWindow captures exactly 10 prior and 10 forward messages around an anchor', () => {
  const messages = Array.from({ length: 30 }, (_, i) => ({
    id: `msg_${i + 1}`,
    senderType: i % 2 === 0 ? 'owner' : 'device_user',
    senderLabel: i % 2 === 0 ? 'Owner' : 'Phone',
    body: `Message number ${i + 1}`,
    createdAt: new Date(1700000000000 + i * 1000).toISOString(),
  }));

  // Anchor right in the middle: msg_15 (index 14)
  const mid = buildChatContextWindow(messages, 'msg_15', {
    prior: CHAT_CONTEXT_PRIOR_LIMIT,
    forward: CHAT_CONTEXT_FORWARD_LIMIT,
  });
  assert.equal(mid.priorCount, 10);
  assert.equal(mid.forwardCount, 10);
  assert.equal(mid.anchor.id, 'msg_15');
  assert.equal(mid.priorMessages[0].id, 'msg_5');
  assert.equal(mid.priorMessages[9].id, 'msg_14');
  assert.equal(mid.forwardMessages[0].id, 'msg_16');
  assert.equal(mid.forwardMessages[9].id, 'msg_25');
  assert.match(mid.transcript, /Message number 5/);
  assert.match(mid.transcript, /Message number 25/);
  assert.doesNotMatch(mid.transcript, /Message number 4\b/);
  assert.doesNotMatch(mid.transcript, /Message number 26\b/);

  // Anchor at the latest message: msg_30 (index 29)
  const tip = buildChatContextWindow(messages, 'msg_30', { prior: 10, forward: 10 });
  assert.equal(tip.priorCount, 10);
  assert.equal(tip.forwardCount, 0);
  assert.equal(tip.priorMessages[0].id, 'msg_20');
});

test('parseRichAiResponse extracts atax-poll blocks and detects html vs markdown', () => {
  const mdWithPoll = [
    'Here is a quick comparison and a poll:',
    '',
    '```atax-poll',
    JSON.stringify({
      question: 'Which deployment window works best?',
      allowMultiple: false,
      options: ['Tonight 9 PM', 'Tomorrow 8 AM', 'Weekend'],
    }),
    '```',
  ].join('\n');

  const parsed = parseRichAiResponse(mdWithPoll);
  assert.equal(parsed.contentFormat, 'markdown');
  assert.equal(parsed.polls.length, 1);
  assert.equal(parsed.polls[0].question, 'Which deployment window works best?');
  assert.equal(parsed.polls[0].options.length, 3);
  assert.doesNotMatch(parsed.body, /atax-poll/);

  const htmlReply = parseRichAiResponse('<div class="card"><h3>Status</h3><p>All green</p></div>');
  assert.equal(htmlReply.contentFormat, 'html');
});

test('inline @brain and #vision references resolve to exact workspace entity IDs', () => {
  const entities = [
    { id: 'working-123', kind: 'brain', subkind: 'working', handle: 'brain:working-123', title: 'ATAX PR Workspace' },
    { id: 'vision-456', kind: 'vision', handle: 'vision:vision-456', title: 'Mandatory selection' },
  ];
  const resolved = parseEntityMentions(
    'Use @brain:working-123 as the workspace and inspect #vision:vision-456.',
    entities,
  );
  assert.deepEqual(
    resolved.map(({ kind, id }) => ({ kind, id })),
    [
      { kind: 'brain', id: 'working-123' },
      { kind: 'vision', id: 'vision-456' },
    ],
  );
});

test('mentioned models receive mandatory Working Brain bootstrap and exact entity-access instructions', () => {
  const prompt = buildRichChatSystemPrompt(
    { displayName: 'Test Model', providerId: 'groq' },
    { priorCount: 0, forwardCount: 0 },
    {
      mentionedEntities: [
        { id: 'working-123', kind: 'brain', subkind: 'working', handle: 'brain:working-123', title: 'ATAX PR Workspace' },
        { id: 'vision-456', kind: 'vision', handle: 'vision:vision-456', title: 'Mandatory selection' },
      ],
      mcpTools: [
        { name: 'atax_module_visions', description: 'List and select Working Brains and read or mutate Brain and Vision data through named operations.' },
      ],
    },
  );

  assert.match(prompt, /MANDATORY SESSION BOOTSTRAP/);
  assert.match(prompt, /atax_session_brain_options/);
  assert.match(prompt, /atax_session_brain_select/);
  assert.match(prompt, /Prefer reusing the most relevant existing Working Brain/);
  assert.match(prompt, /working-123/);
  assert.match(prompt, /vision-456/);
  assert.match(prompt, /exact entity ID or node key/);
});

test('mentioned model does not guess when an inline Brain or Vision handle cannot be resolved', async () => {
  const env = {
    __localWorkerMemoryStore: {},
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-test-subject',
    AI_KEY_groq__PRIMARY: 'gsk_test_1234567890abcdef',
  };
  const store = createRemoteControlStore(env);
  const trigger = await store.postMessage('android-test-unresolved', {
    senderType: 'device_user',
    senderLabel: 'Pixel 9',
    body: '@openai/gpt-oss-120b inspect #vision:missing-vision-999',
  });
  let inferenceCalls = 0;
  const outcome = await maybeInvokeMentionedModel({
    env,
    controlStore: store,
    workerId: 'android-test-unresolved',
    triggerMessage: trigger,
    fetcher: async () => {
      inferenceCalls += 1;
      return new Response(JSON.stringify({ choices: [{ message: { content: 'speculative answer' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  assert.equal(outcome.invoked, true);
  assert.match(outcome.error, /could not be resolved to an ATAX entity/);
  assert.equal(inferenceCalls, 0);
});

test('mentioned model fails closed when the live Brain/Vision MCP route is unavailable', async () => {
  const env = {
    __localWorkerMemoryStore: {},
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-test-subject',
    AI_KEY_groq__PRIMARY: 'gsk_test_1234567890abcdef',
  };
  const store = createRemoteControlStore(env);
  const trigger = await store.postMessage('android-test-no-mcp', {
    senderType: 'device_user',
    senderLabel: 'Pixel 9',
    body: '@openai/gpt-oss-120b inspect #vision:vision-456',
  });
  let inferenceCalls = 0;
  const outcome = await maybeInvokeMentionedModel({
    env,
    controlStore: store,
    workerId: 'android-test-no-mcp',
    triggerMessage: trigger,
    mentionedEntities: [
      { id: 'vision-456', kind: 'vision', handle: 'vision:vision-456', title: 'Unavailable Vision' },
    ],
    fetcher: async () => {
      inferenceCalls += 1;
      return new Response(JSON.stringify({ choices: [{ message: { content: 'speculative answer' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  assert.equal(outcome.invoked, true);
  assert.match(outcome.error, /Live ATAX Brain\/Vision tools are unavailable/);
  assert.equal(inferenceCalls, 0);
});

test('mentioned model routes Working Brain selection through one durable chat session and receives exact Brain/Vision references', async () => {
  const env = {
    __localWorkerMemoryStore: {},
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-test-subject',
    AI_KEY_groq__PRIMARY: 'gsk_test_1234567890abcdef',
  };
  const store = createRemoteControlStore(env);
  const workerId = 'grp_pr-context-01';
  const trigger = await store.postMessage(workerId, {
    senderType: 'device_user',
    senderLabel: 'Group Member',
    body: '@openai/gpt-oss-120b inspect @brain:working-123, @brain:persistent-789, and #vision:vision-456',
    contentFormat: 'markdown',
  });

  const mentionedEntities = [
    { id: 'working-123', kind: 'brain', subkind: 'working', handle: 'brain:working-123', title: 'PR Working Brain', description: 'Workspace for the mandatory selection PR.' },
    { id: 'persistent-789', kind: 'brain', subkind: 'long_term', handle: 'brain:persistent-789', title: 'Persistent Reference Brain', description: 'Long-term reference context.' },
    { id: 'vision-456', kind: 'vision', handle: 'vision:vision-456', title: 'Mandatory selection vision', nodeKey: 'vision-456' },
  ];
  const routeCalls = [];
  const mcpRouteRpc = async (message, _principal, _env, _fetcher, _db, options = {}) => {
    routeCalls.push({
      method: message.method,
      name: message.params?.name || null,
      operation: message.params?.arguments?.operation || null,
      input: message.params?.arguments?.input || null,
      sessionId: options.sessionId || null,
    });
    if (message.method === 'tools/list') {
      return { result: { tools: [{ name: 'atax_module_visions', description: 'Brain and Vision module operations.' }] } };
    }
    return {
      result: {
        isError: false,
        content: [{ type: 'text', text: JSON.stringify({ ok: true, operation: message.params?.arguments?.operation }) }],
      },
    };
  };

  let inferenceRound = 0;
  const capturedRequests = [];
  const mockFetch = async (_url, opts) => {
    const requestBody = JSON.parse(opts.body);
    capturedRequests.push(JSON.stringify(requestBody));
    inferenceRound += 1;
    const content = inferenceRound === 1
      ? '```atax-mcp-call\n{"name":"atax_module_visions","arguments":{"operation":"atax_session_brain_options","input":{}}}\n```'
      : inferenceRound === 2
        ? '```atax-mcp-call\n{"name":"atax_module_visions","arguments":{"operation":"atax_session_brain_select","input":{"working_brain_id":"working-123"}}}\n```'
        : inferenceRound === 3
          ? '```atax-mcp-call\n{"name":"atax_module_visions","arguments":{"operation":"atax_visual_brain_working_mount","input":{"brain_id":"persistent-789"}}}\n```'
          : inferenceRound === 4
            ? '```atax-mcp-call\n{"name":"atax_module_visions","arguments":{"operation":"atax_visual_brain_viewport_jump","input":{"node_id":"vision-456"}}}\n```'
            : inferenceRound === 5
              ? '```atax-mcp-call\n{"name":"atax_module_visions","arguments":{"operation":"atax_visual_brain_viewport_get","input":{}}}\n```'
              : 'I used the selected Working Brain session, mounted the Persistent Brain, and inspected the exact referenced Vision.';
    return new Response(
      JSON.stringify({ choices: [{ message: { content } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const outcome = await maybeInvokeMentionedModel({
    env,
    fetcher: mockFetch,
    controlStore: store,
    workerId,
    triggerMessage: trigger,
    mentionedEntities,
    mcpRouteRpc,
  });

  assert.equal(outcome.invoked, true);
  assert.equal(outcome.error, undefined);
  assert.equal(outcome.mcpToolsUsed.length, 5);
  assert.deepEqual(outcome.mcpToolsUsed.map((item) => item.operation), [
    'atax_session_brain_options',
    'atax_session_brain_select',
    'atax_visual_brain_working_mount',
    'atax_visual_brain_viewport_jump',
    'atax_visual_brain_viewport_get',
  ]);
  assert.equal(routeCalls[0].method, 'tools/list');
  assert.deepEqual(routeCalls.slice(1).map((call) => call.method), ['tools/call', 'tools/call', 'tools/call', 'tools/call', 'tools/call']);
  assert.equal(routeCalls[3].input.brain_id, 'persistent-789');
  assert.equal(routeCalls[4].input.node_id, 'vision-456');
  assert.ok(routeCalls.every((call) => call.sessionId === routeCalls[0].sessionId));
  assert.ok(routeCalls[0].sessionId.length <= 160);
  assert.match(capturedRequests[0], /working-123/);
  assert.match(capturedRequests[0], /vision-456/);
  assert.match(capturedRequests[0], /persistent-789/);
  assert.match(capturedRequests[0], /atax_session_brain_options/);
  assert.match(capturedRequests[0], /atax_session_brain_select/);
});

test('maybeInvokeMentionedModel invokes LLM with 10-prior/10-forward context and persists rich poll reply + voting works', async () => {
  const env = {
    __localWorkerMemoryStore: {},
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-test-subject',
    AI_KEY_groq__PRIMARY: ['test', 'groq', 'fixture', 'key'].join('-'),
  };
  const store = createRemoteControlStore(env);
  const workerId = 'android-test-01';

  // Seed 15 messages
  const seeded = [];
  for (let i = 1; i <= 15; i += 1) {
    seeded.push(
      await store.postMessage(workerId, {
        senderType: i % 2 === 0 ? 'device_user' : 'owner',
        senderLabel: i % 2 === 0 ? 'Pixel 9' : 'ATAX Dashboard',
        body: `Thread entry #${i}`,
        nowMs: Date.now() - 60_000 + i * 1000,
      })
    );
  }

  // Trigger message asking @openai/gpt-oss-120b anchored on message #6 (so it sees prior #1-#5 and forward #7-#15!)
  const trigger = await store.postMessage(workerId, {
    senderType: 'device_user',
    senderLabel: 'Pixel 9',
    body: '@openai/gpt-oss-120b summarize around entry 6 and create a vote',
    contentFormat: 'markdown',
    metadata: { anchorMessageId: seeded[5].id },
    nowMs: Date.now() - 1000,
  });

  let capturedPrompt = '';
  const mockFetch = async (_url, opts) => {
    const reqBody = JSON.parse(opts.body);
    capturedPrompt = reqBody.messages.map((m) => m.content).join('\n');
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content:
                '### Summary around #6\nEverything looks aligned.\n\n```atax-poll\n{"question":"Ship v2 now?","options":["Yes","Wait"]}\n```',
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  const outcome = await maybeInvokeMentionedModel({
    env,
    fetcher: mockFetch,
    controlStore: store,
    workerId,
    triggerMessage: trigger,
    anchorMessageId: seeded[5].id,
  });

  assert.equal(outcome.invoked, true);
  assert.equal(outcome.error, undefined);
  assert.ok(outcome.aiReply);
  assert.equal(outcome.aiReply.senderType, 'mcp_agent');
  assert.equal(outcome.aiReply.metadata.polls.length, 1);
  assert.equal(outcome.aiReply.metadata.contextWindow.priorCount, 5);
  assert.equal(outcome.aiReply.metadata.contextWindow.forwardCount, 10);
  assert.match(capturedPrompt, /Thread entry #1/);
  assert.match(capturedPrompt, /Thread entry #15/);

  // Test interactive poll voting (single choice switches vote, re-click toggles off)
  const poll = outcome.aiReply.metadata.polls[0];
  const voted1 = await store.voteOnMessagePoll(workerId, outcome.aiReply.id, {
    pollId: poll.id,
    optionId: poll.options[0].id,
    voterId: 'device:android-test-01',
    voterLabel: 'Pixel 9',
  });
  assert.equal(voted1.metadata.polls[0].options[0].votes.length, 1);

  const voted2 = await store.voteOnMessagePoll(workerId, outcome.aiReply.id, {
    pollId: poll.id,
    optionId: poll.options[1].id,
    voterId: 'device:android-test-01',
    voterLabel: 'Pixel 9',
  });
  assert.equal(voted2.metadata.polls[0].options[0].votes.length, 0);
  assert.equal(voted2.metadata.polls[0].options[1].votes.length, 1);
});
