import { modelCoordinateEnvelope } from "../geometry/numericPolicy";
import type { SketchPoint } from "../model/point";
import { intersectionMetamorphisms } from "./intersectionExperimentFixtures";

export type AdoptedMetamorphicTransform = {
  readonly id: string;
  readonly map: (point: SketchPoint) => SketchPoint;
};

/**
 * Produces the pre-registered scale/rotation/reflection cases at the origin and
 * all four envelope corners, omitting combinations whose complete fixture
 * cannot physically fit inside the supported coordinate square.
 */
export function adoptedMetamorphicTransforms(
  fixturePoints: readonly SketchPoint[],
): readonly AdoptedMetamorphicTransform[] {
  const cases: AdoptedMetamorphicTransform[] = [];
  for (const scale of intersectionMetamorphisms.scales) {
    for (const rotation of intersectionMetamorphisms.rotations) {
      for (const reflection of intersectionMetamorphisms.reflections) {
        const linear = fixturePoints.map((point) =>
          linearTransform(point, scale, rotation, reflection),
        );
        const bounds = pointBounds(linear);
        if (
          bounds.maxX - bounds.minX > modelCoordinateEnvelope * 2 ||
          bounds.maxY - bounds.minY > modelCoordinateEnvelope * 2
        )
          continue;
        for (const placement of ["origin", "ne", "nw", "se", "sw"] as const) {
          const translation = translationForPlacement(bounds, placement);
          cases.push({
            id: `scale=${scale}:rotation=${rotation}:reflection=${reflection}:placement=${placement}`,
            map: (point) => {
              const transformed = linearTransform(point, scale, rotation, reflection);
              return {
                x: transformed.x + translation.x,
                y: transformed.y + translation.y,
              };
            },
          });
        }
      }
    }
  }
  return cases;
}

function linearTransform(
  point: SketchPoint,
  scale: number,
  rotation: number,
  reflection: "x" | "y",
) {
  const reflected = reflection === "x" ? { x: point.x, y: -point.y } : { x: -point.x, y: point.y };
  const x = reflected.x * scale;
  const y = reflected.y * scale;
  return {
    x: x * Math.cos(rotation) - y * Math.sin(rotation),
    y: x * Math.sin(rotation) + y * Math.cos(rotation),
  };
}

function pointBounds(points: readonly SketchPoint[]) {
  return points.reduce(
    (bounds, point) => ({
      maxX: Math.max(bounds.maxX, point.x),
      maxY: Math.max(bounds.maxY, point.y),
      minX: Math.min(bounds.minX, point.x),
      minY: Math.min(bounds.minY, point.y),
    }),
    {
      maxX: Number.NEGATIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
      minX: Number.POSITIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
    },
  );
}

function translationForPlacement(
  bounds: ReturnType<typeof pointBounds>,
  placement: "ne" | "nw" | "origin" | "se" | "sw",
) {
  if (placement === "origin")
    return { x: -(bounds.minX + bounds.maxX) / 2, y: -(bounds.minY + bounds.maxY) / 2 };
  return {
    x: placement.endsWith("e")
      ? modelCoordinateEnvelope - bounds.maxX
      : -modelCoordinateEnvelope - bounds.minX,
    y: placement.startsWith("n")
      ? modelCoordinateEnvelope - bounds.maxY
      : -modelCoordinateEnvelope - bounds.minY,
  };
}
