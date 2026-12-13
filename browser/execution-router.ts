/**
 * Unified 3-Mode Execution Router.
 *
 * Selects the safest viable execution mode for any provider capability:
 *   Mode A: `direct_delegated`        — short-lived provider-native scoped credential
 *   Mode B: `direct_signed_operation` — presigned / signed operation URL or upload grant
 *   Mode C: `mediated`                — ATAX Worker or Remote Worker fallback
 */

import {
  findProviderCapability,
  validateCapabilityResource,
} from "../shared/provider-capability-registry.mjs";
import {
  DirectGrantError,
  DirectProviderExecutionBroker,
  type DirectExecutionGrant,
  type DirectGrantRequest,
  type ExecutionMode,
} from "./delegated-execution.ts";

export interface ExecutionRouteDecision {
  mode: ExecutionMode;
  capabilityId: string;
  provider: string;
  operation: string;
  reason: string;
  grant?: DirectExecutionGrant;
  mediatedEndpoint?: string;
}

export class ExecutionRouter {
  private readonly broker: DirectProviderExecutionBroker;

  constructor(broker: DirectProviderExecutionBroker) {
    this.broker = broker;
  }

  async route(
    request: DirectGrantRequest & { preferMediated?: boolean; clientType?: "browser" | "mcp_cli" | "server" }
  ): Promise<ExecutionRouteDecision> {
    const capability = findProviderCapability(request.provider, request.operation);
    const capabilityId = capability?.id ?? `${request.provider}.${request.operation}`;

    if (!capability) {
      return {
        mode: "mediated",
        capabilityId,
        provider: request.provider,
        operation: request.operation,
        reason: "Capability is not registered for direct delegation; defaulting to mediated execution.",
        mediatedEndpoint: "/mcp",
      };
    }

    if (!capability.allowedMethods.includes(request.method)) {
      throw new DirectGrantError(
        `HTTP method ${request.method} is not permitted for capability ${capability.id}.`,
        "METHOD_NOT_ALLOWED",
        405
      );
    }

    if (!validateCapabilityResource(capability, request.resource)) {
      throw new DirectGrantError(
        `Resource "${request.resource}" violates scope pattern for capability ${capability.id}.`,
        "RESOURCE_SCOPE_INVALID",
        400
      );
    }

    if (request.preferMediated || capability.mediationMandatory || !capability.directExecutionAvailable) {
      return {
        mode: "mediated",
        capabilityId: capability.id,
        provider: request.provider,
        operation: request.operation,
        reason: capability.mediationMandatory
          ? capability.grantRequirements.securityBoundary
          : "Mediated execution explicitly requested.",
        mediatedEndpoint: "/mcp",
      };
    }

    if (request.clientType === "browser" && !capability.corsBrowserCompatible) {
      return {
        mode: "mediated",
        capabilityId: capability.id,
        provider: request.provider,
        operation: request.operation,
        reason: "Provider endpoint does not support browser CORS for direct calls; routing to mediated execution.",
        mediatedEndpoint: "/mcp",
      };
    }

    if (!this.broker.hasAdapter(request.provider)) {
      return {
        mode: "mediated",
        capabilityId: capability.id,
        provider: request.provider,
        operation: request.operation,
        reason: `No live direct adapter registered for ${request.provider}; falling back to mediated execution.`,
        mediatedEndpoint: "/mcp",
      };
    }

    try {
      const grant = await this.broker.issue({
        ...request,
        grantMode: request.grantMode ?? (capability.grantRequirements.defaultGrantMode as DirectGrantRequest["grantMode"]),
        ttlSeconds: request.ttlSeconds ?? capability.grantRequirements.defaultTtlSeconds,
        renewable: request.renewable ?? capability.grantRequirements.renewable,
      });

      return {
        mode: grant.executionMode,
        capabilityId: capability.id,
        provider: request.provider,
        operation: request.operation,
        reason: capability.grantRequirements.securityBoundary,
        grant,
      };
    } catch (err) {
      if (err instanceof DirectGrantError && err.code === "DIRECT_DELEGATION_UNAVAILABLE") {
        return {
          mode: "mediated",
          capabilityId: capability.id,
          provider: request.provider,
          operation: request.operation,
          reason: err.message,
          mediatedEndpoint: "/mcp",
        };
      }
      throw err;
    }
  }
}
