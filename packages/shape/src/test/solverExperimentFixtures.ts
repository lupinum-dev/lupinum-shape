export type SolverExperimentPoint = {
  readonly fixed: boolean;
  readonly id: string;
  readonly x: number;
  readonly y: number;
};

export type SolverExperimentEntity =
  | {
      readonly endPointId: string;
      readonly id: string;
      readonly kind: "line";
      readonly startPointId: string;
    }
  | {
      readonly centerPointId: string;
      readonly id: string;
      readonly kind: "circle";
      readonly radius: number;
    };

export type SolverExperimentConstraint =
  | {
      readonly entityId: string;
      readonly id: string;
      readonly kind: "horizontal" | "vertical";
    }
  | {
      readonly id: string;
      readonly kind: "coincident";
      readonly pointIds: readonly [string, string];
    }
  | {
      readonly id: string;
      readonly kind: "horizontalDistance" | "verticalDistance";
      readonly pointIds: readonly [string, string];
      readonly value: number;
    }
  | {
      readonly entityId: string;
      readonly id: string;
      readonly kind: "radius" | "diameter";
      readonly reference?: boolean;
      readonly value: number;
    }
  | {
      readonly entityIds: readonly [string, string];
      readonly id: string;
      readonly kind: "angle";
      readonly value: number;
    }
  | {
      readonly entityIds: readonly [string, string];
      readonly id: string;
      readonly kind: "equalLength" | "tangentLineCircle";
    }
  | {
      readonly id: string;
      readonly kind: "symmetryY";
      readonly pointIds: readonly [string, string];
    };

export type SolverExperimentExpectation = {
  readonly degreesOfFreedom: number | null;
  readonly minimalConflictConstraintIds: readonly string[];
  readonly status: "conflicting" | "solvable";
};

export type SolverExperimentFixture = {
  readonly constraints: readonly SolverExperimentConstraint[];
  readonly entities: readonly SolverExperimentEntity[];
  readonly expectation: SolverExperimentExpectation;
  readonly id: string;
  readonly points: readonly SolverExperimentPoint[];
  readonly purpose:
    | "component-isolation"
    | "ground-truth"
    | "logo-vocabulary"
    | "reference-dimension"
    | "stress";
};

const rectanglePoints = [
  point("rectangle-a", 0, 0),
  point("rectangle-b", 6, 0),
  point("rectangle-c", 6, 4),
  point("rectangle-d", 0, 4),
] as const;

const rectangleEntities = [
  line("rectangle-top", "rectangle-a", "rectangle-b"),
  line("rectangle-right", "rectangle-b", "rectangle-c"),
  line("rectangle-bottom", "rectangle-c", "rectangle-d"),
  line("rectangle-left", "rectangle-d", "rectangle-a"),
] as const;

const preciseRectangle: SolverExperimentFixture = {
  constraints: [
    axis("rectangle-top-horizontal", "horizontal", "rectangle-top"),
    axis("rectangle-right-vertical", "vertical", "rectangle-right"),
    axis("rectangle-bottom-horizontal", "horizontal", "rectangle-bottom"),
    axis("rectangle-left-vertical", "vertical", "rectangle-left"),
    pointDistance("rectangle-width", "horizontalDistance", "rectangle-a", "rectangle-b", 6),
    pointDistance("rectangle-height", "verticalDistance", "rectangle-b", "rectangle-c", 4),
  ],
  entities: rectangleEntities,
  expectation: {
    degreesOfFreedom: 2,
    minimalConflictConstraintIds: [],
    status: "solvable",
  },
  id: "precise-rectangle",
  points: rectanglePoints,
  purpose: "ground-truth",
};

const freeLine: SolverExperimentFixture = {
  constraints: [],
  entities: [line("free-line", "free-line-a", "free-line-b")],
  expectation: {
    degreesOfFreedom: 4,
    minimalConflictConstraintIds: [],
    status: "solvable",
  },
  id: "free-line-4-dof",
  points: [point("free-line-a", 0, 0), point("free-line-b", 6, 2)],
  purpose: "ground-truth",
};

const axisConflict: SolverExperimentFixture = {
  constraints: [
    axis("line-horizontal", "horizontal", "axis-conflict-line"),
    axis("line-vertical", "vertical", "axis-conflict-line"),
  ],
  entities: [line("axis-conflict-line", "axis-conflict-a", "axis-conflict-b")],
  expectation: {
    degreesOfFreedom: null,
    minimalConflictConstraintIds: ["line-horizontal", "line-vertical"],
    status: "conflicting",
  },
  id: "nondegenerate-line-axis-conflict",
  points: [point("axis-conflict-a", 0, 0), point("axis-conflict-b", 6, 0)],
  purpose: "ground-truth",
};

const redundantAxis: SolverExperimentFixture = {
  constraints: [
    axis("redundant-horizontal-a", "horizontal", "redundant-line"),
    axis("redundant-horizontal-b", "horizontal", "redundant-line"),
  ],
  entities: [line("redundant-line", "redundant-start", "redundant-end")],
  expectation: {
    degreesOfFreedom: 3,
    minimalConflictConstraintIds: [],
    status: "solvable",
  },
  id: "redundant-line-axis",
  points: [point("redundant-start", 0, 0), point("redundant-end", 6, 0)],
  purpose: "ground-truth",
};

const angleConflict: SolverExperimentFixture = {
  constraints: [
    angle("angle-45", "angle-conflict-a", "angle-conflict-b", Math.PI / 4),
    angle("angle-60", "angle-conflict-a", "angle-conflict-b", Math.PI / 3),
  ],
  entities: [
    line("angle-conflict-a", "angle-a1", "angle-a2"),
    line("angle-conflict-b", "angle-b1", "angle-b2"),
  ],
  expectation: {
    degreesOfFreedom: null,
    minimalConflictConstraintIds: ["angle-45", "angle-60"],
    status: "conflicting",
  },
  id: "incompatible-line-angle-conflict",
  points: [
    point("angle-a1", 0, 0),
    point("angle-a2", 6, 0),
    point("angle-b1", 0, 0),
    point("angle-b2", 3, 3),
  ],
  purpose: "ground-truth",
};

const radiusConflict: SolverExperimentFixture = {
  constraints: [
    radial("circle-radius-5", "radius", "radius-conflict-circle", 5),
    radial("circle-radius-8", "radius", "radius-conflict-circle", 8),
  ],
  entities: [circle("radius-conflict-circle", "radius-conflict-center", 5)],
  expectation: {
    degreesOfFreedom: null,
    minimalConflictConstraintIds: ["circle-radius-5", "circle-radius-8"],
    status: "conflicting",
  },
  id: "incompatible-circle-radius-conflict",
  points: [point("radius-conflict-center", 0, 0)],
  purpose: "ground-truth",
};

const referenceRadius: SolverExperimentFixture = {
  constraints: [radial("reference-radius", "radius", "reference-circle", 4, true)],
  entities: [circle("reference-circle", "reference-center", 4)],
  expectation: {
    degreesOfFreedom: 3,
    minimalConflictConstraintIds: [],
    status: "solvable",
  },
  id: "reference-circle-radius",
  points: [point("reference-center", 0, 0)],
  purpose: "reference-dimension",
};

const referenceDiameter: SolverExperimentFixture = {
  constraints: [radial("reference-diameter", "diameter", "reference-circle", 8, true)],
  entities: [circle("reference-circle", "reference-center", 4)],
  expectation: {
    degreesOfFreedom: 3,
    minimalConflictConstraintIds: [],
    status: "solvable",
  },
  id: "reference-circle-diameter",
  points: [point("reference-center", 0, 0)],
  purpose: "reference-dimension",
};

export const solverStressExperimentFixture: SolverExperimentFixture = stressFixture();

export const solverExperimentFixtures: readonly SolverExperimentFixture[] = [
  freeLine,
  preciseRectangle,
  axisConflict,
  redundantAxis,
  angleConflict,
  radiusConflict,
  referenceRadius,
  referenceDiameter,
  symmetricLogoFixture(),
  componentIsolationFixture(),
  solverStressExperimentFixture,
];

function symmetricLogoFixture(): SolverExperimentFixture {
  const points: SolverExperimentPoint[] = [];
  const entities: SolverExperimentEntity[] = [];
  const constraints: SolverExperimentConstraint[] = [];

  for (let index = 0; index < 16; index += 1) {
    const leftStart = `logo-left-${index}-start`;
    const leftEnd = `logo-left-${index}-end`;
    const rightStart = `logo-right-${index}-start`;
    const rightEnd = `logo-right-${index}-end`;
    const y = index * 0.75;
    points.push(
      point(leftStart, -2 - (index % 3) * 0.2, y),
      point(leftEnd, -1, y + 0.5),
      point(rightStart, 2 + (index % 3) * 0.2, y),
      point(rightEnd, 1, y + 0.5),
    );
    const leftLine = `logo-left-${index}`;
    const rightLine = `logo-right-${index}`;
    entities.push(line(leftLine, leftStart, leftEnd), line(rightLine, rightStart, rightEnd));
    constraints.push(
      symmetry(`logo-symmetry-start-${index}`, leftStart, rightStart),
      symmetry(`logo-symmetry-end-${index}`, leftEnd, rightEnd),
      equalLength(`logo-equal-${index}`, leftLine, rightLine),
    );
  }

  for (let index = 0; index < 8; index += 1) {
    const centerId = `logo-circle-${index}-center`;
    const circleId = `logo-circle-${index}`;
    points.push(point(centerId, index % 2 === 0 ? -3 : 3, index + 0.25));
    entities.push(circle(circleId, centerId, 0.5));
    constraints.push(
      tangent(
        `logo-tangent-${index}`,
        `logo-${index % 2 === 0 ? "left" : "right"}-${index}`,
        circleId,
      ),
    );
  }

  constraints.push(
    coincident("logo-coincident-left", "logo-left-0-end", "logo-left-1-end"),
    coincident("logo-coincident-right", "logo-right-0-end", "logo-right-1-end"),
  );

  return {
    constraints,
    entities,
    expectation: {
      degreesOfFreedom: null,
      minimalConflictConstraintIds: [],
      status: "solvable",
    },
    id: "symmetric-logo-40-entities",
    points,
    purpose: "logo-vocabulary",
  };
}

function componentIsolationFixture(): SolverExperimentFixture {
  return {
    constraints: [
      axis("component-a-horizontal", "horizontal", "component-a-line"),
      axis("component-b-vertical", "vertical", "component-b-line"),
    ],
    entities: [
      line("component-a-line", "component-a-start", "component-a-end"),
      line("component-b-line", "component-b-start", "component-b-end"),
    ],
    expectation: {
      degreesOfFreedom: 6,
      minimalConflictConstraintIds: [],
      status: "solvable",
    },
    id: "two-disconnected-components",
    points: [
      point("component-a-start", 0, 0),
      point("component-a-end", 4, 0),
      point("component-b-start", 20, 0),
      point("component-b-end", 20, 4),
    ],
    purpose: "component-isolation",
  };
}

function stressFixture(): SolverExperimentFixture {
  const points: SolverExperimentPoint[] = [];
  const entities: SolverExperimentEntity[] = [];
  const constraints: SolverExperimentConstraint[] = [];
  for (let index = 0; index <= 250; index += 1) {
    const coordinate =
      index < 200
        ? { x: index, y: index % 7 }
        : { x: Math.floor((index + 1) / 2), y: Math.floor(index / 2) };
    points.push(point(`stress-point-${index}`, coordinate.x, coordinate.y, index < 176));
    if (index < 250) {
      entities.push(
        line(`stress-line-${index}`, `stress-point-${index}`, `stress-point-${index + 1}`),
      );
    }
  }
  for (let index = 200; index < 250; index += 1) {
    constraints.push({
      entityId: `stress-line-${index}`,
      id: `stress-reference-${index}`,
      kind: index % 2 === 0 ? "horizontal" : "vertical",
    });
  }
  return {
    constraints,
    entities,
    expectation: {
      degreesOfFreedom: 100,
      minimalConflictConstraintIds: [],
      status: "solvable",
    },
    id: "stress-250-entities-100-dof",
    points,
    purpose: "stress",
  };
}

function point(id: string, x: number, y: number, fixed = false): SolverExperimentPoint {
  return { fixed, id, x, y };
}

function line(id: string, startPointId: string, endPointId: string): SolverExperimentEntity {
  return { endPointId, id, kind: "line", startPointId };
}

function circle(id: string, centerPointId: string, radius: number): SolverExperimentEntity {
  return { centerPointId, id, kind: "circle", radius };
}

function axis(
  id: string,
  kind: "horizontal" | "vertical",
  entityId: string,
): SolverExperimentConstraint {
  return { entityId, id, kind };
}

function coincident(
  id: string,
  firstPointId: string,
  secondPointId: string,
): SolverExperimentConstraint {
  return { id, kind: "coincident", pointIds: [firstPointId, secondPointId] };
}

function pointDistance(
  id: string,
  kind: "horizontalDistance" | "verticalDistance",
  firstPointId: string,
  secondPointId: string,
  value: number,
): SolverExperimentConstraint {
  return { id, kind, pointIds: [firstPointId, secondPointId], value };
}

function radial(
  id: string,
  kind: "diameter" | "radius",
  entityId: string,
  value: number,
  reference = false,
): SolverExperimentConstraint {
  return { entityId, id, kind, reference, value };
}

function angle(
  id: string,
  firstEntityId: string,
  secondEntityId: string,
  value: number,
): SolverExperimentConstraint {
  return { entityIds: [firstEntityId, secondEntityId], id, kind: "angle", value };
}

function symmetry(
  id: string,
  firstPointId: string,
  secondPointId: string,
): SolverExperimentConstraint {
  return { id, kind: "symmetryY", pointIds: [firstPointId, secondPointId] };
}

function equalLength(
  id: string,
  firstEntityId: string,
  secondEntityId: string,
): SolverExperimentConstraint {
  return { entityIds: [firstEntityId, secondEntityId], id, kind: "equalLength" };
}

function tangent(
  id: string,
  lineEntityId: string,
  circleEntityId: string,
): SolverExperimentConstraint {
  return { entityIds: [lineEntityId, circleEntityId], id, kind: "tangentLineCircle" };
}
