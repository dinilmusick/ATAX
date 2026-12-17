export interface AtaxModuleDefinition {
  id: 'brains' | 'hydra' | 'ferna' | 'terra' | 'deployments' | 'intelligence' | 'skills' | 'workflows' | 'settings';
  label: string;
  description: string;
  toolName: string;
  toolPrefixes: string[];
  toolNames: string[];
  stateTools: string[];
  frontendStatePath: string;
  fallback?: boolean;
}
export const ATAX_MODULES: readonly AtaxModuleDefinition[];
export const ATAX_EXCLUDED_MCP_TOOLS: readonly string[];
export function getAtaxModule(id: string): AtaxModuleDefinition | null;
