import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
AlertTriangle,
CheckCircle2,
Crown,
Folder,
Layers,
Plus,
RefreshCw,
RotateCcw,
Server,
ShieldAlert,
ShieldCheck,
Sparkles,
X,
} from 'lucide-react';
import type {
DiversificationAssessment,
FolderCollectionKind,
FolderVersionComparison,
HeadRecommendation,
HydraFolder,
HydraHead,
HydraShard,
} from '../../../../shared/elements/hydra/contract.mjs';
import {
ConstellationTileGrid,
type ConstellationMenuGroup,
type ConstellationMenuItem,
} from '../../ConstellationTileGrid';
import { shortConstellationLabel } from '../../../utils/constellationLayout';
import { BaseTransparentWidget } from '../../ui/BaseTransparentWidget';
export interface HydraViewProps {
refreshTick?: number;
onLoadingChange?: (loading: boolean) => void;
overlayTopOffsetPx?: number;
}
interface HydraFolderTopologyNode {
folder: HydraFolder;
heads: HydraHead[];
diversification: DiversificationAssessment;
versionComparison: FolderVersionComparison | null;
staleOrFailedHeadCount: number;
}
interface HydraTopologyOverview {
architecture: 'folder_head_shard';
ownerId: string;
folders: HydraFolderTopologyNode[];
shards: HydraShard[];
recommendations: HeadRecommendation[];
summary: {
totalFolders: number;
totalHeads: number;
totalShards: number;
staleOrFailedHeads: number;
diversificationWarnings: number;
pendingRecommendations: number;
};
}
type ActiveSubView = 'folders' | 'shards';
const COLLECTION_KINDS: Array<{ value: FolderCollectionKind; label: string }> = [
{ value: 'git_repository', label: 'Git Repository' },
{ value: 'software_project', label: 'Software Project' },
{ value: 'photography', label: 'Photography' },
{ value: 'documents', label: 'Documents' },
{ value: 'general_files', label: 'General Files' },
];
function formatCapacity(usedBytes: number | null, totalBytes: number | null): string {
if (totalBytes === null || totalBytes <= 0) return 'Capacity unverified';
const gb = (bytes: number) => `${(bytes / 1_000_000_000).toFixed(2)} GB`;
return usedBytes !== null ? `${gb(usedBytes)} / ${gb(totalBytes)}` : `Unverified used / ${gb(totalBytes)}`;
}
function syncBadgeClasses(state: HydraHead['syncState']): string {
switch (state) {
case 'synced':
return 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40';
case 'stale':
case 'pending':
return 'bg-amber-500/20 text-amber-200 border-amber-400/40';
case 'failed':
case 'interrupted':
return 'bg-rose-500/20 text-rose-200 border-rose-400/40';
default:
return 'bg-sky-500/20 text-sky-200 border-sky-400/40';
}
}
export const HydraView: React.FC<HydraViewProps> = ({
refreshTick = 0,
onLoadingChange,
overlayTopOffsetPx = 0,
}) => {
const [topology, setTopology] = useState<HydraTopologyOverview | null>(null);
const [loading, setLoading] = useState(true);
const [busyAction, setBusyAction] = useState<string | null>(null);
const [error, setError] = useState<string | null>(null);
const [notice, setNotice] = useState<string | null>(null);
const [activeView, setActiveView] = useState<ActiveSubView>('folders');
const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
// Create Folder form state
const [showCreateFolder, setShowCreateFolder] = useState(false);
const [newFolderName, setNewFolderName] = useState('');
const [newFolderParentId, setNewFolderParentId] = useState('');
const [newFolderKind, setNewFolderKind] = useState<FolderCollectionKind>('general_files');
// Attach Head form state
const [showAttachHead, setShowAttachHead] = useState(false);
const [newHeadLabel, setNewHeadLabel] = useState('');
const [newHeadShardIds, setNewHeadShardIds] = useState<string[]>([]);
const [newHeadMakeMain, setNewHeadMakeMain] = useState(false);
// Register Shard form state
const [newShardProvider, setNewShardProvider] = useState('');
const [newShardAccountRef, setNewShardAccountRef] = useState('');
const [newShardNamespace, setNewShardNamespace] = useState('');
const [newShardLabel, setNewShardLabel] = useState('');
const loadTopology = useCallback(async () => {
setLoading(true);
onLoadingChange?.(true);
setError(null);
try {
const res = await fetch('/api/hydra/topology', { credentials: 'include' });
const data = (await res.json()) as { ok?: boolean; topology?: HydraTopologyOverview; error?: string };
if (!res.ok || !data.ok || !data.topology) {
throw new Error(data.error || `Failed to load Hydra topology (${res.status})`);
}
setTopology(data.topology);
} catch (err) {
setError(err instanceof Error ? err.message : 'Unable to load Hydra topology');
} finally {
setLoading(false);
onLoadingChange?.(false);
}
}, [onLoadingChange]);
useEffect(() => {
void loadTopology();
}, [loadTopology, refreshTick]);
const shardMap = useMemo(() => {
const map = new Map<string, HydraShard>();
for (const s of topology?.shards ?? []) map.set(s.shardId, s);
return map;
}, [topology]);
const selectedFolderNode = useMemo(
() => topology?.folders.find((f) => f.folder.folderId === selectedFolderId) ?? null,
[topology, selectedFolderId],
);
const pendingRecommendations = useMemo(
() => (topology?.recommendations ?? []).filter((r) => r.status === 'pending'),
[topology],
);
const runMutation = useCallback(
async (actionKey: string, url: string, method: 'POST' | 'PUT', body?: unknown, successMsg?: string) => {
setBusyAction(actionKey);
setError(null);
setNotice(null);
try {
const res = await fetch(url, {
method,
credentials: 'include',
headers: { 'content-type': 'application/json' },
body: body ? JSON.stringify(body) : undefined,
});
const data = (await res.json()) as { ok?: boolean; error?: string };
if (!res.ok || !data.ok) {
throw new Error(data.error || `Hydra request failed (${res.status})`);
}
if (successMsg) setNotice(successMsg);
await loadTopology();
return data;
} catch (err) {
setError(err instanceof Error ? err.message : 'Hydra mutation failed');
return null;
} finally {
setBusyAction(null);
}
},
[loadTopology],
);
const handleCreateFolder = async (e: React.FormEvent) => {
e.preventDefault();
if (!newFolderName.trim()) return;
const res = await runMutation(
'create-folder',
'/api/hydra/folders/v2',
'POST',
{
name: newFolderName.trim(),
parentFolderId: newFolderParentId || null,
collectionKind: newFolderKind,
},
`Created Folder "${newFolderName.trim()}" without auto-provisioning storage.`,
);
if (res) {
setNewFolderName('');
setNewFolderParentId('');
setShowCreateFolder(false);
}
};
const handleAttachHead = async (e: React.FormEvent) => {
e.preventDefault();
if (!selectedFolderNode || !newHeadLabel.trim() || newHeadShardIds.length === 0) return;
const folderId = selectedFolderNode.folder.folderId;
const res = await runMutation(
'attach-head',
`/api/hydra/folders/${encodeURIComponent(folderId)}/heads`,
'POST',
{
label: newHeadLabel.trim(),
shardIds: newHeadShardIds,
makeMain: newHeadMakeMain,
},
`Attached Head "${newHeadLabel.trim()}" to Folder "${selectedFolderNode.folder.name}".`,
);
if (res) {
setNewHeadLabel('');
setNewHeadShardIds([]);
setNewHeadMakeMain(false);
setShowAttachHead(false);
}
};
const handleRegisterShard = async (e: React.FormEvent) => {
e.preventDefault();
if (!newShardProvider.trim() || !newShardAccountRef.trim() || !newShardLabel.trim()) return;
const res = await runMutation(
'register-shard',
'/api/hydra/shards/register',
'POST',
{
providerFamily: newShardProvider.trim(),
accountRef: newShardAccountRef.trim(),
namespaceRef: newShardNamespace.trim(),
label: newShardLabel.trim(),
},
`Registered Shard "${newShardLabel.trim()}". Any new-provider recommendations await your approval.`,
);
if (res) {
setNewShardProvider('');
setNewShardAccountRef('');
setNewShardNamespace('');
setNewShardLabel('');
}
};
const constellationGroups = useMemo<ConstellationMenuGroup[]>(() => {
const folders = topology?.folders ?? [];
const items: ConstellationMenuItem[] = folders.map((node) => {
const mainHead = node.heads.find((h) => h.role === 'main');
const statusDot =
node.heads.length === 0
? 'bg-slate-400'
: node.staleOrFailedHeadCount > 0
? 'bg-amber-400'
: node.diversification.isDiversified
? 'bg-emerald-400'
: 'bg-sky-400';
return {
id: node.folder.folderId,
label: shortConstellationLabel(node.folder.name),
subtitle: mainHead ? `MAIN: ${mainHead.label} (${node.heads.length} heads)` : 'No Heads configured',
icon: <Folder className="h-5 w-5 text-sky-300" />,
badge: `${node.heads.length}`,
statusClassName: statusDot,
selected: selectedFolderId === node.folder.folderId,
onClick: () => setSelectedFolderId(node.folder.folderId),
onDoubleClick: () => setSelectedFolderId(node.folder.folderId),
};
});
return [
{
id: 'hydra-folders',
title: 'Hydra Folders',
items,
},
];
}, [topology, selectedFolderId]);
const toggleShardSelection = (shardId: string) => {
setNewHeadShardIds((prev) =>
prev.includes(shardId) ? prev.filter((id) => id !== shardId) : [...prev, shardId],
);
};
return (
<div
className="flex h-full w-full flex-col gap-4 overflow-y-auto px-4 pb-8 text-slate-100"
style={{ paddingTop: Math.max(16, overlayTopOffsetPx + 12) }}
>
{/* Header bar */}
<BaseTransparentWidget className="flex flex-wrap items-center justify-between gap-3 p-4">
<div className="flex items-center gap-3">
<Layers className="h-6 w-6 text-sky-400" />
<div>
<h1 className="text-lg font-semibold tracking-tight">Hydra — Folder / Head / Shard</h1>
<p className="text-xs text-slate-300">
Authoritative Main Head reads &amp; writes, MAIN → SECONDARY synchronization, and provider-family diversification.
</p>
</div>
</div>
<div className="flex flex-wrap items-center gap-2">
<button
type="button"
onClick={() => setActiveView('folders')}
className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              activeView === 'folders'
                ? 'bg-sky-500/30 text-sky-100 border border-sky-400/50'
                : 'bg-white/5 text-slate-300 hover:bg-white/10 border border-white/10'
            }`}
>
Folder Explorer ({topology?.summary.totalFolders ?? 0})
</button>
<button
type="button"
onClick={() => setActiveView('shards')}
className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              activeView === 'shards'
                ? 'bg-sky-500/30 text-sky-100 border border-sky-400/50'
                : 'bg-white/5 text-slate-300 hover:bg-white/10 border border-white/10'
            }`}
>
Shards &amp; Recommendations ({topology?.summary.totalShards ?? 0}
{pendingRecommendations.length > 0 ? ` · ${pendingRecommendations.length} pending` : ''})
</button>
<button
type="button"
onClick={() => setShowCreateFolder((v) => !v)}
className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 px-3 py-1.5 text-xs font-medium text-emerald-100 border border-emerald-400/40 hover:bg-emerald-500/30"
>
<Plus className="h-3.5 w-3.5" /> New Folder
</button>
<button
type="button"
onClick={() => void loadTopology()}
disabled={loading}
className="inline-flex items-center gap-1.5 rounded-lg bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-200 border border-white/10 hover:bg-white/10 disabled:opacity-50"
>
<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
</button>
</div>
</BaseTransparentWidget>
{error && (
<div className="flex items-center justify-between rounded-xl border border-rose-400/40 bg-rose-950/50 px-4 py-2.5 text-xs text-rose-100">
<span className="flex items-center gap-2">
<AlertTriangle className="h-4 w-4 text-rose-300" /> {error}
</span>
<button type="button" onClick={() => setError(null)} className="text-rose-200 hover:text-white">
<X className="h-4 w-4" />
</button>
</div>
)}
{notice && (
<div className="flex items-center justify-between rounded-xl border border-emerald-400/40 bg-emerald-950/40 px-4 py-2.5 text-xs text-emerald-100">
<span className="flex items-center gap-2">
<CheckCircle2 className="h-4 w-4 text-emerald-300" /> {notice}
</span>
<button type="button" onClick={() => setNotice(null)} className="text-emerald-200 hover:text-white">
<X className="h-4 w-4" />
</button>
</div>
)}
{showCreateFolder && (
<BaseTransparentWidget className="p-4">
<form onSubmit={handleCreateFolder} className="grid grid-cols-1 gap-3 md:grid-cols-4">
<input
type="text"
value={newFolderName}
onChange={(e) => setNewFolderName(e.target.value)}
placeholder="Folder name (e.g. ATAX, Photography)"
className="rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-xs text-white placeholder-slate-400"
required
/>
<select
value={newFolderKind}
onChange={(e) => setNewFolderKind(e.target.value as FolderCollectionKind)}
className="rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-xs text-white"
>
{COLLECTION_KINDS.map((k) => (
<option key={k.value} value={k.value} className="bg-slate-900">
{k.label}
</option>
))}
</select>
<select
value={newFolderParentId}
onChange={(e) => setNewFolderParentId(e.target.value)}
className="rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-xs text-white"
>
<option value="" className="bg-slate-900">No parent (top-level Folder)</option>
{(topology?.folders ?? []).map((n) => (
<option key={n.folder.folderId} value={n.folder.folderId} className="bg-slate-900">
Parent: {n.folder.name}
</option>
))}
</select>
<button
type="submit"
disabled={busyAction === 'create-folder'}
className="rounded-lg bg-sky-500/30 px-3 py-2 text-xs font-semibold text-sky-100 border border-sky-400/50 hover:bg-sky-500/40 disabled:opacity-50"
>
Create Folder (No Auto-Provisioning)
</button>
</form>
</BaseTransparentWidget>
)}
{activeView === 'folders' ? (
<div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
{/* Constellation Folder Explorer */}
<BaseTransparentWidget className="p-4 lg:col-span-5">
<h2 className="mb-3 text-sm font-semibold text-slate-200">Folders</h2>
{(topology?.folders.length ?? 0) === 0 ? (
<p className="text-xs text-slate-400">
No Folders yet. Create a Folder to organize collections and attach independent Heads.
</p>
) : (
<ConstellationTileGrid groups={constellationGroups} />
)}
</BaseTransparentWidget>
{/* Folder Detail Inspector */}
<BaseTransparentWidget className="flex flex-col gap-4 p-4 lg:col-span-7">
{!selectedFolderNode ? (
<div className="py-12 text-center text-xs text-slate-400">
Select a Folder node to inspect its Main Head, Secondary Heads, Shards, sync status, and provider diversification.
</div>
) : (
<>
<div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-3">
<div>
<h2 className="text-base font-semibold text-white">{selectedFolderNode.folder.name}</h2>
<p className="text-xs text-slate-400">
Kind: {selectedFolderNode.folder.collectionKind} · Version v{selectedFolderNode.folder.version}
{selectedFolderNode.folder.checksum ? ` · ${selectedFolderNode.folder.checksum}` : ''}
</p>
</div>
<div className="flex flex-wrap gap-2">
<button
type="button"
onClick={() =>
void runMutation(
'sync-folder',
`/api/hydra/folders/${encodeURIComponent(selectedFolderNode.folder.folderId)}/sync`,
'POST',
{ trigger: 'on_demand' },
`Synchronized Secondary Heads from Main Head for "${selectedFolderNode.folder.name}".`,
)
}
disabled={!selectedFolderNode.folder.mainHeadId || busyAction === 'sync-folder'}
className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/25 px-3 py-1.5 text-xs font-medium text-sky-100 border border-sky-400/40 hover:bg-sky-500/35 disabled:opacity-40"
>
<RefreshCw className="h-3.5 w-3.5" /> Sync MAIN → Secondary
</button>
<button
type="button"
onClick={() => setShowAttachHead((v) => !v)}
className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-xs font-medium text-slate-100 border border-white/15 hover:bg-white/15"
>
<Plus className="h-3.5 w-3.5" /> Attach Head
</button>
</div>
</div>
{/* Diversification Banner */}
<div
className={`rounded-xl border p-3 text-xs ${
                    selectedFolderNode.diversification.isDiversified
                      ? 'border-emerald-400/40 bg-emerald-950/30 text-emerald-100'
                      : 'border-amber-400/40 bg-amber-950/30 text-amber-100'
                  }`}
>
<div className="flex items-center gap-2 font-medium">
{selectedFolderNode.diversification.isDiversified ? (
<>
<ShieldCheck className="h-4 w-4 text-emerald-300" />
Diversified across {selectedFolderNode.diversification.distinctProviderFamilies.length} independent provider families (
{selectedFolderNode.diversification.distinctProviderFamilies.join(', ')})
</>
) : (
<>
<ShieldAlert className="h-4 w-4 text-amber-300" />
Diversification advisory ({selectedFolderNode.diversification.distinctProviderFamilies.length} provider families)
</>
)}
</div>
{selectedFolderNode.diversification.warnings.map((w, idx) => (
<p key={idx} className="mt-1 text-amber-200/90">
• {w.message}
</p>
))}
</div>
{showAttachHead && (
<form onSubmit={handleAttachHead} className="flex flex-col gap-3 rounded-xl border border-white/15 bg-black/25 p-3">
<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
<input
type="text"
value={newHeadLabel}
onChange={(e) => setNewHeadLabel(e.target.value)}
placeholder="Head label (e.g. GitHub, Backblaze, GitLab)"
className="rounded-lg border border-white/15 bg-black/30 px-3 py-1.5 text-xs text-white"
required
/>
<label className="flex items-center gap-2 text-xs text-slate-200">
<input
type="checkbox"
checked={newHeadMakeMain}
onChange={(e) => setNewHeadMakeMain(e.target.checked)}
/>
Designate as Main Head
</label>
</div>
<div className="flex flex-wrap gap-2">
{(topology?.shards ?? []).map((sh) => {
const active = newHeadShardIds.includes(sh.shardId);
return (
<button
key={sh.shardId}
type="button"
onClick={() => toggleShardSelection(sh.shardId)}
className={`rounded-lg border px-2.5 py-1 text-xs ${
                              active
                                ? 'border-sky-400 bg-sky-500/30 text-sky-100'
                                : 'border-white/15 bg-white/5 text-slate-300'
                            }`}
>
{sh.label} ({sh.providerFamily} · {sh.accountRef})
</button>
);
})}
</div>
<button
type="submit"
disabled={newHeadShardIds.length === 0 || busyAction === 'attach-head'}
className="self-start rounded-lg bg-emerald-500/25 px-3 py-1.5 text-xs font-semibold text-emerald-100 border border-emerald-400/40 disabled:opacity-40"
>
Save Head
</button>
</form>
)}
{/* Heads List */}
<div className="flex flex-col gap-2.5">
{selectedFolderNode.heads.length === 0 ? (
<p className="text-xs text-slate-400">
No Heads attached to this Folder yet. Attach a Head using one or more Shards.
</p>
) : (
selectedFolderNode.heads.map((head) => (
<div
key={head.headId}
className="rounded-xl border border-white/10 bg-black/25 p-3"
>
<div className="flex flex-wrap items-center justify-between gap-2">
<div className="flex items-center gap-2">
{head.role === 'main' && <Crown className="h-4 w-4 text-amber-300" />}
<span className="text-sm font-semibold text-white">{head.label}</span>
<span
className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                                head.role === 'main'
                                  ? 'border-amber-400/50 bg-amber-500/20 text-amber-100'
                                  : 'border-white/15 bg-white/5 text-slate-300'
                              }`}
>
{head.role === 'main' ? 'MAIN HEAD' : 'SECONDARY'}
</span>
<span className={`rounded-full border px-2 py-0.5 text-[10px] uppercase ${syncBadgeClasses(head.syncState)}`}>
{head.syncState}
</span>
</div>
<div className="flex flex-wrap items-center gap-1.5">
{head.role === 'secondary' && (
<button
type="button"
onClick={() =>
void runMutation(
`promote-${head.headId}`,
`/api/hydra/folders/${encodeURIComponent(selectedFolderNode.folder.folderId)}/main-head`,
'PUT',
{ headId: head.headId, allowStalePromotion: false },
`Promoted "${head.label}" to Main Head.`,
)
}
className="rounded-lg border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-[11px] text-amber-100 hover:bg-amber-500/25"
>
Promote to Main
</button>
)}
{head.syncState === 'interrupted' && (
<button
type="button"
onClick={() =>
void runMutation(
`resume-${head.headId}`,
`/api/hydra/folders/${encodeURIComponent(selectedFolderNode.folder.folderId)}/heads/${encodeURIComponent(head.headId)}/resume`,
'POST',
{},
`Resumed checkpoint sync for "${head.label}".`,
)
}
className="inline-flex items-center gap-1 rounded-lg border border-sky-400/40 bg-sky-500/20 px-2.5 py-1 text-[11px] text-sky-100"
>
<RotateCcw className="h-3 w-3" /> Resume
</button>
)}
<button
type="button"
onClick={() =>
void runMutation(
`verify-${head.headId}`,
`/api/hydra/folders/${encodeURIComponent(selectedFolderNode.folder.folderId)}/heads/${encodeURIComponent(head.headId)}/verify`,
'POST',
{},
`Verified checksum for "${head.label}".`,
)
}
className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-white/10"
>
Verify Integrity
</button>
</div>
</div>
<p className="mt-1 text-[11px] text-slate-400">
v{head.version} {head.checksum ? `· ${head.checksum}` : '· checksum pending'}
{head.lastError ? ` · Error: ${head.lastError}` : ''}
</p>
{/* Shards backing this Head */}
<div className="mt-2 flex flex-wrap gap-2">
{head.shardIds.map((sid) => {
const sh = shardMap.get(sid);
return (
<span
key={sid}
className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] text-slate-200"
>
<Server className="h-3 w-3 text-sky-300" />
{sh
? `${sh.label} · ${sh.providerFamily} · ${sh.accountRef} (${formatCapacity(sh.verifiedUsedBytes, sh.verifiedTotalBytes)})`
: sid}
</span>
);
})}
</div>
</div>
))
)}
</div>
</>
)}
</BaseTransparentWidget>
</div>
) : (
<div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
{/* Shard Registry */}
<BaseTransparentWidget className="flex flex-col gap-4 p-4 lg:col-span-7">
<h2 className="text-sm font-semibold text-slate-200">Registered Shards (Non-Secret Vault References)</h2>
<form onSubmit={handleRegisterShard} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
<input
type="text"
value={newShardLabel}
onChange={(e) => setNewShardLabel(e.target.value)}
placeholder="Shard label (e.g. Backblaze B2 Archive)"
className="rounded-lg border border-white/15 bg-black/30 px-3 py-1.5 text-xs text-white"
required
/>
<input
type="text"
value={newShardProvider}
onChange={(e) => setNewShardProvider(e.target.value)}
placeholder="Provider family (e.g. github, backblaze_b2, gitlab)"
className="rounded-lg border border-white/15 bg-black/30 px-3 py-1.5 text-xs text-white"
required
/>
<input
type="text"
value={newShardAccountRef}
onChange={(e) => setNewShardAccountRef(e.target.value)}
placeholder="Vault account alias (never raw credentials)"
className="rounded-lg border border-white/15 bg-black/30 px-3 py-1.5 text-xs text-white"
required
/>
<input
type="text"
value={newShardNamespace}
onChange={(e) => setNewShardNamespace(e.target.value)}
placeholder="Namespace / bucket / repo path"
className="rounded-lg border border-white/15 bg-black/30 px-3 py-1.5 text-xs text-white"
/>
<button
type="submit"
disabled={busyAction === 'register-shard'}
className="sm:col-span-2 rounded-lg bg-sky-500/25 px-3 py-2 text-xs font-semibold text-sky-100 border border-sky-400/40 hover:bg-sky-500/35"
>
Register Shard &amp; Evaluate Diversification Recommendations
</button>
</form>
<div className="flex flex-col gap-2">
{(topology?.shards ?? []).map((sh) => (
<div key={sh.shardId} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/25 px-3 py-2 text-xs">
<div>
<span className="font-semibold text-white">{sh.label}</span>
<span className="ml-2 text-slate-400">
{sh.providerFamily} · {sh.accountRef} · {sh.namespaceRef || 'default'}
</span>
</div>
<span className="text-[11px] text-slate-300">
{formatCapacity(sh.verifiedUsedBytes, sh.verifiedTotalBytes)}
</span>
</div>
))}
</div>
</BaseTransparentWidget>
{/* Pending New-Provider Recommendations */}
<BaseTransparentWidget className="flex flex-col gap-3 p-4 lg:col-span-5">
<div className="flex items-center gap-2">
<Sparkles className="h-4 w-4 text-amber-300" />
<h2 className="text-sm font-semibold text-slate-200">
Diversification Recommendations ({pendingRecommendations.length} pending)
</h2>
</div>
<p className="text-xs text-slate-400">
Hydra never creates Heads or copies data automatically. Approve or reject each recommendation explicitly.
</p>
{pendingRecommendations.length === 0 ? (
<p className="text-xs text-slate-400">No pending recommendations.</p>
) : (
pendingRecommendations.map((rec) => (
<div key={rec.recommendationId} className="rounded-xl border border-amber-400/30 bg-amber-950/20 p-3 text-xs">
<p className="font-semibold text-amber-100">
Provider: {rec.providerFamily} → Folder {rec.folderId}
</p>
<p className="mt-1 text-slate-300">{rec.reason}</p>
<div className="mt-2.5 flex gap-2">
<button
type="button"
onClick={() =>
void runMutation(
`approve-${rec.recommendationId}`,
`/api/hydra/recommendations/${encodeURIComponent(rec.recommendationId)}/approve`,
'POST',
{ label: `${rec.providerFamily} Head` },
`Approved recommendation and created Secondary Head on ${rec.providerFamily}.`,
)
}
className="rounded-lg bg-emerald-500/25 px-3 py-1 font-medium text-emerald-100 border border-emerald-400/40"
>
Approve &amp; Create Head
</button>
<button
type="button"
onClick={() =>
void runMutation(
`reject-${rec.recommendationId}`,
`/api/hydra/recommendations/${encodeURIComponent(rec.recommendationId)}/reject`,
'POST',
{ reason: 'Rejected by owner' },
'Rejected recommendation.',
)
}
className="rounded-lg bg-white/5 px-3 py-1 font-medium text-slate-300 border border-white/15"
>
Reject
</button>
</div>
</div>
))
)}
</BaseTransparentWidget>
</div>
)}
</div>
);
};
