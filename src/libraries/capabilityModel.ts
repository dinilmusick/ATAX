/**
 * Standardized ATAX Capability domain model.
 *
 * Every Capability is composed of uniform Capability Endpoints:
 *   CAPABILITY
 *   ├── definition endpoint (default: compressed SKILL.md <= 150w, optional RULES.md <= 150w, executionKind = 'none')
 *   └── action endpoints[]
 *       ├── SKILL.md (mandatory, <= 150 words)
 *       ├── RULES.md (optional, <= 150 words)
 *       └── execution binding (optional, mutually exclusive: none | script | repo | api | mcp)
 *
 * Provider manifests are compatibility infrastructure and must not redefine this boundary.
 */

export type CapabilityEndpointRole = 'definition' | 'action';
export type CapabilityExecutionKind = 'none' | 'script' | 'repo' | 'api' | 'mcp';

export interface CapabilityEndpoint {
  id: string;
  slug: string;
  name: string;
  endpointRole: CapabilityEndpointRole;
  skillMd: string;
  rulesMd?: string | null;
  executionKind: CapabilityExecutionKind;
  executionTarget: Record<string, unknown>;
  description?: string;
}

export type ServiceType = 'api' | 'mcp';

export interface SkillFile {
  id: string;
  path: string;
  contentRef?: string;
}

export interface Skill {
  id: string;
  slug?: string;
  name: string;
  description?: string;
  files: SkillFile[];
}

export interface AccountReference {
  serviceId: string;
  providerId?: string;
  accountId?: string | null;
  alias?: string;
  authReference?: string | null;
  enabled?: boolean;
}

export interface ServiceOperation {
  id: string;
  slug?: string;
  name: string;
  description?: string;
  method?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
}

export interface Service {
  id: string;
  slug?: string;
  name: string;
  description?: string;
  type: ServiceType;
  providerId?: string;
  serviceFeature?: string;
  transport?: string;
  baseUrl?: string;
  operations: ServiceOperation[];
  accounts: AccountReference[];
  environmentIds?: string[];
  quotaUnit?: string;
  metadata?: Record<string, unknown>;
}

export type TargetEnvironmentKind =
  | 'local'
  | 'ci_cd'
  | 'compute'
  | 'cloud_shell'
  | 'containers'
  | 'functions'
  | 'vm'
  | 'fmrl'
  | 'storage'
  | 'inference';

export interface TargetEnvironment {
  id: string;
  slug?: string;
  name: string;
  providerId?: string;
  environmentKind?: TargetEnvironmentKind;
  runtime?: string;
  runtimeVersion?: string;
  supportedRuntimes?: string[];
  operatingSystem?: string;
  architecture?: string;
  cpu?: number;
  memoryMb?: number;
  diskMb?: number;
  network?: string;
  persistenceRequired?: boolean;
  persistenceSupported?: boolean;
  timeoutSeconds?: number;
  requirements?: string[];
  serviceIds: string[];
}

export interface EnvironmentRequirements {
  operatingSystem?: string;
  architecture?: string;
  cpu?: number;
  memoryMb?: number;
  diskMb?: number;
  persistenceRequired?: boolean;
  timeoutSeconds?: number;
}

export interface Script {
  id: string;
  slug?: string;
  name: string;
  description?: string;
  sourceRef: string;
  sourceContent?: string;
  sourceSha256?: string;
  language: string;
  runtime?: string;
  runtimeVersion?: string;
  entrypoint?: string;
  dependencies?: string[];
  environmentRequirements?: EnvironmentRequirements;
  requirements?: string[];
  targetEnvironments: TargetEnvironment[];
  inputSchema?: unknown;
  outputSchema?: unknown;
}

export interface RepositoryOperation {
  id: string;
  slug?: string;
  name: string;
  description?: string;
  entrypoint?: string;
  language?: string;
  runtime?: string;
  runtimeVersion?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  targetEnvironments?: TargetEnvironment[];
}

export interface StoredRepositoryAsset {
  repositoryId: string;
  assetRef: string;
  revision?: string;
  storageBackend: 'supabase_inline' | 'object_storage' | 'r2' | 'b2';
  contentSha256: string;
  sizeBytes: number;
  filesManifest: Array<{ path: string; sizeBytes: number }>;
  archivePayload?: string;
  storedAt?: string;
}

export interface Repository {
  id: string;
  slug?: string;
  name: string;
  originUrl: string;
  providerId?: string;
  account?: AccountReference;
  branch?: string;
  revision?: string;
  sourceAssetRef: string;
  sourceAssetSha256?: string;
  syncStatus?: 'pending' | 'synced' | 'error';
  lastSyncedAt?: string;
  operations: RepositoryOperation[];
  environmentRequirements?: EnvironmentRequirements;
  targetEnvironments: TargetEnvironment[];
}

export type Code = Script | Repository;

export interface Capability {
  id: string;
  slug?: string;
  name: string;
  description?: string;
  definitionEndpoint?: CapabilityEndpoint;
  endpoints?: CapabilityEndpoint[];
  skills: Skill[];
  services: Service[];
  code: Code[];
}

export interface CapabilityReference {
  capabilityId: string;
}

export interface WorkflowStepBinding {
  fromStepId: string;
  sourceOutput: string;
  targetInput: string;
}

export interface CapabilityWorkflowStep {
  id: string;
  capabilityId?: string;
  capabilitySlug?: string;
  kind?: 'skill' | 'service' | 'script' | 'repository' | 'capability';
  codeId?: string;
  operationSlug?: string;
  inputs?: Record<string, unknown>;
  inputBindings?: WorkflowStepBinding[];
  outputPreview?: Record<string, unknown>;
}

export interface CapabilityWorkflow {
  id: string;
  slug: string;
  name: string;
  description?: string;
  status: 'draft' | 'active' | 'archived';
  steps: CapabilityWorkflowStep[];
}
