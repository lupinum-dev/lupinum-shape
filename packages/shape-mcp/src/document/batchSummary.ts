import { analyzeSketchConstraints } from "@lupinum/shape/constraints";
import type { CoreTransaction } from "@lupinum/shape/schema";
import type { ShapeDocument } from "@lupinum/shape/model";

function newIds(
  before: readonly { readonly id: string }[],
  after: readonly { readonly id: string }[],
) {
  const previous = new Set(before.map((item) => item.id));
  return after.filter((item) => !previous.has(item.id)).map((item) => item.id);
}

function objectIds(before: ShapeDocument, after: ShapeDocument) {
  return {
    points: newIds(before.sketch.points, after.sketch.points),
    entities: newIds(before.sketch.entities, after.sketch.entities),
    constraints: newIds(before.sketch.constraints, after.sketch.constraints),
    dimensions: newIds(before.sketch.dimensions, after.sketch.dimensions),
    regions: newIds(before.sketch.regions, after.sketch.regions),
    strokes: newIds(before.sketch.strokes ?? [], after.sketch.strokes ?? []),
  };
}

export function batchObjectChanges(
  before: ShapeDocument,
  after: ShapeDocument,
  transactions: readonly CoreTransaction[],
) {
  const created = objectIds(before, after);
  const additions: Record<keyof typeof created, string[]> = {
    points: [],
    entities: [],
    constraints: [],
    dimensions: [],
    regions: [],
    strokes: [],
  };
  for (const transaction of transactions) {
    for (const patch of transaction.patches) {
      switch (patch.kind) {
        case "pointAdd":
          additions.points.push(patch.point.id);
          break;
        case "entityAdd":
          additions.entities.push(patch.entity.id);
          break;
        case "constraintAdd":
          additions.constraints.push(patch.constraint.id);
          break;
        case "dimensionAdd":
          additions.dimensions.push(patch.dimension.id);
          break;
        case "regionAdd":
          additions.regions.push(patch.region.id);
          break;
        case "strokeAdd":
          additions.strokes.push(patch.stroke.id);
          break;
      }
    }
  }
  function inCreationOrder(key: keyof typeof created) {
    const surviving = new Set(created[key]);
    return [...new Set(additions[key])].filter((id) => surviving.has(id));
  }
  return {
    created: {
      points: inCreationOrder("points"),
      entities: inCreationOrder("entities"),
      constraints: inCreationOrder("constraints"),
      dimensions: inCreationOrder("dimensions"),
      regions: inCreationOrder("regions"),
      strokes: inCreationOrder("strokes"),
    },
    removed: objectIds(after, before),
  };
}

type SolveSummary = {
  readonly state: "fully-defined" | "under-defined" | "over-defined" | "conflict" | "empty";
  readonly freeDegrees: number;
  readonly words: string;
};

export function batchSolveSummary(document: ShapeDocument): SolveSummary {
  const analysis = analyzeSketchConstraints(document.sketch);
  const freeDegrees = analysis.degreesOfFreedom ?? 0;
  switch (analysis.status) {
    case "empty":
      return { state: "empty", freeDegrees, words: "Empty sketch" };
    case "fully-constrained":
    case "under-constrained":
      if (analysis.locallyRedundantConstraintIds.length > 0) {
        return { state: "over-defined", freeDegrees, words: "Redundant constraints" };
      }
      return analysis.status === "fully-constrained"
        ? { state: "fully-defined", freeDegrees, words: "Fully defined" }
        : { state: "under-defined", freeDegrees, words: `${freeDegrees} degrees of freedom left` };
    default: {
      const names = analysis.conflictConstraintIds.map((id) => {
        const constraint = document.sketch.constraints.find((item) => item.id === id);
        return constraint ? `${constraint.type} (${id})` : id;
      });
      // The compact contract has no unknown state; preserve the solver's reason in words.
      return {
        state: "conflict",
        freeDegrees,
        words: `Conflict: ${names.join(", ") || analysis.status}`,
      };
    }
  }
}
