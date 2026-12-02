import React, { useState } from 'react';
import { Activity, Play, RefreshCw, Route } from 'lucide-react';
import type {
  RoutingEvaluationResponse,
  RoutingExecutionRecord,
} from '../../types/substrate';

interface RouterConsolePanelProps {
  authenticated: boolean;
  executions: RoutingExecutionRecord[];
  loadingExecutions: boolean;
  onRefreshExecutions: () => Promise<void>;
  onEvaluate: (payload: Record<string, unknown>) => Promise<RoutingEvaluationResponse>;
  onExecute: (payload: Record<string, unknown>) => Promise<RoutingEvaluationResponse>;
}

export function RouterConsolePanel({
  authenticated,
  executions,
  loadingExecutions,
  onRefreshExecutions,
  onEvaluate,
  onExecute,
}: RouterConsolePanelProps) {
  const [kind, setKind] = useState<'ci_cd' | 'compute'>('ci_cd');
  const [capability, setCapability] = useState('ci_cd');
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [sourceProvider, setSourceProvider] = useState('github');
  const [runtime, setRuntime] = useState('node');
  const [os, setOs] = useState('linux');
  const [memoryMb, setMemoryMb] = useState('512');
  const [persistentStorageMb, setPersistentStorageMb] = useState('0');
  const [timeoutSeconds, setTimeoutSeconds] = useState('1800');
  const [localRuntimeAvailable, setLocalRuntimeAvailable] = useState(false);
  const [localRuntimeAuthorized, setLocalRuntimeAuthorized] = useState(false);
  const [localRuntimeSufficient, setLocalRuntimeSufficient] = useState(false);
  const [requireRemoteEvidence, setRequireRemoteEvidence] = useState(true);
  const [allowDirectPrivateGithubActions, setAllowDirectPrivateGithubActions] = useState(false);
  const [forceFmrl, setForceFmrl] = useState(false);

  const [evaluating, setEvaluating] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [evaluation, setEvaluation] = useState<RoutingEvaluationResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const buildPayload = () => ({
    kind,
    request: {
      capability: kind === 'ci_cd' ? 'ci_cd' : capability,
      visibility,
      sourceProvider,
      runtime,
      os,
      memoryMb: Number(memoryMb) || undefined,
      persistentStorageMb: Number(persistentStorageMb) || 0,
      timeoutSeconds: Number(timeoutSeconds) || undefined,
      persistenceRequired: Number(persistentStorageMb) > 0,
      localRuntimeAvailable,
      localRuntimeAuthorized,
      localRuntimeSufficient,
      requireRemoteEvidence,
      allowDirectPrivateGithubActions,
      forceFmrl,
    },
  });

  const handleEvaluate = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setEvaluating(true);
    try {
      const res = await onEvaluate(buildPayload());
      setEvaluation(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Routing evaluation failed.');
    } finally {
      setEvaluating(false);
    }
  };

  const handleExecute = async () => {
    setError(null);
    setExecuting(true);
    try {
      const res = await onExecute(buildPayload());
      setEvaluation(res);
      await onRefreshExecutions();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Routing execution failed.');
    } finally {
      setExecuting(false);
    }
  };

  return (
    <div className="space-y-4">
      <section className="border border-[#3F2E27] bg-[#1A110E] p-4 rounded-sm space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#F7F3EC]">
            <Route className="w-4 h-4 text-[#DF6B3B]" />
            Capacity Gravity CI/CD &amp; Compute Router
          </div>
          {authenticated && (
            <button
              type="button"
              aria-label="Refresh execution log"
              title="Refresh Log"
              onClick={() => void onRefreshExecutions()}
              className="p-2 border border-[#3F2E27] text-[#D8CFC2] rounded-sm cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingExecutions ? 'animate-spin' : ''}`} />
            </button>
          )}
        </div>
        <div className="grid sm:grid-cols-4 gap-2 pt-1 text-[11px] font-mono">
          <div className="border border-[#2E211C] bg-[#140D0B] px-2.5 py-2 rounded-sm text-[#D8CFC2]">
            1. Tier A · local_runtime
          </div>
          <div className="border border-[#2E211C] bg-[#140D0B] px-2.5 py-2 rounded-sm text-[#D8CFC2]">
            2. Tier B · external CI
          </div>
          <div className="border border-[#2E211C] bg-[#140D0B] px-2.5 py-2 rounded-sm text-[#D8CFC2]">
            3. Tier C · GitHub Actions
          </div>
          <div className="border border-[#4A2B22] bg-[#211310] px-2.5 py-2 rounded-sm text-[#FF9A7B]">
            4. Tier D · FMRL last resort
          </div>
        </div>
      </section>

      {!authenticated ? (
        <div className="border border-[#3F2E27] bg-[#1A110E] p-4 rounded-sm text-xs text-[#A89688]">
          Unlock the instance passkey above to run live capacity gravity routing evaluations against registered accounts.
        </div>
      ) : (
        <>
          <form onSubmit={handleEvaluate} className="border border-[#3F2E27] bg-[#1A110E] p-4 rounded-sm space-y-3.5">
            <div className="grid md:grid-cols-4 gap-3 text-xs text-[#B9AA9D]">
              <label>
                Router Mode
                <select
                  value={kind}
                  onChange={(e) => {
                    const next = e.target.value as 'ci_cd' | 'compute';
                    setKind(next);
                    if (next === 'ci_cd') setCapability('ci_cd');
                    else if (capability === 'ci_cd') setCapability('compute');
                  }}
                  className="mt-1 w-full px-2.5 py-2 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm"
                >
                  <option value="ci_cd">CI / CD Router (Tiers A → B → C → D)</option>
                  <option value="compute">Compute / Runtime Gravity</option>
                </select>
              </label>

              {kind === 'compute' ? (
                <label>
                  Target Capability
                  <select
                    value={capability}
                    onChange={(e) => setCapability(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm"
                  >
                    <option value="compute">compute</option>
                    <option value="containers">containers</option>
                    <option value="deploy">deploy</option>
                    <option value="functions">functions</option>
                    <option value="cloud_shell">cloud_shell</option>
                    <option value="vm">vm</option>
                    <option value="inference">inference</option>
                  </select>
                </label>
              ) : (
                <label>
                  Source Host
                  <select
                    value={sourceProvider}
                    onChange={(e) => setSourceProvider(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm"
                  >
                    <option value="github">github</option>
                    <option value="gitlab">gitlab</option>
                    <option value="bitbucket">bitbucket</option>
                    <option value="azure_devops">azure_devops</option>
                  </select>
                </label>
              )}

              <label>
                Repository Visibility
                <select
                  value={visibility}
                  onChange={(e) => setVisibility(e.target.value as 'private' | 'public')}
                  className="mt-1 w-full px-2.5 py-2 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm"
                >
                  <option value="private">private</option>
                  <option value="public">public</option>
                </select>
              </label>

              <label>
                Runtime / OS
                <div className="mt-1 flex gap-1.5">
                  <input
                    value={runtime}
                    onChange={(e) => setRuntime(e.target.value)}
                    placeholder="node"
                    className="w-1/2 px-2 py-2 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm font-mono"
                  />
                  <input
                    value={os}
                    onChange={(e) => setOs(e.target.value)}
                    placeholder="linux"
                    className="w-1/2 px-2 py-2 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm font-mono"
                  />
                </div>
              </label>

              <label>
                Memory (MB)
                <input
                  value={memoryMb}
                  onChange={(e) => setMemoryMb(e.target.value)}
                  className="mt-1 w-full px-2.5 py-2 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm font-mono tabular-nums"
                />
              </label>

              <label>
                Persistent Storage (MB)
                <input
                  value={persistentStorageMb}
                  onChange={(e) => setPersistentStorageMb(e.target.value)}
                  className="mt-1 w-full px-2.5 py-2 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm font-mono tabular-nums"
                />
              </label>

              <label>
                Timeout (seconds)
                <input
                  value={timeoutSeconds}
                  onChange={(e) => setTimeoutSeconds(e.target.value)}
                  className="mt-1 w-full px-2.5 py-2 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm font-mono tabular-nums"
                />
              </label>
            </div>

            {kind === 'ci_cd' && (
              <div className="grid sm:grid-cols-3 gap-2 pt-1 text-xs text-[#D8CFC2]">
                <label className="flex items-center gap-2 border border-[#2E211C] bg-[#160E0C] px-2.5 py-2 rounded-sm">
                  <input
                    type="checkbox"
                    checked={localRuntimeAvailable && localRuntimeAuthorized && localRuntimeSufficient}
                    onChange={(e) => {
                      const v = e.target.checked;
                      setLocalRuntimeAvailable(v);
                      setLocalRuntimeAuthorized(v);
                      setLocalRuntimeSufficient(v);
                    }}
                  />
                  <span>Local runtime available &amp; sufficient</span>
                </label>
                <label className="flex items-center gap-2 border border-[#2E211C] bg-[#160E0C] px-2.5 py-2 rounded-sm">
                  <input
                    type="checkbox"
                    checked={requireRemoteEvidence}
                    onChange={(e) => setRequireRemoteEvidence(e.target.checked)}
                  />
                  <span>Require remote CI evidence</span>
                </label>
                <label className="flex items-center gap-2 border border-[#2E211C] bg-[#160E0C] px-2.5 py-2 rounded-sm">
                  <input
                    type="checkbox"
                    checked={forceFmrl}
                    onChange={(e) => setForceFmrl(e.target.checked)}
                  />
                  <span>Force FMRL last-resort path</span>
                </label>
                <label className="flex items-center gap-2 border border-[#2E211C] bg-[#160E0C] px-2.5 py-2 rounded-sm sm:col-span-3">
                  <input
                    type="checkbox"
                    checked={allowDirectPrivateGithubActions}
                    onChange={(e) => setAllowDirectPrivateGithubActions(e.target.checked)}
                  />
                  <span>Allow direct GitHub Actions on private repositories (disabled by default)</span>
                </label>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="submit"
                disabled={evaluating}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-[#C94A1B] text-white rounded-sm disabled:opacity-50"
              >
                <Activity className="w-3.5 h-3.5" />
                {evaluating ? 'Evaluating...' : 'Evaluate Gravity Routing'}
              </button>
              <button
                type="button"
                disabled={executing}
                onClick={() => void handleExecute()}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium border border-[#4A362D] bg-[#211613] text-[#F7F3EC] hover:border-[#DF6B3B] rounded-sm disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5 text-[#DF6B3B]" />
                {executing ? 'Recording...' : 'Record Routing Plan'}
              </button>
            </div>

            {error && <div className="text-xs text-[#FF9A7B]">{error}</div>}
          </form>

          {evaluation && (
            <section className="border border-[#3F2E27] bg-[#1A110E] p-4 rounded-sm space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] font-mono uppercase tracking-wider text-[#A89688]">
                    Routing Decision
                  </div>
                  <div className="mt-0.5 text-sm font-semibold text-[#F7F3EC]">
                    {evaluation.tier || evaluation.capability} —{' '}
                    {evaluation.selected?.provider || 'none'}
                    {evaluation.selected?.alias ? ` / ${evaluation.selected.alias}` : ''}
                  </div>
                </div>
                {evaluation.selected?.weight !== undefined && (
                  <span className="font-mono text-xs px-2.5 py-1 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm tabular-nums">
                    weight = {evaluation.selected.weight}
                  </span>
                )}
              </div>

              <div className="text-xs text-[#B9AA9D]">
                {evaluation.reason || evaluation.selected?.reason || 'Evaluated across all registered accounts.'}
              </div>

              <div className="overflow-x-auto border border-[#2E211C] rounded-sm">
                <table className="w-full text-left text-[11px] font-mono">
                  <thead className="bg-[#211613] text-[#A89688] border-b border-[#2E211C]">
                    <tr>
                      <th className="px-3 py-2">Provider / Alias</th>
                      <th className="px-3 py-2">Eligibility</th>
                      <th className="px-3 py-2">Native Remaining</th>
                      <th className="px-3 py-2">Confidence</th>
                      <th className="px-3 py-2">Weight</th>
                      <th className="px-3 py-2">Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#261B17] bg-[#160E0C]">
                    {evaluation.candidates.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-3 py-3 text-[#7D6C61]">
                          No registered accounts evaluated for this capability.
                        </td>
                      </tr>
                    ) : (
                      evaluation.candidates.map((c) => (
                        <tr key={`${c.provider}:${c.alias}`}>
                          <td className="px-3 py-2 text-[#F7F3EC] whitespace-nowrap">
                            {c.provider} / {c.alias}
                          </td>
                          <td
                            className={`px-3 py-2 whitespace-nowrap ${
                              c.eligible ? 'text-[#8CD48C]' : 'text-[#FF9A7B]'
                            }`}
                          >
                            {c.eligible ? 'ELIGIBLE' : 'INELIGIBLE'}
                          </td>
                          <td className="px-3 py-2 text-[#D8CFC2] tabular-nums whitespace-nowrap">
                            {c.remaining_native_quota !== null
                              ? `${c.remaining_native_quota}${
                                  c.quota_total !== null ? ` / ${c.quota_total}` : ''
                                } ${c.unit}`
                              : `unavailable (${c.unit})`}
                          </td>
                          <td className="px-3 py-2 text-[#A89688] whitespace-nowrap">{c.confidence}</td>
                          <td className="px-3 py-2 text-[#F7F3EC] tabular-nums">{c.weight}</td>
                          <td className="px-3 py-2 text-[#B9AA9D]">{c.reason}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section className="border border-[#3F2E27] bg-[#1A110E] p-4 rounded-sm space-y-2.5">
            <div className="text-[11px] font-mono uppercase tracking-wider text-[#A89688]">
              Recent Routing Decisions &amp; Executions ({executions.length})
            </div>
            {executions.length === 0 ? (
              <div className="text-xs text-[#7D6C61]">No recorded routing executions yet.</div>
            ) : (
              <div className="space-y-1.5">
                {executions.map((ex) => (
                  <div
                    key={ex.id}
                    className="flex flex-wrap items-center justify-between gap-2 border border-[#2E211C] bg-[#160E0C] px-3 py-2 rounded-sm text-[11px] font-mono"
                  >
                    <span className="text-[#F7F3EC]">
                      {ex.tier} · {ex.provider}/{ex.alias} ({ex.capability})
                    </span>
                    <span className="text-[#A89688]">
                      status={ex.status} · w={ex.weight ?? 0}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
