import { describe, expect, it } from "vitest";
import type { SketchConstraint } from "../../model/constraint";
import { solverGroundTruthFixtures } from "../../test/solverGroundTruthFixtures";
import { constraintId, dimensionalConstraintId, entityId } from "../../test/idHelpers";
import { pointIdForFixtureNode, sketchFixture } from "../../test/sketchFixture";
import { findProvenConstraintConflicts } from "./provenConflicts";

describe("proven constraint conflict preflight", () => {
  it("proves the three registered minimal conflict pairs without solving", () => {
    for (const fixture of solverGroundTruthFixtures.filter(
      (candidate) => candidate.expectation.status === "conflicting",
    )) {
      const result = findProvenConstraintConflicts(fixture.sketch);
      expect(
        result.conflicts.map((conflict) => conflict.constraintIds),
        fixture.id,
      ).toEqual([fixture.expectation.minimalConflictConstraintIds]);
      expect(result.redundancies, fixture.id).toEqual([]);
    }
  });

  it("normalizes radius and diameter to one canonical measurement", () => {
    const fixture = solverGroundTruthFixtures.find(
      (candidate) => candidate.id === "incompatible-circle-radius-conflict",
    );
    if (!fixture) throw new Error("Missing radial ground-truth fixture");
    const circleId = entityId("radius-conflict-circle");
    const state = {
      ...fixture.sketch,
      constraints: [
        radial("radius-5", "radius", circleId, 5),
        radial("diameter-10", "diameter", circleId, 10),
        radial("diameter-16", "diameter", circleId, 16),
      ],
    };

    const result = findProvenConstraintConflicts(state);
    expect(result.redundancies.map((item) => item.constraintIds)).toEqual([
      [constraintId("diameter-10"), constraintId("radius-5")],
    ]);
    expect(result.conflicts.map((item) => item.constraintIds)).toEqual([
      [constraintId("diameter-10"), constraintId("diameter-16")],
      [constraintId("diameter-16"), constraintId("radius-5")],
    ]);
  });

  it("reports equal duplicate dimensions as redundant within package tolerance", () => {
    const fixture = solverGroundTruthFixtures.find(
      (candidate) => candidate.id === "incompatible-line-angle-conflict",
    );
    if (!fixture) throw new Error("Missing angle ground-truth fixture");
    const first = fixture.sketch.constraints[0];
    if (!first || first.type !== "angle" || first.mode !== "driving")
      throw new Error("Missing driving angle fixture");
    const duplicate: SketchConstraint = {
      ...first,
      id: dimensionalConstraintId("angle-duplicate"),
      value: first.value + 1e-14,
    };
    const result = findProvenConstraintConflicts({
      ...fixture.sketch,
      constraints: [first, duplicate],
    });

    expect(result.conflicts).toEqual([]);
    expect(result.redundancies).toMatchObject([
      {
        constraintIds: [constraintId("angle-45"), constraintId("angle-duplicate")],
        reason: "equal-driving-measurements",
      },
    ]);
  });

  it("ignores unrelated constraints and does not infer consistency from absence", () => {
    const solvable = solverGroundTruthFixtures.find(
      (candidate) => candidate.id === "dimensioned-rectangle-2-dof",
    );
    if (!solvable) throw new Error("Missing rectangle fixture");
    expect(findProvenConstraintConflicts(solvable.sketch)).toEqual({
      conflicts: [],
      redundancies: [],
    });
  });

  it("proves unequal driving lengths joined by Equal as one minimal three-source conflict", () => {
    const firstId = entityId("equal-length-first");
    const secondId = entityId("equal-length-second");
    const base = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: 4, y: 0 },
          id: firstId,
          kind: "line",
          start: { x: 0, y: 0 },
        },
        {
          construction: false,
          end: { x: 4, y: 3 },
          id: secondId,
          kind: "line",
          start: { x: 0, y: 3 },
        },
      ],
    });
    const firstLengthId = dimensionalConstraintId("first-length");
    const secondLengthId = dimensionalConstraintId("second-length");
    const equalId = constraintId("equal-lines");
    const constraints: SketchConstraint[] = [
      lineLength(base, firstId, firstLengthId, 4),
      lineLength(base, secondId, secondLengthId, 6),
      {
        id: equalId,
        targets: [
          { entityId: firstId, kind: "entity" },
          { entityId: secondId, kind: "entity" },
        ],
        type: "equal",
      },
    ];
    const state = {
      ...base,
      constraints,
    };

    expect(findProvenConstraintConflicts(state).conflicts).toMatchObject([
      {
        constraintIds: [equalId, firstLengthId, secondLengthId].sort(),
        evidence: { entityIds: [firstId, secondId], lengths: [4, 6] },
        reason: "equal-lines-cannot-have-different-driving-lengths",
      },
    ]);
    const reversedEqualTargets = state.constraints.map((constraint) =>
      constraint.id === equalId ? reverseEqualTargets(constraint) : constraint,
    );
    expect(
      findProvenConstraintConflicts({ ...state, constraints: reversedEqualTargets }).conflicts,
    ).toEqual(findProvenConstraintConflicts(state).conflicts);
    const proven = findProvenConstraintConflicts(state).conflicts[0];
    if (!proven || proven.reason !== "equal-lines-cannot-have-different-driving-lengths")
      throw new Error("Expected Equal length theorem evidence");
    const atDifference = (difference: number) => ({
      ...state,
      constraints: state.constraints.map((constraint) =>
        constraint.id === secondLengthId && "value" in constraint
          ? { ...constraint, value: 4 + difference }
          : constraint,
      ),
    });
    expect(
      findProvenConstraintConflicts(atDifference(proven.evidence.tolerance * 0.99)).conflicts,
    ).toEqual([]);
    expect(
      findProvenConstraintConflicts(atDifference(proven.evidence.tolerance * 1.01)).conflicts,
    ).toMatchObject([{ reason: "equal-lines-cannot-have-different-driving-lengths" }]);
    const sameEntityEqual = state.constraints.map((constraint) =>
      constraint.id === equalId ? makeEqualTargetsIdentical(constraint) : constraint,
    );
    expect(
      findProvenConstraintConflicts({ ...state, constraints: sameEntityEqual }).conflicts.filter(
        (conflict) => conflict.reason === "equal-lines-cannot-have-different-driving-lengths",
      ),
    ).toEqual([]);
    for (const removed of [equalId, firstLengthId, secondLengthId]) {
      expect(
        findProvenConstraintConflicts({
          ...state,
          constraints: state.constraints.filter((constraint) => constraint.id !== removed),
        }).conflicts,
        `removing ${removed}`,
      ).toEqual([]);
    }
    expect(
      findProvenConstraintConflicts({
        ...state,
        constraints: state.constraints.map((constraint) =>
          "value" in constraint ? { ...constraint, value: 4 } : constraint,
        ),
      }).conflicts,
    ).toEqual([]);
  });

  it("proves Parallel and Perpendicular on the same nondegenerate line pair", () => {
    const firstId = entityId("direction-first");
    const secondId = entityId("direction-second");
    const base = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        {
          construction: false,
          end: { x: 4, y: 0 },
          id: firstId,
          kind: "line",
          start: { x: 0, y: 0 },
        },
        {
          construction: false,
          end: { x: 4, y: 3 },
          id: secondId,
          kind: "line",
          start: { x: 0, y: 3 },
        },
      ],
    });
    const parallelId = constraintId("same-pair-parallel");
    const perpendicularId = constraintId("same-pair-perpendicular");
    const constraints: SketchConstraint[] = [
      {
        id: parallelId,
        targets: [
          { entityId: firstId, kind: "entity" },
          { entityId: secondId, kind: "entity" },
        ],
        type: "parallel",
      },
      {
        id: perpendicularId,
        targets: [
          { entityId: secondId, kind: "entity" },
          { entityId: firstId, kind: "entity" },
        ],
        type: "perpendicular",
      },
    ];
    const state = {
      ...base,
      constraints,
    };

    expect(findProvenConstraintConflicts(state).conflicts).toMatchObject([
      {
        constraintIds: [parallelId, perpendicularId].sort(),
        evidence: { entityIds: [firstId, secondId], lengths: [4, 4] },
        reason: "nondegenerate-lines-cannot-be-parallel-and-perpendicular",
      },
    ]);
  });

  it.each(["distance", "horizontalDistance", "verticalDistance"] as const)(
    "proves Coincident plus nonzero %s",
    (type) => {
      const lineId = entityId(`coincident-${type}`);
      const base = sketchFixture({
        constraints: [],
        dimensions: [],
        entities: [
          {
            construction: false,
            end: { x: 4, y: 3 },
            id: lineId,
            kind: "line",
            start: { x: 0, y: 0 },
          },
        ],
      });
      const first = pointIdForFixtureNode(base, lineId, "start");
      const second = pointIdForFixtureNode(base, lineId, "end");
      const coincidentId = constraintId(`${type}-coincident`);
      const dimensionId = dimensionalConstraintId(`${type}-nonzero`);
      const constraints: SketchConstraint[] = [
        {
          id: coincidentId,
          targets: [
            { kind: "point", pointId: first },
            { kind: "point", pointId: second },
          ],
          type: "coincident",
        },
        {
          id: dimensionId,
          mode: "driving",
          targets: [
            { kind: "point", pointId: second },
            { kind: "point", pointId: first },
          ],
          type,
          value: 2,
        },
      ];
      const state = {
        ...base,
        constraints,
      };

      expect(findProvenConstraintConflicts(state).conflicts).toMatchObject([
        {
          constraintIds: [coincidentId, dimensionId].sort(),
          evidence: { dimensionalType: type, pointIds: [first, second].sort(), value: 2 },
          reason: "coincident-points-cannot-have-nonzero-driving-distance",
        },
      ]);
    },
  );

  it("proves Equal radii with incompatible radius and diameter drivers", () => {
    const firstId = entityId("equal-radius-first");
    const secondId = entityId("equal-radius-second");
    const base = sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        { center: { x: 0, y: 0 }, construction: false, id: firstId, kind: "circle", radius: 4 },
        { center: { x: 12, y: 0 }, construction: false, id: secondId, kind: "circle", radius: 6 },
      ],
    });
    const equalId = constraintId("equal-radii");
    const radiusId = dimensionalConstraintId("radius-four");
    const diameterId = dimensionalConstraintId("diameter-twelve");
    const constraints: SketchConstraint[] = [
      radial("radius-four", "radius", firstId, 4),
      radial("diameter-twelve", "diameter", secondId, 12),
      {
        id: equalId,
        targets: [
          { entityId: secondId, kind: "entity" },
          { entityId: firstId, kind: "entity" },
        ],
        type: "equal",
      },
    ];
    const state = {
      ...base,
      constraints,
    };

    expect(findProvenConstraintConflicts(state).conflicts).toMatchObject([
      {
        constraintIds: [equalId, radiusId, diameterId].sort(),
        evidence: { entityIds: [firstId, secondId], radii: [4, 6] },
        reason: "equal-radii-cannot-have-different-driving-radii",
      },
    ]);
  });
});

function lineLength(
  state: ReturnType<typeof sketchFixture>,
  lineId: ReturnType<typeof entityId>,
  id: ReturnType<typeof dimensionalConstraintId>,
  value: number,
): SketchConstraint {
  return {
    id,
    mode: "driving",
    targets: [
      { kind: "point", pointId: pointIdForFixtureNode(state, lineId, "start") },
      { kind: "point", pointId: pointIdForFixtureNode(state, lineId, "end") },
    ],
    type: "distance",
    value,
  };
}

function reverseEqualTargets(constraint: SketchConstraint): SketchConstraint {
  if (constraint.type !== "equal") return constraint;
  return { ...constraint, targets: [constraint.targets[1], constraint.targets[0]] };
}

function makeEqualTargetsIdentical(constraint: SketchConstraint): SketchConstraint {
  if (constraint.type !== "equal") return constraint;
  return { ...constraint, targets: [constraint.targets[0], constraint.targets[0]] };
}

function radial(
  id: string,
  type: "diameter" | "radius",
  targetEntityId: ReturnType<typeof entityId>,
  value: number,
): SketchConstraint {
  return {
    id: dimensionalConstraintId(id),
    mode: "driving",
    targets: [{ entityId: targetEntityId, kind: "entity" }],
    type,
    value,
  };
}
