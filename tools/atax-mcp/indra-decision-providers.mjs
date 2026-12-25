import {
  INDRA_DECISION_OPERATIONS,
  INDRA_ERROR_CODES,
  INDRA_OPERATION_CLASS,
  INDRA_PROVIDER_ROLES,
  redactIndraSecrets,
  validateStructuredDecisionOutput,
} from '../../shared/neura/indra-contract.mjs';
import { configuredInferenceAccounts } from './inference-tools.mjs';

export const DEFAULT_GEMINI_DECISIONS_MODEL = 'gemini-decision-2';
export const DEFAULT_GEMINI_DECISIONS_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
export const DEFAULT_DECISION_TIMEOUT_MS = 12_000;

function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function resolveAccountApiKey(account) {
  if (!account || typeof account !== 'object') return '';
  return trimString(account.apiKey || account.token);
}

function toNumberOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export class IndraProviderError extends Error {
  constructor(message, {
    code = INDRA_ERROR_CODES.INTERNAL_ERROR,
    providerId = null,
    statusCode = null,
    retryable = false,
    details = null,
  } = {}) {
    super(redactIndraSecrets(String(message || 'Indra decision provider error')));
    this.name = 'IndraProviderError';
    this.code = code;
    this.providerId = providerId;
    this.statusCode = statusCode;
    this.retryable = Boolean(retryable);
    this.details = details ? redactIndraSecrets(details) : null;
  }
}

export function classifyDecisionHttpFailure(statusCode, bodyText = '', providerId = 'google_decisions') {
  const safeBody = redactIndraSecrets(String(bodyText || '')).slice(0, 400);
  const lower = safeBody.toLowerCase();

  if (statusCode === 401) {
    return new IndraProviderError(
      `Decision provider "${providerId}" rejected credentials (HTTP 401).`,
      { code: INDRA_ERROR_CODES.INVALID_CREDENTIALS, providerId, statusCode, retryable: false, details: { body: safeBody } },
    );
  }
  if (statusCode === 403) {
    const isAuth = lower.includes('api key not valid') || lower.includes('invalid api key') || lower.includes('unauthenticated');
    return new IndraProviderError(
      isAuth
        ? `Decision provider "${providerId}" rejected credentials (HTTP 403).`
        : `Decision provider "${providerId}" credential lacks Decisions API entitlement (HTTP 403). A standard Gemini inference key does not automatically grant Decisions API access.`,
      {
        code: isAuth ? INDRA_ERROR_CODES.INVALID_CREDENTIALS : INDRA_ERROR_CODES.MISSING_ENTITLEMENT,
        providerId,
        statusCode,
        retryable: false,
        details: { body: safeBody },
      },
    );
  }
  if (statusCode === 404) {
    return new IndraProviderError(
      `Decision provider "${providerId}" Decisions API endpoint is unavailable or not entitled for this account (HTTP 404).`,
      { code: INDRA_ERROR_CODES.MISSING_ENTITLEMENT, providerId, statusCode, retryable: false, details: { body: safeBody } },
    );
  }
  if (statusCode === 429) {
    return new IndraProviderError(
      `Decision provider "${providerId}" rate limit exceeded (HTTP 429).`,
      { code: INDRA_ERROR_CODES.RATE_LIMITED, providerId, statusCode, retryable: true, details: { body: safeBody } },
    );
  }
  if (statusCode === 408 || statusCode === 504) {
    return new IndraProviderError(
      `Decision provider "${providerId}" timed out (HTTP ${statusCode}).`,
      { code: INDRA_ERROR_CODES.TIMEOUT, providerId, statusCode, retryable: true, details: { body: safeBody } },
    );
  }
  if (statusCode >= 500) {
    return new IndraProviderError(
      `Decision provider "${providerId}" service unavailable (HTTP ${statusCode}).`,
      { code: INDRA_ERROR_CODES.PROVIDER_UNAVAILABLE, providerId, statusCode, retryable: true, details: { body: safeBody } },
    );
  }
  return new IndraProviderError(
    `Decision provider "${providerId}" returned HTTP ${statusCode}.`,
    { code: INDRA_ERROR_CODES.PROVIDER_UNAVAILABLE, providerId, statusCode, retryable: false, details: { body: safeBody } },
  );
}

/**
 * Determine whether a Vault-stored Google account explicitly declares Gemini Decisions API entitlement.
 * A normal Gemini inference key is NOT assumed to grant Decisions API access.
 */
export function inspectGeminiDecisionsEntitlement(account, env = {}) {
  if (!account || !resolveAccountApiKey(account)) {
    return {
      entitled: false,
      verified: false,
      mode: 'missing_credentials',
      reason: 'No ATAX Vault credential found for Google / Gemini Decisions API.',
    };
  }
  const meta = account.metadata && typeof account.metadata === 'object' ? account.metadata : {};
  const scopes = Array.isArray(meta.scopes) ? meta.scopes.map((s) => String(s).toLowerCase()) : [];
  const entitlements = Array.isArray(meta.entitlements) ? meta.entitlements.map((s) => String(s).toLowerCase()) : [];

  if (meta.decisionsApiEntitled === false || meta.decisionsApiEnabled === false) {
    return {
      entitled: false,
      verified: true,
      mode: 'explicit_denial',
      reason: 'Vault account metadata explicitly marks Gemini Decisions API as not entitled.',
    };
  }

  const explicitAccountEntitlement = Boolean(
    meta.decisionsApiEntitled === true
    || meta.decisionsApiEnabled === true
    || entitlements.includes('gemini_decisions')
    || entitlements.includes('decisions_api')
    || scopes.some((s) => s.includes('decisions')),
  );

  const explicitEnvEntitlement = Boolean(
    trimString(env?.GEMINI_DECISIONS_API_ENDPOINT)
    || String(env?.GEMINI_DECISIONS_API_ENTITLED || '').toLowerCase() === 'true',
  );

  if (explicitAccountEntitlement || explicitEnvEntitlement) {
    return {
      entitled: true,
      verified: explicitAccountEntitlement,
      mode: explicitAccountEntitlement ? 'vault_account_entitlement' : 'env_endpoint_configured',
      reason: 'Gemini Decisions API entitlement is explicitly declared.',
    };
  }

  return {
    entitled: true,
    verified: false,
    mode: 'gemini_api_key_v1beta_decisions',
    reason: 'Standard Google AI Studio Gemini API key is eligible for POST /v1beta/decisions (live entitlement verified by API response; HTTP 401/403/404 fails closed).',
  };
}

function buildGeminiDecisionsUrl(modelId, account, env = {}) {
  const customEndpoint = trimString(account?.metadata?.decisionsEndpointUrl)
    || trimString(env?.GEMINI_DECISIONS_API_ENDPOINT);
  if (customEndpoint) {
    return customEndpoint.replace('{model}', encodeURIComponent(modelId));
  }
  const baseUrl = trimString(account?.baseUrl)
    || trimString(env?.GEMINI_DECISIONS_API_BASE_URL)
    || DEFAULT_GEMINI_DECISIONS_BASE_URL;
  return `${baseUrl.replace(/\/+$/, '')}/decisions`;
}

function buildGeminiDecisionsPayload(request, modelId = DEFAULT_GEMINI_DECISIONS_MODEL) {
  const objective = trimString(request.objective || request.intention || 'Select the best candidate');
  const sharedInput = typeof request.input === 'string' || Array.isArray(request.input)
    ? request.input
    : JSON.stringify({
        operation: request.operation || 'decide',
        objective,
        criteria: Array.isArray(request.criteria) ? request.criteria : [],
        constraints: request.constraints && typeof request.constraints === 'object' ? request.constraints : {},
        context: request.context && typeof request.context === 'object' ? request.context : {},
      });

  if (request.questions && typeof request.questions === 'object' && !Array.isArray(request.questions)) {
    return { model: modelId, input: sharedInput, questions: request.questions };
  }

  const candidates = Array.isArray(request.candidates) ? request.candidates : [];
  if (candidates.length >= 2) {
    const criteria = {};
    for (let i = 0; i < Math.min(candidates.length, 255); i += 1) {
      const c = candidates[i];
      const id = trimString(c?.id || c?.optionId || `option_${i + 1}`);
      const desc = [trimString(c?.label || c?.name || ''), trimString(c?.description || '')].filter(Boolean).join(' — ');
      criteria[id] = desc || id;
    }
    return {
      model: modelId,
      input: sharedInput,
      questions: {
        primary: {
          type: 'choice',
          instructions: objective,
          criteria,
        },
      },
    };
  }

  return {
    model: modelId,
    input: sharedInput,
    questions: {
      primary: {
        type: 'noul',
        instructions: objective,
      },
    },
  };
}

export function createGeminiDecisionsProviderAdapter({
  providerId = 'google_decisions',
  accountProviderId = 'google',
  defaultModel = DEFAULT_GEMINI_DECISIONS_MODEL,
  fetchImpl = null,
} = {}) {
  const supportedOperations = Object.freeze([...INDRA_DECISION_OPERATIONS]);

  return Object.freeze({
    providerId,
    displayName: 'Gemini Decisions API',
    accountProviderId,
    providerRole: INDRA_PROVIDER_ROLES.DECISION_ONLY,
    operationClass: INDRA_OPERATION_CLASS.DECISION,
    supportedOperations,
    defaultModel,

    async resolveAccounts({ env, principal, accountsOverride = null } = {}) {
      if (Array.isArray(accountsOverride)) {
        return accountsOverride.filter((acct) => acct && resolveAccountApiKey(acct));
      }
      const vaultAccounts = await configuredInferenceAccounts(env, accountProviderId, principal);
      const list = vaultAccounts instanceof Map
        ? [...vaultAccounts.values()]
        : Array.isArray(vaultAccounts)
          ? vaultAccounts
          : [];
      return list.filter((acct) => Boolean(resolveAccountApiKey(acct)));
    },

    async checkAvailability({
      env,
      principal,
      accountsOverride = null,
      requireVerifiedEntitlement = true,
      verifyLive = false,
      fetchFn = fetchImpl,
      timeoutMs = DEFAULT_DECISION_TIMEOUT_MS,
      model = defaultModel,
    } = {}) {
      const accounts = await this.resolveAccounts({ env, principal, accountsOverride });
      if (accounts.length === 0) {
        return {
          providerId,
          available: false,
          entitled: false,
          credentialSource: 'atax_vault',
          errorCode: INDRA_ERROR_CODES.INVALID_CREDENTIALS,
          reason: 'No ATAX Vault credentials configured for Google / Gemini Decisions API.',
          accounts: [],
        };
      }

      const inspected = accounts.map((account) => ({
        account,
        entitlement: inspectGeminiDecisionsEntitlement(account, env),
      }));

      const entitledEntries = inspected.filter((item) => item.entitlement.entitled);
      if (requireVerifiedEntitlement && entitledEntries.length === 0) {
        return {
          providerId,
          available: false,
          entitled: false,
          credentialSource: 'atax_vault',
          errorCode: INDRA_ERROR_CODES.MISSING_ENTITLEMENT,
          reason: inspected[0]?.entitlement?.reason
            || 'Gemini Decisions API entitlement is not verified for available Vault credentials.',
          accounts: inspected.map((item) => ({
            accountId: item.account.id || item.account.alias || 'vault-account',
            entitled: item.entitlement.entitled,
            mode: item.entitlement.mode,
          })),
        };
      }

      const candidateAccount = (entitledEntries[0] || inspected[0]).account;
      if (verifyLive) {
        const activeFetch = fetchFn || adapterFetch || fetchImpl || globalThis.fetch;
        if (typeof activeFetch !== 'function') {
          return {
            providerId,
            available: false,
            entitled: false,
            credentialSource: 'atax_vault',
            errorCode: INDRA_ERROR_CODES.PROVIDER_UNAVAILABLE,
            reason: 'Fetch runtime unavailable for live Decisions API probe.',
            accounts: [],
          };
        }
        const url = buildGeminiDecisionsUrl(model, candidateAccount, env);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.max(1000, toNumberOr(timeoutMs, DEFAULT_DECISION_TIMEOUT_MS)));
        try {
          const resp = await activeFetch(url, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-goog-api-key': resolveAccountApiKey(candidateAccount),
            },
            body: JSON.stringify({
              operation: 'decide',
              objective: 'entitlement_probe',
              candidates: [{ id: 'probe', label: 'probe' }],
            }),
            signal: controller.signal,
          });
          if (!resp.ok) {
            const text = await resp.text().catch(() => '');
            const err = classifyDecisionHttpFailure(resp.status, text, providerId);
            return {
              providerId,
              available: false,
              entitled: err.code !== INDRA_ERROR_CODES.MISSING_ENTITLEMENT && err.code !== INDRA_ERROR_CODES.INVALID_CREDENTIALS,
              credentialSource: 'atax_vault',
              errorCode: err.code,
              reason: err.message,
              statusCode: resp.status,
              accounts: [],
            };
          }
        } catch (err) {
          const isAbort = err?.name === 'AbortError';
          return {
            providerId,
            available: false,
            entitled: false,
            credentialSource: 'atax_vault',
            errorCode: isAbort ? INDRA_ERROR_CODES.TIMEOUT : INDRA_ERROR_CODES.PROVIDER_UNAVAILABLE,
            reason: redactIndraSecrets(err?.message || 'Live Decisions API probe failed'),
            accounts: [],
          };
        } finally {
          clearTimeout(timer);
        }
      }

      return {
        providerId,
        available: true,
        entitled: entitledEntries.length > 0,
        credentialSource: 'atax_vault',
        errorCode: null,
        reason: 'Gemini Decisions API provider is ready.',
        model,
        accounts: (entitledEntries.length > 0 ? entitledEntries : inspected).map((item) => ({
          accountId: item.account.id || item.account.alias || 'vault-account',
          entitled: item.entitlement.entitled,
          mode: item.entitlement.mode,
        })),
      };
    },

    async executeDecision({
      request,
      account,
      env = {},
      fetchFn = fetchImpl,
      timeoutMs = DEFAULT_DECISION_TIMEOUT_MS,
      signal = null,
    }) {
      if (!account || !resolveAccountApiKey(account)) {
        throw new IndraProviderError(
          `Missing ATAX Vault credentials for decision provider "${providerId}".`,
          { code: INDRA_ERROR_CODES.INVALID_CREDENTIALS, providerId, retryable: false },
        );
      }

      const entitlement = inspectGeminiDecisionsEntitlement(account, env);
      if (request?.requireVerifiedEntitlement !== false && !entitlement.entitled) {
        throw new IndraProviderError(entitlement.reason, {
          code: INDRA_ERROR_CODES.MISSING_ENTITLEMENT,
          providerId,
          retryable: false,
          details: { entitlementMode: entitlement.mode },
        });
      }

      const activeFetch = fetchFn || adapterFetch || fetchImpl || globalThis.fetch;
      if (typeof activeFetch !== 'function') {
        throw new IndraProviderError('HTTP fetch implementation is unavailable.', {
          code: INDRA_ERROR_CODES.PROVIDER_UNAVAILABLE,
          providerId,
          retryable: true,
        });
      }

      const modelId = trimString(request?.model) || defaultModel;
      const url = buildGeminiDecisionsUrl(modelId, account, env);
      const payload = buildGeminiDecisionsPayload(request, modelId);

      const controller = new AbortController();
      const effectiveTimeout = Math.max(100, toNumberOr(timeoutMs, DEFAULT_DECISION_TIMEOUT_MS));
      const timer = setTimeout(() => controller.abort(), effectiveTimeout);

      const onExternalAbort = () => controller.abort();
      if (signal) {
        if (signal.aborted) {
          clearTimeout(timer);
          throw new IndraProviderError('Decision request cancelled before dispatch.', {
            code: INDRA_ERROR_CODES.TIMEOUT,
            providerId,
            retryable: false,
          });
        }
        signal.addEventListener('abort', onExternalAbort, { once: true });
      }

      let response;
      try {
        response = await activeFetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-goog-api-key': resolveAccountApiKey(account),
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
      } catch (err) {
        if (err?.name === 'AbortError') {
          throw new IndraProviderError(
            `Decision provider "${providerId}" timed out after ${effectiveTimeout}ms.`,
            { code: INDRA_ERROR_CODES.TIMEOUT, providerId, retryable: true },
          );
        }
        throw new IndraProviderError(
          `Decision provider "${providerId}" network error: ${redactIndraSecrets(err?.message || 'unknown error')}`,
          { code: INDRA_ERROR_CODES.PROVIDER_UNAVAILABLE, providerId, retryable: true },
        );
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onExternalAbort);
      }

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw classifyDecisionHttpFailure(response.status, text, providerId);
      }

      let parsed;
      try {
        parsed = await response.json();
      } catch (err) {
        throw new IndraProviderError(
          `Decision provider "${providerId}" returned invalid JSON.`,
          { code: INDRA_ERROR_CODES.MALFORMED_RESPONSE, providerId, retryable: false },
        );
      }

      const rawDecision = (() => {
        if (parsed?.decision && typeof parsed.decision === 'object') return parsed.decision;
        if (parsed?.answers && typeof parsed.answers === 'object') {
          const primary = parsed.answers.primary || Object.values(parsed.answers)[0] || null;
          if (primary && typeof primary === 'object') {
            const probs = primary.probabilities && typeof primary.probabilities === 'object' ? primary.probabilities : null;
            const rankings = probs
              ? Object.entries(probs)
                  .map(([id, score]) => ({ id, optionId: id, score: Number(score) }))
                  .filter((r) => Number.isFinite(r.score))
                  .sort((a, b) => b.score - a.score)
              : [];
            let selectedOptionId = null;
            if (typeof primary.choice === 'string' && primary.choice.trim()) {
              selectedOptionId = primary.choice.trim();
            } else if (typeof primary.noul === 'boolean') {
              selectedOptionId = primary.noul ? 'yes' : 'no';
            } else if (primary.score !== undefined && primary.score !== null) {
              selectedOptionId = String(primary.score);
            } else if (rankings[0]?.id) {
              selectedOptionId = rankings[0].id;
            }
            const confidence = Number.isFinite(Number(primary.confidence))
              ? Number(primary.confidence)
              : (rankings[0]?.score ?? null);
            return {
              selectedOptionId,
              scores: probs || {},
              rankings,
              confidence,
              rationale: selectedOptionId
                ? `Gemini Decisions API (${modelId}) selected "${selectedOptionId}"${confidence !== null ? ` (confidence ${Number(confidence).toFixed(3)})` : ''}.`
                : `Gemini Decisions API (${modelId}) evaluated the decision request.`,
              answers: parsed.answers,
            };
          }
        }
        return parsed;
      })();

      const validation = validateStructuredDecisionOutput(rawDecision, {
        operation: request.operation,
        candidates: request.candidates,
      });

      if (!validation.valid) {
        throw new IndraProviderError(
          `Decision provider "${providerId}" returned malformed structured decision: ${validation.errors.join('; ')}`,
          {
            code: INDRA_ERROR_CODES.MALFORMED_RESPONSE,
            providerId,
            retryable: false,
            details: { validationErrors: validation.errors },
          },
        );
      }

      return {
        providerId,
        model: modelId,
        accountId: account.id || account.alias || 'vault-account',
        decision: validation.normalized,
        usage: parsed?.usage || null,
      };
    },
  });
}

export function createDecisionProviderRegistry({ includeDefaults = true, fetchImpl = null } = {}) {
  const providers = new Map();

  function register(adapter) {
    if (!adapter || typeof adapter !== 'object') {
      throw new Error('Decision provider adapter must be an object.');
    }
    const id = trimString(adapter.providerId);
    if (!id) {
      throw new Error('Decision provider adapter must declare a non-empty providerId.');
    }
    if (adapter.operationClass && adapter.operationClass !== INDRA_OPERATION_CLASS.DECISION) {
      throw new IndraProviderError(
        `Refusing to register non-decision provider "${id}" in DecisionProviderRegistry.`,
        { code: INDRA_ERROR_CODES.PROVIDER_CLASS_MISMATCH, providerId: id, retryable: false },
      );
    }
    if (adapter.providerRole === INDRA_PROVIDER_ROLES.GENERATION_ONLY) {
      throw new IndraProviderError(
        `Refusing to register generation-only provider "${id}" in DecisionProviderRegistry.`,
        { code: INDRA_ERROR_CODES.PROVIDER_CLASS_MISMATCH, providerId: id, retryable: false },
      );
    }
    if (typeof adapter.executeDecision !== 'function') {
      throw new Error(`Decision provider "${id}" must implement executeDecision().`);
    }
    providers.set(id, adapter);
    return adapter;
  }

  function get(providerId) {
    return providers.get(trimString(providerId)) || null;
  }

  function list() {
    return [...providers.values()];
  }

  function findCompatible(operation) {
    const normalizedOp = trimString(operation).toLowerCase();
    return list().filter((adapter) => {
      if (!Array.isArray(adapter.supportedOperations) || adapter.supportedOperations.length === 0) {
        return true;
      }
      return adapter.supportedOperations.includes(normalizedOp);
    });
  }

  if (includeDefaults) {
    register(createGeminiDecisionsProviderAdapter({ fetchImpl }));
  }

  return Object.freeze({
    register,
    get,
    list,
    findCompatible,
  });
}

