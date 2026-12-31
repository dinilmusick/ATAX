import type { ProviderAccountSummary } from '../types/substrate';
import { syncVisualStateToServer } from './graphAnnotations';

export const CUSTOM_ACCOUNT_GROUPS_STORAGE_KEY = 'atax.customAccountGroups.v1';

export interface CustomAccountGroup {
  groupId: string;
  displayName: string;
  /** Optional email address rule; accounts across any provider matching this email auto-join. */
  emailMatch: string | null;
  /** Explicit manual account keys (`provider:alias`) assigned to this group. */
  memberAccountIds: string[];
  /** Explicit manual exclusions (`provider:alias`) so a user can opt an account out of an email rule. */
  excludedAccountIds?: string[];
  createdAt: string;
  updatedAt: string;
}

export type CustomGroupMatchSource = 'email' | 'manual' | 'both';

export interface ResolvedCustomAccountGroup extends CustomAccountGroup {
  accounts: ProviderAccountSummary[];
  /** Internal provider-keyed view preserved for routing, Vault keys, and provider diagnostics. */
  accountsByProvider: Record<string, ProviderAccountSummary[]>;
  matchSources: Record<string, CustomGroupMatchSource>;
}

export interface ResolvedCustomAccountGroupsResult {
  groups: ResolvedCustomAccountGroup[];
  ungrouped: ProviderAccountSummary[];
  /** Internal provider-keyed index across all accounts. */
  internalByProvider: Record<string, ProviderAccountSummary[]>;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function accountKeyOf(account: Pick<ProviderAccountSummary, 'provider' | 'alias'>): string {
  return `${account.provider}:${account.alias}`;
}

export function normalizeEmailAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.trim().toLowerCase();
  if (!clean || !EMAIL_REGEX.test(clean)) return null;
  return clean;
}

export function extractAccountEmails(account: ProviderAccountSummary): string[] {
  const found = new Set<string>();
  const candidates: unknown[] = [
    account.accountId,
    account.alias,
    account.metadata?.email,
    account.metadata?.accountEmail,
    account.metadata?.userEmail,
    account.metadata?.ownerEmail,
    account.metadata?.login,
    account.metadata?.username,
    account.metadata?.verifiedEmail,
  ];
  for (const raw of candidates) {
    const email = normalizeEmailAddress(raw);
    if (email) found.add(email);
  }
  return [...found];
}

export function matchesGroupEmailRule(
  account: ProviderAccountSummary,
  emailMatch: string | null | undefined,
): boolean {
  const normalizedTarget = normalizeEmailAddress(emailMatch);
  if (!normalizedTarget) return false;
  return extractAccountEmails(account).includes(normalizedTarget);
}

/**
 * Internal canonical grouping keyed strictly by service provider.
 * Vault keys (`provider:alias`), router health probes, and provider catalogs rely on this map.
 */
export function groupAccountsByProviderInternal(
  accounts: ProviderAccountSummary[],
): Record<string, ProviderAccountSummary[]> {
  const map: Record<string, ProviderAccountSummary[]> = {};
  for (const account of accounts) {
    const provider = String(account.provider || 'unknown').trim().toLowerCase() || 'unknown';
    if (!map[provider]) {
      map[provider] = [];
    }
    map[provider].push(account);
  }
  return map;
}

export function resolveCustomAccountGroups(
  accounts: ProviderAccountSummary[],
  customGroups: CustomAccountGroup[],
): ResolvedCustomAccountGroupsResult {
  const internalByProvider = groupAccountsByProviderInternal(accounts);
  const groupedAccountKeys = new Set<string>();

  const groups: ResolvedCustomAccountGroup[] = customGroups.map((group) => {
    const manualSet = new Set(Array.isArray(group.memberAccountIds) ? group.memberAccountIds : []);
    const excludedSet = new Set(Array.isArray(group.excludedAccountIds) ? group.excludedAccountIds : []);
    const matched: ProviderAccountSummary[] = [];
    const matchSources: Record<string, CustomGroupMatchSource> = {};

    for (const account of accounts) {
      const key = accountKeyOf(account);
      if (excludedSet.has(key)) continue;
      const isManual = manualSet.has(key);
      const isEmailMatch = matchesGroupEmailRule(account, group.emailMatch);
      if (!isManual && !isEmailMatch) continue;
      matched.push(account);
      groupedAccountKeys.add(key);
      matchSources[key] = isManual && isEmailMatch ? 'both' : isEmailMatch ? 'email' : 'manual';
    }

    return {
      ...group,
      memberAccountIds: [...manualSet],
      excludedAccountIds: [...excludedSet],
      accounts: matched,
      accountsByProvider: groupAccountsByProviderInternal(matched),
      matchSources,
    };
  });

  const ungrouped = accounts.filter((account) => !groupedAccountKeys.has(accountKeyOf(account)));
  return { groups, ungrouped, internalByProvider };
}

export function createCustomGroupRecord(
  displayName: string,
  options?: { emailMatch?: string | null; memberAccountIds?: string[]; now?: string },
): CustomAccountGroup {
  const trimmedName = displayName.trim();
  const explicitEmail = normalizeEmailAddress(options?.emailMatch);
  const inferredEmail = explicitEmail || normalizeEmailAddress(trimmedName);
  const now = options?.now || new Date().toISOString();
  const slug = (trimmedName || inferredEmail || 'group')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'group';
  const suffix = Math.random().toString(36).slice(2, 7);

  return {
    groupId: `cgrp-${slug}-${Date.now().toString(36)}-${suffix}`,
    displayName: trimmedName || inferredEmail || 'Untitled Group',
    emailMatch: inferredEmail,
    memberAccountIds: Array.from(new Set(options?.memberAccountIds || [])),
    excludedAccountIds: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function updateCustomGroupRecord(
  groups: CustomAccountGroup[],
  groupId: string,
  patch: { displayName?: string; emailMatch?: string | null },
  now = new Date().toISOString(),
): CustomAccountGroup[] {
  return groups.map((group) => {
    if (group.groupId !== groupId) return group;
    const nextName =
      typeof patch.displayName === 'string' && patch.displayName.trim()
        ? patch.displayName.trim()
        : group.displayName;
    const nextEmailMatch =
      patch.emailMatch === undefined
        ? group.emailMatch
        : patch.emailMatch
          ? normalizeEmailAddress(patch.emailMatch)
          : null;
    return {
      ...group,
      displayName: nextName,
      emailMatch: nextEmailMatch,
      updatedAt: now,
    };
  });
}

export function deleteCustomGroupRecord(
  groups: CustomAccountGroup[],
  groupId: string,
): CustomAccountGroup[] {
  return groups.filter((group) => group.groupId !== groupId);
}

export function assignAccountToGroup(
  groups: CustomAccountGroup[],
  groupId: string,
  accountKey: string,
  now = new Date().toISOString(),
): CustomAccountGroup[] {
  return groups.map((group) => {
    if (group.groupId !== groupId) return group;
    const members = new Set(group.memberAccountIds || []);
    members.add(accountKey);
    const excluded = new Set(group.excludedAccountIds || []);
    excluded.delete(accountKey);
    return {
      ...group,
      memberAccountIds: [...members],
      excludedAccountIds: [...excluded],
      updatedAt: now,
    };
  });
}

export function removeAccountFromGroup(
  groups: CustomAccountGroup[],
  groupId: string,
  accountKey: string,
  account?: ProviderAccountSummary,
  now = new Date().toISOString(),
): CustomAccountGroup[] {
  return groups.map((group) => {
    if (group.groupId !== groupId) return group;
    const members = (group.memberAccountIds || []).filter((id) => id !== accountKey);
    const excluded = new Set(group.excludedAccountIds || []);
    if (account && matchesGroupEmailRule(account, group.emailMatch)) {
      excluded.add(accountKey);
    }
    return {
      ...group,
      memberAccountIds: members,
      excludedAccountIds: [...excluded],
      updatedAt: now,
    };
  });
}

export function moveAccountToGroup(
  groups: CustomAccountGroup[],
  targetGroupId: string | null,
  account: ProviderAccountSummary,
  now = new Date().toISOString(),
): CustomAccountGroup[] {
  const key = accountKeyOf(account);
  return groups.map((group) => {
    const members = new Set(group.memberAccountIds || []);
    const excluded = new Set(group.excludedAccountIds || []);
    if (group.groupId === targetGroupId) {
      members.add(key);
      excluded.delete(key);
    } else {
      members.delete(key);
      if (matchesGroupEmailRule(account, group.emailMatch)) {
        excluded.add(key);
      }
    }
    return {
      ...group,
      memberAccountIds: [...members],
      excludedAccountIds: [...excluded],
      updatedAt: now,
    };
  });
}

export function normalizeCustomAccountGroups(raw: unknown): CustomAccountGroup[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: CustomAccountGroup[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<CustomAccountGroup>;
    const groupId = typeof obj.groupId === 'string' && obj.groupId.trim() ? obj.groupId.trim() : '';
    const displayName = typeof obj.displayName === 'string' && obj.displayName.trim() ? obj.displayName.trim() : '';
    if (!groupId || !displayName || seen.has(groupId)) continue;
    seen.add(groupId);
    const now = new Date().toISOString();
    out.push({
      groupId,
      displayName,
      emailMatch: normalizeEmailAddress(obj.emailMatch),
      memberAccountIds: Array.isArray(obj.memberAccountIds)
        ? Array.from(new Set(obj.memberAccountIds.filter((id): id is string => typeof id === 'string' && Boolean(id.trim()))))
        : [],
      excludedAccountIds: Array.isArray(obj.excludedAccountIds)
        ? Array.from(new Set(obj.excludedAccountIds.filter((id): id is string => typeof id === 'string' && Boolean(id.trim()))))
        : [],
      createdAt: typeof obj.createdAt === 'string' && obj.createdAt ? obj.createdAt : now,
      updatedAt: typeof obj.updatedAt === 'string' && obj.updatedAt ? obj.updatedAt : now,
    });
  }
  return out;
}

export function loadCustomAccountGroups(): CustomAccountGroup[] {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(CUSTOM_ACCOUNT_GROUPS_STORAGE_KEY);
    if (!raw) return [];
    return normalizeCustomAccountGroups(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveCustomAccountGroups(
  groups: CustomAccountGroup[],
  options?: { immediate?: boolean },
): void {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') return;
  try {
    window.localStorage.setItem(
      CUSTOM_ACCOUNT_GROUPS_STORAGE_KEY,
      JSON.stringify(normalizeCustomAccountGroups(groups)),
    );
    syncVisualStateToServer(options);
  } catch {
    // ignore storage quota errors
  }
}
