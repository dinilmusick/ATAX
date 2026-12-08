export type CapabilityEndpointRole = 'definition' | 'action';
export type CapabilityExecutionKind = 'none' | 'script' | 'repo' | 'api' | 'mcp';

export interface StandardizedCapabilityEndpoint {
  id: string;
  slug: string;
  name: string;
  endpointRole: CapabilityEndpointRole;
  skillMd: string;
  rulesMd: string | null;
  executionKind: CapabilityExecutionKind;
  executionTarget: Record<string, unknown>;
  description: string;
  method: string;
  urlTemplate: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  authReference: string | null;
  sideEffect: string;
  idempotent: boolean;
  mcpExposed: boolean;
  confirmationRequired: boolean;
}

export const MAX_ENDPOINT_MARKDOWN_WORDS: number;
export const DEFINITION_ENDPOINT_SLUG: string;
export const ENDPOINT_ROLES: readonly CapabilityEndpointRole[];
export const EXECUTION_KINDS: readonly CapabilityExecutionKind[];

export function slugifyEndpointText(input: unknown): string;
export function countMarkdownWords(text: unknown): number;
export function compressToCavemanSkillMd(title: unknown, description?: unknown, maxWords?: number): string;
export function resolveMutuallyExclusiveBinding(input?: Record<string, unknown>): {
  executionKind: CapabilityExecutionKind;
  executionTarget: Record<string, unknown>;
};
export function validateCapabilityEndpoint(input: Record<string, unknown>): StandardizedCapabilityEndpoint;
export function normalizeCapabilityEndpoints(capability: Record<string, unknown>): {
  definitionEndpoint: StandardizedCapabilityEndpoint;
  endpoints: StandardizedCapabilityEndpoint[];
};
