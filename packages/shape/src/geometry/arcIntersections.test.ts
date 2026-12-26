import { describe, expect, it } from "vitest";
import {
  modelCoordinateEnvelope,
  modelCoordinateTolerance,
  modelMinimumIntentionalFeature,
} from "./numericPolicy";
import {
  intersectArcs,
  intersectCircleArc,
  intersectInfiniteLineArc,
  intersectLineArc,
  type IntersectionArc,
} from "./arcIntersections";

const upper: IntersectionArc = {
  center: { x: 0, y: 0 },
  radius: 1,
  startAngle: 0,
  endAngle: Math.PI,
  sweepDirection: "positive",
};

describe("bounded Line/Arc intersection", () => {
  it("retains carrier-Line hits outside the authored segment while filtering the Arc sweep", () => {
    expect(
      intersectInfiniteLineArc(
        { start: { x: 0, y: 0 }, end: { x: 1, y: 0 } },
        { ...upper, center: { x: 4, y: 0 } },
      ),
    ).toMatchObject({
      hits: [
        { point: { x: 3, y: 0 }, segmentParameter: 3 },
        { point: { x: 5, y: 0 }, segmentParameter: 5 },
      ],
      kind: "intersections",
    });
  });

  it("filters circle candidates by sweep and retains canonical endpoints", () => {
    expect(intersectLineArc({ start: { x: -2, y: 0 }, end: { x: 2, y: 0 } }, upper)).toEqual({
      hits: [
        { arcParameter: 1, point: { x: -1, y: 0 }, segmentParameter: 0.25 },
        { arcParameter: 0, point: { x: 1, y: 0 }, segmentParameter: 0.75 },
      ],
      kind: "intersections",
    });
    expect(
      intersectLineArc({ start: { x: -2, y: -0.5 }, end: { x: 2, y: -0.5 } }, upper).kind,
    ).toBe("miss");
  });

  it("distinguishes tangent, miss, and degenerate geometry", () => {
    expect(intersectLineArc({ start: { x: -2, y: 1 }, end: { x: 2, y: 1 } }, upper).kind).toBe(
      "tangent",
    );
    expect(intersectLineArc({ start: { x: -2, y: -1 }, end: { x: 2, y: -1 } }, upper).kind).toBe(
      "miss",
    );
    expect(
      intersectLineArc({ start: { x: 0, y: 0 }, end: { x: 0, y: 0 } }, { ...upper, radius: 0 }),
    ).toEqual({ geometry: "both", kind: "degenerate" });
    expect(
      intersectLineArc(
        { start: { x: -2, y: 0 }, end: { x: 2, y: 0 } },
        { ...upper, endAngle: 5 * Math.PI },
      ).kind,
    ).toBe("unsupported");
  });
});

describe("bounded Circle/Arc and Arc/Arc intersection", () => {
  it("filters two-circle hits and preserves tangent classification", () => {
    const right: IntersectionArc = {
      center: { x: 1, y: 0 },
      radius: 1,
      startAngle: Math.PI / 2,
      endAngle: (3 * Math.PI) / 2,
      sweepDirection: "positive",
    };
    const result = intersectCircleArc({ center: { x: 0, y: 0 }, radius: 1 }, right);
    expect(result.kind).toBe("intersections");
    expect(
      intersectCircleArc(
        { center: { x: -1, y: 0 }, radius: 1 },
        { ...upper, center: { x: 1, y: 0 } },
      ).kind,
    ).toBe("tangent");
  });

  it("handles coincident overlap, endpoint-only contact, wrap, and full sweeps", () => {
    expect(
      intersectArcs(upper, { ...upper, startAngle: Math.PI / 2, endAngle: (3 * Math.PI) / 2 }).kind,
    ).toBe("overlap");
    const lower: IntersectionArc = { ...upper, startAngle: Math.PI, endAngle: 2 * Math.PI };
    const endpoint = intersectArcs(upper, lower);
    expect(endpoint.kind).toBe("intersections");
    if (endpoint.kind === "intersections") expect(endpoint.hits).toHaveLength(2);
    const wrap: IntersectionArc = {
      ...upper,
      startAngle: (3 * Math.PI) / 2,
      endAngle: (5 * Math.PI) / 2,
    };
    expect(intersectLineArc({ start: { x: -2, y: 0 }, end: { x: 2, y: 0 } }, wrap).kind).toBe(
      "intersections",
    );
    const full: IntersectionArc = { ...upper, endAngle: 2 * Math.PI };
    expect(intersectCircleArc({ center: { x: 0, y: 0 }, radius: 1 }, full)).toEqual({
      kind: "overlap",
    });
  });

  it("detects short coincident overlap when neither arc midpoint is shared", () => {
    const first: IntersectionArc = {
      ...upper,
      endAngle: (170 * Math.PI) / 180,
    };
    const second: IntersectionArc = {
      ...upper,
      startAngle: (160 * Math.PI) / 180,
      endAngle: (330 * Math.PI) / 180,
    };

    expect(intersectArcs(first, second).kind).toBe("overlap");
    expect(intersectArcs(second, first).kind).toBe("overlap");
  });

  it("is symmetric under Arc argument reversal", () => {
    const second: IntersectionArc = {
      center: { x: 1, y: 0 },
      radius: 1,
      startAngle: Math.PI / 2,
      endAngle: (3 * Math.PI) / 2,
      sweepDirection: "positive",
    };
    const forward = intersectArcs(upper, second);
    const reverse = intersectArcs(second, upper);
    expect(reverse.kind).toBe(forward.kind);
    if (forward.kind !== "intersections" || reverse.kind !== "intersections") return;
    expect(reverse.hits.map((hit) => hit.point)).toEqual(forward.hits.map((hit) => hit.point));
    for (let index = 0; index < forward.hits.length; index += 1) {
      expect(reverse.hits[index]!.firstArcParameter).toBeCloseTo(
        forward.hits[index]!.secondArcParameter,
        12,
      );
      expect(reverse.hits[index]!.secondArcParameter).toBeCloseTo(
        forward.hits[index]!.firstArcParameter,
        12,
      );
    }
  });
});

describe("arc intersection metamorphisms", () => {
  it("preserves classification under translation, rotation, reflection, scale, and direction reversal", () => {
    const line = { start: { x: -2, y: 0.5 }, end: { x: 2, y: 0.5 } };
    const second: IntersectionArc = {
      center: { x: 1, y: 0 },
      radius: 1,
      startAngle: Math.PI / 2,
      endAngle: (3 * Math.PI) / 2,
      sweepDirection: "positive",
    };
    for (let index = 0; index < 100; index += 1) {
      const transform = makeTransform(index);
      const transformedArc = transformArc(upper, transform);
      const transformedSecond = transformArc(second, transform);
      const transformedLine = {
        start: transformPoint(line.start, transform),
        end: transformPoint(line.end, transform),
      };
      expect(intersectLineArc(transformedLine, transformedArc).kind).toBe(
        intersectLineArc(line, upper).kind,
      );
      expect(intersectArcs(transformedArc, transformedSecond).kind).toBe(
        intersectArcs(upper, second).kind,
      );
      expect(
        intersectCircleArc(
          transformCircle({ center: second.center, radius: second.radius }, transform),
          transformedArc,
        ).kind,
      ).toBe(intersectCircleArc(second, upper).kind);
    }
    const reversed = {
      ...upper,
      startAngle: upper.endAngle,
      endAngle: upper.startAngle,
      sweepDirection: "negative" as const,
    };
    expect(intersectLineArc(line, reversed).kind).toBe(intersectLineArc(line, upper).kind);
  });

  it("classifies named Line/Arc near-tangent fixtures across the adopted envelope", () => {
    for (const transform of adoptedEnvelopeTransforms) {
      const radius = transform.scale;
      const nominalArc = transformArc(upper, transform);
      expectArcInsideAdoptedEnvelope(nominalArc);
      const tolerance = modelCoordinateTolerance(
        [nominalArc.center, transformPoint({ x: 0, y: 1 }, transform)],
        radius,
      );

      for (const fixture of nearTangentFixtures) {
        const localOffset = fixture.toleranceMultiplier * (tolerance / transform.scale);
        const line = {
          start: transformPoint({ x: -2, y: 1 + localOffset }, transform),
          end: transformPoint({ x: 2, y: 1 + localOffset }, transform),
        };
        expectPointsInsideAdoptedEnvelope([line.start, line.end]);
        const result = intersectLineArc(line, nominalArc);
        expect(result.kind, `line-arc-${fixture.id}:${transform.id}`).toBe(fixture.expectedKind);
        expect(
          intersectLineArc({ end: line.start, start: line.end }, reverseArc(nominalArc)).kind,
          `line-arc-${fixture.id}:${transform.id}:directions-reversed`,
        ).toBe(fixture.expectedKind);
      }
    }
  });

  it("classifies named Circle/Arc near-tangent fixtures across the adopted envelope", () => {
    for (const transform of adoptedEnvelopeTransforms) {
      const nominalArc = transformArc(upper, transform);
      const nominalCircle = transformCircle({ center: { x: -2, y: 0 }, radius: 1 }, transform);
      expectArcInsideAdoptedEnvelope(nominalArc);
      expectPointsInsideAdoptedEnvelope([nominalCircle.center]);
      expect(nominalCircle.radius).toBeGreaterThanOrEqual(modelMinimumIntentionalFeature);
      const tolerance = modelCoordinateTolerance(
        [nominalCircle.center, nominalArc.center],
        transform.scale,
      );

      for (const fixture of nearTangentFixtures) {
        const localOffset = fixture.toleranceMultiplier * (tolerance / transform.scale);
        const circle = transformCircle(
          { center: { x: -2 - localOffset, y: 0 }, radius: 1 },
          transform,
        );
        expectPointsInsideAdoptedEnvelope([circle.center]);
        expect(
          intersectCircleArc(circle, nominalArc).kind,
          `circle-arc-${fixture.id}:${transform.id}`,
        ).toBe(fixture.expectedKind);
        expect(
          intersectCircleArc(circle, reverseArc(nominalArc)).kind,
          `circle-arc-${fixture.id}:${transform.id}:arc-direction-reversed`,
        ).toBe(fixture.expectedKind);
      }
    }
  });

  it("classifies named Arc/Arc near-tangent fixtures across the adopted envelope", () => {
    const rightFacingLeft: IntersectionArc = {
      ...upper,
      center: { x: 2, y: 0 },
      startAngle: Math.PI / 2,
      endAngle: (3 * Math.PI) / 2,
    };
    for (const transform of adoptedEnvelopeTransforms) {
      const first = transformArc(upper, transform);
      const nominalSecond = transformArc(rightFacingLeft, transform);
      expectArcInsideAdoptedEnvelope(first);
      expectArcInsideAdoptedEnvelope(nominalSecond);
      const tolerance = modelCoordinateTolerance(
        [first.center, nominalSecond.center],
        transform.scale,
      );

      for (const fixture of nearTangentFixtures) {
        const localOffset = fixture.toleranceMultiplier * (tolerance / transform.scale);
        const second = transformArc(
          { ...rightFacingLeft, center: { x: 2 + localOffset, y: 0 } },
          transform,
        );
        expectArcInsideAdoptedEnvelope(second);
        expect(intersectArcs(first, second).kind, `arc-arc-${fixture.id}:${transform.id}`).toBe(
          fixture.expectedKind,
        );
        expect(
          intersectArcs(reverseArc(second), reverseArc(first)).kind,
          `arc-arc-${fixture.id}:${transform.id}:arguments-and-directions-reversed`,
        ).toBe(fixture.expectedKind);
      }
    }
  });
});

const nearTangentFixtures = [
  { expectedKind: "intersections", id: "inside-classification-band", toleranceMultiplier: -4 },
  { expectedKind: "tangent", id: "within-classification-band", toleranceMultiplier: 0.5 },
  { expectedKind: "miss", id: "outside-classification-band", toleranceMultiplier: 4 },
] as const;

type Transform = {
  angle: number;
  id: string;
  reflect: boolean;
  scale: number;
  translation: { x: number; y: number };
};

const adoptedEnvelopeTransforms: readonly Transform[] = [
  {
    angle: 0,
    id: "minimum-feature",
    reflect: false,
    scale: modelMinimumIntentionalFeature,
    translation: { x: 0, y: 0 },
  },
  {
    angle: Math.PI / 7,
    id: "positive-coordinate-boundary",
    reflect: false,
    scale: 1,
    translation: { x: modelCoordinateEnvelope - 10, y: modelCoordinateEnvelope - 10 },
  },
  {
    angle: Math.PI / 5,
    id: "negative-coordinate-boundary-reflected",
    reflect: true,
    scale: 1,
    translation: { x: -modelCoordinateEnvelope + 10, y: -modelCoordinateEnvelope + 10 },
  },
  {
    angle: Math.PI / 2,
    id: "large-feature-rotated",
    reflect: false,
    scale: modelCoordinateEnvelope / 4,
    translation: { x: 0, y: 0 },
  },
  {
    angle: (11 * Math.PI) / 6,
    id: "large-feature-reflected",
    reflect: true,
    scale: modelCoordinateEnvelope / 4,
    translation: { x: 0, y: 0 },
  },
];
function makeTransform(index: number): Transform {
  return {
    angle: index * 0.37,
    id: `legacy-${index}`,
    reflect: index % 2 === 0,
    scale: 10 ** (-2 + (index % 9) / 2),
    translation: { x: index * 137, y: -index * 83 },
  };
}
function transformPoint(point: { x: number; y: number }, transform: Transform) {
  const reflectedX = transform.reflect ? -point.x : point.x;
  const x = reflectedX * transform.scale;
  const y = point.y * transform.scale;
  return {
    x: x * Math.cos(transform.angle) - y * Math.sin(transform.angle) + transform.translation.x,
    y: x * Math.sin(transform.angle) + y * Math.cos(transform.angle) + transform.translation.y,
  };
}
function transformCircle(
  circle: { center: { x: number; y: number }; radius: number },
  transform: Transform,
) {
  return {
    center: transformPoint(circle.center, transform),
    radius: circle.radius * transform.scale,
  };
}
function transformArc(arc: IntersectionArc, transform: Transform): IntersectionArc {
  const start = transformPoint(
    {
      x: arc.center.x + Math.cos(arc.startAngle) * arc.radius,
      y: arc.center.y + Math.sin(arc.startAngle) * arc.radius,
    },
    transform,
  );
  const end = transformPoint(
    {
      x: arc.center.x + Math.cos(arc.endAngle) * arc.radius,
      y: arc.center.y + Math.sin(arc.endAngle) * arc.radius,
    },
    transform,
  );
  const circle = transformCircle(arc, transform);
  return {
    ...circle,
    startAngle: Math.atan2(start.y - circle.center.y, start.x - circle.center.x),
    endAngle: Math.atan2(end.y - circle.center.y, end.x - circle.center.x),
    sweepDirection: transform.reflect
      ? arc.sweepDirection === "positive"
        ? "negative"
        : "positive"
      : arc.sweepDirection,
  };
}

function reverseArc(arc: IntersectionArc): IntersectionArc {
  return {
    ...arc,
    endAngle: arc.startAngle,
    startAngle: arc.endAngle,
    sweepDirection: arc.sweepDirection === "positive" ? "negative" : "positive",
  };
}

function expectArcInsideAdoptedEnvelope(arc: IntersectionArc) {
  expect(arc.radius).toBeGreaterThanOrEqual(modelMinimumIntentionalFeature);
  expectPointsInsideAdoptedEnvelope([
    arc.center,
    pointOnIntersectionArc(arc, arc.startAngle),
    pointOnIntersectionArc(arc, arc.endAngle),
  ]);
}

function expectPointsInsideAdoptedEnvelope(
  points: readonly { readonly x: number; readonly y: number }[],
) {
  for (const point of points) {
    expect(Math.abs(point.x)).toBeLessThanOrEqual(modelCoordinateEnvelope);
    expect(Math.abs(point.y)).toBeLessThanOrEqual(modelCoordinateEnvelope);
  }
}

function pointOnIntersectionArc(arc: IntersectionArc, angle: number) {
  return {
    x: arc.center.x + Math.cos(angle) * arc.radius,
    y: arc.center.y + Math.sin(angle) * arc.radius,
  };
}
