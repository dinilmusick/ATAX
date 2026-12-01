import type { CapabilityRecord } from '../types/substrate';

export interface CapabilityOverlayState {
  customCapabilities: CapabilityRecord[];
  capabilityOverrides: Record<string, Partial<CapabilityRecord>>;
  deletedCapabilityIds: string[];
}

export function slugifyCapabilityText(input: string): string {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || `capability-${Date.now().toString(36)}`;
}

export function createEmptyCapabilityRecord(params: {
  id?: string;
  name: string;
  slug?: string;
  description?: string;
  status?: string;
}): CapabilityRecord {
  const name = params.name.trim() || 'Untitled Capability';
  const slug = slugifyCapabilityText(params.slug?.trim() || name);
  const id = params.id?.trim() || `custom-cap-${slug}-${Date.now().toString(36)}`;
  return {
    id,
    slug,
    name,
    description: (params.description || '').trim(),
    status: (params.status || 'active').trim() || 'active',
    isSkillBacked: false,
    skills: [],
    services: [],
    scripts: [],
    repos: [],
    endpoints: [],
    mcpServers: [],
    mcpExports: [],
  };
}

export function normalizeCapabilityRecord(
  input: Partial<CapabilityRecord> & { id?: string; name?: string; slug?: string }
): CapabilityRecord {
  const name = (input.name || input.slug || 'Untitled Capability').trim();
  const slug = slugifyCapabilityText(input.slug?.trim() || name);
  const id = input.id?.trim() || `custom-cap-${slug}-${Date.now().toString(36)}`;
  return {
    id,
    slug,
    name,
    description: typeof input.description === 'string' ? input.description : '',
    status: typeof input.status === 'string' && input.status.trim() ? input.status.trim() : 'active',
    isSkillBacked: Boolean(input.isSkillBacked),
    skills: Array.isArray(input.skills) ? input.skills : [],
    services: Array.isArray(input.services) ? input.services : [],
    scripts: Array.isArray(input.scripts) ? input.scripts : [],
    repos: Array.isArray(input.repos) ? input.repos : [],
    endpoints: Array.isArray(input.endpoints) ? input.endpoints : [],
    mcpServers: Array.isArray(input.mcpServers) ? input.mcpServers : [],
    mcpExports: Array.isArray(input.mcpExports) ? input.mcpExports : [],
  };
}

function applyCapabilityOverride(
  cap: CapabilityRecord,
  override?: Partial<CapabilityRecord>
): CapabilityRecord {
  if (!override) return cap;
  return {
    ...cap,
    ...(override.name !== undefined ? { name: override.name } : {}),
    ...(override.slug !== undefined ? { slug: override.slug } : {}),
    ...(override.description !== undefined ? { description: override.description } : {}),
    ...(override.status !== undefined ? { status: override.status } : {}),
    ...(override.skills !== undefined ? { skills: override.skills } : {}),
    ...(override.services !== undefined ? { services: override.services } : {}),
    ...(override.scripts !== undefined ? { scripts: override.scripts } : {}),
    ...(override.repos !== undefined ? { repos: override.repos } : {}),
    ...(override.endpoints !== undefined ? { endpoints: override.endpoints } : {}),
    ...(override.mcpServers !== undefined ? { mcpServers: override.mcpServers } : {}),
    ...(override.mcpExports !== undefined ? { mcpExports: override.mcpExports } : {}),
  };
}

export function mergeCapabilitiesCatalog(
  baseCapabilities: CapabilityRecord[],
  overlay: CapabilityOverlayState
): CapabilityRecord[] {
  const deletedSet = new Set(overlay.deletedCapabilityIds || []);
  const overrides = overlay.capabilityOverrides || {};
  const resultMap = new Map<string, CapabilityRecord>();

  for (const base of baseCapabilities) {
    if (deletedSet.has(base.id) || deletedSet.has(base.slug)) continue;
    const override = overrides[base.id] || overrides[base.slug];
    const merged = applyCapabilityOverride(base, override);
    resultMap.set(merged.id, merged);
  }

  for (const custom of overlay.customCapabilities || []) {
    if (deletedSet.has(custom.id) || deletedSet.has(custom.slug)) continue;
    const normalized = normalizeCapabilityRecord(custom);
    const override = overrides[normalized.id] || overrides[normalized.slug];
    resultMap.set(normalized.id, applyCapabilityOverride(normalized, override));
  }

  return Array.from(resultMap.values()).sort((a, b) => a.name.localeCompare(b.name));
}
