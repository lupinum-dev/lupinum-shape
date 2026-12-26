import type { SketchConstraint } from "../model/constraint";
import type { SketchEntity } from "../model/entity";
import type { SketchState } from "../model/sketch";
import { constraintId, entityId, pointId } from "./idHelpers";
import { solverStressExperimentFixture } from "./solverExperimentFixtures";

/**
 * Materializes the retained neutral stress candidate through the production
 * durable-point and constraint vocabulary. It deliberately supports only the
 * Line/H-V subset used by that fixture instead of implying a generic adapter.
 */
export function productionSolverStressSketch(): SketchState {
  const points: SketchState["points"] = solverStressExperimentFixture.points.map((candidate) => ({
    id: pointId(candidate.id),
    locked: candidate.fixed,
    x: candidate.x,
    y: candidate.y,
  }));
  const entities: SketchEntity[] = solverStressExperimentFixture.entities.map((candidate) => {
    if (candidate.kind !== "line") {
      throw new Error(`Unsupported production stress entity ${candidate.kind}`);
    }
    return {
      construction: false,
      endPointId: pointId(candidate.endPointId),
      id: entityId(candidate.id),
      kind: "line",
      startPointId: pointId(candidate.startPointId),
    };
  });
  const constraints: SketchConstraint[] = solverStressExperimentFixture.constraints.map(
    (candidate) => {
      if (candidate.kind !== "horizontal" && candidate.kind !== "vertical") {
        throw new Error(`Unsupported production stress constraint ${candidate.kind}`);
      }
      return {
        id: constraintId(candidate.id),
        targets: [{ entityId: entityId(candidate.entityId), kind: "entity" }],
        type: candidate.kind,
      };
    },
  );

  return { constraints, dimensions: [], entities, points, regions: [] };
}
