export const AGORA_PLAN_NODES_STORAGE_KEY = 'atax:agora:plan-nodes:v1';

export interface AgoraPlanNodeRecord {
  id: string;
  /** Strictly required parent chat node id (groupId or remote workerId). */
  parentChatId: string;
  title: string;
  /** Linked board id inside the parent chat channel's board store. */
  boardId?: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * Pure factory: creates a new Plan node strictly tethered to an existing Chat node.
 * Throws if parentChatId is empty so standalone/orphan Plan nodes can never be created directly.
 */
export function createPlanNodeForChat(
  parentChatId: string,
  title?: string,
  existing: AgoraPlanNodeRecord[] = [],
  boardId?: string,
): AgoraPlanNodeRecord {
  const cleanParentId = String(parentChatId || '').trim();
  if (!cleanParentId) {
    throw new Error('Cannot create a Plan node without a parent Chat node.');
  }
  const siblings = existing.filter((n) => n.parentChatId === cleanParentId);
  const resolvedTitle = (title || '').trim() || `Plan ${siblings.length + 1}`;
  const now = Date.now();
  return {
    id: `plan-${now}-${Math.random().toString(36).slice(2, 7)}`,
    parentChatId: cleanParentId,
    title: resolvedTitle,
    boardId,
    createdAt: now,
    updatedAt: now,
  };
}

export function getPlansForChat(
  nodes: readonly AgoraPlanNodeRecord[],
  parentChatId: string | null | undefined,
): AgoraPlanNodeRecord[] {
  const clean = String(parentChatId || '').trim();
  if (!clean) return [];
  return nodes.filter((n) => n.parentChatId === clean);
}

export function getParentChatIdForPlan(
  nodes: readonly AgoraPlanNodeRecord[],
  planNodeId: string | null | undefined,
): string | null {
  const clean = String(planNodeId || '').trim();
  if (!clean) return null;
  return nodes.find((n) => n.id === clean)?.parentChatId ?? null;
}

export function removePlanNode(
  nodes: readonly AgoraPlanNodeRecord[],
  planNodeId: string,
): AgoraPlanNodeRecord[] {
  return nodes.filter((n) => n.id !== planNodeId);
}

export function renamePlanNode(
  nodes: readonly AgoraPlanNodeRecord[],
  planNodeId: string,
  nextTitle: string,
): AgoraPlanNodeRecord[] {
  const cleanTitle = nextTitle.trim();
  if (!cleanTitle) return [...nodes];
  const now = Date.now();
  return nodes.map((n) =>
    n.id === planNodeId ? { ...n, title: cleanTitle, updatedAt: now } : n,
  );
}

export function loadAgoraPlanNodes(): AgoraPlanNodeRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(AGORA_PLAN_NODES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is AgoraPlanNodeRecord =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        typeof item.parentChatId === 'string' &&
        item.parentChatId.trim().length > 0 &&
        typeof item.title === 'string',
    );
  } catch {
    return [];
  }
}

export function saveAgoraPlanNodes(nodes: readonly AgoraPlanNodeRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AGORA_PLAN_NODES_STORAGE_KEY, JSON.stringify(nodes));
  } catch {
    // Ignore storage quota errors
  }
}
