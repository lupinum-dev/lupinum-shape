export type ExperimentPoint = { readonly x: number; readonly y: number };
export type ExperimentLine = {
  readonly end: ExperimentPoint;
  readonly start: ExperimentPoint;
};
export type ExperimentCircle = {
  readonly center: ExperimentPoint;
  readonly radius: number;
};
export type ExperimentBezier = {
  readonly control1: ExperimentPoint;
  readonly control2: ExperimentPoint;
  readonly end: ExperimentPoint;
  readonly start: ExperimentPoint;
};

export type IntersectionExpectation =
  | { readonly hitCount: number; readonly kind: "intersections" }
  | { readonly hitCount: 1; readonly kind: "tangent" }
  | { readonly kind: "degenerate" | "miss" | "overlap" };

export type IntersectionExperimentFixture =
  | {
      readonly expectation: IntersectionExpectation;
      readonly first: ExperimentLine;
      readonly id: string;
      readonly kind: "line-line";
      readonly second: ExperimentLine;
    }
  | {
      readonly circle: ExperimentCircle;
      readonly expectation: IntersectionExpectation;
      readonly id: string;
      readonly kind: "line-circle";
      readonly line: ExperimentLine;
    }
  | {
      readonly expectation: IntersectionExpectation;
      readonly first: ExperimentCircle;
      readonly id: string;
      readonly kind: "circle-circle";
      readonly second: ExperimentCircle;
    }
  | {
      readonly bezier: ExperimentBezier;
      readonly expectation: IntersectionExpectation;
      readonly id: string;
      readonly kind: "bezier-line";
      readonly line: ExperimentLine;
      readonly roots: readonly number[];
    };

const horizontalAxis = line(-2, 0, 2, 0);

export const intersectionExperimentFixtures: readonly IntersectionExperimentFixture[] = [
  {
    expectation: { hitCount: 1, kind: "intersections" },
    first: line(-1, -1, 1, 1),
    id: "line-crossing",
    kind: "line-line",
    second: line(-1, 1, 1, -1),
  },
  {
    expectation: { kind: "miss" },
    first: line(-1, 0, 1, 0),
    id: "line-parallel",
    kind: "line-line",
    second: line(-1, 1, 1, 1),
  },
  {
    expectation: { kind: "overlap" },
    first: line(-1, 0, 1, 0),
    id: "line-overlap",
    kind: "line-line",
    second: line(0, 0, 2, 0),
  },
  {
    expectation: { hitCount: 1, kind: "intersections" },
    first: line(-1, 0, 0, 0),
    id: "line-endpoint-contact",
    kind: "line-line",
    second: line(0, 0, 0, 1),
  },
  {
    expectation: { kind: "degenerate" },
    first: line(0, 0, 0, 0),
    id: "line-zero-length",
    kind: "line-line",
    second: line(-1, 0, 1, 0),
  },
  {
    circle: circle(0, 0, 1),
    expectation: { kind: "miss" },
    id: "line-circle-miss",
    kind: "line-circle",
    line: line(-2, 2, 2, 2),
  },
  {
    circle: circle(0, 0, 1),
    expectation: { hitCount: 1, kind: "tangent" },
    id: "line-circle-tangent",
    kind: "line-circle",
    line: line(-2, 1, 2, 1),
  },
  {
    circle: circle(0, 0, 1),
    expectation: { hitCount: 2, kind: "intersections" },
    id: "line-circle-two-hits",
    kind: "line-circle",
    line: horizontalAxis,
  },
  {
    expectation: { kind: "miss" },
    first: circle(0, 0, 1),
    id: "circle-circle-miss",
    kind: "circle-circle",
    second: circle(3, 0, 1),
  },
  {
    expectation: { hitCount: 1, kind: "tangent" },
    first: circle(0, 0, 1),
    id: "circle-circle-tangent",
    kind: "circle-circle",
    second: circle(2, 0, 1),
  },
  {
    expectation: { hitCount: 2, kind: "intersections" },
    first: circle(0, 0, 1),
    id: "circle-circle-two-hits",
    kind: "circle-circle",
    second: circle(1, 0, 1),
  },
  {
    expectation: { kind: "overlap" },
    first: circle(0, 0, 1),
    id: "circle-circle-overlap",
    kind: "circle-circle",
    second: circle(0, 0, 1),
  },
  {
    bezier: bezier(0, 0, 1 / 3, 1 / 3, 2 / 3, 2 / 3, 1, 1),
    expectation: { hitCount: 1, kind: "intersections" },
    id: "bezier-line-endpoint-root",
    kind: "bezier-line",
    line: horizontalAxis,
    roots: [0],
  },
  {
    bezier: bezier(0, 0.25, 1 / 3, -1 / 12, 2 / 3, -1 / 12, 1, 0.25),
    expectation: { hitCount: 1, kind: "tangent" },
    id: "bezier-line-tangent-root",
    kind: "bezier-line",
    line: horizontalAxis,
    roots: [0.5],
  },
  {
    bezier: bezier(0, -0.08, 1 / 3, 0.14, 2 / 3, -0.14, 1, 0.08),
    expectation: { hitCount: 3, kind: "intersections" },
    id: "bezier-line-three-roots",
    kind: "bezier-line",
    line: horizontalAxis,
    roots: [0.2, 0.5, 0.8],
  },
  {
    bezier: bezier(-4, -1, -2, 4, 2, -4, 4, 1),
    expectation: { hitCount: 3, kind: "intersections" },
    id: "logo-ribbon-three-crossings",
    kind: "bezier-line",
    line: line(-5, 0, 5, 0),
    roots: [],
  },
  {
    circle: circle(0, 0, 2),
    expectation: { hitCount: 2, kind: "intersections" },
    id: "logo-orbit-line-crossing",
    kind: "line-circle",
    line: line(-3, 1, 3, 1),
  },
];

export const intersectionMetamorphisms = {
  reflections: ["x", "y"] as const,
  rotations: [Math.PI / 7, Math.PI / 2] as const,
  scales: [1e-4, 1, 1e6] as const,
  translations: [
    { x: -1e6, y: -1e6 },
    { x: -1e6, y: 1e6 },
    { x: 0, y: 0 },
    { x: 1e6, y: -1e6 },
    { x: 1e6, y: 1e6 },
  ] as const,
};

function line(startX: number, startY: number, endX: number, endY: number): ExperimentLine {
  return { end: { x: endX, y: endY }, start: { x: startX, y: startY } };
}

function circle(x: number, y: number, radius: number): ExperimentCircle {
  return { center: { x, y }, radius };
}

function bezier(
  startX: number,
  startY: number,
  control1X: number,
  control1Y: number,
  control2X: number,
  control2Y: number,
  endX: number,
  endY: number,
): ExperimentBezier {
  return {
    control1: { x: control1X, y: control1Y },
    control2: { x: control2X, y: control2Y },
    end: { x: endX, y: endY },
    start: { x: startX, y: startY },
  };
}
