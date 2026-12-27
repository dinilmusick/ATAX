/**
 * Canonical Shared-Core Event & Execution Receipt Contract (atax-receipt-v1).
 *
 * Used across Gravity, Indra, Christos, Neura, Techne, Hydra, Terra, Ferna,
 * Agora, ATAX Vault, and Remote Local MCP invocations.
 */

import { redactSharedCoreValue } from './errors.mjs';
import {
  SHARED_CORE_CONTRACT_DIGEST,
  SHARED_CORE_CONTRACT_VERSION,
  SHARED_CORE_SUPPORTED_PLATFORMS,
  SHARED_CORE_VERSION,
} from './version.mjs';

export const SHARED_CORE_RECEIPT_SCHEMA_VERSION = 'atax-receipt-v1';

export const SHARED_CORE_RECEIPT_DOMAINS = Object.freeze([
  'gravity',
  'indra',
  'christos',
  'neura',
  'techne',
  'hydra',
  'terra',
  'ferna',
  'agora',
  'vault',
  'local_mcp',
  'compatibility',
]);

export const SHARED_CORE_RECEIPT_STATUSES = Object.freeze([
  'succeeded',
  'failed',
  'denied',
  'degraded',
  'offline_blocked',
  'pending_confirmation',
]);

function deterministicReceiptId(domain, operation, correlationId, timestamp) {
  const raw = `${domain}:${operation}:${correlationId || 'none'}:${timestamp}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `rcpt_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export function createSharedCoreReceipt(input = {}) {
  const domain = String(input.domain || '').trim().toLowerCase();
  if (!SHARED_CORE_RECEIPT_DOMAINS.includes(domain)) {
    throw new Error(`Invalid shared-core receipt domain: "${domain || 'empty'}"`);
  }
  const operation = String(input.operation || '').trim();
  if (!operation) {
    throw new Error('Shared-core receipt requires a non-empty operation');
  }
  const status = String(input.status || 'succeeded').trim().toLowerCase();
  if (!SHARED_CORE_RECEIPT_STATUSES.includes(status)) {
    throw new Error(`Invalid shared-core receipt status: "${status}"`);
  }
  const platform = String(input.platform || 'main').trim().toLowerCase();
  const normalizedPlatform = SHARED_CORE_SUPPORTED_PLATFORMS.includes(platform) ? platform : 'main';
  const recordedAt = input.recordedAt ? String(input.recordedAt) : new Date().toISOString();
  const correlationId = input.correlationId ? String(input.correlationId).trim() : null;
  const receiptId = input.receiptId
    ? String(input.receiptId).trim()
    : deterministicReceiptId(domain, operation, correlationId, recordedAt);

  return Object.freeze({
    schemaVersion: SHARED_CORE_RECEIPT_SCHEMA_VERSION,
    contractVersion: SHARED_CORE_CONTRACT_VERSION,
    sharedCoreVersion: SHARED_CORE_VERSION,
    contractDigest: SHARED_CORE_CONTRACT_DIGEST,
    receiptId,
    domain,
    operation,
    status,
    platform: normalizedPlatform,
    principalId: input.principalId ? String(input.principalId).trim() : null,
    workerId: input.workerId ? String(input.workerId).trim() : null,
    correlationId,
    durationMs: Number.isFinite(Number(input.durationMs)) ? Math.max(0, Math.round(Number(input.durationMs))) : 0,
    recordedAt,
    summary: input.summary ? redactSharedCoreValue(String(input.summary)) : null,
    evidence: input.evidence ? redactSharedCoreValue(input.evidence) : null,
    errorCode: input.errorCode ? String(input.errorCode).trim() : null,
  });
}

export function validateSharedCoreReceipt(receipt) {
  const errors = [];
  if (!receipt || typeof receipt !== 'object') {
    return { valid: false, errors: ['Receipt must be an object'] };
  }
  if (receipt.schemaVersion !== SHARED_CORE_RECEIPT_SCHEMA_VERSION) {
    errors.push(`Unsupported schemaVersion: ${receipt.schemaVersion}`);
  }
  if (!receipt.receiptId || typeof receipt.receiptId !== 'string') {
    errors.push('receiptId must be a non-empty string');
  }
  if (!SHARED_CORE_RECEIPT_DOMAINS.includes(receipt.domain)) {
    errors.push(`Invalid domain: ${receipt.domain}`);
  }
  if (!receipt.operation || typeof receipt.operation !== 'string') {
    errors.push('operation must be a non-empty string');
  }
  if (!SHARED_CORE_RECEIPT_STATUSES.includes(receipt.status)) {
    errors.push(`Invalid status: ${receipt.status}`);
  }
  if (!SHARED_CORE_SUPPORTED_PLATFORMS.includes(receipt.platform)) {
    errors.push(`Unsupported platform: ${receipt.platform}`);
  }
  if (!receipt.recordedAt || Number.isNaN(Date.parse(receipt.recordedAt))) {
    errors.push('recordedAt must be a valid ISO-8601 timestamp');
  }
  return { valid: errors.length === 0, errors };
}
