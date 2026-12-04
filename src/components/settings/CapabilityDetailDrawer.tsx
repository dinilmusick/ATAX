import React, { useState } from 'react';
import { Check, CheckCircle2, ExternalLink, Power, RefreshCw, RotateCw, ShieldAlert, Trash2, X } from 'lucide-react';
import {
  CAPABILITY_LABELS,
  type ProviderCatalogEntry,
} from '../../libraries/providerCatalog';
import type { ProviderAccountSummary, ProviderTestResult } from '../../types/substrate';
import { StatusLed } from '../StatusLed';
import { ServiceBrandIcon } from '../ServiceBrandIcon';

interface CapabilityDetailDrawerProps {
  providerEntry: ProviderCatalogEntry | null;
  account?: ProviderAccountSummary | null;
  testResult?: ProviderTestResult | null;
  busy?: boolean;
  authenticated?: boolean;
  onClose: () => void;
  onTest?: (account: ProviderAccountSummary) => void;
  onRefreshUsage?: (account: ProviderAccountSummary) => void;
  onRotate?: (account: ProviderAccountSummary) => void;
  onToggleEnabled?: (account: ProviderAccountSummary) => void;
  onDelete?: (account: ProviderAccountSummary) => void;
}

export function CapabilityDetailDrawer({
  providerEntry,
  account,
  testResult,
  busy = false,
  authenticated = false,
  onClose,
  onTest,
  onRefreshUsage,
  onRotate,
  onToggleEnabled,
  onDelete,
}: CapabilityDetailDrawerProps) {
  const [confirmRevoke, setConfirmRevoke] = useState(false);

  if (!providerEntry) return null;
  const m = providerEntry.manifest;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/55"
      onClick={onClose}
    >
      <div
        role="dialog"
        data-theme-surface="panel"
        aria-label={`${m.label} capability specification`}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl h-full bg-[#160E0C] border-l border-[#4A362D] shadow-2xl flex flex-col"
      >
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)]">
          <div className="flex items-center gap-2.5 min-w-0">
            <ServiceBrandIcon providerId={m.provider_id} className="w-6 h-6 text-[var(--atax-theme-text)] shrink-0" />
            <h2 className="atax-text-h2 text-lg text-[#F7F3EC] truncate">
              {m.label}
              {account ? ` — ${account.alias}` : ''}
            </h2>
          </div>
          <button
            type="button"
            aria-label="Close capability drawer"
            onClick={onClose}
            className="p-1.5 border border-[#3F2E27] bg-[#211613] text-[#D8CFC2] hover:text-[#F7F3EC] hover:border-[#DF6B3B] rounded-sm shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 text-xs">
          {account && authenticated && (
            <section data-theme-surface="section" className="border border-[#3F2E27] bg-[#1A110E] p-3.5 rounded-sm space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <StatusLed status={account.enabled ? 'active' : 'blocked'} size="sm" />
                    <div className="text-sm font-semibold text-[#F7F3EC] font-mono [overflow-wrap:anywhere]">
                      {account.alias}
                      {account.verifiedIdentity ? ` · ${account.verifiedIdentity}` : ''}
                    </div>
                  </div>
                  {account.accountId && (
                    <div className="text-[11px] font-mono text-[#8F7B70] mt-0.5 [overflow-wrap:anywhere]">
                      {account.accountId}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {onTest && (
                  <button
                    type="button"
                    aria-label="Probe account"
                    title="Probe"
                    disabled={busy}
                    onClick={() => onTest(account)}
                    className="p-2 border border-[#4A362D] text-[#D8CFC2] hover:border-[#DF6B3B] rounded-sm disabled:opacity-50 cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  </button>
                )}
                {onRefreshUsage && (
                  <button
                    type="button"
                    aria-label="Refresh Quota"
                    title="Refresh Quota"
                    disabled={busy}
                    onClick={() => onRefreshUsage(account)}
                    className="p-2 border border-[#4A362D] text-[#D8CFC2] hover:border-[#DF6B3B] rounded-sm disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                  </button>
                )}
                {onRotate && (
                  <button
                    type="button"
                    aria-label="Rotate credential"
                    title="Rotate"
                    disabled={busy}
                    onClick={() => onRotate(account)}
                    className="p-2 border border-[#4A362D] text-[#D8CFC2] hover:border-[#DF6B3B] rounded-sm disabled:opacity-50 cursor-pointer"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                  </button>
                )}
                {onToggleEnabled && (
                  <button
                    type="button"
                    aria-label={account.enabled ? 'Disable account' : 'Enable account'}
                    title={account.enabled ? 'Disable' : 'Enable'}
                    disabled={busy}
                    onClick={() => onToggleEnabled(account)}
                    className="p-2 border border-[#4A362D] text-[#D8CFC2] hover:border-[#DF6B3B] rounded-sm disabled:opacity-50 cursor-pointer"
                  >
                    <Power className="w-3.5 h-3.5" />
                  </button>
                )}
                {onDelete && (
                  confirmRevoke ? (
                    <>
                      <button
                        type="button"
                        aria-label="Confirm revoke"
                        title="Confirm Revoke"
                        disabled={busy}
                        onClick={() => {
                          setConfirmRevoke(false);
                          onDelete(account);
                        }}
                        className="p-2 border border-[#C83214] bg-[#2D1410] text-[#FF9A7B] rounded-sm disabled:opacity-50 cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label="Cancel revoke"
                        title="Cancel"
                        onClick={() => setConfirmRevoke(false)}
                        className="p-2 border border-[#3F2E27] text-[#A89688] rounded-sm cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      aria-label="Revoke account"
                      title="Revoke"
                      disabled={busy}
                      onClick={() => setConfirmRevoke(true)}
                      className="p-2 border border-[#4A362D] text-[#FF9A7B] hover:border-[#C83214] rounded-sm disabled:opacity-50 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )
                )}
              </div>

              {(testResult || account.lastProbeSummary) && (
                <div
                  className={`text-[11px] ${
                    (testResult ? testResult.ok : account.lastProbeOk)
                      ? 'text-[#8CD48C]'
                      : 'text-[#FF9A7B]'
                  }`}
                >
                  {testResult
                    ? `${testResult.summary} · HTTP ${testResult.statusCode}`
                    : `${account.lastProbeSummary}${
                        account.lastProbeStatus ? ` · HTTP ${account.lastProbeStatus}` : ''
                      }`}
                </div>
              )}

            {account.capabilityWeights && Object.keys(account.capabilityWeights).length > 0 && (
              <div className="border-t border-[#2E211C] pt-2.5 space-y-1.5">
                <div className="text-[10px] font-mono uppercase tracking-wider text-[#A89688]">
                  Capability Eligibility &amp; Weights
                </div>
                {Object.entries(account.capabilityWeights).map(([cap, info]) => {
                  const snap = account.usageSnapshots?.[cap];
                  return (
                    <div
                      key={cap}
                      className="flex flex-wrap items-center justify-between gap-2 bg-[#140D0B] border border-[#2E211C] px-2.5 py-1.5 rounded-sm"
                    >
                      <div className="min-w-0">
                        <span className="font-medium text-[#F7F3EC]">
                          {CAPABILITY_LABELS[cap] || cap}
                        </span>
                        <span className="ml-2 font-mono text-[11px] text-[#8F7B70]">
                          {snap?.quota_remaining !== null && snap?.quota_remaining !== undefined
                            ? `${snap.quota_remaining}${snap.quota_total !== null ? ` / ${snap.quota_total}` : ''} ${snap.unit}`
                            : `quota ${snap?.confidence || 'unavailable'} (${info.quota_unit})`}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                        <StatusLed status={info.eligible ? 'active' : 'blocked'} size="sm" />
                        <span className="text-[#F7F3EC]">w={info.weight}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        <section className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div className="min-w-0 border border-[#3F2E27] bg-[#1A110E] p-3 rounded-sm">
            <div className="text-[10px] font-mono uppercase tracking-wider text-[#8F7B70]">
              Native Quota Unit
            </div>
            <div className="mt-1 font-mono text-[#F7F3EC] [overflow-wrap:anywhere]">{m.quota_unit}</div>
            <div className="text-[11px] text-[#A89688] mt-0.5 [overflow-wrap:anywhere]">
              Scope: {m.quota_scope}
            </div>
          </div>
          <div className="min-w-0 border border-[#3F2E27] bg-[#1A110E] p-3 rounded-sm">
            <div className="text-[10px] font-mono uppercase tracking-wider text-[#8F7B70]">
              Reset Semantics
            </div>
            <div className="mt-1 text-[#F7F3EC] [overflow-wrap:anywhere]">{m.quota_reset_semantics}</div>
            <div className="text-[11px] text-[#A89688] mt-0.5 [overflow-wrap:anywhere]">
              Billing: {m.required_billing_payment_state}
            </div>
          </div>
          <div className="min-w-0 border border-[#3F2E27] bg-[#1A110E] p-3 rounded-sm">
            <div className="text-[10px] font-mono uppercase tracking-wider text-[#8F7B70]">
              Repository Model
            </div>
            <div className="mt-1 font-mono text-[#F7F3EC] [overflow-wrap:anywhere]">{m.repository_model}</div>
            <div className="text-[11px] text-[#A89688] mt-0.5 [overflow-wrap:anywhere]">
              Visibility: {m.public_private_restrictions}
            </div>
          </div>
          <div className="min-w-0 border border-[#3F2E27] bg-[#1A110E] p-3 rounded-sm">
            <div className="text-[10px] font-mono uppercase tracking-wider text-[#8F7B70]">
              CI / Execution Model
            </div>
            <div className="mt-1 font-mono text-[#F7F3EC] [overflow-wrap:anywhere]">{m.ci_cd_execution_model}</div>
            <div className="text-[11px] text-[#A89688] mt-0.5 [overflow-wrap:anywhere]">
              Auth: {m.auth_method}
            </div>
          </div>
        </section>

        <section className="border border-[#3F2E27] bg-[#1A110E] p-3.5 rounded-sm space-y-2">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[#A89688]">
            Supported Capabilities ({m.capabilities.length})
          </div>
          <div className="space-y-1.5">
            {m.capabilities.map((cap) => {
              const contract = m.capability_contracts?.[cap] || {};
              return (
                <div
                  key={cap}
                  className="bg-[#140D0B] border border-[#2E211C] p-2.5 rounded-sm space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#F7F3EC]">
                      {CAPABILITY_LABELS[cap] || cap}
                    </span>
                    <span className="font-mono text-[11px] text-[#DF6B3B]">{cap}</span>
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[#A89688] font-mono">
                    {Object.entries(contract).map(([k, v]) => (
                      <span key={k} className="[overflow-wrap:anywhere]">
                        <span className="text-[#8F7B70]">{k}=</span>
                        {JSON.stringify(v)}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="border border-[#3F2E27] bg-[#1A110E] p-3.5 rounded-sm space-y-2">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[#A89688]">
            Runtime &amp; Limits
          </div>
          <dl className="grid grid-cols-1 gap-1.5 text-[11px]">
            <div className="flex justify-between gap-3 border-b border-[#2E211C] pb-1">
              <dt className="text-[#8F7B70] shrink-0">Runtimes</dt>
              <dd className="min-w-0 text-[#D8CFC2] font-mono text-right [overflow-wrap:anywhere]">
                {m.compute_runtime_environments.join(', ') || 'none'}
              </dd>
            </div>
            <div className="flex justify-between gap-3 border-b border-[#2E211C] pb-1">
              <dt className="text-[#8F7B70] shrink-0">Source Integrations</dt>
              <dd className="min-w-0 text-[#D8CFC2] font-mono text-right [overflow-wrap:anywhere]">
                {m.source_integrations.join(', ') || 'none'}
              </dd>
            </div>
            <div className="flex justify-between gap-3 border-b border-[#2E211C] pb-1">
              <dt className="text-[#8F7B70] shrink-0">Usage Source</dt>
              <dd className="min-w-0 text-[#D8CFC2] font-mono text-right [overflow-wrap:anywhere]">
                {m.usage_api_source}
              </dd>
            </div>
            <div className="flex justify-between gap-3 border-b border-[#2E211C] pb-1">
              <dt className="text-[#8F7B70] shrink-0">Freshness Policy</dt>
              <dd className="min-w-0 text-[#D8CFC2] font-mono text-right [overflow-wrap:anywhere]">
                max_age={m.usage_freshness_rule.max_age_seconds}s ·{' '}
                {m.usage_freshness_rule.unknown_policy}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#8F7B70] shrink-0">Artifacts</dt>
              <dd className="min-w-0 text-[#D8CFC2] text-right [overflow-wrap:anywhere]">
                {m.artifact_storage_behavior}
              </dd>
            </div>
          </dl>
        </section>

        {m.unsupported_operations.length > 0 && (
          <section className="border border-[#4A2B22] bg-[#211310] p-3.5 rounded-sm space-y-1.5">
            <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-[#FF9A7B]">
              <ShieldAlert className="w-3.5 h-3.5" />
              Explicitly Unsupported Operations
            </div>
            <div className="text-[11px] font-mono text-[#E8C8BD]">
              {m.unsupported_operations.join(', ')}
            </div>
          </section>
        )}

        <div className="pt-1">
          <a
            href={m.ui.apiKeyUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-xs text-[#DF6B3B] hover:underline"
          >
            {m.ui.apiKeyLinkLabel}
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      </div>
    </div>
  </div>
  );
}
