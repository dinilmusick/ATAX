/**
 * Canonical ATAX Capability domain scaffold.
 *
 * Capability is the top-level ATAX ontology. Provider manifests are
 * compatibility infrastructure and must not redefine this boundary.
 */

export type ServiceType = 'api' | 'mcp';

export interface SkillFile {
  id: string;
  path: string;
  contentRef?: string;
}

export interface Skill {
  id: string;
  name: string;
  files: SkillFile[];
}

export interface AccountReference {
  serviceId: string;
  providerId?: string;
  accountId?: string;
  alias?: string;
}

export interface ServiceOperation {
  id: string;
  name: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
}

export interface Service {
  id: string;
  name: string;
  type: ServiceType;
  providerId?: string;
  operations: ServiceOperation[];
  accounts: AccountReference[];
  metadata?: Record<string, unknown>;
}

export interface TargetEnvironment {
  id: string;
  name: string;
  runtime?: string;
  runtimeVersion?: string;
  operatingSystem?: string;
  architecture?: string;
  cpu?: number;
  memoryMb?: number;
  diskMb?: number;
  network?: string;
  persistenceRequired?: boolean;
  timeoutSeconds?: number;
  requirements?: string[];
  serviceIds: string[];
}

export interface Script {
  id: string;
  name: string;
  sourceRef: string;
  language: string;
  runtime?: string;
  runtimeVersion?: string;
  entrypoint?: string;
  dependencies?: string[];
  targetEnvironments: TargetEnvironment[];
}

export interface RepositoryOperation {
  id: string;
  name: string;
  description?: string;
  entrypoint?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
}

export interface Repository {
  id: string;
  name: string;
  originUrl: string;
  providerId?: string;
  account?: AccountReference;
  revision?: string;
  sourceAssetRef: string;
  operations: RepositoryOperation[];
  targetEnvironments: TargetEnvironment[];
}

export type Code = Script | Repository;

export interface Capability {
  id: string;
  name: string;
  skills: Skill[];
  services: Service[];
  code: Code[];
}

export interface CapabilityReference {
  capabilityId: string;
}
