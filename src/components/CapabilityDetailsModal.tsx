import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Check,
  FolderGit2,
  Globe,
  Loader2,
  Plus,
  RotateCcw,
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
  CapabilityMcpServerRecord,
  CapabilityRecord,
  CapabilityRepoRecord,
  CapabilityScriptRecord,
  CapabilitySkillAttachment,
  SkillRecord,
} from '../types/substrate';
import {
  createEmptyCapabilityRecord,
  slugifyCapabilityText,
} from '../utils/capabilityOverlay';

type ComponentTab = 'skills' | 'scripts' | 'endpoints' | 'mcpServers' | 'repos';

interface CapabilityDetailsModalProps {
  mode: 'create' | 'edit';
  initialCapability?: CapabilityRecord | null;
  availableSkills: SkillRecord[];
  onClose: () => void;
  onSaved: (saved: CapabilityRecord) => void;
  onDeleted?: (deletedId: string) => void;
}

function splitCsv(val: string): string[] {
  return val
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function CapabilityDetailsModal({
  mode,
  initialCapability,
  availableSkills,
  onClose,
  onSaved,
  onDeleted,
}: CapabilityDetailsModalProps) {
  const [name, setName] = useState(initialCapability?.name || '');
  const [slug, setSlug] = useState(initialCapability?.slug || '');
  const [slugTouched, setSlugTouched] = useState(mode === 'edit');
  const [description, setDescription] = useState(initialCapability?.description || '');
  const [status, setStatus] = useState(initialCapability?.status || 'active');

  const [skills, setSkills] = useState<CapabilitySkillAttachment[]>(
    () => initialCapability?.skills || []
  );
  const [scripts, setScripts] = useState<CapabilityScriptRecord[]>(
    () => initialCapability?.scripts || []
  );
  const [endpoints, setEndpoints] = useState<CapabilityEndpointRecord[]>(
    () => initialCapability?.endpoints || []
  );
  const [mcpServers, setMcpServers] = useState<CapabilityMcpServerRecord[]>(
    () => initialCapability?.mcpServers || []
  );
  const [repos, setRepos] = useState<CapabilityRepoRecord[]>(
    () => initialCapability?.repos || []
  );

  const [activeTab, setActiveTab] = useState<ComponentTab>('skills');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Add Skill form
  const [selectedSkillId, setSelectedSkillId] = useState<string>('');
  const [skillRole, setSkillRole] = useState<string>('supporting');

  // Add Script form
  const [scriptName, setScriptName] = useState('');
  const [scriptPath, setScriptPath] = useState('');
  const [scriptRuntime, setScriptRuntime] = useState('node');
  const [scriptInputs, setScriptInputs] = useState('input');
  const [scriptOutputs, setScriptOutputs] = useState('output');
  const [scriptEnvs, setScriptEnvs] = useState('');

  // Add API Endpoint form
  const [epMethod, setEpMethod] = useState('POST');
  const [epName, setEpName] = useState('');
  const [epUrl, setEpUrl] = useState('');
  const [epAuthRef, setEpAuthRef] = useState('');
  const [epSideEffect, setEpSideEffect] = useState('read');

  // Add MCP Server form
  const [mcpName, setMcpName] = useState('');
  const [mcpUri, setMcpUri] = useState('');
  const [mcpTransport, setMcpTransport] = useState('streamable-http');
  const [mcpTools, setMcpTools] = useState('');

  // Add Repository form
  const [repoSlug, setRepoSlug] = useState('');
  const [repoBranch, setRepoBranch] = useState('main');
  const [repoOps, setRepoOps] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const unattachedSkills = useMemo(() => {
    const attachedIds = new Set(skills.map((s) => s.skillId));
    const attachedSlugs = new Set(skills.map((s) => s.slug));
    return availableSkills.filter(
      (sk) => !attachedIds.has(sk.id) && !attachedSlugs.has(sk.slug)
    );
  }, [availableSkills, skills]);

  useEffect(() => {
    if (!selectedSkillId && unattachedSkills.length > 0) {
      setSelectedSkillId(String(unattachedSkills[0].id));
    }
  }, [selectedSkillId, unattachedSkills]);

  const handleNameChange = (nextName: string) => {
    setName(nextName);
    if (!slugTouched) {
      setSlug(slugifyCapabilityText(nextName));
    }
  };

  const handleAddSkill = () => {
    const found = availableSkills.find((s) => String(s.id) === selectedSkillId);
    if (!found) return;
    setSkills((prev) => [
      ...prev,
      {
        skillId: found.id,
        slug: found.slug,
        name: found.name,
        role: skillRole,
        priority: prev.length + 1,
        description: found.description,
      },
    ]);
    setSelectedSkillId('');
  };

  const handleAddScript = () => {
    const cleanName = scriptName.trim();
    const cleanPath = scriptPath.trim() || cleanName;
    if (!cleanName) return;
    setScripts((prev) => [
      ...prev,
      {
        id: `sc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: cleanName,
        path: cleanPath,
        assetType: 'script',
        executable: true,
        runtime: scriptRuntime.trim() || 'node',
        language: scriptRuntime.trim() || 'node',
        inputs: splitCsv(scriptInputs).length > 0 ? splitCsv(scriptInputs) : ['input'],
        outputs: splitCsv(scriptOutputs).length > 0 ? splitCsv(scriptOutputs) : ['output'],
        ...(splitCsv(scriptEnvs).length > 0 ? { targetEnvironments: splitCsv(scriptEnvs) } : {}),
      },
    ]);
    setScriptName('');
    setScriptPath('');
  };

  const handleAddEndpoint = () => {
    const cleanName = epName.trim();
    const cleanUrl = epUrl.trim();
    if (!cleanName || !cleanUrl) return;
    setEndpoints((prev) => [
      ...prev,
      {
        id: `ep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        slug: slugifyCapabilityText(cleanName),
        name: cleanName,
        description: `${epMethod} ${cleanUrl}`,
        method: epMethod,
        urlTemplate: cleanUrl,
        authReference: epAuthRef.trim() || null,
        sideEffect: epSideEffect,
        idempotent: epMethod === 'GET' || epMethod === 'PUT' || epMethod === 'DELETE',
        mcpExposed: false,
        confirmationRequired: epSideEffect === 'destructive',
      },
    ]);
    setEpName('');
    setEpUrl('');
    setEpAuthRef('');
  };

  const handleAddMcpServer = () => {
    const cleanName = mcpName.trim();
    const cleanUri = mcpUri.trim();
    if (!cleanName || !cleanUri) return;
    const toolsList = splitCsv(mcpTools).map((toolName) => ({
      toolName,
      description: `${cleanName} tool: ${toolName}`,
    }));
    setMcpServers((prev) => [
      ...prev,
      {
        id: `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        slug: slugifyCapabilityText(cleanName),
        name: cleanName,
        description: `${mcpTransport} MCP server`,
        serverUri: cleanUri,
        transport: mcpTransport,
        authReference: null,
        status: 'active',
        tools: toolsList,
      },
    ]);
    setMcpName('');
    setMcpUri('');
    setMcpTools('');
  };

  const handleAddRepo = () => {
    const cleanRepo = repoSlug.trim();
    if (!cleanRepo) return;
    const operations = splitCsv(repoOps).map((opName) => ({
      id: `op-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      slug: slugifyCapabilityText(opName),
      name: opName,
    }));
    setRepos((prev) => [
      ...prev,
      {
        id: `repo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        repository: cleanRepo,
        branch: repoBranch.trim() || 'main',
        role: 'registered-repository',
        ...(operations.length > 0 ? { operations } : {}),
      },
    ]);
    setRepoSlug('');
    setRepoOps('');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Capability title is required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const base =
        mode === 'edit' && initialCapability
          ? initialCapability
          : createEmptyCapabilityRecord({
              name: trimmedName,
              slug,
              description,
              status,
            });
      const payload: CapabilityRecord = {
        ...base,
        name: trimmedName,
        slug: slugifyCapabilityText(slug.trim() || trimmedName),
        description: description.trim(),
        status: status || 'active',
        skills,
        scripts,
        endpoints,
        mcpServers,
        repos,
      };
      const url =
        mode === 'edit' && initialCapability
          ? `/api/substrate/capabilities/${encodeURIComponent(initialCapability.id)}`
          : '/api/substrate/capabilities';
      const res = await fetch(url, {
        method: mode === 'edit' ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { capability?: CapabilityRecord; error?: string };
      if (!res.ok || !data.capability) {
        throw new Error(data.error || `Failed to save capability (HTTP ${res.status})`);
      }
      onSaved(data.capability);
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
      const data = (await res.json()) as { success?: boolean; error?: string };
      if (!res.ok) {
        throw new Error(data.error || `Failed to delete capability (HTTP ${res.status})`);
      }
      onDeleted?.(initialCapability.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete capability.');
    } finally {
      setDeleting(false);
    }
  };

  const tabs: Array<{
    key: ComponentTab;
    label: string;
    count: number;
    icon: React.ReactNode;
  }> = [
    { key: 'skills', label: 'Skills', count: skills.length, icon: <BookOpen className="w-3.5 h-3.5 text-[#C084FC]" /> },
    { key: 'scripts', label: 'Scripts', count: scripts.length, icon: <Terminal className="w-3.5 h-3.5 text-[#38BDF8]" /> },
    { key: 'endpoints', label: 'API Endpoints', count: endpoints.length, icon: <Globe className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" /> },
    { key: 'mcpServers', label: 'MCP Servers', count: mcpServers.length, icon: <Server className="w-3.5 h-3.5 text-[#10B981]" /> },
    { key: 'repos', label: 'Repositories', count: repos.length, icon: <FolderGit2 className="w-3.5 h-3.5 text-[#F59E0B]" /> },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <Surface
        variant="panel"
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'create' ? 'Create Capability' : `Edit Capability ${name}`}
        className="w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden text-[var(--atax-theme-node-text)]"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]">
          <div className="flex items-center gap-2 min-w-0">
            <StatusLed status={status} />
            <h3 className="atax-text-h2 text-[var(--atax-theme-node-text)] truncate">
              {mode === 'create' ? 'New Capability' : initialCapability?.name || 'Capability'}
            </h3>
          </div>
          <Button
            variant="ghost"
            size="iconSm"
            themeSurface={false}
            aria-label="Close capability editor"
            title="Close"
            onClick={onClose}
            className="text-[#A89688] hover:text-[var(--atax-theme-node-text)] hover:bg-[#2A1C17]"
          >
            <X className="w-4 h-4" />
          </Button>
        </div>

        <form onSubmit={handleSave} className="flex-1 flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto p-5 space-y-5">
            {error && (
              <div
                role="alert"
                className="px-3 py-2 bg-[#2A1210] border border-[var(--atax-theme-accent)] text-xs font-mono text-[#FCA5A5] rounded-xs"
              >
                {error}
              </div>
            )}

            {/* Metadata Fields */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="sm:col-span-2 block space-y-1">
                <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                  Capability Title
                </span>
                <TextInput
                  type="text"
                  required
                  value={name}
                  onChange={(e) => handleNameChange(e.target.value)}
                  placeholder="e.g. Deploy Cloudflare Worker"
                  className="w-full bg-[#120C0A] border-[#433129] text-sm text-[var(--atax-theme-node-text)] rounded-xs"
                />
              </label>

              <label className="block space-y-1">
                <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                  <StatusLed status={status} size="sm" />
                  Status
                </span>
                <SelectInput
                  aria-label="Capability status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                  className="w-full bg-[#120C0A] border-[#433129] text-sm text-[var(--atax-theme-node-text)] rounded-xs"
                >
                  <option value="active">active</option>
                  <option value="draft">draft</option>
                  <option value="deprecated">deprecated</option>
                </SelectInput>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                  Slug
                </span>
                <TextInput
                  type="text"
                  value={slug}
                  onChange={(e) => {
                    setSlugTouched(true);
                    setSlug(e.target.value);
                  }}
                  placeholder="deploy-cloudflare-worker"
                  className="w-full bg-[#120C0A] border-[#433129] py-1.5 font-mono text-xs text-[var(--atax-theme-accent)] rounded-xs"
                />
              </label>

              <label className="block space-y-1">
                <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                  Description
                </span>
                <TextInput
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="What this capability executes or orchestrates..."
                  className="w-full bg-[#120C0A] border-[#433129] py-1.5 text-xs text-[var(--atax-theme-node-text)] rounded-xs"
                />
              </label>
            </div>

            {/* Component Tabs */}
            <div className="space-y-3 pt-2 border-t border-[var(--atax-theme-node-border)]">
              <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Capability components">
                {tabs.map((tab) => (
                  <Button
                    key={tab.key}
                    variant="tab"
                    size="sm"
                    themeSurface={false}
                    active={activeTab === tab.key}
                    role="tab"
                    aria-selected={activeTab === tab.key}
                    onClick={() => setActiveTab(tab.key)}
                    className={
                      activeTab === tab.key
                        ? 'bg-[#291711] text-[var(--atax-theme-node-text)]'
                        : 'bg-[var(--atax-theme-canvas)] text-[#A89688] hover:text-[var(--atax-theme-node-text)]'
                    }
                  >
                    {tab.icon}
                    <span>{tab.label}</span>
                    <span className="text-[10px] opacity-80">({tab.count})</span>
                  </Button>
                ))}
              </div>

              {/* Skills Tab */}
              {activeTab === 'skills' && (
                <div className="space-y-3 bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] p-3.5 rounded-xs">
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="flex-1 min-w-[200px] space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">
                        Add Skill from Catalog
                      </span>
                      <SelectInput
                        aria-label="Select skill to attach"
                        value={selectedSkillId}
                        onChange={(e) => setSelectedSkillId(e.target.value)}
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2.5 py-1.5 text-xs text-[var(--atax-theme-node-text)] rounded-xs"
                      >
                        {unattachedSkills.length === 0 ? (
                          <option value="">All catalog skills attached</option>
                        ) : (
                          unattachedSkills.map((sk) => (
                            <option key={sk.id} value={String(sk.id)}>
                              {sk.name} ({sk.slug})
                            </option>
                          ))
                        )}
                      </SelectInput>
                    </label>
                    <label className="w-32 space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">Role</span>
                      <SelectInput
                        aria-label="Skill role"
                        value={skillRole}
                        onChange={(e) => setSkillRole(e.target.value)}
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2 py-1.5 text-xs text-[var(--atax-theme-node-text)] rounded-xs"
                      >
                        <option value="primary">primary</option>
                        <option value="supporting">supporting</option>
                      </SelectInput>
                    </label>
                    <Button
                      variant="secondary"
                      size="icon"
                      themeSurface={false}
                      aria-label="Add skill"
                      title="Add skill"
                      disabled={!selectedSkillId}
                      onClick={handleAddSkill}
                      className="bg-[#291711] hover:bg-[#3A2018] border-[var(--atax-theme-accent)] text-[var(--atax-theme-node-text)] rounded-xs"
                    >
                      <Plus className="w-4 h-4" />
                    </Button>
                  </div>

                  {skills.length > 0 && (
                    <div className="space-y-1.5 max-h-56 overflow-y-auto">
                      {skills.map((s) => (
                        <div
                          key={`${s.skillId}-${s.slug}`}
                          className="flex items-center justify-between gap-2 bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)] px-2.5 py-1.5 rounded-xs text-xs"
                        >
                          <div className="min-w-0">
                            <span className="font-medium text-[var(--atax-theme-node-text)]">{s.name || s.slug}</span>
                            <span className="ml-2 font-mono text-[10px] text-[#A89688]">
                              {s.slug} · {s.role}
                            </span>
                          </div>
                          <Button
                            variant="ghost"
                            size="iconXs"
                            themeSurface={false}
                            aria-label={`Remove skill ${s.name || s.slug}`}
                            onClick={() =>
                              setSkills((prev) =>
                                prev.filter((item) => item.skillId !== s.skillId || item.slug !== s.slug)
                              )
                            }
                            className="text-[#A89688] hover:text-[#FCA5A5] hover:bg-transparent"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Scripts Tab */}
              {activeTab === 'scripts' && (
                <div className="space-y-3 bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] p-3.5 rounded-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-6 gap-2 items-end">
                    <label className="sm:col-span-2 space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">Script Name</span>
                      <TextInput
                        type="text"
                        value={scriptName}
                        onChange={(e) => setScriptName(e.target.value)}
                        placeholder="deploy.sh"
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2.5 py-1.5 text-xs text-[var(--atax-theme-node-text)] rounded-xs"
                      />
                    </label>
                    <label className="sm:col-span-2 space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">Entrypoint / Path</span>
                      <TextInput
                        type="text"
                        value={scriptPath}
                        onChange={(e) => setScriptPath(e.target.value)}
                        placeholder="scripts/deploy.sh"
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2.5 py-1.5 font-mono text-xs text-[var(--atax-theme-node-text)] rounded-xs"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">Runtime</span>
                      <TextInput
                        type="text"
                        value={scriptRuntime}
                        onChange={(e) => setScriptRuntime(e.target.value)}
                        placeholder="node"
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2.5 py-1.5 font-mono text-xs text-[var(--atax-theme-node-text)] rounded-xs"
                      />
                    </label>
                    <Button
                      variant="secondary"
                      size="icon"
                      themeSurface={false}
                      aria-label="Add script"
                      title="Add script"
                      disabled={!scriptName.trim()}
                      onClick={handleAddScript}
                      className="bg-[#291711] hover:bg-[#3A2018] border-[#38BDF8] text-[var(--atax-theme-node-text)] rounded-xs"
                    >
                      <Plus className="w-4 h-4" />
                    </Button>
                    <label className="sm:col-span-2 space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">Inputs (CSV)</span>
                      <TextInput
                        type="text"
                        value={scriptInputs}
                        onChange={(e) => setScriptInputs(e.target.value)}
                        placeholder="branch, env"
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2.5 py-1 font-mono text-[11px] text-[var(--atax-theme-node-text)] rounded-xs"
                      />
                    </label>
                    <label className="sm:col-span-2 space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">Outputs (CSV)</span>
                      <TextInput
                        type="text"
                        value={scriptOutputs}
                        onChange={(e) => setScriptOutputs(e.target.value)}
                        placeholder="url, exitCode"
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2.5 py-1 font-mono text-[11px] text-[var(--atax-theme-node-text)] rounded-xs"
                      />
                    </label>
                    <label className="sm:col-span-2 space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">Environments (CSV)</span>
                      <TextInput
                        type="text"
                        value={scriptEnvs}
                        onChange={(e) => setScriptEnvs(e.target.value)}
                        placeholder="node, cloud-shell"
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2.5 py-1 font-mono text-[11px] text-[var(--atax-theme-node-text)] rounded-xs"
                      />
                    </label>
                  </div>

                  {scripts.length > 0 && (
                    <div className="space-y-1.5 max-h-56 overflow-y-auto">
                      {scripts.map((sc) => (
                        <div
                          key={sc.id}
                          className="flex items-center justify-between gap-2 bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)] px-2.5 py-1.5 rounded-xs text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-mono text-[var(--atax-theme-node-text)] truncate">
                              {sc.name} <span className="text-[#7DD3FC]">({sc.runtime || sc.language || 'script'})</span>
                            </div>
                            <div className="font-mono text-[10px] text-[#A89688] truncate">
                              {sc.path} · in: {sc.inputs.join(', ')} · out: {sc.outputs.join(', ')}
                            </div>
                          </div>
                          <Button
                            variant="ghost"
                            size="iconXs"
                            themeSurface={false}
                            aria-label={`Remove script ${sc.name}`}
                            onClick={() => setScripts((prev) => prev.filter((item) => item.id !== sc.id))}
                            className="text-[#A89688] hover:text-[#FCA5A5] hover:bg-transparent"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* API Endpoints Tab */}
              {activeTab === 'endpoints' && (
                <div className="space-y-3 bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] p-3.5 rounded-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-6 gap-2 items-end">
                    <label className="space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">Method</span>
                      <SelectInput
                        value={epMethod}
                        onChange={(e) => setEpMethod(e.target.value)}
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2 py-1.5 font-mono text-xs text-[var(--atax-theme-node-text)] rounded-xs"
                      >
                        <option value="GET">GET</option>
                        <option value="POST">POST</option>
                        <option value="PUT">PUT</option>
                        <option value="PATCH">PATCH</option>
                        <option value="DELETE">DELETE</option>
                      </SelectInput>
                    </label>
                    <label className="sm:col-span-2 space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">Endpoint Name</span>
                      <TextInput
                        type="text"
                        value={epName}
                        onChange={(e) => setEpName(e.target.value)}
                        placeholder="Trigger Build"
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2.5 py-1.5 text-xs text-[var(--atax-theme-node-text)] rounded-xs"
                      />
                    </label>
                    <label className="sm:col-span-2 space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">URL Template</span>
                      <TextInput
                        type="text"
                        value={epUrl}
                        onChange={(e) => setEpUrl(e.target.value)}
                        placeholder="https://api.example.com/v1/builds"
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2.5 py-1.5 font-mono text-xs text-[var(--atax-theme-node-text)] rounded-xs"
                      />
                    </label>
                    <Button
                      variant="secondary"
                      size="icon"
                      themeSurface={false}
                      aria-label="Add API endpoint"
                      title="Add API endpoint"
                      disabled={!epName.trim() || !epUrl.trim()}
                      onClick={handleAddEndpoint}
                      className="bg-[#291711] hover:bg-[#3A2018] border-[var(--atax-theme-accent)] text-[var(--atax-theme-node-text)] rounded-xs"
                    >
                      <Plus className="w-4 h-4" />
                    </Button>
                    <label className="sm:col-span-3 space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">Auth Reference (optional)</span>
                      <TextInput
                        type="text"
                        value={epAuthRef}
                        onChange={(e) => setEpAuthRef(e.target.value)}
                        placeholder="CLOUDFLARE_API_TOKEN"
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2.5 py-1 font-mono text-[11px] text-[var(--atax-theme-node-text)] rounded-xs"
                      />
                    </label>
                    <label className="sm:col-span-3 space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">Side Effect</span>
                      <SelectInput
                        value={epSideEffect}
                        onChange={(e) => setEpSideEffect(e.target.value)}
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2 py-1 font-mono text-[11px] text-[var(--atax-theme-node-text)] rounded-xs"
                      >
                        <option value="read">read</option>
                        <option value="write">write</option>
                        <option value="destructive">destructive</option>
                      </SelectInput>
                    </label>
                  </div>

                  {endpoints.length > 0 && (
                    <div className="space-y-1.5 max-h-56 overflow-y-auto">
                      {endpoints.map((ep) => (
                        <div
                          key={ep.id}
                          className="flex items-center justify-between gap-2 bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)] px-2.5 py-1.5 rounded-xs text-xs"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-semibold text-[var(--atax-theme-accent)]">{ep.method}</span>
                              <span className="font-medium text-[var(--atax-theme-node-text)] truncate">{ep.name}</span>
                            </div>
                            <div className="font-mono text-[10px] text-[#A89688] truncate">
                              {ep.urlTemplate}
                            </div>
                          </div>
                          <Button
                            variant="ghost"
                            size="iconXs"
                            themeSurface={false}
                            aria-label={`Remove endpoint ${ep.name}`}
                            onClick={() => setEndpoints((prev) => prev.filter((item) => item.id !== ep.id))}
                            className="text-[#A89688] hover:text-[#FCA5A5] hover:bg-transparent"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* MCP Servers Tab */}
              {activeTab === 'mcpServers' && (
                <div className="space-y-3 bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] p-3.5 rounded-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-6 gap-2 items-end">
                    <label className="sm:col-span-2 space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">Server Name</span>
                      <TextInput
                        type="text"
                        value={mcpName}
                        onChange={(e) => setMcpName(e.target.value)}
                        placeholder="ATAX MCP"
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2.5 py-1.5 text-xs text-[var(--atax-theme-node-text)] rounded-xs"
                      />
                    </label>
                    <label className="sm:col-span-2 space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">Server URI</span>
                      <TextInput
                        type="text"
                        value={mcpUri}
                        onChange={(e) => setMcpUri(e.target.value)}
                        placeholder="https://mcp.example.com/mcp"
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2.5 py-1.5 font-mono text-xs text-[var(--atax-theme-node-text)] rounded-xs"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">Transport</span>
                      <SelectInput
                        value={mcpTransport}
                        onChange={(e) => setMcpTransport(e.target.value)}
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2 py-1.5 font-mono text-xs text-[var(--atax-theme-node-text)] rounded-xs"
                      >
                        <option value="streamable-http">streamable-http</option>
                        <option value="sse">sse</option>
                        <option value="stdio">stdio</option>
                      </SelectInput>
                    </label>
                    <Button
                      variant="secondary"
                      size="icon"
                      themeSurface={false}
                      aria-label="Add MCP server"
                      title="Add MCP server"
                      disabled={!mcpName.trim() || !mcpUri.trim()}
                      onClick={handleAddMcpServer}
                      className="bg-[#291711] hover:bg-[#3A2018] border-[#10B981] text-[var(--atax-theme-node-text)] rounded-xs"
                    >
                      <Plus className="w-4 h-4" />
                    </Button>
                    <label className="sm:col-span-6 space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">
                        Exposed Tool Names (CSV, optional)
                      </span>
                      <TextInput
                        type="text"
                        value={mcpTools}
                        onChange={(e) => setMcpTools(e.target.value)}
                        placeholder="run_query, list_deployments"
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2.5 py-1 font-mono text-[11px] text-[var(--atax-theme-node-text)] rounded-xs"
                      />
                    </label>
                  </div>

                  {mcpServers.length > 0 && (
                    <div className="space-y-1.5 max-h-56 overflow-y-auto">
                      {mcpServers.map((srv) => (
                        <div
                          key={srv.id}
                          className="flex items-center justify-between gap-2 bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)] px-2.5 py-1.5 rounded-xs text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-medium text-[var(--atax-theme-node-text)] truncate">
                              {srv.name}{' '}
                              <span className="font-mono text-[10px] text-[#6EE7A8]">({srv.transport})</span>
                            </div>
                            <div className="font-mono text-[10px] text-[#A89688] truncate">
                              {srv.serverUri}
                              {srv.tools.length > 0 ? ` · tools: ${srv.tools.map((t) => t.toolName).join(', ')}` : ''}
                            </div>
                          </div>
                          <Button
                            variant="ghost"
                            size="iconXs"
                            themeSurface={false}
                            aria-label={`Remove MCP server ${srv.name}`}
                            onClick={() => setMcpServers((prev) => prev.filter((item) => item.id !== srv.id))}
                            className="text-[#A89688] hover:text-[#FCA5A5] hover:bg-transparent"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Repositories Tab */}
              {activeTab === 'repos' && (
                <div className="space-y-3 bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] p-3.5 rounded-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-6 gap-2 items-end">
                    <label className="sm:col-span-3 space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">
                        Repository (owner/repo or URL)
                      </span>
                      <TextInput
                        type="text"
                        value={repoSlug}
                        onChange={(e) => setRepoSlug(e.target.value)}
                        placeholder="dinilmusick/ATAX"
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2.5 py-1.5 font-mono text-xs text-[var(--atax-theme-node-text)] rounded-xs"
                      />
                    </label>
                    <label className="sm:col-span-2 space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">Branch</span>
                      <TextInput
                        type="text"
                        value={repoBranch}
                        onChange={(e) => setRepoBranch(e.target.value)}
                        placeholder="main"
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2.5 py-1.5 font-mono text-xs text-[var(--atax-theme-node-text)] rounded-xs"
                      />
                    </label>
                    <Button
                      variant="secondary"
                      size="icon"
                      themeSurface={false}
                      aria-label="Add repository"
                      title="Add repository"
                      disabled={!repoSlug.trim()}
                      onClick={handleAddRepo}
                      className="bg-[#291711] hover:bg-[#3A2018] border-[#F59E0B] text-[var(--atax-theme-node-text)] rounded-xs"
                    >
                      <Plus className="w-4 h-4" />
                    </Button>
                    <label className="sm:col-span-6 space-y-1">
                      <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">
                        Callable Operations (CSV, optional)
                      </span>
                      <TextInput
                        type="text"
                        value={repoOps}
                        onChange={(e) => setRepoOps(e.target.value)}
                        placeholder="build, test, lint"
                        className="w-full bg-[var(--atax-theme-canvas-panel)] border-[#433129] px-2.5 py-1 font-mono text-[11px] text-[var(--atax-theme-node-text)] rounded-xs"
                      />
                    </label>
                  </div>

                  {repos.length > 0 && (
                    <div className="space-y-1.5 max-h-56 overflow-y-auto">
                      {repos.map((r, idx) => (
                        <div
                          key={`${r.id || r.repository}-${idx}`}
                          className="flex items-center justify-between gap-2 bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)] px-2.5 py-1.5 rounded-xs text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-mono text-[#FDE68A] truncate">
                              {r.repository}
                              {r.branch ? `@${r.branch}` : ''}
                            </div>
                            {r.operations && r.operations.length > 0 && (
                              <div className="font-mono text-[10px] text-[#A89688] truncate">
                                ops: {r.operations.map((op) => op.slug).join(', ')}
                              </div>
                            )}
                          </div>
                          <Button
                            variant="ghost"
                            size="iconXs"
                            themeSurface={false}
                            aria-label={`Remove repository ${r.repository}`}
                            onClick={() =>
                              setRepos((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="text-[#A89688] hover:text-[#FCA5A5] hover:bg-transparent"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Footer */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-t border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]">
            <div>
              {mode === 'edit' && initialCapability && (
                confirmDelete ? (
                  <div className="flex items-center gap-2">
                    <Button
                      variant="danger"
                      size="icon"
                      active
                      aria-label="Confirm delete capability"
                      title="Confirm Delete"
                      disabled={deleting}
                      onClick={handleDelete}
                      className="rounded-xs"
                    >
                      {deleting ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Check className="w-4 h-4" />
                      )}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      themeSurface={false}
                      aria-label="Keep capability"
                      title="Keep"
                      onClick={() => setConfirmDelete(false)}
                      className="border-[var(--atax-theme-node-border)] text-[#A89688] hover:text-[var(--atax-theme-node-text)] rounded-xs"
                    >
                      <RotateCcw className="w-4 h-4" />
                    </Button>
                  </div>
                ) : (
                  <Button
                    variant="danger"
                    size="icon"
                    themeSurface={false}
                    aria-label="Delete capability"
                    title="Delete Capability"
                    onClick={() => setConfirmDelete(true)}
                    className="bg-transparent hover:bg-[#2E1315] rounded-xs"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                )
              )}
            </div>

            <div className="flex items-center gap-2 ml-auto">
              <Button
                variant="ghost"
                size="icon"
                themeSurface={false}
                aria-label="Cancel"
                title="Cancel"
                onClick={onClose}
                className="border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)] rounded-xs"
              >
                <X className="w-4 h-4" />
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="icon"
                aria-label={mode === 'create' ? 'Create capability' : 'Save changes'}
                title={mode === 'create' ? 'Create Capability' : 'Save Changes'}
                disabled={saving}
                className="rounded-xs"
              >
                {saving ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Save className="w-4 h-4" />
                )}
              </Button>
            </div>
          </div>
        </form>
      </Surface>
    </div>
  );
}
