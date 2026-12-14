import React, { useState } from 'react';
import { Cpu, Plus, RefreshCw } from 'lucide-react';
import { Button } from './ui/Button';

export interface WorkingBrainSummary {
  id: string;
  name: string;
  description?: string;
  isActive?: boolean;
  mounts?: Array<{ brainId: string; name: string; op?: string; weight?: number }>;
}

interface Props {
  brains: WorkingBrainSummary[];
  activeId: string | null;
  loading?: boolean;
  onSelect: (id: string) => Promise<void> | void;
  onCreate: (input: { name: string; description: string }) => Promise<void> | void;
  onRefresh: () => Promise<void> | void;
}

export function WorkingBrainsPanel({ brains, activeId, loading = false, onSelect, onCreate, onRefresh }: Props) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    try {
      await onCreate({ name: name.trim(), description: description.trim() });
      setName('');
      setDescription('');
      setCreating(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section data-testid="working-brains-panel" className="border border-sky-500/35 bg-[var(--atax-theme-canvas-panel)] rounded-sm p-3 flex flex-col gap-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Cpu className="w-4 h-4 text-sky-400" />
          <h2 className="font-mono text-xs font-bold uppercase tracking-wider">Working Brains</h2>
          <span className="font-mono text-[10px] text-[var(--atax-theme-text-muted)]">{brains.length}</span>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={() => void onRefresh()} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </Button>
          <Button variant="accent" size="sm" onClick={() => setCreating(value => !value)}>
            <Plus className="w-3.5 h-3.5" /> New Working Brain
          </Button>
        </div>
      </header>

      {creating && (
        <form onSubmit={submit} className="grid gap-2 border border-[var(--atax-theme-node-border)] rounded-sm p-3">
          <input value={name} onChange={event => setName(event.target.value)} required maxLength={120} placeholder="Working Brain name" className="bg-transparent border border-[var(--atax-theme-node-border)] rounded-xs px-2 py-1.5 text-sm" />
          <textarea value={description} onChange={event => setDescription(event.target.value)} maxLength={2000} placeholder="What work or subject does this Brain cover?" className="bg-transparent border border-[var(--atax-theme-node-border)] rounded-xs px-2 py-1.5 text-xs min-h-16" />
          <div className="flex gap-2">
            <Button type="submit" variant="accent" size="sm" disabled={!name.trim() || saving}>{saving ? 'Creating…' : 'Create Working Brain'}</Button>
            <Button type="button" variant="secondary" size="sm" onClick={() => setCreating(false)}>Cancel</Button>
          </div>
        </form>
      )}

      {brains.length === 0 ? (
        <p className="font-mono text-[11px] text-[var(--atax-theme-text-muted)]">No Working Brains have been persisted yet.</p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
          {brains.map(brain => {
            const active = brain.id === activeId;
            return (
              <article key={brain.id} data-testid={`working-brain-${brain.id}`} className={`min-w-0 border rounded-sm p-2.5 ${active ? 'border-sky-400 bg-sky-500/10' : 'border-[var(--atax-theme-node-border)]'}`}>
                <div className="font-semibold text-xs truncate">{brain.name}</div>
                <p className="font-mono text-[10px] text-[var(--atax-theme-text-muted)] line-clamp-2 min-h-7">{brain.description || 'No description'}</p>
                <div className="flex items-center justify-between gap-2 mt-2">
                  <span className="font-mono text-[9px] uppercase text-[var(--atax-theme-text-muted)]">{active ? 'Selected in UI' : 'Available'}</span>
                  <Button size="sm" variant="secondary" disabled={active || loading} onClick={() => void onSelect(brain.id)}>{active ? 'Selected' : 'Select'}</Button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
