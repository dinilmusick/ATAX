import React, { useMemo, useState } from 'react';
import { GitFork, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import type { BackupEndpoint, BackupPolicyRecord, ProviderAccountSummary } from '../../types/substrate';

const REPO_HOST_PROVIDERS = new Set(['github', 'gitlab', 'bitbucket', 'azure_devops']);

interface RepositoryBackupPanelProps {
  authenticated: boolean;
  accounts: ProviderAccountSummary[];
  policies: BackupPolicyRecord[];
  loading: boolean;
  onRefresh: () => Promise<void>;
  onSavePolicy: (policy: Record<string, unknown>) => Promise<void>;
  onSyncPolicy: (policyId: string) => Promise<Record<string, unknown>>;
  onDeletePolicy: (policyId: string) => Promise<void>;
}

export function RepositoryBackupPanel({
  authenticated,
  accounts,
  policies,
  loading,
  onRefresh,
  onSavePolicy,
  onSyncPolicy,
  onDeletePolicy,
}: RepositoryBackupPanelProps) {
  const repoAccounts = useMemo(
    () => accounts.filter((a) => REPO_HOST_PROVIDERS.has(a.provider)),
    [accounts]
  );

  const [name, setName] = useState('Primary Source Backup');
  const [srcProvider, setSrcProvider] = useState('github');
  const [srcAlias, setSrcAlias] = useState('PRIMARY');
  const [srcRepo, setSrcRepo] = useState('');
  const [srcBranch, setSrcBranch] = useState('main');
  const [srcVisibility, setSrcVisibility] = useState<'private' | 'public'>('private');

  const [destinations, setDestinations] = useState<BackupEndpoint[]>([
    {
      provider: 'gitlab',
      alias: 'PRIMARY',
      repository: '',
      branch: 'main',
      visibility: 'private',
      executionSourceAllowed: false,
    },
  ]);

  const [syncMode, setSyncMode] = useState<'manual' | 'scheduled_poll' | 'webhook_verified'>('manual');
  const [visibilityPolicy, setVisibilityPolicy] = useState<'private_only' | 'match_source' | 'allow_public'>('private_only');
  const [conflictPolicy, setConflictPolicy] = useState<'fail_on_conflict' | 'source_wins' | 'manual_review'>('fail_on_conflict');
  const [submitting, setSubmitting] = useState(false);
  const [busyPolicyId, setBusyPolicyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const [syncOutputs, setSyncOutputs] = useState<Record<string, Record<string, unknown>>>({});

  const addDestination = () => {
    setDestinations((prev) => [
      ...prev,
      {
        provider: 'bitbucket',
        alias: 'PRIMARY',
        repository: '',
        branch: 'main',
        visibility: 'private',
        executionSourceAllowed: false,
      },
    ]);
  };

  const removeDestination = (idx: number) => {
    setDestinations((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    setFeedback(null);
    if (!srcRepo.trim()) {
      setFeedback({ kind: 'error', message: 'Canonical source repository identifier is required.' });
      return;
    }
    setSubmitting(true);
    try {
      await onSavePolicy({
        name: name.trim() || 'Repository Backup Policy',
        enabled: true,
        source: {
          provider: srcProvider,
          alias: srcAlias.trim().toUpperCase() || 'PRIMARY',
          repository: srcRepo.trim(),
          branch: srcBranch.trim() || 'main',
          visibility: srcVisibility,
        },
        destinations: destinations
          .filter((d) => d.repository.trim())
          .map((d) => ({
            ...d,
            alias: d.alias.trim().toUpperCase() || 'PRIMARY',
            repository: d.repository.trim(),
            branch: d.branch?.trim() || srcBranch.trim() || 'main',
            executionSourceAllowed: false,
          })),
        syncMode,
        visibilityPolicy,
        conflictPolicy,
        refs: [srcBranch.trim() || 'main'],
      });
      setFeedback({ kind: 'success', message: 'Backup policy saved with canonical source locked.' });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Unable to save backup policy.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSync = async (id: string) => {
    setBusyPolicyId(id);
    setFeedback(null);
    try {
      const result = await onSyncPolicy(id);
      setSyncOutputs((prev) => ({ ...prev, [id]: result }));
      setFeedback({
        kind: result.ok ? 'success' : 'error',
        message: result.ok
          ? 'Backup verification completed.'
          : 'Backup sync completed with conflicts or warnings.',
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Backup sync failed.',
      });
    } finally {
      setBusyPolicyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <section className="border border-[#3F2E27] bg-[#1A110E] p-4 rounded-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-[#F7F3EC]">
              <GitFork className="w-4 h-4 text-[#DF6B3B]" />
              Independent Repository Backup &amp; Mirroring (1 Source → 0..N Destinations)
            </div>
            <p className="text-xs text-[#A89688] mt-1 max-w-3xl">
              Mirrors are strictly passive safety backups and never serve as canonical execution or CI/CD sources.
              Only repository-capable hosts (GitHub, GitLab, Bitbucket, Azure Repos) are allowed; CI-only services (CircleCI) and Cloud Shell are rejected.
            </p>
          </div>
          {authenticated && (
            <button
              type="button"
              onClick={() => void onRefresh()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs border border-[#3F2E27] text-[#D8CFC2] rounded-sm"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          )}
        </div>
      </section>

      {!authenticated ? (
        <div className="border border-[#3F2E27] bg-[#1A110E] p-4 rounded-sm text-xs text-[#A89688]">
          Unlock the instance passkey above to configure or execute repository backup policies.
        </div>
      ) : (
        <>
          <form onSubmit={handleSave} className="border border-[#3F2E27] bg-[#1A110E] p-4 rounded-sm space-y-4">
            <div className="grid md:grid-cols-3 gap-3 text-xs text-[#B9AA9D]">
              <label>
                Policy Name
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="mt-1 w-full px-3 py-2 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm"
                />
              </label>
              <label>
                Visibility Policy
                <select
                  value={visibilityPolicy}
                  onChange={(e) => setVisibilityPolicy(e.target.value as typeof visibilityPolicy)}
                  className="mt-1 w-full px-3 py-2 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm"
                >
                  <option value="private_only">private_only (never leak private to public)</option>
                  <option value="match_source">match_source</option>
                  <option value="allow_public">allow_public</option>
                </select>
              </label>
              <label>
                Conflict Policy
                <select
                  value={conflictPolicy}
                  onChange={(e) => setConflictPolicy(e.target.value as typeof conflictPolicy)}
                  className="mt-1 w-full px-3 py-2 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm"
                >
                  <option value="fail_on_conflict">fail_on_conflict (safe default)</option>
                  <option value="source_wins">source_wins (canonical authoritative)</option>
                  <option value="manual_review">manual_review</option>
                </select>
              </label>
            </div>

            <div className="border border-[#3F2E27] bg-[#160E0C] p-3 rounded-sm space-y-2">
              <div className="text-[11px] font-mono uppercase tracking-wider text-[#DF6B3B]">
                Canonical Source (Authoritative = 1)
              </div>
              <div className="grid md:grid-cols-5 gap-2.5 text-xs text-[#B9AA9D]">
                <label>
                  Provider
                  <select
                    value={srcProvider}
                    onChange={(e) => setSrcProvider(e.target.value)}
                    className="mt-1 w-full px-2.5 py-1.5 border border-[#4A362D] bg-[#1A110E] text-[#F7F3EC] rounded-sm"
                  >
                    <option value="github">github</option>
                    <option value="gitlab">gitlab</option>
                    <option value="bitbucket">bitbucket</option>
                    <option value="azure_devops">azure_devops</option>
                  </select>
                </label>
                <label>
                  Account Alias
                  <input
                    value={srcAlias}
                    onChange={(e) => setSrcAlias(e.target.value)}
                    list="repo-account-aliases"
                    className="mt-1 w-full px-2.5 py-1.5 border border-[#4A362D] bg-[#1A110E] text-[#F7F3EC] rounded-sm font-mono"
                  />
                </label>
                <label className="md:col-span-2">
                  Repository (owner/repo or org/project/repo)
                  <input
                    value={srcRepo}
                    onChange={(e) => setSrcRepo(e.target.value)}
                    placeholder="owner/app-core"
                    className="mt-1 w-full px-2.5 py-1.5 border border-[#4A362D] bg-[#1A110E] text-[#F7F3EC] rounded-sm font-mono"
                  />
                </label>
                <label>
                  Visibility / Branch
                  <div className="mt-1 flex gap-1.5">
                    <select
                      value={srcVisibility}
                      onChange={(e) => setSrcVisibility(e.target.value as 'private' | 'public')}
                      className="w-1/2 px-2 py-1.5 border border-[#4A362D] bg-[#1A110E] text-[#F7F3EC] rounded-sm"
                    >
                      <option value="private">private</option>
                      <option value="public">public</option>
                    </select>
                    <input
                      value={srcBranch}
                      onChange={(e) => setSrcBranch(e.target.value)}
                      placeholder="main"
                      className="w-1/2 px-2 py-1.5 border border-[#4A362D] bg-[#1A110E] text-[#F7F3EC] rounded-sm font-mono"
                    />
                  </div>
                </label>
              </div>
              <datalist id="repo-account-aliases">
                {repoAccounts.map((a) => (
                  <option key={`${a.provider}:${a.alias}`} value={a.alias}>
                    {a.provider} / {a.alias}
                  </option>
                ))}
              </datalist>
            </div>

            <div className="border border-[#3F2E27] bg-[#160E0C] p-3 rounded-sm space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="text-[11px] font-mono uppercase tracking-wider text-[#A89688]">
                  Backup Destinations (0..N · executionSourceAllowed = false)
                </div>
                <button
                  type="button"
                  onClick={addDestination}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] border border-[#4A362D] text-[#D8CFC2] rounded-sm"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Destination
                </button>
              </div>

              {destinations.map((dest, idx) => (
                <div key={idx} className="grid md:grid-cols-6 gap-2 text-xs text-[#B9AA9D] items-end">
                  <label>
                    Provider
                    <select
                      value={dest.provider}
                      onChange={(e) =>
                        setDestinations((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, provider: e.target.value } : item))
                        )
                      }
                      className="mt-1 w-full px-2 py-1.5 border border-[#4A362D] bg-[#1A110E] text-[#F7F3EC] rounded-sm"
                    >
                      <option value="gitlab">gitlab</option>
                      <option value="bitbucket">bitbucket</option>
                      <option value="azure_devops">azure_devops</option>
                      <option value="github">github</option>
                    </select>
                  </label>
                  <label>
                    Alias
                    <input
                      value={dest.alias}
                      onChange={(e) =>
                        setDestinations((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, alias: e.target.value } : item))
                        )
                      }
                      className="mt-1 w-full px-2 py-1.5 border border-[#4A362D] bg-[#1A110E] text-[#F7F3EC] rounded-sm font-mono"
                    />
                  </label>
                  <label className="md:col-span-2">
                    Destination Repository
                    <input
                      value={dest.repository}
                      onChange={(e) =>
                        setDestinations((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, repository: e.target.value } : item))
                        )
                      }
                      placeholder="owner/app-core-mirror"
                      className="mt-1 w-full px-2 py-1.5 border border-[#4A362D] bg-[#1A110E] text-[#F7F3EC] rounded-sm font-mono"
                    />
                  </label>
                  <label>
                    Visibility
                    <select
                      value={dest.visibility || 'private'}
                      onChange={(e) =>
                        setDestinations((prev) =>
                          prev.map((item, i) =>
                            i === idx
                              ? { ...item, visibility: e.target.value as 'private' | 'public' }
                              : item
                          )
                        )
                      }
                      className="mt-1 w-full px-2 py-1.5 border border-[#4A362D] bg-[#1A110E] text-[#F7F3EC] rounded-sm"
                    >
                      <option value="private">private</option>
                      <option value="public">public</option>
                    </select>
                  </label>
                  <button
                    type="button"
                    onClick={() => removeDestination(idx)}
                    className="px-2.5 py-1.5 text-[11px] border border-[#4A362D] text-[#FF9A7B] rounded-sm"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="text-xs text-[#B9AA9D] flex items-center gap-2">
                <span>Sync Mode:</span>
                <select
                  value={syncMode}
                  onChange={(e) => setSyncMode(e.target.value as typeof syncMode)}
                  className="px-2.5 py-1.5 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm"
                >
                  <option value="manual">manual</option>
                  <option value="scheduled_poll">scheduled_poll</option>
                  <option value="webhook_verified">webhook_verified</option>
                </select>
              </label>

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-[#C94A1B] text-white rounded-sm disabled:opacity-50"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                {submitting ? 'Saving...' : 'Save Backup Policy'}
              </button>
            </div>

            {feedback && (
              <div className={`text-xs ${feedback.kind === 'success' ? 'text-[#8CD48C]' : 'text-[#FF9A7B]'}`}>
                {feedback.message}
              </div>
            )}
          </form>

          <section className="border border-[#3F2E27] bg-[#1A110E] p-4 rounded-sm space-y-3">
            <div className="text-[11px] font-mono uppercase tracking-wider text-[#A89688]">
              Configured Backup Policies ({policies.length})
            </div>

            {policies.length === 0 ? (
              <div className="text-xs text-[#7D6C61]">No repository backup policies configured yet.</div>
            ) : (
              <div className="space-y-2.5">
                {policies.map((pol) => {
                  const latest = syncOutputs[pol.id] || pol.lastVerifiedState;
                  return (
                    <div key={pol.id} className="border border-[#3F2E27] bg-[#160E0C] p-3 rounded-sm space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <div className="text-xs font-semibold text-[#F7F3EC]">{pol.name}</div>
                          <div className="text-[11px] font-mono text-[#A89688] mt-0.5">
                            Source: {pol.source.provider}:{pol.source.alias}/{pol.source.repository} →{' '}
                            {pol.destinations.length} destination(s) · {pol.visibilityPolicy} · {pol.conflictPolicy}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busyPolicyId === pol.id}
                            onClick={() => void handleSync(pol.id)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] border border-[#4A362D] text-[#D8CFC2] rounded-sm disabled:opacity-50"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${busyPolicyId === pol.id ? 'animate-spin' : ''}`} />
                            Sync &amp; Verify
                          </button>
                          <button
                            type="button"
                            disabled={busyPolicyId === pol.id}
                            onClick={() => void onDeletePolicy(pol.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] border border-[#4A362D] text-[#FF9A7B] rounded-sm"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Delete
                          </button>
                        </div>
                      </div>
                      {latest && (
                        <div className="text-[11px] font-mono text-[#B9AA9D] bg-[#140D0B] border border-[#2E211C] p-2 rounded-sm">
                          {JSON.stringify(latest)}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
