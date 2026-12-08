import React, { useEffect, useState } from 'react';
import {
  BookOpen,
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
  SkillRecord,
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

type ModalTab = 'definition' | 'endpoints';

interface CapabilityDetailsModalProps {
  mode: 'create' | 'edit';
  initialCapability?: CapabilityRecord | null;
  availableSkills: SkillRecord[];
  onClose: () => void;
  onSaved: (saved: CapabilityRecord) => void;
  onDeleted?: (deletedId: string) => void;
}

const EXECUTION_KIND_META: Record<
  CapabilityExecutionKind,
  { label: string; badge: string }
> = {
  none: { label: 'None (SKILL.md only)', badge: 'SKILL ONLY' },
  script: { label: 'Script Call (single function)', badge: 'SCRIPT' },
  repo: { label: 'Full Repo Call (single function)', badge: 'REPO' },
  api: { label: 'API Endpoint Call (single HTTP)', badge: 'API' },
  mcp: { label: 'MCP Endpoint Call (single tool)', badge: 'MCP' },
};

function ExecutionKindIcon({ kind }: { kind: CapabilityExecutionKind }) {
  switch (kind) {
    case 'script':
      return <Terminal className="w-3.5 h-3.5" />;
    case 'repo':
      return <FolderGit2 className="w-3.5 h-3.5" />;
    case 'api':
      return <Globe className="w-3.5 h-3.5" />;
    case 'mcp':
      return <Server className="w-3.5 h-3.5" />;
    default:
      return <BookOpen className="w-3.5 h-3.5" />;
  }
}

export function CapabilityDetailsModal({
  mode,
  initialCapability,
  onClose,
  onSaved,
  onDeleted,
}: CapabilityDetailsModalProps) {
  const [name, setName] = useState(initialCapability?.name || '');
  const [slug, setSlug] = useState(initialCapability?.slug || '');
  const [slugTouched, setSlugTouched] = useState(mode === 'edit');
  const [description, setDescription] = useState(initialCapability?.description || '');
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

  const [actionEndpoints, setActionEndpoints] = useState<CapabilityEndpointRecord[]>(() =>
    (initialCapability?.endpoints || []).filter(
      (e) => e.endpointRole !== 'definition' && e.slug !== DEFINITION_ENDPOINT_SLUG
    )
  );

  const [activeTab, setActiveTab] = useState<ModalTab>('definition');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Add Action Endpoint form (mutually exclusive executionKind)
  const [epName, setEpName] = useState('');
  const [epSlug, setEpSlug] = useState('');
  const [epSkillMd, setEpSkillMd] = useState('');
  const [epRulesMd, setEpRulesMd] = useState('');
  const [epExecKind, setEpExecKind] = useState<CapabilityExecutionKind>('none');

  // Single-binding fields per executionKind
  const [scriptEntrypoint, setScriptEntrypoint] = useState('');
  const [scriptLanguage, setScriptLanguage] = useState('node');
  const [scriptFunction, setScriptFunction] = useState('');

  const [repoOriginUrl, setRepoOriginUrl] = useState('');
  const [repoBranch, setRepoBranch] = useState('main');
  const [repoOperation, setRepoOperation] = useState('');

  const [apiMethod, setApiMethod] = useState('GET');
  const [apiUrlTemplate, setApiUrlTemplate] = useState('');
  const [apiAuthRef, setApiAuthRef] = useState('');
  const [apiSideEffect, setApiSideEffect] = useState('read');

  const [mcpServerUri, setMcpServerUri] = useState('');
  const [mcpToolName, setMcpToolName] = useState('');
  const [mcpTransport, setMcpTransport] = useState('streamable-http');
  const [mcpAuthRef, setMcpAuthRef] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleNameChange = (nextName: string) => {
    setName(nextName);
    if (!slugTouched) {
      setSlug(slugifyCapabilityText(nextName));
    }
  };

  const defSkillWords = countMarkdownWords(defSkillMd);
  const defRulesWords = countMarkdownWords(defRulesMd);
  const epSkillWords = countMarkdownWords(epSkillMd);
  const epRulesWords = countMarkdownWords(epRulesMd);

  const handleAddEndpoint = () => {
    setError(null);
    const cleanName = epName.trim();
    if (!cleanName) {
      setError('Endpoint name is required.');
      return;
    }
    const cleanSlug = slugifyCapabilityText(epSlug.trim() || cleanName);
    let executionTarget: Record<string, unknown> = {};
    if (epExecKind === 'script') {
      executionTarget = {
        entrypoint: scriptEntrypoint.trim(),
        language: scriptLanguage.trim() || 'node',
        ...(scriptFunction.trim() ? { function_name: scriptFunction.trim() } : {}),
      };
    } else if (epExecKind === 'repo') {
      executionTarget = {
        origin_url: repoOriginUrl.trim(),
        branch: repoBranch.trim() || 'main',
        ...(repoOperation.trim() ? { operation_slug: repoOperation.trim() } : {}),
      };
    } else if (epExecKind === 'api') {
      executionTarget = {
        method: apiMethod,
        url_template: apiUrlTemplate.trim(),
        ...(apiAuthRef.trim() ? { auth_reference: apiAuthRef.trim() } : {}),
        side_effect: apiSideEffect,
        idempotent: apiMethod === 'GET' || apiMethod === 'PUT' || apiMethod === 'DELETE',
        confirmation_required: apiSideEffect === 'destructive',
      };
    } else if (epExecKind === 'mcp') {
      executionTarget = {
        server_uri: mcpServerUri.trim(),
        tool_name: mcpToolName.trim(),
        transport: mcpTransport,
        ...(mcpAuthRef.trim() ? { auth_reference: mcpAuthRef.trim() } : {}),
      };
    }

    try {
      const validated = validateCapabilityEndpoint({
        id: `ep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        slug: cleanSlug,
        name: cleanName,
        endpointRole: 'action',
        skillMd: epSkillMd.trim(),
        rulesMd: epRulesMd.trim() || null,
        executionKind: epExecKind,
        executionTarget,
      });
      setActionEndpoints((prev) => [
        ...prev.filter((e) => e.slug !== validated.slug),
        validated,
      ]);
      setEpName('');
      setEpSlug('');
      setEpSkillMd('');
      setEpRulesMd('');
      setEpExecKind('none');
      setScriptEntrypoint('');
      setScriptFunction('');
      setRepoOriginUrl('');
      setRepoOperation('');
      setApiUrlTemplate('');
      setApiAuthRef('');
      setMcpServerUri('');
      setMcpToolName('');
      setMcpAuthRef('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid capability endpoint.');
    }
  };

  const handleSave = async () => {
    const cleanName = name.trim();
    if (!cleanName) {
      setError('Capability name is required.');
      return;
    }
    const cleanSlug = slugifyCapabilityText(slug || cleanName);
    const effectiveDefSkill =
      defSkillMd.trim() || compressToCavemanSkillMd(cleanName, description);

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
        description: description.trim(),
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

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'create' ? 'Create Capability' : `Edit ${name || 'Capability'}`}
    >
      <Surface className="w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)]">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--atax-theme-grid)]">
          <div className="flex items-center gap-2.5 min-w-0">
            <StatusLed status={status === 'active' ? 'active' : 'blocked'} />
            <h3 className="atax-text-h2 text-[var(--atax-theme-text)] truncate">
              {mode === 'create' ? 'New Standardized Capability' : name || 'Edit Capability'}
            </h3>
          </div>
          <Button variant="ghost" size="iconSm" aria-label="Close" onClick={onClose}>
            <X className="w-4 h-4" />
          </Button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div
              role="alert"
              className="border border-red-500/60 bg-red-500/10 px-3.5 py-2.5 rounded-sm text-xs font-mono text-red-200"
            >
              {error}
            </div>
          )}

          {/* Core Identity */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                Name *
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

          <div>
            <label className="block text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
              Short Summary
            </label>
            <TextInput
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="One-line capability summary stored in Supabase ledger"
            />
          </div>

          {/* Tabs: Definition Endpoint vs Action Endpoints */}
          <div className="flex items-center gap-2 border-b border-[var(--atax-theme-grid)] pb-2">
            <Button
              variant="tab"
              size="md"
              active={activeTab === 'definition'}
              onClick={() => setActiveTab('definition')}
              className="atax-text-mono"
            >
              Definition Endpoint (Default)
            </Button>
            <Button
              variant="tab"
              size="md"
              active={activeTab === 'endpoints'}
              onClick={() => setActiveTab('endpoints')}
              className="atax-text-mono"
            >
              Capability Endpoints ({actionEndpoints.length})
            </Button>
          </div>

          {activeTab === 'definition' ? (
            <div className="space-y-3">
              <div className="text-[11px] font-mono text-[var(--atax-theme-text-muted)]">
                Default endpoint <span className="text-[var(--atax-theme-accent)]">definition</span>:
                compressed pseudo-code / caveman SKILL.md (&le; {MAX_ENDPOINT_MARKDOWN_WORDS} words), optional RULES.md (&le; {MAX_ENDPOINT_MARKDOWN_WORDS} words), execution = <span className="text-[var(--atax-theme-text)]">none</span>.
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)]">
                    SKILL.md * (mandatory)
                  </label>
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
                  rows={5}
                  value={defSkillMd}
                  onChange={(e) => setDefSkillMd(e.target.value)}
                  placeholder="# capability\nUSE: compressed pseudo-code or caveman summary <= 150 words."
                  className="w-full rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] p-2.5 text-xs font-mono text-[var(--atax-theme-text)] focus:outline-none focus:border-[var(--atax-theme-accent)]"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)]">
                    RULES.md (optional)
                  </label>
                  <span
                    className={`text-[11px] font-mono ${
                      defRulesWords > MAX_ENDPOINT_MARKDOWN_WORDS
                        ? 'text-red-400'
                        : 'text-[var(--atax-theme-text-muted)]'
                    }`}
                  >
                    {defRulesWords} / {MAX_ENDPOINT_MARKDOWN_WORDS} words
                  </span>
                </div>
                <textarea
                  rows={3}
                  value={defRulesMd}
                  onChange={(e) => setDefRulesMd(e.target.value)}
                  placeholder="Optional compressed guardrails <= 150 words."
                  className="w-full rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] p-2.5 text-xs font-mono text-[var(--atax-theme-text)] focus:outline-none focus:border-[var(--atax-theme-accent)]"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Existing action endpoints */}
              {actionEndpoints.length > 0 && (
                <div className="space-y-2">
                  {actionEndpoints.map((ep) => {
                    const kind = (ep.executionKind || (ep.urlTemplate ? 'api' : 'none')) as CapabilityExecutionKind;
                    return (
                      <div
                        key={ep.id || ep.slug}
                        className="flex items-start justify-between gap-3 p-3 rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)]"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm text-[10px] font-mono bg-[var(--atax-theme-accent)]/15 text-[var(--atax-theme-accent)]">
                              <ExecutionKindIcon kind={kind} />
                              {EXECUTION_KIND_META[kind].badge}
                            </span>
                            <span className="text-xs font-semibold text-[var(--atax-theme-text)]">
                              {ep.name}
                            </span>
                            <span className="text-[11px] font-mono text-[var(--atax-theme-text-muted)]">
                              /{ep.slug}
                            </span>
                          </div>
                          <p className="text-[11px] font-mono text-[var(--atax-theme-text-muted)] line-clamp-2">
                            {ep.skillMd || ep.description}
                          </p>
                          <div className="text-[10px] font-mono text-[var(--atax-theme-text-muted)]">
                            SKILL.md: {countMarkdownWords(ep.skillMd || '')}w
                            {ep.rulesMd ? ` · RULES.md: ${countMarkdownWords(ep.rulesMd)}w` : ''}
                          </div>
                        </div>
                        <Button
                          variant="ghost"
                          size="iconSm"
                          aria-label={`Remove ${ep.name}`}
                          onClick={() =>
                            setActionEndpoints((prev) => prev.filter((item) => item.slug !== ep.slug))
                          }
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Add Endpoint Form */}
              <div className="p-3.5 rounded-sm border border-[var(--atax-theme-grid)] space-y-3">
                <div className="text-xs font-mono uppercase text-[var(--atax-theme-text)]">
                  Add Capability Endpoint
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <TextInput
                    value={epName}
                    onChange={(e) => setEpName(e.target.value)}
                    placeholder="Endpoint name *"
                  />
                  <TextInput
                    value={epSlug}
                    onChange={(e) => setEpSlug(e.target.value)}
                    placeholder="Endpoint slug (auto)"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)]">
                      SKILL.md * (mandatory, &le; {MAX_ENDPOINT_MARKDOWN_WORDS} words)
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
                    rows={3}
                    value={epSkillMd}
                    onChange={(e) => setEpSkillMd(e.target.value)}
                    placeholder="DO: step1 -> step2. INPUT: ... OUTPUT: ..."
                    className="w-full rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] p-2 text-xs font-mono text-[var(--atax-theme-text)]"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)]">
                      RULES.md (optional, &le; {MAX_ENDPOINT_MARKDOWN_WORDS} words)
                    </label>
                    <span
                      className={`text-[11px] font-mono ${
                        epRulesWords > MAX_ENDPOINT_MARKDOWN_WORDS
                          ? 'text-red-400'
                          : 'text-[var(--atax-theme-text-muted)]'
                      }`}
                    >
                      {epRulesWords} / {MAX_ENDPOINT_MARKDOWN_WORDS} words
                    </span>
                  </div>
                  <textarea
                    rows={2}
                    value={epRulesMd}
                    onChange={(e) => setEpRulesMd(e.target.value)}
                    placeholder="Optional rules / safety constraints <= 150 words"
                    className="w-full rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] p-2 text-xs font-mono text-[var(--atax-theme-text)]"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                    Execution Binding (optional, mutually exclusive — max 1)
                  </label>
                  <SelectInput
                    value={epExecKind}
                    onChange={(e) => setEpExecKind(e.target.value as CapabilityExecutionKind)}
                  >
                    {(Object.keys(EXECUTION_KIND_META) as CapabilityExecutionKind[]).map((k) => (
                      <option key={k} value={k}>
                        {EXECUTION_KIND_META[k].label}
                      </option>
                    ))}
                  </SelectInput>
                </div>

                {epExecKind === 'script' && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <TextInput
                      value={scriptEntrypoint}
                      onChange={(e) => setScriptEntrypoint(e.target.value)}
                      placeholder="Script entrypoint *"
                    />
                    <TextInput
                      value={scriptLanguage}
                      onChange={(e) => setScriptLanguage(e.target.value)}
                      placeholder="Language (node/python/bash)"
                    />
                    <TextInput
                      value={scriptFunction}
                      onChange={(e) => setScriptFunction(e.target.value)}
                      placeholder="Function name (optional)"
                    />
                  </div>
                )}

                {epExecKind === 'repo' && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <TextInput
                      value={repoOriginUrl}
                      onChange={(e) => setRepoOriginUrl(e.target.value)}
                      placeholder="Repo origin URL / owner/repo *"
                    />
                    <TextInput
                      value={repoBranch}
                      onChange={(e) => setRepoBranch(e.target.value)}
                      placeholder="Branch (main)"
                    />
                    <TextInput
                      value={repoOperation}
                      onChange={(e) => setRepoOperation(e.target.value)}
                      placeholder="Operation / function slug"
                    />
                  </div>
                )}

                {epExecKind === 'api' && (
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                    <SelectInput value={apiMethod} onChange={(e) => setApiMethod(e.target.value)}>
                      <option value="GET">GET</option>
                      <option value="POST">POST</option>
                      <option value="PUT">PUT</option>
                      <option value="PATCH">PATCH</option>
                      <option value="DELETE">DELETE</option>
                    </SelectInput>
                    <TextInput
                      value={apiUrlTemplate}
                      onChange={(e) => setApiUrlTemplate(e.target.value)}
                      placeholder="https://api.example.com/... *"
                      className="sm:col-span-2"
                    />
                    <SelectInput value={apiSideEffect} onChange={(e) => setApiSideEffect(e.target.value)}>
                      <option value="read">read</option>
                      <option value="write">write</option>
                      <option value="destructive">destructive</option>
                    </SelectInput>
                    <TextInput
                      value={apiAuthRef}
                      onChange={(e) => setApiAuthRef(e.target.value)}
                      placeholder="auth_reference (vault alias, never secret)"
                      className="sm:col-span-4"
                    />
                  </div>
                )}

                {epExecKind === 'mcp' && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <TextInput
                      value={mcpServerUri}
                      onChange={(e) => setMcpServerUri(e.target.value)}
                      placeholder="https://mcp.example.com/mcp *"
                    />
                    <TextInput
                      value={mcpToolName}
                      onChange={(e) => setMcpToolName(e.target.value)}
                      placeholder="Single MCP tool name *"
                    />
                    <SelectInput value={mcpTransport} onChange={(e) => setMcpTransport(e.target.value)}>
                      <option value="streamable-http">streamable-http</option>
                      <option value="sse">sse</option>
                    </SelectInput>
                    <TextInput
                      value={mcpAuthRef}
                      onChange={(e) => setMcpAuthRef(e.target.value)}
                      placeholder="auth_reference (vault alias, optional)"
                      className="sm:col-span-3"
                    />
                  </div>
                )}

                <div className="flex justify-end">
                  <Button variant="softAccent" size="sm" onClick={handleAddEndpoint}>
                    <Plus className="w-3.5 h-3.5 mr-1" />
                    Add Endpoint
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3.5 border-t border-[var(--atax-theme-grid)]">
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
            <Button variant="softAccent" size="sm" disabled={saving} onClick={() => void handleSave()}>
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />
              ) : (
                <Save className="w-3.5 h-3.5 mr-1" />
              )}
              Save Capability
            </Button>
          </div>
        </div>
      </Surface>
    </div>
  );
}
