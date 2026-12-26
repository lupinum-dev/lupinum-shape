import type { SketchConstraint } from "../model/constraint";
import type { FixtureResolvedSketchEntity } from "./sketchFixture";
import type { ConstraintId } from "../model/ids";
import type { SketchState } from "../model/sketch";
import { constraintId, dimensionId, dimensionalConstraintId, entityId, pointId } from "./idHelpers";
import { sketchFixture } from "./sketchFixture";

type ResolvedLineEntity = Extract<FixtureResolvedSketchEntity, { kind: "line" }>;
type ResolvedCircleEntity = Extract<FixtureResolvedSketchEntity, { kind: "circle" }>;

export type SolverGroundTruthExpectation =
  | {
      readonly degreesOfFreedom: number;
      readonly minimalConflictConstraintIds: readonly [];
      readonly status: "solvable";
    }
  | {
      readonly baselineDegreesOfFreedom: number;
      readonly degreesOfFreedom: null;
      readonly minimalConflictConstraintIds: readonly ConstraintId[];
      readonly status: "conflicting";
    };

export type SolverGroundTruthFixture = {
  readonly equationCountBeforeConflict: number;
  readonly expectation: SolverGroundTruthExpectation;
  readonly id: string;
  readonly rationale: string;
  readonly scalarVariableCount: number;
  readonly sketch: SketchState;
};

const freeLine = line("free-line", 0, 0, 6, 2);
const horizontalConflictLine = line("axis-conflict-line", 0, 0, 6, 0);
const angleConflictLineA = line("angle-conflict-a", 0, 0, 6, 0);
const angleConflictLineB = line("angle-conflict-b", 0, 0, 3, 3);
const radiusConflictCircle = circle("radius-conflict-circle", 0, 0, 5);

const dimensionedRectangle = rectangle("dimensioned-rectangle", 0, 0, 6, 4);
const rectangleAxisConstraints = axisConstraints(dimensionedRectangle.lines, "rect");
const rectangleWidth = dimensionalConstraintId("rect-width-6");
const rectangleHeight = dimensionalConstraintId("rect-height-4");

export const solverGroundTruthFixtures: readonly SolverGroundTruthFixture[] = [
  {
    equationCountBeforeConflict: 0,
    expectation: {
      degreesOfFreedom: 4,
      minimalConflictConstraintIds: [],
      status: "solvable",
    },
    id: "free-line-4-dof",
    rationale: "Two independent endpoints contribute four scalar degrees of freedom.",
    scalarVariableCount: 4,
    sketch: sketchFixture({ constraints: [], dimensions: [], entities: [freeLine] }),
  },
  {
    equationCountBeforeConflict: 6,
    expectation: {
      degreesOfFreedom: 2,
      minimalConflictConstraintIds: [],
      status: "solvable",
    },
    id: "dimensioned-rectangle-2-dof",
    rationale:
      "Four shared corner points contribute eight scalars; four axis plus width and height equations leave translation X/Y.",
    scalarVariableCount: 8,
    sketch: sketchFixture({
      constraints: [
        ...rectangleAxisConstraints,
        {
          id: rectangleWidth,
          targets: [
            { kind: "point", pointId: pointId("dimensioned-rectangle-top:0:start") },
            { kind: "point", pointId: pointId("dimensioned-rectangle-top:0:end") },
          ],
          mode: "driving",
          type: "horizontalDistance",
          value: 6,
        },
        {
          id: rectangleHeight,
          targets: [
            { kind: "point", pointId: pointId("dimensioned-rectangle-top:0:end") },
            { kind: "point", pointId: pointId("dimensioned-rectangle-right:1:end") },
          ],
          mode: "driving",
          type: "verticalDistance",
          value: 4,
        },
      ],
      dimensions: [
        { constraintId: rectangleWidth, id: dimensionId("rect-width-dimension") },
        { constraintId: rectangleHeight, id: dimensionId("rect-height-dimension") },
      ],
      entities: dimensionedRectangle.lines,
      weldByCoordinate: true,
    }),
  },
  conflictFixture({
    baselineDegreesOfFreedom: 3,
    conflictIds: ["line-horizontal", "line-vertical"],
    constraints: [
      entityConstraint("line-horizontal", "horizontal", horizontalConflictLine),
      entityConstraint("line-vertical", "vertical", horizontalConflictLine),
    ],
    equationCountBeforeConflict: 1,
    entities: [horizontalConflictLine],
    id: "nondegenerate-line-axis-conflict",
    rationale:
      "A non-zero line cannot satisfy horizontal and vertical simultaneously without violating the nondegenerate-line invariant.",
    scalarVariableCount: 4,
  }),
  conflictFixture({
    baselineDegreesOfFreedom: 7,
    conflictIds: ["angle-45", "angle-60"],
    constraints: [
      {
        id: dimensionalConstraintId("angle-45"),
        targets: [
          { entityId: angleConflictLineA.id, kind: "entity" },
          { entityId: angleConflictLineB.id, kind: "entity" },
        ],
        mode: "driving",
        type: "angle",
        value: Math.PI / 4,
      },
      {
        id: dimensionalConstraintId("angle-60"),
        targets: [
          { entityId: angleConflictLineA.id, kind: "entity" },
          { entityId: angleConflictLineB.id, kind: "entity" },
        ],
        mode: "driving",
        type: "angle",
        value: Math.PI / 3,
      },
    ],
    equationCountBeforeConflict: 1,
    entities: [angleConflictLineA, angleConflictLineB],
    id: "incompatible-line-angle-conflict",
    rationale:
      "The included angle between the same line pair cannot simultaneously equal 45 and 60 degrees.",
    scalarVariableCount: 8,
  }),
  conflictFixture({
    baselineDegreesOfFreedom: 2,
    conflictIds: ["circle-radius-5", "circle-radius-8"],
    constraints: [
      radialConstraint("circle-radius-5", radiusConflictCircle, 5),
      radialConstraint("circle-radius-8", radiusConflictCircle, 8),
    ],
    equationCountBeforeConflict: 1,
    entities: [radiusConflictCircle],
    id: "incompatible-circle-radius-conflict",
    rationale: "One canonical radius cannot equal two distinct driving values.",
    scalarVariableCount: 3,
  }),
];

function conflictFixture(input: {
  readonly baselineDegreesOfFreedom: number;
  readonly conflictIds: readonly [string, string];
  readonly constraints: SketchConstraint[];
  readonly equationCountBeforeConflict: number;
  readonly entities: Array<ResolvedCircleEntity | ResolvedLineEntity>;
  readonly id: string;
  readonly rationale: string;
  readonly scalarVariableCount: number;
}): SolverGroundTruthFixture {
  return {
    equationCountBeforeConflict: input.equationCountBeforeConflict,
    expectation: {
      baselineDegreesOfFreedom: input.baselineDegreesOfFreedom,
      degreesOfFreedom: null,
      minimalConflictConstraintIds: input.conflictIds.map(constraintId),
      status: "conflicting",
    },
    id: input.id,
    rationale: input.rationale,
    scalarVariableCount: input.scalarVariableCount,
    sketch: sketchFixture({
      constraints: input.constraints,
      dimensions: [],
      entities: input.entities,
    }),
  };
}

function line(
  id: string,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
): Extract<FixtureResolvedSketchEntity, { kind: "line" }> {
  return {
    construction: false,
    end: { x: endX, y: endY },
    id: entityId(id),
    kind: "line",
    start: { x: startX, y: startY },
  };
}

function circle(
  id: string,
  x: number,
  y: number,
  radius: number,
): Extract<FixtureResolvedSketchEntity, { kind: "circle" }> {
  return {
    center: { x, y },
    construction: false,
    id: entityId(id),
    kind: "circle",
    radius,
  };
}

function rectangle(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
): {
  readonly lines: readonly [
    ResolvedLineEntity,
    ResolvedLineEntity,
    ResolvedLineEntity,
    ResolvedLineEntity,
  ];
} {
  const top = line(`${id}-top`, x, y, x + width, y);
  const right = line(`${id}-right`, x + width, y, x + width, y + height);
  const bottom = line(`${id}-bottom`, x + width, y + height, x, y + height);
  const left = line(`${id}-left`, x, y + height, x, y);
  return { lines: [top, right, bottom, left] };
}

function axisConstraints(
  lines: readonly [ResolvedLineEntity, ResolvedLineEntity, ResolvedLineEntity, ResolvedLineEntity],
  prefix: string,
): SketchConstraint[] {
  const [top, right, bottom, left] = lines;
  return [
    entityConstraint(`${prefix}-top-horizontal`, "horizontal", top),
    entityConstraint(`${prefix}-right-vertical`, "vertical", right),
    entityConstraint(`${prefix}-bottom-horizontal`, "horizontal", bottom),
    entityConstraint(`${prefix}-left-vertical`, "vertical", left),
  ];
}

function entityConstraint(
  id: string,
  type: "horizontal" | "vertical",
  entity: ResolvedLineEntity,
): SketchConstraint {
  return {
    id: constraintId(id),
    targets: [{ entityId: entity.id, kind: "entity" }],
    type,
  };
}

function radialConstraint(
  id: string,
  entity: ResolvedCircleEntity,
  value: number,
): SketchConstraint {
  return {
    id: dimensionalConstraintId(id),
    targets: [{ entityId: entity.id, kind: "entity" }],
    mode: "driving",
    type: "radius",
    value,
  };
}
