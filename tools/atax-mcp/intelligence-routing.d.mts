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
  readonly domainTags: string[];
  readonly requiredCapabilities: string[];
}

export interface IntelligenceFitResult {
  readonly fit: number;
  readonly distance: number;
  readonly tolerance: number;
  readonly eligible: boolean;
  readonly minimumScore: number;
  readonly missingDimensions: string[];
  readonly missingDomains: string[];
  readonly missingCapabilities: string[];
  readonly dimensionFit: Readonly<Record<string, number>>;
}

export interface RoamSocketMatch {
  socket: Record<string, unknown>;
  socketType: string;
  socketId: string;
  effectiveRequirement: NormalizedIntelligenceRequirement;
  fit: IntelligenceFitResult | { fit: number; distance: number; eligible: boolean };
  urgency: number;
  workClassification?: object | null;
}

export function normalizeIntelligenceRequirement(
  input?: IntelligenceRequirementInput,
): NormalizedIntelligenceRequirement;

export function resolveEffectiveSocketRequirement(
  socket: Record<string, unknown>,
  socketsByKey?: Map<string, Record<string, unknown>>,
): NormalizedIntelligenceRequirement;

export function normalizeIntelligenceProfile(
  input?: Record<string, unknown>,
): Readonly<{
  id: unknown;
  modelId: unknown;
  providerId: unknown;
  alias: unknown;
  dimensions: Readonly<Record<string, number>>;
  minimum: number;
  weights: Readonly<Record<string, number>>;
  domainTags: string[];
  requiredCapabilities: string[];
}>;

export function intelligenceFit(
  requirement: IntelligenceRequirementInput,
  profile: Record<string, unknown>,
): IntelligenceFitResult;

export function rankIntelligenceCandidates<T extends Record<string, unknown>>(
  requirement: IntelligenceRequirementInput,
  candidates?: T[],
  now?: number,
): Array<T & { available: boolean; suitability: IntelligenceFitResult; routingScore: number }>;

export function validateDecompositionFlow(
  parentType: string,
  flow: Record<string, unknown>,
): Readonly<Record<string, unknown>>;

export function isWorkSocketType(value: unknown): boolean;
export const WORK_SOCKET_TYPES: readonly string[];
export const INTELLIGENCE_DIMENSIONS: readonly string[];
export const INTELLIGENCE_DOMAIN_TAGS: readonly string[];

export function isLlmDeathError(error: unknown): boolean;

export class BoundAgent {
  state: string;
  unboundAgent: UnboundAgent;
  agentId: string;
  workSocket: Record<string, unknown>;
  socketType: string;
  socketId: string;
  effectiveRequirement: NormalizedIntelligenceRequirement;
  tools: string[];
  context: Record<string, unknown>;
  claimToken: string | null;
  claimExpiresAt: string | null;
  claimedBy: string | null;
  workClassification: object | null;
  constructor(opts: {
    unboundAgent: UnboundAgent;
    workSocket: Record<string, unknown>;
    socketType: string;
    socketId: string;
    effectiveRequirement: NormalizedIntelligenceRequirement;
    tools?: string[];
    context?: Record<string, unknown>;
    claimToken?: string | null;
    claimExpiresAt?: string | null;
    claimedBy?: string | null;
    workClassification?: object | null;
  });
  attachClaim(claim: { claimToken: string; claimExpiresAt?: string | null; claimedBy?: string | null }): this;
  hasLiveClaim(nowMs?: number): boolean;
  assertLiveClaim(nowMs?: number): boolean;
  performWork<T>(executor: (ctx: Record<string, unknown>) => Promise<T>, options?: { nowMs?: number }): Promise<T>;
  unbind(closingMessage: string, success?: boolean, metadata?: Record<string, unknown>): Promise<UnboundAgent>;
}

export class UnboundAgent {
  state: string;
  agentId: string;
  providerId: string;
  modelId: string;
  runtimeModelId: string;
  accountAlias: string;
  intelligenceScore: number;
  intelligenceProfile: ReturnType<typeof normalizeIntelligenceProfile>;
  db: { rpc: (fn: string, params?: Record<string, unknown>) => Promise<unknown> } | null;
  maxCycles: number;
  cyclesCompleted: number;
  constructor(opts: {
    agentId: string;
    providerId: string;
    modelId: string;
    runtimeModelId?: string;
    accountAlias: string;
    intelligenceScore?: number;
    intelligenceProfile?: Record<string, unknown>;
    db?: { rpc: (fn: string, params?: Record<string, unknown>) => Promise<unknown> } | null;
    maxCycles?: number;
  });
  hydrate(hydratedContext?: Record<string, unknown>, expiresAt?: string): Promise<this>;
  roamVisionsGraph(
    sockets?: Array<Record<string, unknown>>,
    visitedSocketKeys?: Set<string>,
    nowMs?: number,
  ): RoamSocketMatch | null;
  bind(match: RoamSocketMatch, tools?: string[], context?: Record<string, unknown>): Promise<BoundAgent>;
  terminate(success?: boolean, metadata?: Record<string, unknown>): Promise<this>;
}
