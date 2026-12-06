export interface IntelligenceRequirementInput {
  minimum?: number;
  tolerance?: number;
  dimensions?: Record<string, number>;
  weights?: Record<string, number>;
  domainTags?: string[];
  domains?: string[];
  requiredCapabilities?: string[];
  capabilities?: string[];
  [key: string]: unknown;
}

export interface NormalizedIntelligenceRequirement {
  readonly minimum: number;
  readonly tolerance: number;
  readonly dimensions: Readonly<Record<string, number>>;
  readonly weights: Readonly<Record<string, number>>;
  readonly totalWeight: number;
  readonly domainTags: readonly string[];
  readonly requiredCapabilities: readonly string[];
}

export interface NormalizedIntelligenceProfile {
  readonly id: string | null;
  readonly modelId: string | null;
  readonly providerId: string | null;
  readonly alias: string | null;
  readonly dimensions: Readonly<Record<string, number>>;
  readonly minimum: number;
  readonly weights: Readonly<Record<string, number>>;
  readonly domainTags: readonly string[];
  readonly requiredCapabilities: readonly string[];
}

export interface IntelligenceFitSummary {
  readonly fit: number;
  readonly distance: number;
  readonly tolerance?: number;
  readonly eligible: boolean;
  readonly minimumScore?: number;
  readonly missingDimensions?: readonly string[];
  readonly missingDomains?: readonly string[];
  readonly missingCapabilities?: readonly string[];
  readonly dimensionFit?: Readonly<Record<string, number>>;
}

export interface RoamSocketMatch {
  socket: Record<string, unknown>;
  socketType: string;
  socketId: string;
  effectiveRequirement: NormalizedIntelligenceRequirement;
  fit: IntelligenceFitSummary;
  urgency: number;
}

export function normalizeIntelligenceRequirement(input?: IntelligenceRequirementInput): NormalizedIntelligenceRequirement;
export function resolveEffectiveSocketRequirement(
  socket: Record<string, unknown> | null | undefined,
  socketsByKey?: Map<string, Record<string, unknown>>,
): NormalizedIntelligenceRequirement;
export function normalizeIntelligenceProfile(input?: Record<string, unknown>): NormalizedIntelligenceProfile;
export function intelligenceFit(
  requirement: IntelligenceRequirementInput,
  profile: Record<string, unknown>,
): Required<IntelligenceFitSummary>;
export function rankIntelligenceCandidates<T extends Record<string, unknown>>(
  requirement: IntelligenceRequirementInput,
  candidates?: T[],
  now?: number,
): Array<T & { available: boolean; suitability: Required<IntelligenceFitSummary>; routingScore: number }>;
export function validateDecompositionFlow(
  parentType: string,
  flow: Record<string, unknown>,
): Readonly<{
  parentType: string;
  kind: string;
  children: Array<Record<string, unknown>>;
  edges: Array<Record<string, unknown>>;
  inputs: Record<string, unknown>;
  outputs: Record<string, unknown>;
  metadata: Record<string, unknown>;
}>;
export function isWorkSocketType(value: unknown): boolean;
export const WORK_SOCKET_TYPES: readonly string[];
export const INTELLIGENCE_DIMENSIONS: readonly string[];
export const INTELLIGENCE_DOMAIN_TAGS: readonly string[];
export function isLlmDeathError(error: unknown): boolean;

export interface UnboundAgentOptions {
  agentId: string;
  providerId: string;
  modelId: string;
  runtimeModelId?: string;
  accountAlias?: string | null;
  intelligenceScore?: number;
  intelligenceProfile?: Record<string, unknown>;
  db?: {
    rpc: (name: string, params?: Record<string, unknown>) => Promise<unknown>;
  } | null;
  maxCycles?: number;
}

export class UnboundAgent {
  state: string;
  agentId: string;
  providerId: string;
  modelId: string;
  runtimeModelId: string;
  accountAlias: string | null | undefined;
  intelligenceScore: number;
  intelligenceProfile: NormalizedIntelligenceProfile;
  db: UnboundAgentOptions['db'];
  maxCycles: number;
  cyclesCompleted: number;

  constructor(options: UnboundAgentOptions);
  hydrate(hydratedContext?: Record<string, unknown>, expiresAt?: string): Promise<this>;
  roamVisionsGraph(
    sockets?: Array<Record<string, unknown>>,
    visitedSocketKeys?: Set<string>,
    nowMs?: number,
  ): RoamSocketMatch | null;
  bind(
    match: RoamSocketMatch,
    tools?: readonly string[],
    context?: Record<string, unknown>,
  ): Promise<BoundAgent>;
  terminate(success?: boolean, metadata?: Record<string, unknown>): Promise<this>;
}

export interface BoundAgentOptions {
  unboundAgent: UnboundAgent;
  workSocket: Record<string, unknown>;
  socketType: string;
  socketId: string;
  effectiveRequirement: NormalizedIntelligenceRequirement;
  tools?: readonly string[];
  context?: Record<string, unknown>;
}

export class BoundAgent {
  state: string;
  unboundAgent: UnboundAgent;
  agentId: string;
  workSocket: Record<string, unknown>;
  socketType: string;
  socketId: string;
  effectiveRequirement: NormalizedIntelligenceRequirement;
  tools: readonly string[];
  context: Record<string, unknown>;

  constructor(options: BoundAgentOptions);
  performWork<T>(
    executor: (ctx: {
      agent: BoundAgent;
      workSocket: Record<string, unknown>;
      socketType: string;
      socketId: string;
      tools: readonly string[];
      context: Record<string, unknown>;
      effectiveRequirement: NormalizedIntelligenceRequirement;
    }) => Promise<T>,
  ): Promise<T>;
  unbind(closingMessage: string, success?: boolean, metadata?: Record<string, unknown>): Promise<UnboundAgent>;
}
