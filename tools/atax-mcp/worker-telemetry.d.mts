export interface WorkerTelemetryEvent {
  timestamp: string;
  requestId: string;
  operation: string;
  executionMode: string;
  provider: string | null;
  accountAlias: string | null;
  workerDurationMs: number;
  subrequestCount: number;
  providerLatencyMs: number;
  grantIssuanceLatencyMs: number;
  contextPrepMs: number;
  status: number;
  errorClass: string | null;
  errorMessage: string | null;
}

export declare function redactTelemetryValue<T>(value: T): T;

export declare function classifyWorkerError(input: {
  status?: number;
  errorMessage?: string;
  subrequestCount?: number;
  workerDurationMs?: number;
}): string | null;

export declare class WorkerTelemetryCollector {
  constructor(options?: { maxEvents?: number; now?: () => number });
  startRequest(input: {
    requestId?: string;
    operation: string;
    executionMode?: string;
    provider?: string | null;
    accountAlias?: string | null;
  }): {
    requestId: string;
    recordSubrequest: (latencyMs?: number) => void;
    recordGrantIssuance: (latencyMs: number) => void;
    recordContextPrep: (latencyMs: number) => void;
    setExecutionMode: (mode: string) => void;
    setProvider: (provider: string | null, alias?: string | null) => void;
    finish: (result?: { status?: number; errorMessage?: string | null }) => WorkerTelemetryEvent;
  };
  record(event: WorkerTelemetryEvent): WorkerTelemetryEvent;
  listEvents(options?: {
    limit?: number;
    provider?: string | null;
    executionMode?: string | null;
    onlyErrors?: boolean;
  }): WorkerTelemetryEvent[];
  summarize(options?: {
    provider?: string | null;
    executionMode?: string | null;
  }): Record<string, unknown>;
  reset(): void;
}

export declare const globalWorkerTelemetry: WorkerTelemetryCollector;
