import { describe, expect, it } from "vitest";
import { entityId } from "../test/idHelpers";
import { resolveEntities } from "../model/resolveEntity";
import type { ResolvedSketchEntity } from "../model/entity";
import type { SketchPoint } from "../model/point";
import {
  sketchFixture,
  type FixtureResolvedLineEntity,
  type FixtureResolvedSketchEntity,
} from "../test/sketchFixture";
import { planOffset } from "./offsetPlanner";

describe("planOffset", () => {
  it("offsets a single Line and open Line chain on authored left/right sides", () => {
    const single = resolved([line("seed", 0, 0, 4, 0)]);
    expect(
      planOffset({ distance: 1, entities: single, seedEntityId: entityId("seed"), side: "left" }),
    ).toMatchObject({
      ok: true,
      plan: {
        kind: "path",
        pieces: [{ start: { x: 4, y: 1 }, end: { x: 0, y: 1 } }],
        topology: "open",
      },
    });
    const chain = resolved([line("first", 0, 0, 4, 0), line("seed", 4, 0, 4, 4)]);
    expect(
      planOffset({ distance: 1, entities: chain, seedEntityId: entityId("seed"), side: "left" }),
    ).toMatchObject({
      ok: true,
      plan: {
        kind: "path",
        pieces: [
          { start: { x: 0, y: 1 }, end: { x: 3, y: 1 } },
          { start: { x: 3, y: 1 }, end: { x: 3, y: 4 } },
        ],
        topology: "open",
      },
    });
  });

  it("offsets a closed rectangle inward and outward with exact miter joints", () => {
    const rectangle = resolved([
      line("bottom", 0, 0, 4, 0),
      line("right", 4, 0, 4, 3),
      line("top", 4, 3, 0, 3),
      line("left", 0, 3, 0, 0),
    ]);
    const inward = planOffset({
      distance: 0.25,
      entities: rectangle,
      seedEntityId: entityId("bottom"),
      side: "inward",
    });
    const outward = planOffset({
      distance: 0.25,
      entities: rectangle,
      seedEntityId: entityId("bottom"),
      side: "outward",
    });
    expect(inward).toMatchObject({
      ok: true,
      plan: {
        kind: "path",
        pieces: [
          { start: { x: 0.25, y: 0.25 }, end: { x: 3.75, y: 0.25 } },
          { start: { x: 3.75, y: 0.25 }, end: { x: 3.75, y: 2.75 } },
          { start: { x: 3.75, y: 2.75 }, end: { x: 0.25, y: 2.75 } },
          { start: { x: 0.25, y: 2.75 }, end: { x: 0.25, y: 0.25 } },
        ],
      },
    });
    expect(outward).toMatchObject({
      ok: true,
      plan: {
        pieces: [
          { start: { x: -0.25, y: -0.25 }, end: { x: 4.25, y: -0.25 } },
          { start: { x: 4.25, y: -0.25 }, end: { x: 4.25, y: 3.25 } },
          { start: { x: 4.25, y: 3.25 }, end: { x: -0.25, y: 3.25 } },
          { start: { x: -0.25, y: 3.25 }, end: { x: -0.25, y: -0.25 } },
        ],
      },
    });
  });

  it("rejects collapsing contours and unsupported curve fitting", () => {
    const square = resolved([
      line("bottom", 0, 0, 2, 0),
      line("right", 2, 0, 2, 2),
      line("top", 2, 2, 0, 2),
      line("left", 0, 2, 0, 0),
    ]);
    expect(
      planOffset({
        distance: 1,
        entities: square,
        seedEntityId: entityId("bottom"),
        side: "inward",
      }),
    ).toMatchObject({ message: expect.stringMatching(/minimum feature|collapses/), ok: false });

    const bezier = resolved([
      {
        construction: false,
        control1: { x: 1, y: 1 },
        control2: { x: 2, y: 1 },
        end: { x: 3, y: 0 },
        id: entityId("curve"),
        kind: "bezier",
        start: { x: 0, y: 0 },
      },
    ]);
    expect(
      planOffset({ distance: 1, entities: bezier, seedEntityId: entityId("curve"), side: "left" }),
    ).toEqual({
      message: "Bezier Offset requires a fitted-curve policy and is not yet supported",
      ok: false,
    });
  });

  it("offsets intrinsic Circles and isolated Arcs without approximation", () => {
    const entities = resolved([
      {
        center: { x: 0, y: 0 },
        construction: false,
        id: entityId("circle"),
        kind: "circle",
        radius: 5,
      },
      {
        center: { x: 10, y: 0 },
        construction: false,
        endAngle: Math.PI / 2,
        id: entityId("arc"),
        kind: "arc",
        radius: 4,
        startAngle: 0,
      },
    ]);
    expect(
      planOffset({ distance: 1, entities, seedEntityId: entityId("circle"), side: "inward" }),
    ).toMatchObject({
      ok: true,
      plan: { kind: "circle", radius: 4 },
    });
    expect(
      planOffset({ distance: 1, entities, seedEntityId: entityId("arc"), side: "left" }),
    ).toMatchObject({
      ok: true,
      plan: { kind: "arc", radius: 3, start: { x: 13, y: 0 }, end: { x: 10, y: 3 } },
    });
  });

  it("offsets a closed tangent Line/Arc contour with exact circular pieces", () => {
    const capsule = resolved(capsuleEntities());
    const inward = planOffset({
      distance: 0.25,
      entities: capsule,
      seedEntityId: entityId("bottom"),
      side: "inward",
    });
    const outward = planOffset({
      distance: 0.25,
      entities: capsule,
      seedEntityId: entityId("bottom"),
      side: "outward",
    });
    const reversedInward = planOffset({
      distance: 0.25,
      entities: reversePathEntities(capsule),
      seedEntityId: entityId("bottom"),
      side: "inward",
    });
    expect(inward).toMatchObject({
      ok: true,
      plan: {
        kind: "path",
        pieces: [
          { end: { x: 2, y: -0.75 }, kind: "line", start: { x: -2, y: -0.75 } },
          { kind: "arc", radius: 0.75, sweepDirection: "positive" },
          { end: { x: -2, y: 0.75 }, kind: "line", start: { x: 2, y: 0.75 } },
          { kind: "arc", radius: 0.75, sweepDirection: "positive" },
        ],
      },
    });
    expect(outward).toMatchObject({
      ok: true,
      plan: {
        kind: "path",
        pieces: [
          { end: { x: 2, y: -1.25 }, kind: "line", start: { x: -2, y: -1.25 } },
          { kind: "arc", radius: 1.25 },
          { end: { x: -2, y: 1.25 }, kind: "line", start: { x: 2, y: 1.25 } },
          { kind: "arc", radius: 1.25 },
        ],
      },
    });
    expect(reversedInward).toMatchObject({
      ok: true,
      plan: {
        kind: "path",
        pieces: [
          { kind: "line" },
          { kind: "arc", radius: 0.75, sweepDirection: "negative" },
          { kind: "line" },
          { kind: "arc", radius: 0.75, sweepDirection: "negative" },
        ],
      },
    });
  });

  it("rejects a Line/Arc corner without an exact tangent offset join", () => {
    const entities = resolved([
      line("bottom", 0, 0, 4, 0),
      arc("curve", 3, 0, 1, 0, Math.PI / 2),
      line("top", 3, 1, 0, 1),
      line("left", 0, 1, 0, 0),
    ]);
    expect(
      planOffset({
        distance: 0.25,
        entities,
        seedEntityId: entityId("bottom"),
        side: "inward",
      }),
    ).toEqual({
      message: "Offset joint 1 involving an Arc requires an exact tangent connection",
      ok: false,
    });
  });

  it("preserves exact joins between adjacent circular Arc pieces", () => {
    const result = planOffset({
      distance: 0.25,
      entities: resolved(splitArcCapsuleEntities()),
      seedEntityId: entityId("bottom"),
      side: "inward",
    });
    expect(result).toMatchObject({
      ok: true,
      plan: {
        kind: "path",
        pieces: [
          { kind: "line" },
          { kind: "arc", radius: 0.75 },
          { kind: "arc", radius: 0.75 },
          { kind: "line" },
          { kind: "arc", radius: 0.75 },
          { kind: "arc", radius: 0.75 },
        ],
      },
    });
  });

  it("rejects an inward offset that turns a band inside out", () => {
    // A U 14 wide: 9 from both sides leaves nothing, only a contour running backwards.
    const band = resolved([
      line("left", 28, 40, 28, 70),
      arc("outer", 58, 70, 30, Math.PI, 0),
      line("right", 88, 70, 88, 40),
      line("right-end", 88, 40, 74, 40),
      line("right-inside", 74, 40, 74, 70),
      arc("inner", 58, 70, 16, 0, Math.PI),
      line("left-inside", 42, 70, 42, 40),
      line("left-end", 42, 40, 28, 40),
    ]);
    expect(
      planOffset({ distance: 9, entities: band, seedEntityId: entityId("outer"), side: "inward" }),
    ).toEqual({ message: "Offset collapses or reverses the closed contour", ok: false });
  });

  it("tells inside from outside level with a horizontal tangent of an Arc", () => {
    // The wave on the right touches its own horizontal line at y = 10 between two arcs.
    const wave = resolved([
      line("bottom", 0, 0, 20, 0),
      arc("bulge", 20, 5, 5, -Math.PI / 2, Math.PI / 2),
      arc("bay", 20, 15, 5, -Math.PI / 2, (-3 * Math.PI) / 2),
      line("shelf", 20, 20, 30, 20),
      line("right", 30, 20, 30, 30),
      line("top", 30, 30, 0, 30),
      line("upper-left", 0, 30, 0, 10),
      // Its offset starts at y = 10, level with the horizontal tangent where bulge meets bay.
      line("lower-left", 0, 10, 0, 0),
    ]);
    expect(
      planOffset({
        distance: 1,
        entities: wave,
        seedEntityId: entityId("bottom"),
        side: "inward",
      }),
    ).toMatchObject({ ok: true });
  });

  it.each([
    { rotation: Math.PI / 7, scale: 1, translation: { x: 0, y: 0 } },
    { rotation: -0.3, scale: 1_000, translation: { x: 990_000, y: -990_000 } },
    { rotation: 0.4, scale: 0.001, translation: { x: -999_999, y: 999_999 } },
  ])(
    "retains exact tangent classification across scale, rotation, and translation %#",
    ({ rotation, scale, translation }) => {
      const entities = transformEntities(resolved(capsuleEntities()), rotation, scale, translation);
      expect(
        planOffset({
          distance: 0.25 * scale,
          entities,
          seedEntityId: entityId("bottom"),
          side: "inward",
        }),
      ).toMatchObject({ ok: true, plan: { kind: "path" } });
    },
  );
});

function resolved(entities: FixtureResolvedSketchEntity[]) {
  return resolveEntities(
    sketchFixture({ constraints: [], dimensions: [], entities, weldByCoordinate: true }),
  );
}

function line(
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): FixtureResolvedLineEntity {
  return {
    construction: false,
    end: { x: x2, y: y2 },
    id: entityId(id),
    kind: "line",
    start: { x: x1, y: y1 },
  };
}

function arc(
  id: string,
  centerX: number,
  centerY: number,
  radius: number,
  startAngle: number,
  endAngle: number,
): FixtureResolvedSketchEntity {
  return {
    center: { x: centerX, y: centerY },
    construction: false,
    endAngle,
    id: entityId(id),
    kind: "arc",
    radius,
    startAngle,
  };
}

function capsuleEntities(): FixtureResolvedSketchEntity[] {
  return [
    line("bottom", -2, -1, 2, -1),
    arc("right", 2, 0, 1, -Math.PI / 2, Math.PI / 2),
    line("top", 2, 1, -2, 1),
    arc("left", -2, 0, 1, Math.PI / 2, (3 * Math.PI) / 2),
  ];
}

function splitArcCapsuleEntities(): FixtureResolvedSketchEntity[] {
  return [
    line("bottom", -2, -1, 2, -1),
    arc("right-lower", 2, 0, 1, -Math.PI / 2, 0),
    arc("right-upper", 2, 0, 1, 0, Math.PI / 2),
    line("top", 2, 1, -2, 1),
    arc("left-upper", -2, 0, 1, Math.PI / 2, Math.PI),
    arc("left-lower", -2, 0, 1, Math.PI, (3 * Math.PI) / 2),
  ];
}

function transformEntities(
  entities: readonly ResolvedSketchEntity[],
  rotation: number,
  scale: number,
  translation: SketchPoint,
): ResolvedSketchEntity[] {
  const point = (value: SketchPoint) => ({
    x: translation.x + scale * (value.x * Math.cos(rotation) - value.y * Math.sin(rotation)),
    y: translation.y + scale * (value.x * Math.sin(rotation) + value.y * Math.cos(rotation)),
  });
  return entities.map((entity) => {
    if (entity.kind === "line") {
      return { ...entity, end: point(entity.end), start: point(entity.start) };
    }
    if (entity.kind === "arc") {
      return {
        ...entity,
        center: point(entity.center),
        end: point(entity.end),
        endAngle: entity.endAngle + rotation,
        radius: entity.radius * scale,
        start: point(entity.start),
        startAngle: entity.startAngle + rotation,
      };
    }
    return entity;
  });
}

function reversePathEntities(entities: readonly ResolvedSketchEntity[]): ResolvedSketchEntity[] {
  return entities.map((entity) => {
    if (entity.kind === "line") {
      return {
        ...entity,
        end: entity.start,
        endPointId: entity.startPointId,
        start: entity.end,
        startPointId: entity.endPointId,
      };
    }
    if (entity.kind === "arc") {
      return {
        ...entity,
        end: entity.start,
        endAngle: entity.startAngle,
        endPointId: entity.startPointId,
        start: entity.end,
        startAngle: entity.endAngle,
        startPointId: entity.endPointId,
        sweepDirection: entity.sweepDirection === "positive" ? "negative" : "positive",
      };
    }
    return entity;
  });
}
