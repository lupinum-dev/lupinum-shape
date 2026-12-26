import type { ShapeDocument } from "@lupinum/shape/model";

export const agentResourceLimits = {
  maximumAbsoluteModelValue: 1_000_000_000,
  maximumCommandElapsedMs: 2_000,
  maximumCommandRequestBytes: 512 * 1_024,
  maximumDocumentBytes: 2 * 1_024 * 1_024,
  maximumDocumentItemCount: 100_000,
  maximumEvidenceBytes: 2 * 1_024 * 1_024,
} as const;

export type AgentResourceLimitKind =
  | "command-elapsed"
  | "command-numeric"
  | "command-request-bytes"
  | "document-bytes"
  | "document-items"
  | "document-numeric"
  | "evidence-bytes";

export type AgentResourceLimitViolation = {
  readonly actual: number;
  readonly kind: AgentResourceLimitKind;
  readonly limit: number;
  readonly message: string;
};

export function commandRequestLimitViolation(request: unknown): AgentResourceLimitViolation | null {
  const actual = jsonByteSize(request);
  const limit = agentResourceLimits.maximumCommandRequestBytes;
  return actual <= limit
    ? null
    : {
        actual,
        kind: "command-request-bytes",
        limit,
        message: `Command request exceeds ${limit} bytes`,
      };
}

export function commandNumericLimitViolation(command: unknown): AgentResourceLimitViolation | null {
  const actual = maximumAbsoluteNumber(command);
  const limit = agentResourceLimits.maximumAbsoluteModelValue;
  return actual <= limit
    ? null
    : {
        actual,
        kind: "command-numeric",
        limit,
        message: `Command numeric magnitude exceeds ${limit}`,
      };
}

export function documentLimitViolation(
  document: ShapeDocument,
): AgentResourceLimitViolation | null {
  const itemCount = canonicalDocumentItemCount(document);
  const maximumItems = agentResourceLimits.maximumDocumentItemCount;
  if (itemCount > maximumItems) {
    return {
      actual: itemCount,
      kind: "document-items",
      limit: maximumItems,
      message: `Document exceeds ${maximumItems} canonical items`,
    };
  }

  const byteLength = jsonByteSize(document);
  const maximumBytes = agentResourceLimits.maximumDocumentBytes;
  if (byteLength > maximumBytes) {
    return {
      actual: byteLength,
      kind: "document-bytes",
      limit: maximumBytes,
      message: `Document exceeds ${maximumBytes} encoded bytes`,
    };
  }

  const magnitude = maximumAbsoluteNumber(document);
  const maximumMagnitude = agentResourceLimits.maximumAbsoluteModelValue;
  return magnitude <= maximumMagnitude
    ? null
    : {
        actual: magnitude,
        kind: "document-numeric",
        limit: maximumMagnitude,
        message: `Document numeric magnitude exceeds ${maximumMagnitude}`,
      };
}

export function evidenceLimitViolation(evidence: unknown): AgentResourceLimitViolation | null {
  const actual = jsonByteSize(evidence);
  const limit = agentResourceLimits.maximumEvidenceBytes;
  return actual <= limit
    ? null
    : {
        actual,
        kind: "evidence-bytes",
        limit,
        message: `Command evidence exceeds ${limit} bytes`,
      };
}

export function elapsedCommandLimitViolation(
  elapsedMs: number,
  limit: number = agentResourceLimits.maximumCommandElapsedMs,
): AgentResourceLimitViolation | null {
  return elapsedMs <= limit
    ? null
    : {
        actual: elapsedMs,
        kind: "command-elapsed",
        limit,
        message:
          `Command evaluation took ${elapsedMs.toFixed(1)} ms, exceeding the ` +
          `${limit} ms synchronous budget; evaluation completed and its result was discarded`,
      };
}

/**
 * Measures synchronous work. This guard is deliberately non-preemptive:
 * JavaScript running on the current thread cannot be interrupted safely.
 * Callers must check the elapsed result before publishing drafts or mutating
 * canonical state.
 */
export function measureSynchronousExecution<Value>(
  execute: () => Value,
  now: () => number = performance.now.bind(performance),
) {
  const startedAt = now();
  const value = execute();
  return {
    elapsedMs: Math.max(0, now() - startedAt),
    value,
  };
}

export function canonicalDocumentItemCount(document: ShapeDocument) {
  return (
    document.sketch.constraints.length +
    document.sketch.dimensions.length +
    document.sketch.entities.length +
    document.sketch.points.length +
    document.sketch.regions.length
  );
}

export function maximumAbsoluteNumber(value: unknown): number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? Math.abs(value) : Number.POSITIVE_INFINITY;
  }
  if (Array.isArray(value)) {
    return value.reduce((maximum, item) => Math.max(maximum, maximumAbsoluteNumber(item)), 0);
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).reduce(
      (maximum, item) => Math.max(maximum, maximumAbsoluteNumber(item)),
      0,
    );
  }
  return 0;
}

export function jsonByteSize(input: unknown) {
  try {
    const json = JSON.stringify(input);
    return json === undefined ? 0 : new TextEncoder().encode(json).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}
