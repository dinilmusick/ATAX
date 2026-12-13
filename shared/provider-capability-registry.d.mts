export type ExecutionMode = 'direct_delegated' | 'direct_signed_operation' | 'mediated';

export interface ProviderGrantRequirements {
  grantModes: readonly string[];
  defaultGrantMode: string;
  defaultTtlSeconds: number;
  maxTtlSeconds: number;
  renewable: boolean;
  providerEnforcesUseLimit: boolean;
  revocationSupported: boolean;
  securityBoundary: string;
}

export interface ProviderCapabilityEntry {
  id: string;
  provider: string;
  operation: string;
  description: string;
  supportedModes: readonly ExecutionMode[];
  defaultMode: ExecutionMode;
  directExecutionAvailable: boolean;
  mediationMandatory: boolean;
  allowedMethods: readonly string[];
  resourcePattern: string;
  requiredPermissions: readonly string[];
  requiredAccountIdentity: string;
  grantRequirements: ProviderGrantRequirements;
  corsBrowserCompatible: boolean;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
}

export declare const EXECUTION_MODES: Readonly<{
  DIRECT_DELEGATED: 'direct_delegated';
  DIRECT_SIGNED_OPERATION: 'direct_signed_operation';
  MEDIATED: 'mediated';
}>;

export declare const PROVIDER_CAPABILITY_REGISTRY: readonly ProviderCapabilityEntry[];

export declare function listProviderCapabilities(filter?: {
  provider?: string;
  mode?: string;
  operation?: string;
  directOnly?: boolean;
}): ProviderCapabilityEntry[];

export declare function findProviderCapability(
  providerOrId: string,
  operation?: string | null,
): ProviderCapabilityEntry | null;

export declare function validateCapabilityResource(
  capability: ProviderCapabilityEntry,
  resource: string,
): boolean;

export declare function summarizeProviderCapabilities(): Record<
  string,
  {
    provider: string;
    total: number;
    directDelegated: number;
    directSigned: number;
    mediatedOnly: number;
    capabilities: Array<{
      id: string;
      operation: string;
      defaultMode: ExecutionMode;
      maxTtlSeconds: number;
      providerEnforcesUseLimit: boolean;
      revocationSupported: boolean;
    }>;
  }
>;
