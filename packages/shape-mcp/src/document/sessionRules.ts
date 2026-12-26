import { Effect } from "effect";
import type { CoreResult } from "@lupinum/shape/commands";
import { selectionKey, type SelectionRef, type ShapeDocument } from "@lupinum/shape/model";
import { deriveAgentChangeSet } from "./changeSet";
import { agentMutationFeedback } from "./mutationFeedback";
import { AgentStaleGenerationError, AgentStaleRevisionError } from "../protocol";

/** What holds in both modes, whether the document lives here or in an open Studio. */

export const defaultPreviewTtlMs = 5 * 60 * 1_000;
export const maximumPreviewTokenBytes = 512 * 1_024;

type SessionState = { readonly generation: number; readonly revision: string };

/** Fails with what changed, so an agent knows to look again instead of giving up. */
export function requireState(
  actual: SessionState,
  expected: { readonly expectedGeneration: number; readonly expectedRevision: string },
): Effect.Effect<void, AgentStaleGenerationError | AgentStaleRevisionError> {
  if (actual.generation !== expected.expectedGeneration)
    return Effect.fail(
      AgentStaleGenerationError.make({
        actualGeneration: actual.generation,
        expectedGeneration: expected.expectedGeneration,
        message: "Session state changed after it was inspected; inspect and retry",
      }),
    );
  if (actual.revision !== expected.expectedRevision)
    return Effect.fail(
      AgentStaleRevisionError.make({
        actualRevision: actual.revision,
        expectedRevision: expected.expectedRevision,
        message: "Document changed after it was inspected; inspect the current revision and retry",
      }),
    );
  return Effect.void;
}

/** The answer to a preview that changes nothing: the state stays as it is. */
export function previewWithoutCommit(
  result: {
    readonly before: ShapeDocument;
    readonly diagnostics: CoreResult["diagnostics"];
    readonly message: string;
    readonly solverRecords: NonNullable<CoreResult["solverRecords"]>;
    readonly status: "no-op" | "rejected";
  },
  state: SessionState & { readonly selection: readonly SelectionRef[] },
  commandId: string,
) {
  return {
    baseGeneration: state.generation,
    baseRevision: state.revision,
    changes: deriveAgentChangeSet(result.before, result.before),
    commandId,
    diagnostics: result.diagnostics,
    message: result.message,
    predictedGeneration: state.generation,
    predictedRevision: state.revision,
    producedSelection: null,
    selection: state.selection,
    ...agentMutationFeedback(result.before, result.before, result.diagnostics),
    solverRecords: result.solverRecords,
    status: result.status,
    transactions: [],
    events: [],
  };
}

/** The selection without what no longer exists, each thing once. */
export function reconcileSelection(
  document: ShapeDocument,
  candidate: readonly SelectionRef[],
): readonly SelectionRef[] {
  const keys = new Set<string>();
  return candidate.filter((item) => {
    const key = selectionKey(item);
    if (keys.has(key) || !selectionRefExists(document, item)) return false;
    keys.add(key);
    return item.kind !== "handle" || handleExistsForEntity(document, item);
  });
}

export function selectionRefExists(document: ShapeDocument, item: SelectionRef) {
  switch (item.kind) {
    case "constraint":
      return document.sketch.constraints.some((candidate) => candidate.id === item.constraintId);
    case "dimension":
      return document.sketch.dimensions.some((candidate) => candidate.id === item.dimensionId);
    case "entity":
    case "handle":
      return document.sketch.entities.some((candidate) => candidate.id === item.entityId);
    case "point":
      return document.sketch.points.some((candidate) => candidate.id === item.pointId);
  }
}

export function handleExistsForEntity(
  document: ShapeDocument,
  item: Extract<SelectionRef, { readonly kind: "handle" }>,
) {
  const entity = document.sketch.entities.find((candidate) => candidate.id === item.entityId);
  if (!entity) return false;
  switch (entity.kind) {
    case "arc":
      return item.handle === "arcMid" || item.handle === "radius";
    case "bezier":
      return item.handle === "bezierMid";
    case "circle":
      return item.handle === "radius";
    case "ellipse":
      return item.handle === "radiusX" || item.handle === "radiusY";
    case "line":
      return item.handle === "midpoint";
  }
}
