import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  FolderGit2,
  Globe,
  Loader2,
  Plus,
  Save,
  Server,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { StatusLed } from './StatusLed';
import { Button } from './ui/Button';
import { SelectInput, Surface, TextInput } from './ui/Surface';
import type {
  CapabilityEndpointRecord,
  CapabilityExecutionKind,
  CapabilityRecord,
} from '../types/substrate';
import {
  createEmptyCapabilityRecord,
  slugifyCapabilityText,
} from '../utils/capabilityOverlay';
import {
  compressToCavemanSkillMd,
  countMarkdownWords,
  DEFINITION_ENDPOINT_SLUG,
  MAX_ENDPOINT_MARKDOWN_WORDS,
  validateCapabilityEndpoint,
} from '../../shared/capability-endpoints.mjs';

interface CapabilityDetailsModalProps {
  mode: 'create' | 'edit';
  initialCapability?: CapabilityRecord | null;
  embedded?: boolean;
  onClose: () => void;
  onSaved: (saved: CapabilityRecord) => void;
  onDeleted?: (deletedId: string) => void;
}

const EXECUTION_KIND_OPTIONS: Array<{
  kind: CapabilityExecutionKind;
  label: string;
  badge: string;
  hint: string;
}> = [
  { kind: 'none', label: 'Skill Only', badge: 'SKILL', hint: 'Instructions only' },
  { kind: 'script', label: 'Script', badge: 'SCRIPT', hint: 'Single script function' },
  { kind: 'repo', label: 'Repository', badge: 'REPO', hint: 'Single repo operation' },
  { kind: 'api', label: 'API Endpoint', badge: 'API', hint: 'Single HTTP request' },
  { kind: 'mcp', label: 'MCP Endpoint', badge: 'MCP', hint: 'Single MCP tool' },
];

const EXECUTION_BADGE_MAP: Record<CapabilityExecutionKind, string> = {
  none: 'SKILL',
  script: 'SCRIPT',
  repo: 'REPO',
  api: 'API',
  mcp: 'MCP',
};

function ExecutionKindIcon({
  kind,
  className = 'w-3.5 h-3.5',
}: {
  kind: CapabilityExecutionKind;
  className?: string;
}) {
  switch (kind) {
    case 'script':
      return <Terminal className={className} />;
    case 'repo':
      return <FolderGit2 className={className} />;
    case 'api':
      return <Globe className={className} />;
    case 'mcp':
      return <Server className={className} />;
    default:
      return <BookOpen className={className} />;
  }
}

function resolveEndpointKind(ep: CapabilityEndpointRecord): CapabilityExecutionKind {
  if (ep.executionKind) return ep.executionKind;
  return ep.urlTemplate ? 'api' : 'none';
}

function deriveSummaryFromSkillMd(skillMd: string, fallback = ''): string {
  const lines = skillMd
    .split('\n')
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .filter(Boolean);
  const candidate = lines.find((line) => !/^use:$/i.test(line)) || lines[0] || fallback;
  return candidate.replace(/^USE:\s*/i, '').trim().slice(0, 220);
}

interface EndpointDraft {
  editingSlug: string | null; // null = creating new endpoint
  id: string;
  name: string;
  slug: string;
  slugTouched: boolean;
  skillMd: string;
  rulesMd: string;
  showRules: boolean;
  executionKind: CapabilityExecutionKind;
  // script
  scriptEntrypoint: string;
  scriptLanguage: string;
  scriptFunction: string;
  // repo
  repoOriginUrl: string;
  repoBranch: string;
  repoOperation: string;
  // api
  apiMethod: string;
  apiUrlTemplate: string;
  apiAuthRef: string;
  apiSideEffect: string;
  // mcp
  mcpServerUri: string;
  mcpToolName: string;
  mcpTransport: string;
  mcpAuthRef: string;
}

function createBlankEndpointDraft(): EndpointDraft {
  return {
    editingSlug: null,
    id: `ep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: '',
    slug: '',
    slugTouched: false,
    skillMd: '',
    rulesMd: '',
    showRules: false,
    executionKind: 'none',
    scriptEntrypoint: '',
    scriptLanguage: 'node',
    scriptFunction: '',
    repoOriginUrl: '',
    repoBranch: 'main',
    repoOperation: '',
    apiMethod: 'GET',
    apiUrlTemplate: '',
    apiAuthRef: '',
    apiSideEffect: 'read',
    mcpServerUri: '',
    mcpToolName: '',
    mcpTransport: 'streamable-http',
    mcpAuthRef: '',
  };
}

function createDraftFromEndpoint(ep: CapabilityEndpointRecord): EndpointDraft {
  const kind = resolveEndpointKind(ep);
  const target = (ep.executionTarget && typeof ep.executionTarget === 'object'
    ? ep.executionTarget
    : {}) as Record<string, unknown>;
  const str = (val: unknown, fallback = '') => (typeof val === 'string' ? val : fallback);

  return {
    editingSlug: ep.slug,
    id: ep.id || `ep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: ep.name || '',
    slug: ep.slug || '',
    slugTouched: true,
    skillMd: ep.skillMd || ep.description || '',
    rulesMd: ep.rulesMd || '',
    showRules: Boolean(ep.rulesMd && ep.rulesMd.trim()),
    executionKind: kind,
    scriptEntrypoint: str(target.entrypoint || target.path),
    scriptLanguage: str(target.language, 'node'),
    scriptFunction: str(target.function_name || target.functionName),
    repoOriginUrl: str(target.origin_url || target.repository),
    repoBranch: str(target.branch, 'main'),
    repoOperation: str(target.operation_slug || target.operationSlug || target.function_name),
    apiMethod: str(target.method || ep.method, 'GET').toUpperCase(),
    apiUrlTemplate: str(target.url_template || ep.urlTemplate),
    apiAuthRef: str(target.auth_reference || ep.authReference),
    apiSideEffect: str(target.side_effect || ep.sideEffect, 'read'),
    mcpServerUri: str(target.server_uri || target.serverUri),
    mcpToolName: str(target.tool_name || target.toolName),
    mcpTransport: str(target.transport, 'streamable-http'),
    mcpAuthRef: str(target.auth_reference || ep.authReference),
  };
}

export function CapabilityDetailsModal({
  mode,
  initialCapability,
  embedded = false,
  onClose,
  onSaved,
  onDeleted,
}: CapabilityDetailsModalProps) {
  const [name, setName] = useState(initialCapability?.name || '');
  const [slug, setSlug] = useState(initialCapability?.slug || '');
  const [slugTouched, setSlugTouched] = useState(mode === 'edit');
  const [status, setStatus] = useState(initialCapability?.status || 'active');

  const existingDef =
    initialCapability?.definitionEndpoint ||
    (initialCapability?.endpoints || []).find(
      (e) => e.endpointRole === 'definition' || e.slug === DEFINITION_ENDPOINT_SLUG
    );

  const [defSkillMd, setDefSkillMd] = useState<string>(
    existingDef?.skillMd ||
      (initialCapability
        ? compressToCavemanSkillMd(initialCapability.name, initialCapability.description)
        : '')
  );
  const [defRulesMd, setDefRulesMd] = useState<string>(existingDef?.rulesMd || '');
  const [showDefRules, setShowDefRules] = useState<boolean>(
    Boolean(existingDef?.rulesMd && existingDef.rulesMd.trim())
  );

  const [actionEndpoints, setActionEndpoints] = useState<CapabilityEndpointRecord[]>(() =>
    (initialCapability?.endpoints || []).filter(
      (e) => e.endpointRole !== 'definition' && e.slug !== DEFINITION_ENDPOINT_SLUG
    )
  );

  const [endpointDraft, setEndpointDraft] = useState<EndpointDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (endpointDraft) {
          setEndpointDraft(null);
          setError(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, endpointDraft]);

  const handleNameChange = (nextName: string) => {
    setName(nextName);
    if (!slugTouched) {
      setSlug(slugifyCapabilityText(nextName));
    }
  };

  const updateDraft = (patch: Partial<EndpointDraft>) => {
    setEndpointDraft((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const handleOpenNewEndpoint = () => {
    setError(null);
    setEndpointDraft(createBlankEndpointDraft());
  };

  const handleOpenEditEndpoint = (ep: CapabilityEndpointRecord) => {
    setError(null);
    setEndpointDraft(createDraftFromEndpoint(ep));
  };

  const handleCommitEndpointDraft = () => {
    if (!endpointDraft) return;
    setError(null);
    const cleanName = endpointDraft.name.trim();
    if (!cleanName) {
      setError('Endpoint name is required.');
      return;
    }
    const cleanSlug = slugifyCapabilityText(endpointDraft.slug.trim() || cleanName);
    if (cleanSlug === DEFINITION_ENDPOINT_SLUG) {
      setError(`Slug "${DEFINITION_ENDPOINT_SLUG}" is reserved for the capability definition.`);
      return;
    }

    let executionTarget: Record<string, unknown> = {};
    if (endpointDraft.executionKind === 'script') {
      executionTarget = {
        entrypoint: endpointDraft.scriptEntrypoint.trim(),
        language: endpointDraft.scriptLanguage.trim() || 'node',
        ...(endpointDraft.scriptFunction.trim()
          ? { function_name: endpointDraft.scriptFunction.trim() }
          : {}),
      };
    } else if (endpointDraft.executionKind === 'repo') {
      executionTarget = {
        origin_url: endpointDraft.repoOriginUrl.trim(),
        branch: endpointDraft.repoBranch.trim() || 'main',
        ...(endpointDraft.repoOperation.trim()
          ? { operation_slug: endpointDraft.repoOperation.trim() }
          : {}),
      };
    } else if (endpointDraft.executionKind === 'api') {
      executionTarget = {
        method: endpointDraft.apiMethod,
        url_template: endpointDraft.apiUrlTemplate.trim(),
        ...(endpointDraft.apiAuthRef.trim()
          ? { auth_reference: endpointDraft.apiAuthRef.trim() }
          : {}),
        side_effect: endpointDraft.apiSideEffect,
        idempotent:
          endpointDraft.apiMethod === 'GET' ||
          endpointDraft.apiMethod === 'PUT' ||
          endpointDraft.apiMethod === 'DELETE',
        confirmation_required: endpointDraft.apiSideEffect === 'destructive',
      };
    } else if (endpointDraft.executionKind === 'mcp') {
      executionTarget = {
        server_uri: endpointDraft.mcpServerUri.trim(),
        tool_name: endpointDraft.mcpToolName.trim(),
        transport: endpointDraft.mcpTransport,
        ...(endpointDraft.mcpAuthRef.trim()
          ? { auth_reference: endpointDraft.mcpAuthRef.trim() }
          : {}),
      };
    }

    try {
      const validated = validateCapabilityEndpoint({
        id: endpointDraft.id,
        slug: cleanSlug,
        name: cleanName,
        endpointRole: 'action',
        skillMd: endpointDraft.skillMd.trim(),
        rulesMd: endpointDraft.rulesMd.trim() || null,
        executionKind: endpointDraft.executionKind,
        executionTarget,
      });

      setActionEndpoints((prev) => {
        const previousSlug = endpointDraft.editingSlug;
        const filtered = prev.filter(
          (item) => item.slug !== validated.slug && (!previousSlug || item.slug !== previousSlug)
        );
        if (previousSlug) {
          const oldIdx = prev.findIndex((item) => item.slug === previousSlug);
          if (oldIdx >= 0) {
            const next = [...filtered];
            next.splice(Math.min(oldIdx, next.length), 0, validated);
            return next;
          }
        }
        return [...filtered, validated];
      });
      setEndpointDraft(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid capability endpoint.');
    }
  };

  const handleRemoveEndpoint = (targetSlug: string) => {
    setActionEndpoints((prev) => prev.filter((item) => item.slug !== targetSlug));
    if (endpointDraft?.editingSlug === targetSlug) {
      setEndpointDraft(null);
    }
  };

  const handleSave = async () => {
    const cleanName = name.trim();
    if (!cleanName) {
      setError('Capability name is required.');
      return;
    }
    const cleanSlug = slugifyCapabilityText(slug || cleanName);
    const derivedDescription = deriveSummaryFromSkillMd(
      defSkillMd,
      initialCapability?.description || cleanName
    );
    const effectiveDefSkill =
      defSkillMd.trim() || compressToCavemanSkillMd(cleanName, derivedDescription);

    let validatedDef: CapabilityEndpointRecord;
    try {
      validatedDef = validateCapabilityEndpoint({
        id: existingDef?.id || `${initialCapability?.id || cleanSlug}:definition`,
        slug: DEFINITION_ENDPOINT_SLUG,
        name: `${cleanName} Definition`,
        endpointRole: 'definition',
        skillMd: effectiveDefSkill,
        rulesMd: defRulesMd.trim() || null,
        executionKind: 'none',
        executionTarget: {},
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid definition endpoint.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const allEndpoints = [validatedDef, ...actionEndpoints];
      const payload: Partial<CapabilityRecord> & {
        definition_skill_md?: string;
        definition_rules_md?: string | null;
      } = {
        ...(initialCapability || createEmptyCapabilityRecord({ name: cleanName, slug: cleanSlug })),
        name: cleanName,
        slug: cleanSlug,
        description: derivedDescription,
        status,
        definitionEndpoint: validatedDef,
        definition_skill_md: validatedDef.skillMd,
        definition_rules_md: validatedDef.rulesMd ?? null,
        endpoints: allEndpoints,
      };

      const url =
        mode === 'edit' && initialCapability
          ? `/api/substrate/capabilities/${encodeURIComponent(initialCapability.id)}`
          : '/api/substrate/capabilities';
      const method = mode === 'edit' ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as { capability?: CapabilityRecord; error?: string };
      if (!res.ok) {
        throw new Error(json.error || `Failed to save capability (HTTP ${res.status})`);
      }
      onSaved(json.capability || (payload as CapabilityRecord));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save capability.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!initialCapability) return;
    setDeleting(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/substrate/capabilities/${encodeURIComponent(initialCapability.id)}`,
        { method: 'DELETE' }
      );
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(json.error || `Failed to delete capability (HTTP ${res.status})`);
      }
      onDeleted?.(initialCapability.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete capability.');
    } finally {
      setDeleting(false);
    }
  };

  const defSkillWords = countMarkdownWords(defSkillMd);
  const defRulesWords = countMarkdownWords(defRulesMd);
  const epSkillWords = endpointDraft ? countMarkdownWords(endpointDraft.skillMd) : 0;
  const epRulesWords = endpointDraft ? countMarkdownWords(endpointDraft.rulesMd) : 0;

  const innerContent = (
    <div
      className={
        embedded
          ? 'flex flex-col h-full min-h-0 overflow-hidden bg-transparent text-white/90'
          : 'w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)]'
      }
    >
      {/* Header */}
      <div
        className={
          embedded
            ? 'flex items-center justify-between px-4 py-2.5 border-b border-white/[0.08]'
            : 'flex items-center justify-between px-5 py-3.5 border-b border-[var(--atax-theme-grid)]'
        }
      >
          <div className="flex items-center gap-2.5 min-w-0">
            {endpointDraft ? (
              <>
                <Button
                  variant="ghost"
                  size="iconSm"
                  aria-label="Back to capability"
                  title="Back to capability"
                  onClick={() => {
                    setEndpointDraft(null);
                    setError(null);
                  }}
                >
                  <ArrowLeft className="w-4 h-4" />
                </Button>
                <div className="min-w-0">
                  <div className="text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] truncate">
                    {name.trim() || 'Capability'} / Endpoint
                  </div>
                  <h3 className="atax-text-h2 text-[var(--atax-theme-text)] truncate">
                    {endpointDraft.editingSlug
                      ? endpointDraft.name || endpointDraft.editingSlug
                      : 'New Endpoint'}
                  </h3>
                </div>
              </>
            ) : (
              <>
                <StatusLed status={status === 'active' ? 'active' : 'blocked'} />
                <h3 className="atax-text-h2 text-[var(--atax-theme-text)] truncate">
                  {mode === 'create' ? 'New Capability' : name || 'Edit Capability'}
                </h3>
              </>
            )}
          </div>
          <Button variant="ghost" size="iconSm" aria-label="Close" onClick={onClose}>
            <X className="w-4 h-4" />
          </Button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {error && (
            <div
              role="alert"
              className="border border-red-500/60 bg-red-500/10 px-3.5 py-2.5 rounded-sm text-xs font-mono text-red-200"
            >
              {error}
            </div>
          )}

          {endpointDraft ? (
            /* Endpoint Editor Sub-View */
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                    Endpoint Name *
                  </label>
                  <TextInput
                    value={endpointDraft.name}
                    onChange={(e) => {
                      const nextName = e.target.value;
                      updateDraft({
                        name: nextName,
                        ...(!endpointDraft.slugTouched
                          ? { slug: slugifyCapabilityText(nextName) }
                          : {}),
                      });
                    }}
                    placeholder="e.g. Deploy Worker"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                    Endpoint Slug
                  </label>
                  <TextInput
                    value={endpointDraft.slug}
                    onChange={(e) =>
                      updateDraft({ slug: e.target.value, slugTouched: true })
                    }
                    placeholder="e.g. deploy-worker"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)]">
                    Endpoint Skill / Description (SKILL.md) *
                  </label>
                  <span
                    className={`text-[11px] font-mono ${
                      epSkillWords > MAX_ENDPOINT_MARKDOWN_WORDS
                        ? 'text-red-400'
                        : 'text-[var(--atax-theme-text-muted)]'
                    }`}
                  >
                    {epSkillWords} / {MAX_ENDPOINT_MARKDOWN_WORDS} words
                  </span>
                </div>
                <textarea
                  rows={4}
                  value={endpointDraft.skillMd}
                  onChange={(e) => updateDraft({ skillMd: e.target.value })}
                  placeholder="DO: what this endpoint does, inputs, outputs (<= 150 words)"
                  className="w-full rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] p-2.5 text-xs font-mono text-[var(--atax-theme-text)] focus:outline-none focus:border-[var(--atax-theme-accent)]"
                />
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => updateDraft({ showRules: !endpointDraft.showRules })}
                  className="inline-flex items-center gap-1 text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)]"
                >
                  {endpointDraft.showRules ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                  <span>RULES.md (optional)</span>
                  {epRulesWords > 0 && (
                    <span
                      className={`ml-1.5 ${
                        epRulesWords > MAX_ENDPOINT_MARKDOWN_WORDS
                          ? 'text-red-400'
                          : 'text-[var(--atax-theme-accent)]'
                      }`}
                    >
                      {epRulesWords} / {MAX_ENDPOINT_MARKDOWN_WORDS}w
                    </span>
                  )}
                </button>
                {endpointDraft.showRules && (
                  <textarea
                    rows={3}
                    value={endpointDraft.rulesMd}
                    onChange={(e) => updateDraft({ rulesMd: e.target.value })}
                    placeholder="Optional rules or safety guardrails (<= 150 words)"
                    className="mt-1.5 w-full rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] p-2.5 text-xs font-mono text-[var(--atax-theme-text)] focus:outline-none focus:border-[var(--atax-theme-accent)]"
                  />
                )}
              </div>

              {/* Mutually-exclusive Execution Target Selector */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)]">
                    Execution Target (optional, choose at most one)
                  </label>
                </div>
                <div
                  role="radiogroup"
                  aria-label="Endpoint execution target"
                  className="grid grid-cols-2 sm:grid-cols-5 gap-2"
                >
                  {EXECUTION_KIND_OPTIONS.map((opt) => {
                    const selected = endpointDraft.executionKind === opt.kind;
                    return (
                      <button
                        key={opt.kind}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => updateDraft({ executionKind: opt.kind })}
                        className={`flex flex-col items-start gap-1 p-2.5 rounded-sm border text-left transition-colors ${
                          selected
                            ? 'border-[var(--atax-theme-accent)] bg-[var(--atax-theme-accent)]/12 text-[var(--atax-theme-text)]'
                            : 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-text-muted)] hover:border-[var(--atax-theme-accent)]/50'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 text-xs font-semibold">
                          <ExecutionKindIcon kind={opt.kind} className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">{opt.label}</span>
                        </div>
                        <span className="text-[10px] font-mono opacity-80 leading-tight">
                          {opt.hint}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {endpointDraft.executionKind === 'script' && (
                <div className="p-3.5 rounded-sm border border-[var(--atax-theme-grid)] bg-[var(--atax-theme-canvas-panel-strong)]/60 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                      Script Entrypoint *
                    </label>
                    <TextInput
                      value={endpointDraft.scriptEntrypoint}
                      onChange={(e) => updateDraft({ scriptEntrypoint: e.target.value })}
                      placeholder="scripts/deploy.mjs"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                      Language
                    </label>
                    <TextInput
                      value={endpointDraft.scriptLanguage}
                      onChange={(e) => updateDraft({ scriptLanguage: e.target.value })}
                      placeholder="node / python / bash"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                      Function Name (optional)
                    </label>
                    <TextInput
                      value={endpointDraft.scriptFunction}
                      onChange={(e) => updateDraft({ scriptFunction: e.target.value })}
                      placeholder="runDeploy"
                    />
                  </div>
                </div>
              )}

              {endpointDraft.executionKind === 'repo' && (
                <div className="p-3.5 rounded-sm border border-[var(--atax-theme-grid)] bg-[var(--atax-theme-canvas-panel-strong)]/60 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                      Repo Origin URL / owner/repo *
                    </label>
                    <TextInput
                      value={endpointDraft.repoOriginUrl}
                      onChange={(e) => updateDraft({ repoOriginUrl: e.target.value })}
                      placeholder="owner/repo or https://..."
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                      Branch
                    </label>
                    <TextInput
                      value={endpointDraft.repoBranch}
                      onChange={(e) => updateDraft({ repoBranch: e.target.value })}
                      placeholder="main"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                      Operation / Function Slug
                    </label>
                    <TextInput
                      value={endpointDraft.repoOperation}
                      onChange={(e) => updateDraft({ repoOperation: e.target.value })}
                      placeholder="build-release"
                    />
                  </div>
                </div>
              )}

              {endpointDraft.executionKind === 'api' && (
                <div className="p-3.5 rounded-sm border border-[var(--atax-theme-grid)] bg-[var(--atax-theme-canvas-panel-strong)]/60 grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                      Method
                    </label>
                    <SelectInput
                      value={endpointDraft.apiMethod}
                      onChange={(e) => updateDraft({ apiMethod: e.target.value })}
                    >
                      <option value="GET">GET</option>
                      <option value="POST">POST</option>
                      <option value="PUT">PUT</option>
                      <option value="PATCH">PATCH</option>
                      <option value="DELETE">DELETE</option>
                    </SelectInput>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                      URL Template *
                    </label>
                    <TextInput
                      value={endpointDraft.apiUrlTemplate}
                      onChange={(e) => updateDraft({ apiUrlTemplate: e.target.value })}
                      placeholder="https://api.example.com/v1/..."
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                      Side Effect
                    </label>
                    <SelectInput
                      value={endpointDraft.apiSideEffect}
                      onChange={(e) => updateDraft({ apiSideEffect: e.target.value })}
                    >
                      <option value="read">read</option>
                      <option value="write">write</option>
                      <option value="destructive">destructive</option>
                    </SelectInput>
                  </div>
                  <div className="sm:col-span-4">
                    <label className="block text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                      Auth Reference (vault alias, never raw secret)
                    </label>
                    <TextInput
                      value={endpointDraft.apiAuthRef}
                      onChange={(e) => updateDraft({ apiAuthRef: e.target.value })}
                      placeholder="e.g. cloudflare:primary"
                    />
                  </div>
                </div>
              )}

              {endpointDraft.executionKind === 'mcp' && (
                <div className="p-3.5 rounded-sm border border-[var(--atax-theme-grid)] bg-[var(--atax-theme-canvas-panel-strong)]/60 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                      MCP Server URI *
                    </label>
                    <TextInput
                      value={endpointDraft.mcpServerUri}
                      onChange={(e) => updateDraft({ mcpServerUri: e.target.value })}
                      placeholder="https://mcp.example.com/mcp"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                      Single MCP Tool Name *
                    </label>
                    <TextInput
                      value={endpointDraft.mcpToolName}
                      onChange={(e) => updateDraft({ mcpToolName: e.target.value })}
                      placeholder="tool_name"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                      Transport
                    </label>
                    <SelectInput
                      value={endpointDraft.mcpTransport}
                      onChange={(e) => updateDraft({ mcpTransport: e.target.value })}
                    >
                      <option value="streamable-http">streamable-http</option>
                      <option value="sse">sse</option>
                    </SelectInput>
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                      Auth Reference (optional vault alias)
                    </label>
                    <TextInput
                      value={endpointDraft.mcpAuthRef}
                      onChange={(e) => updateDraft({ mcpAuthRef: e.target.value })}
                      placeholder="e.g. github:primary"
                    />
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* Capability Overview: Identity + Definition Skill + Endpoint Tiles */
            <>
              {/* Capability Identity */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                    Capability Name *
                  </label>
                  <TextInput
                    value={name}
                    onChange={(e) => handleNameChange(e.target.value)}
                    placeholder="e.g. Deploy"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                    Slug
                  </label>
                  <TextInput
                    value={slug}
                    onChange={(e) => {
                      setSlugTouched(true);
                      setSlug(e.target.value);
                    }}
                    placeholder="e.g. deploy"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                    Status
                  </label>
                  <SelectInput value={status} onChange={(e) => setStatus(e.target.value)}>
                    <option value="active">active</option>
                    <option value="disabled">disabled</option>
                    <option value="deprecated">deprecated</option>
                  </SelectInput>
                </div>
              </div>

              {/* Default Definition Endpoint (Capability Description / SKILL.md) */}
              <section className="space-y-2.5 p-3.5 rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)]/50">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm text-[10px] font-mono bg-[var(--atax-theme-accent)]/15 text-[var(--atax-theme-accent)]">
                      <BookOpen className="w-3 h-3" />
                      DEFINITION
                    </span>
                    <span className="text-[11px] font-mono uppercase text-[var(--atax-theme-text)]">
                      Definition Skill (SKILL.md) *
                    </span>
                  </div>
                  <span
                    className={`text-[11px] font-mono ${
                      defSkillWords > MAX_ENDPOINT_MARKDOWN_WORDS
                        ? 'text-red-400'
                        : 'text-[var(--atax-theme-text-muted)]'
                    }`}
                  >
                    {defSkillWords} / {MAX_ENDPOINT_MARKDOWN_WORDS} words
                  </span>
                </div>

                <textarea
                  rows={4}
                  value={defSkillMd}
                  onChange={(e) => setDefSkillMd(e.target.value)}
                  placeholder="Describe this capability in compressed pseudo-code or caveman style (<= 150 words)."
                  className="w-full rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] p-2.5 text-xs font-mono text-[var(--atax-theme-text)] focus:outline-none focus:border-[var(--atax-theme-accent)]"
                />

                <div>
                  <button
                    type="button"
                    onClick={() => setShowDefRules((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)]"
                  >
                    {showDefRules ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                    <span>Definition RULES.md (optional)</span>
                    {defRulesWords > 0 && (
                      <span
                        className={`ml-1.5 ${
                          defRulesWords > MAX_ENDPOINT_MARKDOWN_WORDS
                            ? 'text-red-400'
                            : 'text-[var(--atax-theme-accent)]'
                        }`}
                      >
                        {defRulesWords} / {MAX_ENDPOINT_MARKDOWN_WORDS}w
                      </span>
                    )}
                  </button>
                  {showDefRules && (
                    <textarea
                      rows={3}
                      value={defRulesMd}
                      onChange={(e) => setDefRulesMd(e.target.value)}
                      placeholder="Optional guardrails for this capability (<= 150 words)."
                      className="mt-1.5 w-full rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] p-2.5 text-xs font-mono text-[var(--atax-theme-text)] focus:outline-none focus:border-[var(--atax-theme-accent)]"
                    />
                  )}
                </div>
              </section>

              {/* Capability Endpoints Tile Grid */}
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)]">
                    Endpoints ({actionEndpoints.length})
                  </div>
                  <span className="text-[10px] font-mono text-[var(--atax-theme-text-muted)]">
                    Click a tile to edit or + to add
                  </span>
                </div>

                <div
                  role="grid"
                  aria-label="Capability endpoint tiles"
                  className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5"
                >
                  {actionEndpoints.map((ep) => {
                    const kind = resolveEndpointKind(ep);
                    return (
                      <div
                        key={ep.id || ep.slug}
                        role="button"
                        tabIndex={0}
                        onClick={() => handleOpenEditEndpoint(ep)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleOpenEditEndpoint(ep);
                          }
                        }}
                        className="group relative flex flex-col justify-between gap-2 p-3 min-h-[104px] rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] hover:border-[var(--atax-theme-accent)] transition-colors cursor-pointer text-left"
                      >
                        <div className="space-y-1.5 min-w-0">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm text-[10px] font-mono bg-[var(--atax-theme-accent)]/15 text-[var(--atax-theme-accent)]">
                              <ExecutionKindIcon kind={kind} className="w-3 h-3" />
                              {EXECUTION_BADGE_MAP[kind]}
                            </span>
                            <button
                              type="button"
                              aria-label={`Remove ${ep.name}`}
                              title="Remove endpoint"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleRemoveEndpoint(ep.slug);
                              }}
                              className="opacity-60 group-hover:opacity-100 p-1 rounded-sm text-[var(--atax-theme-text-muted)] hover:text-red-400 transition-opacity"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <div className="text-xs font-semibold text-[var(--atax-theme-text)] truncate">
                            {ep.name}
                          </div>
                          <p className="text-[11px] font-mono text-[var(--atax-theme-text-muted)] line-clamp-2">
                            {ep.skillMd || ep.description}
                          </p>
                        </div>

                        <div className="flex items-center justify-between text-[10px] font-mono text-[var(--atax-theme-text-muted)] pt-1 border-t border-[var(--atax-theme-grid)]/60">
                          <span className="truncate">/{ep.slug}</span>
                          <span className="shrink-0 ml-2">
                            {countMarkdownWords(ep.skillMd || '')}w
                          </span>
                        </div>
                      </div>
                    );
                  })}

                  {/* Add Endpoint Tile */}
                  <button
                    type="button"
                    onClick={handleOpenNewEndpoint}
                    aria-label="Add Endpoint"
                    className="flex flex-col items-center justify-center gap-1.5 p-3 min-h-[104px] rounded-sm border border-dashed border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)]/30 hover:border-[var(--atax-theme-accent)] hover:bg-[var(--atax-theme-accent)]/5 text-[var(--atax-theme-accent)] transition-colors cursor-pointer"
                  >
                    <Plus className="w-5 h-5" />
                    <span className="text-[11px] font-mono uppercase">Add Endpoint</span>
                  </button>
                </div>
              </section>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3.5 border-t border-[var(--atax-theme-grid)]">
          {endpointDraft ? (
            <>
              <div>
                {endpointDraft.editingSlug && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => handleRemoveEndpoint(endpointDraft.editingSlug!)}
                  >
                    <Trash2 className="w-3.5 h-3.5 mr-1" />
                    Remove Endpoint
                  </Button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setEndpointDraft(null);
                    setError(null);
                  }}
                >
                  Back
                </Button>
                <Button variant="softAccent" size="sm" onClick={handleCommitEndpointDraft}>
                  <Check className="w-3.5 h-3.5 mr-1" />
                  {endpointDraft.editingSlug ? 'Update Endpoint' : 'Add Endpoint'}
                </Button>
              </div>
            </>
          ) : (
            <>
              <div>
                {mode === 'edit' && initialCapability && (
                  confirmDelete ? (
                    <div className="flex items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={deleting}
                        onClick={() => void handleDelete()}
                      >
                        {deleting ? <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" /> : null}
                        Confirm Delete
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(true)}>
                      <Trash2 className="w-3.5 h-3.5 mr-1" />
                      Delete
                    </Button>
                  )
                )}
              </div>

              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={onClose}>
                  Cancel
                </Button>
                <Button
                  variant="softAccent"
                  size="sm"
                  disabled={saving}
                  onClick={() => void handleSave()}
                >
                  {saving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />
                  ) : (
                    <Save className="w-3.5 h-3.5 mr-1" />
                  )}
                  Save Capability
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
  );

  if (embedded) {
    return innerContent;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label={
        endpointDraft
          ? endpointDraft.editingSlug
            ? `Edit Endpoint ${endpointDraft.name}`
            : 'New Capability Endpoint'
          : mode === 'create'
            ? 'New Capability'
            : `Edit ${name || 'Capability'}`
      }
    >
      <Surface className="w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)]">
        {innerContent}
      </Surface>
    </div>
  );
}
