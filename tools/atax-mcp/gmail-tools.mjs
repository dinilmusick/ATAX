/**
 * Google Gmail REST API v1 automation tools for ATAX MCP.
 * Supports reading, searching, thread inspection, creating drafts, sending/replying,
 * labeling/modifying, trashing/untrashing, and permanent deletion.
 * Credentials are resolved strictly via owner-scoped unified provider accounts
 * (env GMAIL_TOKEN_<ALIAS> / GMAIL_KEY_<ALIAS> or Supabase Vault unified accounts).
 */
import { resolveUnifiedCredential } from './provider-accounts.mjs';

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1';
const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const MAX_BODY_CHARS = 32768;
const SAFE_ID = /^[A-Za-z0-9._-]{1,128}$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: false });

const tool = (name, description, scope, inputSchema, invoke) => ({
  name,
  description,
  scope,
  inputSchema,
  invoke,
});
const schema = (properties = {}, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const accountArg = {
  type: 'string',
  maxLength: 48,
  description: 'Optional named Gmail account alias (GMAIL_TOKEN_<ALIAS> or unified Vault alias); required when multiple Gmail accounts are configured',
};
const gmailSchema = (other = {}, required = []) => schema({ account: accountArg, ...other }, required);

/** UTF-8 safe base64url encoder (works in both Cloudflare Workers and Node.js). */
export function encodeBase64Url(input) {
  const bytes = typeof input === 'string' ? encoder.encode(input) : input;
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/** UTF-8 safe base64url decoder. */
export function decodeBase64Url(input) {
  if (typeof input !== 'string' || !input.trim()) return '';
  const norm = input.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = norm.padEnd(Math.ceil(norm.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return decoder.decode(bytes);
}

function cleanHeaderValue(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

function encodeHeaderSubject(subject) {
  const clean = cleanHeaderValue(subject);
  if (!clean) return '';
  // Use RFC 2047 UTF-8 Base64 encoding if non-ASCII characters exist
  if (/[^\x20-\x7E]/.test(clean)) {
    const bytes = encoder.encode(clean);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return `=?UTF-8?B?${btoa(binary)}?=`;
  }
  return clean;
}

/** Build an RFC 2822 message encoded as base64url for Gmail API raw payload. */
export function buildRawEmail({
  to,
  cc,
  bcc,
  subject,
  body_text,
  body_html,
  reply_to,
  in_reply_to,
  references,
}) {
  const toVal = cleanHeaderValue(to);
  if (!toVal) throw new Error('Recipient "to" address is required');
  const headers = [
    `To: ${toVal}`,
    ...(cc ? [`Cc: ${cleanHeaderValue(cc)}`] : []),
    ...(bcc ? [`Bcc: ${cleanHeaderValue(bcc)}`] : []),
    ...(reply_to ? [`Reply-To: ${cleanHeaderValue(reply_to)}`] : []),
    ...(in_reply_to ? [`In-Reply-To: ${cleanHeaderValue(in_reply_to)}`] : []),
    ...(references ? [`References: ${cleanHeaderValue(references)}`] : []),
    `Subject: ${encodeHeaderSubject(subject || '')}`,
    'MIME-Version: 1.0',
  ];

  const hasText = typeof body_text === 'string' && body_text.length > 0;
  const hasHtml = typeof body_html === 'string' && body_html.length > 0;
  let bodyBlock = '';

  if (hasText && hasHtml) {
    const boundary = `atax_mime_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    bodyBlock = [
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: 8bit',
      '',
      body_text,
      `--${boundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: 8bit',
      '',
      body_html,
      `--${boundary}--`,
    ].join('\r\n');
  } else if (hasHtml) {
    headers.push('Content-Type: text/html; charset="UTF-8"');
    headers.push('Content-Transfer-Encoding: 8bit');
    bodyBlock = body_html;
  } else {
    headers.push('Content-Type: text/plain; charset="UTF-8"');
    headers.push('Content-Transfer-Encoding: 8bit');
    bodyBlock = body_text ?? '';
  }

  return encodeBase64Url(`${headers.join('\r\n')}\r\n\r\n${bodyBlock}`);
}

/** Extract normalized headers map from Gmail message payload. */
export function extractHeaders(payload) {
  const list = Array.isArray(payload?.headers) ? payload.headers : [];
  const map = {};
  for (const h of list) {
    if (!h || typeof h.name !== 'string') continue;
    const key = h.name.toLowerCase();
    if (['from', 'to', 'cc', 'bcc', 'subject', 'date', 'message-id', 'in-reply-to', 'references', 'reply-to'].includes(key)) {
      map[key] = typeof h.value === 'string' ? h.value : '';
    }
  }
  return {
    from: map.from ?? null,
    to: map.to ?? null,
    cc: map.cc ?? null,
    bcc: map.bcc ?? null,
    subject: map.subject ?? null,
    date: map.date ?? null,
    message_id_header: map['message-id'] ?? null,
    in_reply_to: map['in-reply-to'] ?? null,
    references: map.references ?? null,
    reply_to: map['reply-to'] ?? null,
  };
}

/** Recursively extract plain-text body, HTML body, and attachment metadata from MIME payload. */
export function extractMessageContent(payload, maxBodyChars = MAX_BODY_CHARS) {
  const textParts = [];
  const htmlParts = [];
  const attachments = [];

  function walk(part) {
    if (!part || typeof part !== 'object') return;
    const mime = String(part.mimeType || '').toLowerCase();
    const filename = typeof part.filename === 'string' ? part.filename.trim() : '';

    if (filename) {
      attachments.push({
        filename,
        mime_type: part.mimeType || 'application/octet-stream',
        size: Number.isFinite(part.body?.size) ? part.body.size : 0,
        attachment_id: part.body?.attachmentId ?? null,
      });
    } else if (part.body?.data) {
      if (mime === 'text/plain' || mime === '') {
        textParts.push(decodeBase64Url(part.body.data));
      } else if (mime === 'text/html') {
        htmlParts.push(decodeBase64Url(part.body.data));
      }
    }

    if (Array.isArray(part.parts)) {
      for (const child of part.parts) walk(child);
    }
  }

  walk(payload);

  const rawText = textParts.join('\n').trim();
  const rawHtml = htmlParts.join('\n').trim();
  const textTruncated = rawText.length > maxBodyChars;
  const htmlTruncated = rawHtml.length > maxBodyChars;

  return {
    text_body: rawText ? rawText.slice(0, maxBodyChars) : null,
    html_body: rawHtml ? rawHtml.slice(0, maxBodyChars) : null,
    body_truncated: textTruncated || htmlTruncated,
    attachments,
  };
}

/**
 * Resolve a live Gmail OAuth2 Bearer access token from a unified credential entry.
 * Supports:
 * 1) Direct OAuth2 access token (`ya29....`)
 * 2) JSON credential `{ access_token }` or `{ refresh_token, client_id, client_secret }`
 * 3) Refresh token (`1//...` or `metadata.token_type === 'refresh_token'`) paired with
 *    `metadata.client_id` & `metadata.client_secret` (or env `GMAIL_CLIENT_ID_<ALIAS>` / `GMAIL_CLIENT_SECRET_<ALIAS>`).
 */
export async function resolveGmailAccessToken(selected, env, fetcher) {
  const rawToken = String(selected?.token || '').trim();
  if (!rawToken) throw new Error('Gmail credential token is empty');

  const meta = selected?.metadata && typeof selected.metadata === 'object' ? selected.metadata : {};
  let parsed = null;
  if (rawToken.startsWith('{')) {
    try {
      parsed = JSON.parse(rawToken);
    } catch {
      parsed = null;
    }
  }

  const refreshToken =
    (typeof parsed?.refresh_token === 'string' && parsed.refresh_token.trim()) ||
    (rawToken.startsWith('1//') || meta.token_type === 'refresh_token' ? rawToken : null);

  const alias = selected.alias;
  const clientId =
    (typeof parsed?.client_id === 'string' && parsed.client_id.trim()) ||
    (typeof meta.client_id === 'string' && meta.client_id.trim()) ||
    (typeof env?.[`GMAIL_CLIENT_ID_${alias}`] === 'string' && env[`GMAIL_CLIENT_ID_${alias}`].trim()) ||
    null;
  const clientSecret =
    (typeof parsed?.client_secret === 'string' && parsed.client_secret.trim()) ||
    (typeof meta.client_secret === 'string' && meta.client_secret.trim()) ||
    (typeof env?.[`GMAIL_CLIENT_SECRET_${alias}`] === 'string' && env[`GMAIL_CLIENT_SECRET_${alias}`].trim()) ||
    null;

  if (refreshToken) {
    if (!clientId || !clientSecret) {
      throw new Error('Gmail refresh token requires OAuth client_id and client_secret in account metadata or token JSON');
    }
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    });
    const res = await fetcher(OAUTH_TOKEN_URL, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
        'user-agent': 'atax-mcp-gmail',
      },
      body: body.toString(),
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok || typeof data?.access_token !== 'string' || !data.access_token.trim()) {
      const detail = data?.error_description || data?.error || `HTTP ${res.status}`;
      throw new Error(`Gmail OAuth2 token refresh failed (${detail})`);
    }
    return data.access_token.trim();
  }

  if (typeof parsed?.access_token === 'string' && parsed.access_token.trim()) {
    return parsed.access_token.trim();
  }

  return rawToken;
}

async function gmailRequest(ctx, principal, requestedAlias, path, { method = 'GET', query = null, body = undefined } = {}) {
  const selected = resolveUnifiedCredential(ctx.env, principal, 'gmail', requestedAlias);
  const accessToken = await resolveGmailAccessToken(selected, ctx.env, ctx.fetcher);
  const url = new URL(`${GMAIL_API_BASE}${path}`);
  if (query && typeof query === 'object') {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === '') continue;
      if (Array.isArray(v)) {
        for (const item of v) {
          if (item !== undefined && item !== null && item !== '') url.searchParams.append(k, String(item));
        }
      } else {
        url.searchParams.set(k, String(v));
      }
    }
  }
  const res = await ctx.fetcher(url.toString(), {
    method,
    redirect: 'manual',
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: 'application/json',
      'user-agent': 'atax-mcp-gmail',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  if (res.status === 204) {
    return { selected, data: null, status: 204 };
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    const msg = data?.error?.message || data?.error_description || `HTTP ${res.status}`;
    throw new Error(`Gmail API request failed (HTTP ${res.status}: ${msg})`);
  }

  return { selected, data, status: res.status };
}

function summarizeMessage(msg, maxBodyChars = MAX_BODY_CHARS) {
  const headers = extractHeaders(msg?.payload);
  const content = extractMessageContent(msg?.payload, maxBodyChars);
  return {
    id: msg?.id ?? null,
    thread_id: msg?.threadId ?? null,
    label_ids: Array.isArray(msg?.labelIds) ? msg.labelIds : [],
    snippet: msg?.snippet ?? null,
    internal_date: msg?.internalDate ? new Date(Number(msg.internalDate)).toISOString() : null,
    size_estimate: Number.isFinite(msg?.sizeEstimate) ? msg.sizeEstimate : null,
    headers,
    ...content,
  };
}

async function gmailProfileGet(a, _db, p, ctx) {
  const { selected, data } = await gmailRequest(ctx, p, a.account, '/users/me/profile');
  return {
    operation: 'gmail_profile_get',
    account: selected.alias,
    email_address: data?.emailAddress ?? null,
    messages_total: data?.messagesTotal ?? 0,
    threads_total: data?.threadsTotal ?? 0,
    history_id: data?.historyId ?? null,
  };
}

async function gmailLabelsList(a, _db, p, ctx) {
  const { selected, data } = await gmailRequest(ctx, p, a.account, '/users/me/labels');
  const labels = Array.isArray(data?.labels) ? data.labels : [];
  return {
    operation: 'gmail_labels_list',
    account: selected.alias,
    count: labels.length,
    labels: labels.slice(0, 200).map((l) => ({
      id: l.id,
      name: l.name,
      type: l.type ?? null,
      message_list_visibility: l.messageListVisibility ?? null,
      label_list_visibility: l.labelListVisibility ?? null,
    })),
  };
}

async function gmailMessagesList(a, _db, p, ctx) {
  const maxResults = a.max_results ?? 20;
  const { selected, data } = await gmailRequest(ctx, p, a.account, '/users/me/messages', {
    query: {
      q: a.q,
      labelIds: a.label_ids,
      maxResults,
      pageToken: a.page_token,
      includeSpamTrash: a.include_spam_trash ? 'true' : undefined,
    },
  });

  const rawMessages = Array.isArray(data?.messages) ? data.messages : [];
  let messages = rawMessages.map((m) => ({ id: m.id, thread_id: m.threadId }));

  if (a.include_headers !== false && rawMessages.length > 0) {
    const batch = rawMessages.slice(0, 20);
    const details = await Promise.all(
      batch.map(async (m) => {
        try {
          const detail = await gmailRequest(ctx, p, a.account, `/users/me/messages/${encodeURIComponent(m.id)}`, {
            query: {
              format: 'metadata',
              metadataHeaders: ['From', 'To', 'Subject', 'Date'],
            },
          });
          return {
            id: detail.data?.id ?? m.id,
            thread_id: detail.data?.threadId ?? m.threadId,
            label_ids: Array.isArray(detail.data?.labelIds) ? detail.data.labelIds : [],
            snippet: detail.data?.snippet ?? null,
            internal_date: detail.data?.internalDate ? new Date(Number(detail.data.internalDate)).toISOString() : null,
            headers: extractHeaders(detail.data?.payload),
          };
        } catch {
          return { id: m.id, thread_id: m.threadId };
        }
      })
    );
    messages = [...details, ...messages.slice(batch.length)];
  }

  return {
    operation: 'gmail_messages_list',
    account: selected.alias,
    query: a.q ?? null,
    count: messages.length,
    result_size_estimate: data?.resultSizeEstimate ?? messages.length,
    next_page_token: data?.nextPageToken ?? null,
    messages,
  };
}

async function gmailMessageGet(a, _db, p, ctx) {
  if (!SAFE_ID.test(a.message_id)) throw new Error('Invalid Gmail message_id');
  const format = a.format || 'full';
  const { selected, data } = await gmailRequest(
    ctx,
    p,
    a.account,
    `/users/me/messages/${encodeURIComponent(a.message_id)}`,
    { query: { format } }
  );
  return {
    operation: 'gmail_message_get',
    account: selected.alias,
    ...summarizeMessage(data, a.max_body_chars ?? MAX_BODY_CHARS),
  };
}

async function gmailThreadGet(a, _db, p, ctx) {
  if (!SAFE_ID.test(a.thread_id)) throw new Error('Invalid Gmail thread_id');
  const format = a.format || 'full';
  const { selected, data } = await gmailRequest(
    ctx,
    p,
    a.account,
    `/users/me/threads/${encodeURIComponent(a.thread_id)}`,
    { query: { format } }
  );
  const rawMessages = Array.isArray(data?.messages) ? data.messages : [];
  const maxChars = a.max_body_chars ?? 16384;
  return {
    operation: 'gmail_thread_get',
    account: selected.alias,
    thread_id: data?.id ?? a.thread_id,
    history_id: data?.historyId ?? null,
    message_count: rawMessages.length,
    messages: rawMessages.slice(0, 50).map((m) => summarizeMessage(m, maxChars)),
  };
}

async function gmailDraftsList(a, _db, p, ctx) {
  const maxResults = a.max_results ?? 20;
  const { selected, data } = await gmailRequest(ctx, p, a.account, '/users/me/drafts', {
    query: {
      q: a.q,
      maxResults,
      pageToken: a.page_token,
      includeSpamTrash: a.include_spam_trash ? 'true' : undefined,
    },
  });
  const drafts = Array.isArray(data?.drafts) ? data.drafts : [];
  return {
    operation: 'gmail_drafts_list',
    account: selected.alias,
    count: drafts.length,
    result_size_estimate: data?.resultSizeEstimate ?? drafts.length,
    next_page_token: data?.nextPageToken ?? null,
    drafts: drafts.map((d) => ({
      id: d.id,
      message_id: d.message?.id ?? null,
      thread_id: d.message?.threadId ?? null,
    })),
  };
}

async function gmailDraftCreate(a, _db, p, ctx) {
  const raw = buildRawEmail(a);
  const message = {
    raw,
    ...(a.thread_id ? { threadId: a.thread_id } : {}),
  };
  const { selected, data } = await gmailRequest(ctx, p, a.account, '/users/me/drafts', {
    method: 'POST',
    body: { message },
  });
  return {
    operation: 'gmail_draft_create',
    account: selected.alias,
    draft_id: data?.id ?? null,
    message_id: data?.message?.id ?? null,
    thread_id: data?.message?.threadId ?? null,
    to: a.to,
    subject: a.subject ?? '',
  };
}

async function gmailMessageSend(a, _db, p, ctx) {
  if (a.draft_id) {
    if (!SAFE_ID.test(a.draft_id)) throw new Error('Invalid Gmail draft_id');
    const { selected, data } = await gmailRequest(ctx, p, a.account, '/users/me/drafts/send', {
      method: 'POST',
      body: { id: a.draft_id },
    });
    return {
      operation: 'gmail_message_send',
      account: selected.alias,
      sent_from_draft_id: a.draft_id,
      message_id: data?.id ?? null,
      thread_id: data?.threadId ?? null,
      label_ids: Array.isArray(data?.labelIds) ? data.labelIds : [],
    };
  }

  if (!a.to) {
    throw new Error('Provide either "draft_id" or recipient "to" to send an email');
  }
  const raw = buildRawEmail(a);
  const payload = {
    raw,
    ...(a.thread_id ? { threadId: a.thread_id } : {}),
  };
  const { selected, data } = await gmailRequest(ctx, p, a.account, '/users/me/messages/send', {
    method: 'POST',
    body: payload,
  });
  return {
    operation: 'gmail_message_send',
    account: selected.alias,
    message_id: data?.id ?? null,
    thread_id: data?.threadId ?? null,
    label_ids: Array.isArray(data?.labelIds) ? data.labelIds : [],
    to: a.to,
    subject: a.subject ?? '',
  };
}

async function gmailMessageModify(a, _db, p, ctx) {
  if (!SAFE_ID.test(a.message_id)) throw new Error('Invalid Gmail message_id');
  const addLabelIds = Array.isArray(a.add_label_ids) ? a.add_label_ids : [];
  const removeLabelIds = Array.isArray(a.remove_label_ids) ? a.remove_label_ids : [];
  if (addLabelIds.length === 0 && removeLabelIds.length === 0) {
    throw new Error('Provide at least one label in add_label_ids or remove_label_ids');
  }
  const { selected, data } = await gmailRequest(
    ctx,
    p,
    a.account,
    `/users/me/messages/${encodeURIComponent(a.message_id)}/modify`,
    {
      method: 'POST',
      body: { addLabelIds, removeLabelIds },
    }
  );
  return {
    operation: 'gmail_message_modify',
    account: selected.alias,
    message_id: data?.id ?? a.message_id,
    thread_id: data?.threadId ?? null,
    label_ids: Array.isArray(data?.labelIds) ? data.labelIds : [],
  };
}

async function gmailMessageDelete(a, _db, p, ctx) {
  if (!SAFE_ID.test(a.message_id)) throw new Error('Invalid Gmail message_id');
  const action = a.action || (a.permanent ? 'delete' : 'trash');

  if (action === 'delete') {
    if (a.confirm_permanent_delete !== true) {
      throw new Error(
        'Permanent Gmail deletion cannot be undone; pass confirm_permanent_delete: true or use action: "trash" for reversible deletion'
      );
    }
    const { selected } = await gmailRequest(
      ctx,
      p,
      a.account,
      `/users/me/messages/${encodeURIComponent(a.message_id)}`,
      { method: 'DELETE' }
    );
    return {
      operation: 'gmail_message_delete',
      account: selected.alias,
      message_id: a.message_id,
      action: 'permanently_deleted',
      deleted: true,
    };
  }

  if (action === 'untrash') {
    const { selected, data } = await gmailRequest(
      ctx,
      p,
      a.account,
      `/users/me/messages/${encodeURIComponent(a.message_id)}/untrash`,
      { method: 'POST' }
    );
    return {
      operation: 'gmail_message_delete',
      account: selected.alias,
      message_id: data?.id ?? a.message_id,
      thread_id: data?.threadId ?? null,
      label_ids: Array.isArray(data?.labelIds) ? data.labelIds : [],
      action: 'untrashed',
    };
  }

  const { selected, data } = await gmailRequest(
    ctx,
    p,
    a.account,
    `/users/me/messages/${encodeURIComponent(a.message_id)}/trash`,
    { method: 'POST' }
  );
  return {
    operation: 'gmail_message_delete',
    account: selected.alias,
    message_id: data?.id ?? a.message_id,
    thread_id: data?.threadId ?? null,
    label_ids: Array.isArray(data?.labelIds) ? data.labelIds : [],
    action: 'trashed',
  };
}

export const gmailTools = [
  tool(
    'atax_gmail_profile_get',
    'Inspect the authenticated Google Gmail mailbox profile (email address, total messages, total threads, history ID).',
    'atax:read',
    gmailSchema(),
    gmailProfileGet
  ),
  tool(
    'atax_gmail_labels_list',
    'List all system and user labels in the connected Google Gmail account.',
    'atax:read',
    gmailSchema(),
    gmailLabelsList
  ),
  tool(
    'atax_gmail_messages_list',
    'Search and list Google Gmail messages using standard Gmail query syntax (e.g. "is:unread from:alerts@example.com") with optional metadata headers.',
    'atax:read',
    gmailSchema({
      q: { type: 'string', maxLength: 500, description: 'Gmail search query (same syntax as Gmail search box)' },
      label_ids: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 128 }, description: 'Filter by Gmail label IDs (e.g. ["INBOX", "UNREAD"])' },
      max_results: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum messages to return (default 20)' },
      page_token: { type: 'string', maxLength: 256, description: 'Pagination token from previous response' },
      include_spam_trash: { type: 'boolean', description: 'Include messages from SPAM and TRASH (default false)' },
      include_headers: { type: 'boolean', description: 'Fetch From/To/Subject/Date/snippet metadata for up to 20 messages (default true)' },
    }),
    gmailMessagesList
  ),
  tool(
    'atax_gmail_message_get',
    'Read a full Google Gmail message by message_id, decoding headers, plain-text/HTML body, labels, and attachment metadata.',
    'atax:read',
    gmailSchema(
      {
        message_id: { type: 'string', minLength: 1, maxLength: 128, description: 'Gmail message ID' },
        format: { type: 'string', enum: ['full', 'metadata', 'minimal'], description: 'Gmail payload format (default full)' },
        max_body_chars: { type: 'integer', minimum: 256, maximum: 65536, description: 'Max decoded body characters to return (default 32768)' },
      },
      ['message_id']
    ),
    gmailMessageGet
  ),
  tool(
    'atax_gmail_thread_get',
    'Read an entire Google Gmail conversation thread by thread_id with all decoded messages.',
    'atax:read',
    gmailSchema(
      {
        thread_id: { type: 'string', minLength: 1, maxLength: 128, description: 'Gmail thread ID' },
        format: { type: 'string', enum: ['full', 'metadata', 'minimal'], description: 'Gmail payload format (default full)' },
        max_body_chars: { type: 'integer', minimum: 256, maximum: 32768, description: 'Max decoded body characters per message (default 16384)' },
      },
      ['thread_id']
    ),
    gmailThreadGet
  ),
  tool(
    'atax_gmail_drafts_list',
    'List existing drafts in the connected Google Gmail account.',
    'atax:read',
    gmailSchema({
      q: { type: 'string', maxLength: 500, description: 'Optional Gmail search query for drafts' },
      max_results: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum drafts to return (default 20)' },
      page_token: { type: 'string', maxLength: 256, description: 'Pagination token' },
      include_spam_trash: { type: 'boolean', description: 'Include drafts in SPAM/TRASH (default false)' },
    }),
    gmailDraftsList
  ),
  tool(
    'atax_gmail_draft_create',
    'Create a new Google Gmail draft (supports plain text, HTML, CC/BCC, and threading via thread_id/in_reply_to).',
    'atax:write',
    gmailSchema(
      {
        to: { type: 'string', minLength: 3, maxLength: 1000, description: 'Recipient email address(es), comma-separated' },
        subject: { type: 'string', maxLength: 500, description: 'Email subject line' },
        body_text: { type: 'string', maxLength: 65536, description: 'Plain-text email body' },
        body_html: { type: 'string', maxLength: 65536, description: 'Optional HTML email body' },
        cc: { type: 'string', maxLength: 1000, description: 'Optional CC email address(es)' },
        bcc: { type: 'string', maxLength: 1000, description: 'Optional BCC email address(es)' },
        reply_to: { type: 'string', maxLength: 500, description: 'Optional Reply-To address' },
        thread_id: { type: 'string', maxLength: 128, description: 'Optional Gmail thread_id for draft replies' },
        in_reply_to: { type: 'string', maxLength: 500, description: 'Optional Message-ID header being replied to' },
        references: { type: 'string', maxLength: 1000, description: 'Optional References header for threading' },
      },
      ['to']
    ),
    gmailDraftCreate
  ),
  tool(
    'atax_gmail_message_send',
    'Send an email via Google Gmail (either compose and send directly or send an existing draft_id).',
    'atax:write',
    gmailSchema({
      draft_id: { type: 'string', maxLength: 128, description: 'Optional existing Gmail draft_id to send directly' },
      to: { type: 'string', minLength: 3, maxLength: 1000, description: 'Recipient email address(es), required unless draft_id is provided' },
      subject: { type: 'string', maxLength: 500, description: 'Email subject line' },
      body_text: { type: 'string', maxLength: 65536, description: 'Plain-text email body' },
      body_html: { type: 'string', maxLength: 65536, description: 'Optional HTML email body' },
      cc: { type: 'string', maxLength: 1000, description: 'Optional CC email address(es)' },
      bcc: { type: 'string', maxLength: 1000, description: 'Optional BCC email address(es)' },
      reply_to: { type: 'string', maxLength: 500, description: 'Optional Reply-To address' },
      thread_id: { type: 'string', maxLength: 128, description: 'Optional Gmail thread_id when replying in-thread' },
      in_reply_to: { type: 'string', maxLength: 500, description: 'Optional Message-ID header being replied to' },
      references: { type: 'string', maxLength: 1000, description: 'Optional References header for threading' },
    }),
    gmailMessageSend
  ),
  tool(
    'atax_gmail_message_modify',
    'Modify labels on a Google Gmail message (e.g. mark read by removing UNREAD, archive by removing INBOX, star by adding STARRED).',
    'atax:write',
    gmailSchema(
      {
        message_id: { type: 'string', minLength: 1, maxLength: 128, description: 'Gmail message ID' },
        add_label_ids: { type: 'array', maxItems: 50, items: { type: 'string', minLength: 1, maxLength: 128 }, description: 'Label IDs to add' },
        remove_label_ids: { type: 'array', maxItems: 50, items: { type: 'string', minLength: 1, maxLength: 128 }, description: 'Label IDs to remove' },
      },
      ['message_id']
    ),
    gmailMessageModify
  ),
  tool(
    'atax_gmail_message_delete',
    'Move a Google Gmail message to Trash (default reversible action), untrash it, or permanently delete it (requires confirm_permanent_delete: true).',
    'atax:write',
    gmailSchema(
      {
        message_id: { type: 'string', minLength: 1, maxLength: 128, description: 'Gmail message ID' },
        action: { type: 'string', enum: ['trash', 'untrash', 'delete'], description: 'Deletion action: trash (default), untrash, or delete (permanent)' },
        permanent: { type: 'boolean', description: 'Shorthand for action="delete" (still requires confirm_permanent_delete: true)' },
        confirm_permanent_delete: { type: 'boolean', description: 'Must be true to permanently delete a message bypassing Trash' },
      },
      ['message_id']
    ),
    gmailMessageDelete
  ),
];
