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

export declare const VALID_REPO_TOPOLOGIES: readonly RepoTopology[];
export declare const DEFAULT_ATAX_SKILLS_ONLY_REPO: string;
export declare const DEFAULT_ATAX_CAPABILITIES_REPO: string;

export interface AtaxGitHubAccountConfig {
  alias: string | null;
  owner: string | null;
  skillsOnlyRepo?: string;
  capabilitiesRepo?: string;
  updatedAt?: string | null;
}

export interface GeneratedCapabilityLedgerEntry {
  slug: string;
  name: string;
  description: string;
  status: string;
  tags: string[];
  sourceSystemId: string;
  sourceNodeId: string;
  sourceNodeKind: CustomDomainNodeItem['domainKind'];
  storageAccountAlias: string | null;
  repos: Array<{
    repository: string;
    branch: string;
    path?: string;
    role: string;
  }>;
  metadata: {
    managedAsAtaxCapability: boolean;
    convertedFromVisionId: string;
    readableKey: string;
    transferredCapabilityCount: number;
  };
}

export declare function slugifySegment(value: string | null | undefined, fallback?: string): string;

export declare function normalizeLinkedRepo(
  input: string | Partial<LinkedRepoSpec> | null | undefined,
  defaultTopology?: RepoTopology
): LinkedRepoSpec;

export declare function classifyCapabilityForAtaxRepo(
  capability?: Record<string, any>
): 'skills_only' | 'full';

export interface AtaxCapabilityRepoPlan {
  configured: boolean;
  accountAlias: string | null;
  owner: string | null;
  repositories: {
    skillsOnly: {
      name: string;
      fullName: string | null;
      count: number;
      items: Array<{
        id: string;
        slug: string;
        name: string;
        bucket: 'skills_only';
        targetRepo: string;
        manifestPath: string;
        readmePath: string;
      }>;
    };
    fullCapabilities: {
      name: string;
      fullName: string | null;
      count: number;
      capabilities: Array<{
        id: string;
        slug: string;
        name: string;
        bucket: 'full';
        targetRepo: string;
        manifestPath: string;
        readmePath: string;
      }>;
      workflows: Array<{
        id: string;
        slug: string;
        name: string;
        sourceTaskId: string | null;
        bucket: 'full';
        targetRepo: string;
        manifestPath: string;
      }>;
    };
  };
}

export declare function buildAtaxCapabilityRepoPlan(params: {
  capabilities?: Array<Record<string, any>>;
  workflows?: Array<Record<string, any>>;
  ataxGitHubAccount?: AtaxGitHubAccountConfig | null;
}): AtaxCapabilityRepoPlan;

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
  managedAsAtaxCapability: boolean;
  generatedCapabilityEntries: GeneratedCapabilityLedgerEntry[];
}

export declare function convertVisionHierarchyToSystem(params: {
  vision: Partial<VisionGraphNodeData> & { id: string; title?: string; scopeKey?: string; x?: number; y?: number; domainTags?: string[] };
  goals?: Array<Partial<GoalGraphNodeData> & { id: string; visionId?: string | null; x?: number; y?: number; domainTags?: string[] }>;
  tasks?: Array<Partial<TaskGraphNodeData> & { id: string; goalId?: string | null; x?: number; y?: number; domainTags?: string[] }>;
  attachedCapabilities?: AttachedCapabilityItem[];
  customEdges?: CustomEdgeItem[];
  capabilitiesCatalog?: CapabilityRecord[];
  linkedRepo?: string | Partial<LinkedRepoSpec> | null;
  subsystemRepoOverrides?: Record<string, string>;
  idPrefix?: string;
  sourceScopeKey?: string;
  targetScopeKey?: string;
  autoCreateInAtaxAccount?: boolean;
  ataxGitHubAccount?: AtaxGitHubAccountConfig | null;
}): VisionToSystemConversionResult;
