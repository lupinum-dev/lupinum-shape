import assert from "node:assert/strict";
import { Schema } from "effect";
import type { AgentEvalDriver } from "./evalDriver";

const PointSchema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
});

const LineQuerySchema = Schema.Struct({
  item: Schema.Struct({
    end: PointSchema,
    endPointId: Schema.String,
    id: Schema.String,
    kind: Schema.Literal("line"),
    start: PointSchema,
    startPointId: Schema.String,
  }),
});

const ArcQuerySchema = Schema.Struct({
  item: Schema.Struct({
    centerPointId: Schema.String,
    endPointId: Schema.String,
    id: Schema.String,
    kind: Schema.Literal("arc"),
    startPointId: Schema.String,
  }),
});

const BezierQuerySchema = Schema.Struct({
  item: Schema.Struct({
    control1PointId: Schema.String,
    control2PointId: Schema.String,
    endPointId: Schema.String,
    id: Schema.String,
    kind: Schema.Literal("bezier"),
    startPointId: Schema.String,
  }),
});

const CircleQuerySchema = Schema.Struct({
  item: Schema.Struct({
    center: PointSchema,
    centerPointId: Schema.String,
    id: Schema.String,
    kind: Schema.Literal("circle"),
    radius: Schema.Number,
  }),
});

const DimensionQuerySchema = Schema.Struct({
  kind: Schema.Literal("dimension"),
  mode: Schema.String,
  value: Schema.Union([Schema.Number, Schema.Null]),
});

const LockedPointQuerySchema = Schema.Struct({
  point: Schema.Struct({
    id: Schema.String,
    locked: Schema.Literal(true),
    x: Schema.Number,
    y: Schema.Number,
  }),
});

export type AgentEvalScenario = {
  readonly name: string;
  readonly run: (driver: AgentEvalDriver) => Promise<void>;
};

export const agentEvalScenarios = [
  {
    name: "under-constrained-repair",
    run: underConstrainedRepair,
  },
  {
    name: "constrained-plate",
    run: constrainedPlate,
  },
  {
    name: "mixed-curved-region",
    run: mixedCurvedRegion,
  },
  {
    name: "negative-space",
    run: negativeSpace,
  },
  {
    name: "corner-recovery",
    run: cornerRecovery,
  },
  {
    name: "mirrored-wing",
    run: mirroredWing,
  },
] satisfies AgentEvalScenario[];

async function underConstrainedRepair(driver: AgentEvalDriver) {
  const topCommit = await driver.commit({
    payload: {
      construction: false,
      end: newPoint(28, -12),
      start: newPoint(-30, -15),
    },
    type: "createLine",
  });
  const topId = only(topCommit.changes.entities.created, "repair top line");
  const top = await queryLine(driver, topId);

  const rightCommit = await driver.commit({
    payload: {
      construction: false,
      end: newPoint(32, 14),
      start: existingPoint(top.endPointId),
    },
    type: "createLine",
  });
  const rightId = only(rightCommit.changes.entities.created, "repair right line");
  const right = await queryLine(driver, rightId);

  const bottomCommit = await driver.commit({
    payload: {
      construction: false,
      end: newPoint(-27, 18),
      start: existingPoint(right.endPointId),
    },
    type: "createLine",
  });
  const bottomId = only(bottomCommit.changes.entities.created, "repair bottom line");
  const bottom = await queryLine(driver, bottomId);

  const leftCommit = await driver.commit({
    payload: {
      construction: false,
      end: existingPoint(top.startPointId),
      start: existingPoint(bottom.endPointId),
    },
    type: "createLine",
  });
  const leftId = only(leftCommit.changes.entities.created, "repair left line");

  const initial = await driver.inspect();
  assert.equal(initial.counts.constraints, 0);
  assert.equal(initial.counts.dimensions, 0);
  assert.equal(initial.solver.status, "under-constrained");
  assert.equal(
    requireDegreesOfFreedom(initial.solver.degreesOfFreedom, "initial repair sketch"),
    8,
  );

  const geometricRepair = await driver.commit({
    payload: {
      additions: [
        { targets: [{ entityId: topId, kind: "entity" }], type: "horizontal" },
        { targets: [{ entityId: rightId, kind: "entity" }], type: "vertical" },
        { targets: [{ entityId: bottomId, kind: "entity" }], type: "horizontal" },
        { targets: [{ entityId: leftId, kind: "entity" }], type: "vertical" },
      ],
    },
    type: "addGeometricConstraints",
  });
  assert.equal(geometricRepair.changes.constraints.created.length, 4);
  const afterGeometricRepair = await driver.inspect();
  assert.equal(
    requireDegreesOfFreedom(
      afterGeometricRepair.solver.degreesOfFreedom,
      "geometrically repaired sketch",
    ),
    4,
  );

  await driver.commit({
    payload: {
      locked: true,
      pointIds: [top.startPointId],
    },
    type: "setPointLocked",
  });
  const lockedPoint = Schema.decodeUnknownSync(LockedPointQuerySchema)(
    await driver.query({ kind: "point", pointId: top.startPointId }),
  ).point;
  assert.equal(lockedPoint.id, top.startPointId);
  const afterAnchorRepair = await driver.inspect();
  assert.equal(
    requireDegreesOfFreedom(afterAnchorRepair.solver.degreesOfFreedom, "anchored repair sketch"),
    2,
  );

  const dimensionalRepair = await driver.commit({
    payload: {
      dimensions: [
        { lineId: topId, mode: "horizontal" },
        { lineId: rightId, mode: "vertical" },
      ],
      role: "driving",
    },
    type: "addLineDimensions",
  });
  assert.equal(dimensionalRepair.changes.constraints.created.length, 2);
  assert.equal(dimensionalRepair.changes.dimensions.created.length, 2);

  const repaired = await driver.inspect();
  assert.equal(repaired.counts.constraints, 6);
  assert.equal(repaired.counts.dimensions, 2);
  assert.equal(repaired.solver.status, "fully-constrained");
  assert.equal(repaired.solver.degreesOfFreedom, 0);
  assert.deepEqual(repaired.solver.conflictConstraintIds, []);
  assert.deepEqual(repaired.solver.locallyRedundantConstraintIds, []);

  const [repairedTop, repairedRight, repairedBottom, repairedLeft] = await Promise.all([
    queryLine(driver, topId),
    queryLine(driver, rightId),
    queryLine(driver, bottomId),
    queryLine(driver, leftId),
  ]);
  assertNear(repairedTop.start.y, repairedTop.end.y, "repaired top must be horizontal");
  assertNear(repairedBottom.start.y, repairedBottom.end.y, "repaired bottom must be horizontal");
  assertNear(repairedRight.start.x, repairedRight.end.x, "repaired right must be vertical");
  assertNear(repairedLeft.start.x, repairedLeft.end.x, "repaired left must be vertical");

  const dimensions = await Promise.all(
    dimensionalRepair.changes.dimensions.created.map((dimensionId) =>
      queryDimension(driver, dimensionId),
    ),
  );
  const horizontalDimension = dimensions.find((dimension) => dimension.mode === "horizontal");
  const verticalDimension = dimensions.find((dimension) => dimension.mode === "vertical");
  assert.ok(horizontalDimension);
  assert.ok(verticalDimension);
  assertNear(
    Math.abs(repairedTop.end.x - repairedTop.start.x),
    requireDimensionValue(horizontalDimension.value, "horizontal"),
    "horizontal driving dimension must match repaired width",
  );
  assertNear(
    Math.abs(repairedRight.end.y - repairedRight.start.y),
    requireDimensionValue(verticalDimension.value, "vertical"),
    "vertical driving dimension must match repaired height",
  );
}

async function constrainedPlate(driver: AgentEvalDriver) {
  const rectangle = await driver.commit({
    payload: {
      construction: false,
      first: newPoint(-50, -30),
      second: newPoint(50, 30),
    },
    type: "createRectangle",
  });
  const rectangleEntityIds = rectangle.changes.entities.created;
  assert.equal(rectangleEntityIds.length, 4);
  const rectangleLines = await Promise.all(
    rectangleEntityIds.map((entityId) => queryLine(driver, entityId)),
  );
  const horizontalLine = rectangleLines.find((line) => Math.abs(line.start.y - line.end.y) < 1e-9);
  const verticalLine = rectangleLines.find((line) => Math.abs(line.start.x - line.end.x) < 1e-9);
  assert.ok(horizontalLine);
  assert.ok(verticalLine);

  await driver.commit({
    payload: {
      locked: true,
      pointIds: [horizontalLine.startPointId],
    },
    type: "setPointLocked",
  });
  await driver.commit({
    payload: {
      dimensions: [
        { lineId: horizontalLine.id, mode: "horizontal" },
        { lineId: verticalLine.id, mode: "vertical" },
      ],
      role: "driving",
    },
    type: "addLineDimensions",
  });

  const circle = await driver.commit({
    payload: {
      center: newPoint(-25, 0),
      construction: false,
      radius: 5,
    },
    type: "createCircle",
  });
  const circleId = only(circle.changes.entities.created, "plate circle");
  const circleGeometry = await queryCircle(driver, circleId);

  const axis = await driver.commit({
    payload: {
      construction: true,
      end: newPoint(0, 30),
      start: newPoint(0, 0),
    },
    type: "createLine",
  });
  const axisId = only(axis.changes.entities.created, "plate axis");
  const axisGeometry = await queryLine(driver, axisId);
  await driver.commit({
    payload: {
      locked: true,
      pointIds: [axisGeometry.startPointId, axisGeometry.endPointId],
    },
    type: "setPointLocked",
  });

  const connector = await driver.commit({
    payload: {
      construction: true,
      end: existingPoint(axisGeometry.startPointId),
      inferredConstraintType: "horizontal",
      start: existingPoint(circleGeometry.centerPointId),
    },
    type: "createLine",
  });
  const connectorId = only(connector.changes.entities.created, "plate connector");
  await driver.commit({
    payload: {
      dimensions: [{ lineId: connectorId, mode: "horizontal" }],
      role: "driving",
    },
    type: "addLineDimensions",
  });
  await driver.commit({
    payload: {
      entityId: circleId,
      role: "driving",
    },
    type: "addRadialDimension",
  });

  const mirrored = await driver.commit({
    payload: {
      axisEntityId: axisId,
      sourceEntityIds: [circleId],
    },
    type: "mirrorEntities",
  });
  const mirroredCircleId = only(mirrored.changes.entities.created, "mirrored plate circle");
  await driver.commit({
    payload: {
      fillRule: "evenodd",
      holeSeedEntityIds: [circleId, mirroredCircleId],
      outerSeedEntityId: rectangleEntityIds[0],
    },
    type: "createRegion",
  });

  const overview = await driver.inspect();
  assert.equal(overview.solver.status, "fully-constrained");
  assert.equal(overview.solver.degreesOfFreedom, 0);
  assert.deepEqual(overview.solver.conflictConstraintIds, []);
  assert.deepEqual(overview.solver.locallyRedundantConstraintIds, []);

  const firstCircle = await queryCircle(driver, circleId);
  const secondCircle = await queryCircle(driver, mirroredCircleId);
  assert.equal(firstCircle.radius, 5);
  assert.equal(secondCircle.radius, 5);
  assert.equal(firstCircle.center.x, -25);
  assert.equal(secondCircle.center.x, 25);
  assert.equal(firstCircle.center.y, 0);
  assert.equal(secondCircle.center.y, 0);

  const exported = await driver.exportSvg();
  assert.equal(exported.svgObjectCount, 1);
  assert.equal(subpathCount(exported.svg), 3);
}

async function mixedCurvedRegion(driver: AgentEvalDriver) {
  const firstLineCommit = await driver.commit({
    payload: {
      construction: false,
      end: newPoint(0, -2),
      start: newPoint(-2, -2),
    },
    type: "createLine",
  });
  const firstLineId = only(firstLineCommit.changes.entities.created, "first curved line");
  const firstLine = await queryLine(driver, firstLineId);

  const arcCommit = await driver.commit({
    payload: {
      center: newPoint(0, 0),
      construction: false,
      end: newPoint(2, 0),
      start: existingPoint(firstLine.endPointId),
      sweepDirection: "positive",
    },
    type: "createArc",
  });
  const arcId = only(arcCommit.changes.entities.created, "curved arc");
  const arc = await queryArc(driver, arcId);

  const bezierCommit = await driver.commit({
    payload: {
      construction: false,
      control1: newPoint(2, 1),
      control2: newPoint(1.25, 2),
      end: newPoint(0, 3),
      start: existingPoint(arc.endPointId),
    },
    type: "createBezier",
  });
  const bezierId = only(bezierCommit.changes.entities.created, "curved Bezier");
  const bezier = await queryBezier(driver, bezierId);

  await driver.commit({
    payload: {
      construction: false,
      end: existingPoint(firstLine.startPointId),
      start: existingPoint(bezier.endPointId),
    },
    type: "createLine",
  });
  await driver.commit({
    payload: {
      continuity: "tangent",
      first: { entityId: firstLineId, kind: "node", node: "end" },
      second: { entityId: arcId, kind: "node", node: "arcStart" },
    },
    type: "applyContinuityConstraint",
  });
  await driver.commit({
    payload: {
      continuity: "smooth",
      first: { entityId: arcId, kind: "node", node: "arcEnd" },
      second: { entityId: bezierId, kind: "node", node: "start" },
    },
    type: "applyContinuityConstraint",
  });
  await driver.commit({
    payload: {
      fillRule: "nonzero",
      holeSeedEntityIds: [],
      outerSeedEntityId: firstLineId,
    },
    type: "createRegion",
  });

  const overview = await driver.inspect();
  assert.equal(overview.counts.regions, 1);
  assert.equal(overview.solver.status, "under-constrained");
  const exported = await driver.exportSvg();
  assert.equal(exported.svgObjectCount, 1);
  assert.match(pathData(exported.svg), /[lhv]/i);
  assert.match(pathData(exported.svg), /a/i);
  assert.match(pathData(exported.svg), /[cs]/i);
  assert.match(pathData(exported.svg), /z/i);
}

async function negativeSpace(driver: AgentEvalDriver) {
  const outer = await driver.commit({
    payload: {
      construction: false,
      first: newPoint(-10, -10),
      second: newPoint(10, 10),
    },
    type: "createRectangle",
  });
  const inner = await driver.commit({
    payload: {
      construction: false,
      first: newPoint(-5, -5),
      second: newPoint(5, 5),
    },
    type: "createRectangle",
  });
  await driver.commit({
    payload: {
      fillRule: "evenodd",
      holeSeedEntityIds: [requiredFirst(inner.changes.entities.created, "inner rectangle")],
      outerSeedEntityId: requiredFirst(outer.changes.entities.created, "outer rectangle"),
    },
    type: "createRegion",
  });

  const overview = await driver.inspect();
  assert.equal(overview.counts.entities, 8);
  assert.equal(overview.counts.regions, 1);
  const exported = await driver.exportSvg();
  assert.equal(exported.svgObjectCount, 1);
  assert.equal(exported.entityCount, 8);
  assert.equal(subpathCount(exported.svg), 2);
  assert.match(exported.svg, /fill-rule="evenodd"/);
}

async function cornerRecovery(driver: AgentEvalDriver) {
  const square = await driver.commit({
    payload: {
      construction: false,
      first: newPoint(0, 0),
      second: newPoint(20, 20),
    },
    type: "createRectangle",
  });
  const sideId = requiredFirst(square.changes.entities.created, "square side");
  await driver.commit({
    payload: { fillRule: "nonzero", holeSeedEntityIds: [], outerSeedEntityId: sideId },
    type: "createRegion",
  });
  const cornerId = (await queryLine(driver, sideId)).endPointId;
  const roundCorner = (expression: string) => ({
    payload: { expression, pointIds: [cornerId] },
    type: "setCorners",
  });

  const revisionBeforeRejection = (await driver.inspect()).revision;
  const rejected = await driver.preview(roundCorner("missing"));
  assert.equal(rejected.status, "rejected");
  assert.equal((await driver.inspect()).revision, revisionBeforeRejection);
  assert.match(JSON.stringify(rejected.diagnostics), /missing/);

  await driver.commit(roundCorner("2"));
  await driver.commit(roundCorner("3"));
  const exported = await driver.exportSvg();
  assert.match(pathData(exported.svg), /a ?3[ ,]3/i);
}

async function mirroredWing(driver: AgentEvalDriver) {
  const firstCommit = await driver.commit({
    payload: {
      construction: false,
      end: newPoint(-10, 20),
      start: newPoint(-30, 0),
    },
    type: "createLine",
  });
  const firstId = only(firstCommit.changes.entities.created, "wing first line");
  const firstLine = await queryLine(driver, firstId);
  const secondCommit = await driver.commit({
    payload: {
      construction: false,
      end: newPoint(-20, 40),
      start: existingPoint(firstLine.endPointId),
    },
    type: "createLine",
  });
  const secondId = only(secondCommit.changes.entities.created, "wing second line");
  const axisCommit = await driver.commit({
    payload: {
      construction: true,
      end: newPoint(0, 50),
      inferredConstraintType: "vertical",
      start: newPoint(0, -10),
    },
    type: "createLine",
  });
  const axisId = only(axisCommit.changes.entities.created, "wing axis");
  const mirrored = await driver.commit({
    payload: {
      axisEntityId: axisId,
      sourceEntityIds: [firstId, secondId],
    },
    type: "mirrorEntities",
  });
  assert.equal(mirrored.changes.entities.created.length, 2);
  assert.equal(mirrored.changes.constraints.created.length, 2);

  await driver.commit({
    payload: {
      basePoint: { x: -30, y: 0 },
      selection: [{ kind: "point", pointId: firstLine.startPointId }],
      targetPoint: { x: -40, y: 0 },
    },
    type: "moveSelection",
  });

  const sourceLines = await Promise.all([queryLine(driver, firstId), queryLine(driver, secondId)]);
  const mirroredLines = await Promise.all(
    mirrored.changes.entities.created.map((entityId) => queryLine(driver, entityId)),
  );
  for (const source of sourceLines) {
    assert.ok(
      mirroredLines.some((candidate) => lineIsReflection(source, candidate)),
      `No reflected counterpart found for ${source.id}`,
    );
  }
  const axis = await queryLine(driver, axisId);
  assert.equal(axis.start.x, 0);
  assert.equal(axis.end.x, 0);

  const wingPoints = [...sourceLines, ...mirroredLines].flatMap((line) => [line.start, line.end]);
  const minimumX = Math.min(...wingPoints.map((point) => point.x));
  const maximumX = Math.max(...wingPoints.map((point) => point.x));
  const minimumY = Math.min(...wingPoints.map((point) => point.y));
  const maximumY = Math.max(...wingPoints.map((point) => point.y));
  assertNear(minimumX, -40, "mirrored logo minimum x");
  assertNear(maximumX, 40, "mirrored logo maximum x");
  assertNear(minimumY, 0, "mirrored logo minimum y");
  assertNear(maximumY, 40, "mirrored logo maximum y");
  assertNear(
    (maximumX - minimumX) / (maximumY - minimumY),
    2,
    "mirrored logo must preserve its exact 2:1 proportion",
  );
}

async function queryLine(driver: AgentEvalDriver, entityId: string) {
  return Schema.decodeUnknownSync(LineQuerySchema)(await driver.query({ entityId, kind: "entity" }))
    .item;
}

async function queryArc(driver: AgentEvalDriver, entityId: string) {
  return Schema.decodeUnknownSync(ArcQuerySchema)(await driver.query({ entityId, kind: "entity" }))
    .item;
}

async function queryBezier(driver: AgentEvalDriver, entityId: string) {
  return Schema.decodeUnknownSync(BezierQuerySchema)(
    await driver.query({ entityId, kind: "entity" }),
  ).item;
}

async function queryCircle(driver: AgentEvalDriver, entityId: string) {
  return Schema.decodeUnknownSync(CircleQuerySchema)(
    await driver.query({ entityId, kind: "entity" }),
  ).item;
}

async function queryDimension(driver: AgentEvalDriver, dimensionId: string) {
  return Schema.decodeUnknownSync(DimensionQuerySchema)(
    await driver.query({ dimensionId, kind: "dimension" }),
  );
}

function newPoint(x: number, y: number) {
  return { kind: "new", point: { x, y } };
}

function existingPoint(pointId: string) {
  return { kind: "existing", pointId };
}

function only(values: readonly string[], label: string) {
  assert.equal(values.length, 1, `${label} should create exactly one ID`);
  return requiredFirst(values, label);
}

function requiredFirst(values: readonly string[], label: string) {
  const value = values[0];
  assert.ok(value, `${label} should create at least one ID`);
  return value;
}

/** Exported paths are written compactly, absolute or relative, whichever is shorter. */
const pathData = (svg: string) =>
  [...svg.matchAll(/ d="([^"]*)"/g)].map((match) => match[1]).join(" ");
const subpathCount = (svg: string) => pathData(svg).match(/m/gi)?.length ?? 0;

function requireDegreesOfFreedom(value: number | null, label: string) {
  assert.notEqual(value, null, `${label} must report degrees of freedom`);
  return value;
}

function requireDimensionValue(value: number | null, mode: string) {
  if (value === null) {
    return assert.fail(`${mode} driving dimension must resolve to an exact value`);
  }
  return value;
}

function assertNear(actual: number, expected: number, label: string) {
  assert.ok(Math.abs(actual - expected) < 1e-7, `${label}: expected ${expected}, got ${actual}`);
}

function lineIsReflection(
  source: Schema.Schema.Type<typeof LineQuerySchema>["item"],
  candidate: Schema.Schema.Type<typeof LineQuerySchema>["item"],
) {
  return (
    (pointsEqual(reflect(source.start), candidate.start) &&
      pointsEqual(reflect(source.end), candidate.end)) ||
    (pointsEqual(reflect(source.start), candidate.end) &&
      pointsEqual(reflect(source.end), candidate.start))
  );
}

function reflect(point: { readonly x: number; readonly y: number }) {
  return { x: -point.x, y: point.y };
}

function pointsEqual(
  first: { readonly x: number; readonly y: number },
  second: { readonly x: number; readonly y: number },
) {
  return Math.abs(first.x - second.x) < 1e-7 && Math.abs(first.y - second.y) < 1e-7;
}
