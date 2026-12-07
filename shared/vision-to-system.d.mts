import type {
  AttachedCapabilityItem,
  CapabilityRecord,
  CustomDomainNodeItem,
  CustomEdgeItem,
  GoalGraphNodeData,
  LinkedRepoSpec,
  NativeCapabilityTransferAsset,
  RepoTopology,
  TaskGraphNodeData,
  VisionGraphNodeData,
} from '../src/types/substrate';

export const VALID_REPO_TOPOLOGIES: readonly RepoTopology[];

export function slugifySegment(value: string | null | undefined, fallback?: string): string;

export function normalizeLinkedRepo(
  input: string | Partial<LinkedRepoSpec> | null | undefined,
  defaultTopology?: RepoTopology
): LinkedRepoSpec;

export interface VisionToSystemConversionResult {
  systemNode: CustomDomainNodeItem;
  subsystemNodes: CustomDomainNodeItem[];
  nestedSubsystemNodes: CustomDomainNodeItem[];
  allNodes: CustomDomainNodeItem[];
  idMap: Record<string, string>;
  scopeMap: Record<string, string>;
  remappedEdges: CustomEdgeItem[];
  removedEdgeIds: string[];
  removedAttachedCapabilityIds: string[];
  capabilityTransferManifest: Array<
    NativeCapabilityTransferAsset & {
      targetNodeId: string;
      targetNodeTitle: string;
      targetNodeKind: CustomDomainNodeItem['domainKind'];
    }
  >;
}

export function convertVisionHierarchyToSystem(params: {
  vision: Partial<VisionGraphNodeData> & { id: string; title?: string; x?: number; y?: number };
  goals?: Array<Partial<GoalGraphNodeData> & { id: string; visionId?: string | null; x?: number; y?: number }>;
  tasks?: Array<Partial<TaskGraphNodeData> & { id: string; goalId?: string | null; x?: number; y?: number }>;
  attachedCapabilities?: AttachedCapabilityItem[];
  customEdges?: CustomEdgeItem[];
  capabilitiesCatalog?: CapabilityRecord[];
  linkedRepo: string | Partial<LinkedRepoSpec>;
  subsystemRepoOverrides?: Record<string, string>;
  idPrefix?: string;
}): VisionToSystemConversionResult;
