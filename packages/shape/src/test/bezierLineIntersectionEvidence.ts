import {
  intersectCubicBezierLine,
  type BezierLineIntersectionResult,
} from "../geometry/bezierLineIntersections";
import { modelCoordinateTolerance } from "../geometry/numericPolicy";
import { adoptedMetamorphicTransforms } from "./adoptedMetamorphicTransforms";
import {
  intersectionExperimentFixtures,
  type ExperimentBezier,
  type IntersectionExperimentFixture,
  type ExperimentLine,
  type ExperimentPoint,
} from "./intersectionExperimentFixtures";

type BezierLineFixture = Extract<IntersectionExperimentFixture, { readonly kind: "bezier-line" }>;

const retainedFixture = bezierLineFixture("bezier-line-three-roots");

export function collectBezierLineIntersectionEvidence() {
  const evidenceLine: ExperimentLine = { start: { x: 0, y: 0 }, end: { x: 1, y: 0 } };
  const fixturePoints = [
    retainedFixture.bezier.start,
    retainedFixture.bezier.control1,
    retainedFixture.bezier.control2,
    retainedFixture.bezier.end,
    evidenceLine.start,
    evidenceLine.end,
  ];
  const transformed = adoptedMetamorphicTransforms(fixturePoints).map((transform) => ({
    id: transform.id,
    result: canonicalResult(
      intersectCubicBezierLine(
        mapBezier(retainedFixture.bezier, transform.map),
        mapLine(evidenceLine, transform.map),
      ),
    ),
  }));

  const tangent = bezierLineFixture("bezier-line-tangent-root");
  const tolerance = modelCoordinateTolerance([
    tangent.bezier.start,
    tangent.bezier.control1,
    tangent.bezier.control2,
    tangent.bezier.end,
    tangent.line.start,
    tangent.line.end,
  ]);
  const band = [-2, -0.5, 0, 0.5, 2].map((multiple) =>
    canonicalResult(
      intersectCubicBezierLine(tangent.bezier, {
        start: { x: tangent.line.start.x, y: multiple * tolerance },
        end: { x: tangent.line.end.x, y: multiple * tolerance },
      }),
    ),
  );
  const point = { x: 4, y: -3 };
  const degenerateBezier: ExperimentBezier = {
    start: point,
    control1: point,
    control2: point,
    end: point,
  };
  const line: ExperimentLine = { start: { x: 0, y: 0 }, end: { x: 1, y: 0 } };
  const degenerate = [
    intersectCubicBezierLine(degenerateBezier, line),
    intersectCubicBezierLine(degenerateBezier, { start: point, end: point }),
  ].map(canonicalResult);

  return {
    band,
    degenerate,
    serializedResult: JSON.stringify({ band, degenerate, transformed }),
    transformed,
  };
}

function bezierLineFixture(id: string): BezierLineFixture {
  for (const fixture of intersectionExperimentFixtures) {
    if (fixture.kind === "bezier-line" && fixture.id === id) return fixture;
  }
  throw new Error(`Missing retained Bezier/Line fixture ${id}`);
}

function canonicalResult(result: BezierLineIntersectionResult) {
  if (result.kind !== "intersections" && result.kind !== "tangent") return result;
  return {
    hits: result.hits.map((hit) => ({
      bezierParameter: canonicalNumber(hit.bezierParameter),
      lineParameter: canonicalNumber(hit.lineParameter),
      point: {
        x: canonicalNumber(hit.point.x),
        y: canonicalNumber(hit.point.y),
      },
      root: hit.root,
    })),
    kind: result.kind,
  };
}

function canonicalNumber(value: number) {
  return Object.is(value, -0) ? 0 : value;
}

function mapBezier(bezier: ExperimentBezier, map: (point: ExperimentPoint) => ExperimentPoint) {
  return {
    start: map(bezier.start),
    control1: map(bezier.control1),
    control2: map(bezier.control2),
    end: map(bezier.end),
  };
}

function mapLine(line: ExperimentLine, map: (point: ExperimentPoint) => ExperimentPoint) {
  return { start: map(line.start), end: map(line.end) };
}
