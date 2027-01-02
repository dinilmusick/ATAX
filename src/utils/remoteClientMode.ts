import type { ActiveTab } from '../types/substrate';
import { resolveModuleTabParam } from './ataxModuleTaxonomy';

export type AppTab = ActiveTab | 'local';

export const VALID_APP_TABS: readonly ActiveTab[] = [
  'master',
  'brains',
  'hydra',
  'ferna',
  'terra',
  'deployments',
  'intelligence',
  'skills',
  'workflows',
  'messages',
  'settings',
];

export interface AppDeepLinkState {
  tab: AppTab;
  session: string | null;
  autolive: 'view' | 'interact' | null;
  providerSessionId: string | null;
  startUrl: string | null;
  isRemote: boolean;
  remoteWorkerId: string | null;
  remotePlatform: string | null;
  localUiUrl: string | null;
}

export interface ScopedChatGroup {
  groupId: string;
  name: string;
  memberWorkerIds?: string[];
  [key: string]: unknown;
}

export interface RemoteAgoraScopeResult<T extends ScopedChatGroup> {
  shouldFetchFleetWorkers: boolean;
  canManageGroups: boolean;
  cloudChannelId: string | null;
  visibleGroups: T[];
}

export type RemoteApprovalStatus = 'approved' | 'pending' | 'denied' | 'revoked' | 'not_requested';

export interface RemoteApprovalReconciliationInput {
  remoteAuthStatus?: {
    found?: boolean;
    approved?: boolean;
    status?: string | null;
    request_id?: string | null;
    request?: {
      email?: string | null;
      status?: string | null;
      device_label?: string | null;
      display_name?: string | null;
      platform?: string | null;
      updated_at?: string | null;
      created_at?: string | null;
    } | null;
  } | null;
  mcpAuthorized?: boolean;
  pairedDevice?: {
    workerId?: string | null;
    deviceName?: string | null;
    hostname?: string | null;
    platform?: string | null;
    online?: boolean;
    status?: string | null;
    revokedAt?: string | null;
    lastHeartbeatAt?: string | null;
    createdAt?: string | null;
  } | null;
  pendingEnrollment?: {
    sessionId?: string | null;
    workerId?: string | null;
    deviceName?: string | null;
    status?: string | null;
  } | null;
}

export interface ReconciledRemoteApproval {
  status: RemoteApprovalStatus;
  label: string;
  source: 'remote_auth' | 'paired_device' | 'pending_enrollment' | 'none';
}

export const FALLBACK_REMOTE_DEVICE_LABELS = new Set(['ataverse-remote', 'atax-remote', 'remote']);

export const REMOTE_FORBIDDEN_INTERNAL_TERMS = [
  'on-device dag',
  'supabase ledger',
  'postgrest',
  'cloudflare d1',
] as const;

export function parseAppDeepLink(search: string): AppDeepLinkState {
  const params = new URLSearchParams(search || '');
  const rawParam = params.get('tab');
  const isRemote = params.get('mode') === 'remote';
  const remoteWorkerId = (params.get('workerId') || '').trim() || null;
  const remotePlatform = (params.get('platform') || '').trim() || null;
  const localUiUrl = (params.get('localUiUrl') || '').trim() || null;

  const normalizedRawParam = (rawParam || '').trim().toLowerCase();
  const mappedLocalTab =
    normalizedRawParam === 'local' || normalizedRawParam === 'device' || normalizedRawParam === 'remote-device'
      ? 'local'
      : null;
  const rawTab = mappedLocalTab ?? resolveModuleTabParam(rawParam);
  const session = (params.get('session') || '').trim() || null;
  const rawAuto = params.get('autolive');
  const autolive: 'view' | 'interact' | null =
    rawAuto === 'interact' ? 'interact' : rawAuto === 'view' ? 'view' : null;

  const canOpenLocalTab = isRemote || Boolean(localUiUrl);
  const tab: AppTab =
    rawTab &&
    (VALID_APP_TABS.includes(rawTab as ActiveTab) || (rawTab === 'local' && canOpenLocalTab))
      ? (rawTab as AppTab)
      : session
        ? 'messages'
        : 'master';

  return {
    tab,
    session,
    autolive,
    providerSessionId: (params.get('providerSessionId') || '').trim() || null,
    startUrl: (params.get('startUrl') || '').trim() || null,
    isRemote,
    remoteWorkerId,
    remotePlatform,
    localUiUrl,
  };
}

export function isParticipantGroupForWorker(
  group: Pick<ScopedChatGroup, 'memberWorkerIds'>,
  workerId: string | null | undefined,
): boolean {
  const cleanWorkerId = String(workerId || '').trim();
  if (!cleanWorkerId) return false;
  if (!Array.isArray(group?.memberWorkerIds)) return false;
  return group.memberWorkerIds.some((member) => String(member || '').trim() === cleanWorkerId);
}

export function buildRemoteAgoraScope<T extends ScopedChatGroup>(opts: {
  isRemote: boolean;
  remoteWorkerId: string | null | undefined;
  groups: T[];
}): RemoteAgoraScopeResult<T> {
  const cleanWorkerId = String(opts.remoteWorkerId || '').trim() || null;
  if (!opts.isRemote) {
    return {
      shouldFetchFleetWorkers: true,
      canManageGroups: true,
      cloudChannelId: null,
      visibleGroups: Array.isArray(opts.groups) ? opts.groups : [],
    };
  }

  return {
    shouldFetchFleetWorkers: false,
    canManageGroups: false,
    cloudChannelId: cleanWorkerId,
    visibleGroups:
      cleanWorkerId && Array.isArray(opts.groups)
        ? opts.groups.filter((group) => isParticipantGroupForWorker(group, cleanWorkerId))
        : [],
  };
}

export function isFallbackRemoteDeviceLabel(label: string | null | undefined): boolean {
  const normalized = String(label || '').trim().toLowerCase();
  if (!normalized) return false;
  return FALLBACK_REMOTE_DEVICE_LABELS.has(normalized);
}

export function resolveDeviceDisplayName(input: {
  deviceName?: string | null;
  hostname?: string | null;
  deviceLabel?: string | null;
  workerId?: string | null;
}): string {
  const candidates = [
    input.deviceName,
    input.hostname,
    isFallbackRemoteDeviceLabel(input.deviceLabel) ? null : input.deviceLabel,
    input.workerId,
  ];
  for (const candidate of candidates) {
    const clean = String(candidate || '').trim();
    if (clean) return clean;
  }
  return 'This Device';
}

export function reconcileRemoteApprovalState(
  input: RemoteApprovalReconciliationInput,
): ReconciledRemoteApproval {
  const rawAuthStatus = String(
    input.remoteAuthStatus?.status || input.remoteAuthStatus?.request?.status || '',
  )
    .trim()
    .toLowerCase();

  if (input.remoteAuthStatus?.approved || rawAuthStatus === 'approved' || input.mcpAuthorized) {
    return { status: 'approved', label: 'Approved', source: 'remote_auth' };
  }

  if (input.pairedDevice && !input.pairedDevice.revokedAt) {
    return { status: 'approved', label: 'Approved', source: 'paired_device' };
  }

  if (rawAuthStatus === 'pending' || input.pendingEnrollment) {
    return {
      status: 'pending',
      label: 'Pending approval',
      source: rawAuthStatus === 'pending' ? 'remote_auth' : 'pending_enrollment',
    };
  }

  if (rawAuthStatus === 'denied') {
    return { status: 'denied', label: 'Denied', source: 'remote_auth' };
  }

  if (rawAuthStatus === 'revoked' || input.pairedDevice?.revokedAt) {
    return {
      status: 'revoked',
      label: 'Revoked',
      source: rawAuthStatus === 'revoked' ? 'remote_auth' : 'paired_device',
    };
  }

  return { status: 'not_requested', label: 'Not requested', source: 'none' };
}
