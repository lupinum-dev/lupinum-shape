import type { CoreCommand } from "@lupinum/shape";
import {
  parameterNamePattern,
  type DimensionId,
  type EntityId,
  type PointId,
  type ResolvedSketchEntity,
  type SketchPoint,
} from "@lupinum/shape/model";
import { worldToScreen, type Camera, type ScreenPoint } from "./camera";
import {
  add,
  angleOf,
  arcMidpoint,
  cross,
  dist,
  formatNumber,
  lerp,
  normalize,
  polar,
  positiveAngle,
  scale,
  sub,
} from "./geometry";
import type { Pick } from "./relations";
import type { Scene, SceneDimension } from "./scene";

export type DimensionPlan =
  | { readonly ok: true; readonly command: CoreCommand; readonly kind: string }
  | { readonly ok: false; readonly reason: string };

const role = "reference-if-redundant" as const;
const axisTolerance = 1e-6;

function isVertical(line: Extract<ResolvedSketchEntity, { kind: "line" }>) {
  return (
    Math.abs(line.start.x - line.end.x) < axisTolerance * Math.max(1, dist(line.start, line.end))
  );
}

function isHorizontal(line: Extract<ResolvedSketchEntity, { kind: "line" }>) {
  return (
    Math.abs(line.start.y - line.end.y) < axisTolerance * Math.max(1, dist(line.start, line.end))
  );
}

type Anchor = { readonly pointId: PointId; readonly point: SketchPoint };

/** Chooses horizontal, vertical or aligned from where the user places the value (Inventor). */
function linearMode(a: SketchPoint, b: SketchPoint, placement: SketchPoint) {
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);
  const insideX = placement.x > minX && placement.x < maxX;
  const insideY = placement.y > minY && placement.y < maxY;
  const flatX = maxX - minX < 1e-9;
  const flatY = maxY - minY < 1e-9;
  if (flatX) return "vertical" as const;
  if (flatY) return "horizontal" as const;
  if (insideX && !insideY) return "horizontal" as const;
  if (insideY && !insideX) return "vertical" as const;
  return "aligned" as const;
}

function linearCommand(first: Anchor, second: Anchor, placement: SketchPoint): DimensionPlan {
  const mode = linearMode(first.point, second.point, placement);
  return {
    command: {
      payload: {
        first: { kind: "point", pointId: first.pointId },
        mode,
        role,
        second: { kind: "point", pointId: second.pointId },
      },
      type: "addLinearDimension",
    },
    kind:
      mode === "aligned"
        ? "Distance"
        : mode === "horizontal"
          ? "Horizontal distance"
          : "Vertical distance",
    ok: true,
  };
}

function axisCommand(
  axis: "horizontal" | "vertical",
  first: Anchor,
  second: Anchor,
): DimensionPlan {
  return {
    command: {
      payload: {
        first: { kind: "point", pointId: first.pointId },
        mode: axis,
        role,
        second: { kind: "point", pointId: second.pointId },
      },
      type: "addLinearDimension",
    },
    kind: axis === "horizontal" ? "Horizontal distance" : "Vertical distance",
    ok: true,
  };
}

function anchorOf(scene: Scene, pick: Pick): Anchor | null {
  if (pick.kind === "point") {
    const point = scene.points.get(pick.pointId);
    return point ? { point, pointId: pick.pointId } : null;
  }
  const entity = scene.entityById.get(pick.entityId);
  if (!entity) return null;
  if (entity.kind === "circle" || entity.kind === "arc" || entity.kind === "ellipse")
    return { point: entity.center, pointId: entity.centerPointId };
  if (entity.kind === "line") return { point: entity.start, pointId: entity.startPointId };
  return { point: entity.start, pointId: entity.startPointId };
}

/**
 * Plans the dimension for one or two picks placed at `placement`. Distances
 * to vertical or horizontal edges become axis distances, because the engine
 * measures between points.
 */
export function planDimension(
  scene: Scene,
  picks: readonly Pick[],
  placement: SketchPoint,
): DimensionPlan {
  if (picks.length === 1) {
    const pick = picks[0]!;
    if (pick.kind === "point")
      return { ok: false, reason: "Pick a second point or edge to measure to" };
    const entity = scene.entityById.get(pick.entityId);
    if (!entity) return { ok: false, reason: "That geometry no longer exists" };
    if (entity.kind === "line") {
      const mode =
        isHorizontal(entity) || isVertical(entity)
          ? "aligned"
          : linearMode(entity.start, entity.end, placement);
      return {
        command: {
          payload: { dimensions: [{ lineId: entity.id, mode }], role },
          type: "addLineDimensions",
        },
        kind:
          mode === "aligned"
            ? "Length"
            : mode === "horizontal"
              ? "Horizontal length"
              : "Vertical length",
        ok: true,
      };
    }
    if (entity.kind === "circle" || entity.kind === "arc")
      return {
        command: { payload: { entityId: entity.id, role }, type: "addRadialDimension" },
        kind: entity.kind === "circle" ? "Diameter" : "Radius",
        ok: true,
      };
    return { ok: false, reason: "Curves are dimensioned through their end and control points" };
  }

  const [firstPick, secondPick] = picks as [Pick, Pick];
  const firstEntity =
    firstPick.kind === "entity" ? scene.entityById.get(firstPick.entityId) : undefined;
  const secondEntity =
    secondPick.kind === "entity" ? scene.entityById.get(secondPick.entityId) : undefined;

  if (firstEntity?.kind === "line" && secondEntity?.kind === "line") {
    if (isVertical(firstEntity) && isVertical(secondEntity))
      return axisCommand("horizontal", anchorOf(scene, firstPick)!, anchorOf(scene, secondPick)!);
    if (isHorizontal(firstEntity) && isHorizontal(secondEntity))
      return axisCommand("vertical", anchorOf(scene, firstPick)!, anchorOf(scene, secondPick)!);
    const parallel =
      Math.abs(
        cross(
          normalize(sub(firstEntity.end, firstEntity.start)),
          normalize(sub(secondEntity.end, secondEntity.start)),
        ),
      ) < 1e-9;
    if (parallel)
      return { ok: false, reason: "Slanted parallel lines: measure between two of their points" };
    return {
      command: {
        payload: { firstLineId: firstEntity.id, role, secondLineId: secondEntity.id },
        type: "addAngleDimension",
      },
      kind: "Angle",
      ok: true,
    };
  }

  const line =
    firstEntity?.kind === "line"
      ? firstEntity
      : secondEntity?.kind === "line"
        ? secondEntity
        : undefined;
  const otherPick = line === firstEntity ? secondPick : firstPick;
  const linePick = line === firstEntity ? firstPick : secondPick;
  if (line) {
    const other = anchorOf(scene, otherPick);
    const own = anchorOf(scene, linePick);
    if (!other || !own) return { ok: false, reason: "That geometry no longer exists" };
    if (isVertical(line)) return axisCommand("horizontal", own, other);
    if (isHorizontal(line)) return axisCommand("vertical", own, other);
    return { ok: false, reason: "For slanted lines, measure between two points" };
  }

  const first = anchorOf(scene, firstPick);
  const second = anchorOf(scene, secondPick);
  if (!first || !second) return { ok: false, reason: "That geometry no longer exists" };
  if (first.pointId === second.pointId) return { ok: false, reason: "Pick two different points" };
  return linearCommand(first, second, placement);
}

export type DimensionDrawable = {
  readonly id: DimensionId;
  readonly segments: readonly (readonly [ScreenPoint, ScreenPoint])[];
  readonly extensions: readonly (readonly [ScreenPoint, ScreenPoint])[];
  readonly arrows: readonly { readonly at: ScreenPoint; readonly toward: ScreenPoint }[];
  readonly arcPath?: string;
  readonly text: string;
  readonly textAt: ScreenPoint;
  readonly driving: boolean;
  readonly name: string;
  /** Radius and diameter labels belong to one arc or circle; the canvas shows them on demand. */
  readonly entityId?: EntityId;
  /** Points a linear dimension measures between, to show it with its geometry. */
  readonly pointIds?: readonly PointId[];
  /** Named dimensions are parameters the person chose; they always show. */
  readonly named: boolean;
  /** Screen direction a label may slide along to avoid another label. */
  readonly slide: ScreenPoint;
};

const gapPx = 5;
const overshootPx = 6;
const defaultOffsetPx = 26;

/** Screen-space drawables; `placements` holds session-only label positions. */
export function dimensionDrawables(
  scene: Scene,
  camera: Camera,
  placements: ReadonlyMap<DimensionId, SketchPoint>,
): DimensionDrawable[] {
  const center = scene.bounds
    ? {
        x: (scene.bounds.minX + scene.bounds.maxX) / 2,
        y: (scene.bounds.minY + scene.bounds.maxY) / 2,
      }
    : { x: 0, y: 0 };
  return scene.dimensions.flatMap((entry) => {
    const drawable = drawDimension(
      scene,
      camera,
      entry,
      placements.get(entry.dimension.id),
      center,
    );
    return drawable ? [drawable] : [];
  });
}

export function dimensionValueText(entry: SceneDimension) {
  const constraint = entry.constraint;
  const value =
    constraint.type === "angle"
      ? `${formatNumber((entry.value * 180) / Math.PI, 1)}°`
      : formatNumber(entry.value);
  const prefix = constraint.type === "diameter" ? "⌀" : constraint.type === "radius" ? "R" : "";
  return `${prefix}${value}`;
}

/** Canvas label: `gap = 22`, `ƒ 44` for a formula, `(40)` for a reference value. */
export function dimensionText(entry: SceneDimension) {
  const text = dimensionValueText(entry);
  if (!entry.driving) return `(${text})`;
  const name = entry.dimension.name;
  const expression = entry.dimension.expression?.trim();
  // A value that just follows a parameter shows that name: "corner", not a formula mark.
  if (expression !== undefined && !name && parameterNamePattern.test(expression))
    return `${text} · ${expression}`;
  if (expression !== undefined) return name ? `${name} = ƒ ${text}` : `ƒ ${text}`;
  return name ? `${name} = ${text}` : text;
}

function drawDimension(
  scene: Scene,
  camera: Camera,
  entry: SceneDimension,
  placement: SketchPoint | undefined,
  sceneCenter: SketchPoint,
): DimensionDrawable | null {
  const constraint = entry.constraint;
  const base = {
    driving: entry.driving,
    id: entry.dimension.id,
    name: entry.dimension.expression
      ? `${entry.dimension.name ?? entry.dimension.id} = ${entry.dimension.expression}`
      : (entry.dimension.name ?? entry.dimension.id),
    named: entry.dimension.name !== undefined,
    text: dimensionText(entry),
  };
  const s = (point: SketchPoint) => worldToScreen(camera, point);

  if (
    constraint.type === "distance" ||
    constraint.type === "horizontalDistance" ||
    constraint.type === "verticalDistance"
  ) {
    const [first, second] = constraint.targets;
    const a = scene.points.get(first.pointId);
    const b = scene.points.get(second.pointId);
    if (!a || !b) return null;
    const as = s(a);
    const bs = s(b);
    let p1: ScreenPoint;
    let p2: ScreenPoint;
    if (constraint.type === "horizontalDistance") {
      const y = placement ? s(placement).y : defaultAxisLevel(as.y, bs.y, s(sceneCenter).y, "y");
      p1 = { x: as.x, y };
      p2 = { x: bs.x, y };
    } else if (constraint.type === "verticalDistance") {
      const x = placement ? s(placement).x : defaultAxisLevel(as.x, bs.x, s(sceneCenter).x, "x");
      p1 = { x, y: as.y };
      p2 = { x, y: bs.y };
    } else {
      const direction = normalize(sub(bs, as));
      let normal = { x: -direction.y, y: direction.x };
      const mid = lerp(as, bs, 0.5);
      let offset: number;
      if (placement) {
        offset = (s(placement).x - mid.x) * normal.x + (s(placement).y - mid.y) * normal.y;
      } else {
        const away = sub(mid, s(sceneCenter));
        if (away.x * normal.x + away.y * normal.y < 0) normal = scale(normal, -1);
        offset = defaultOffsetPx;
      }
      p1 = add(as, scale(normal, offset));
      p2 = add(bs, scale(normal, offset));
    }
    return {
      ...base,
      arrows: [
        { at: p1, toward: p2 },
        { at: p2, toward: p1 },
      ],
      extensions: [extension(as, p1), extension(bs, p2)],
      pointIds: [first.pointId, second.pointId],
      segments: [[p1, p2]],
      slide: dist(p1, p2) > 1e-9 ? normalize(sub(p2, p1)) : { x: 1, y: 0 },
      textAt: lerp(p1, p2, 0.5),
    };
  }

  if (constraint.type === "radius" || constraint.type === "diameter") {
    const entity = scene.entityById.get(constraint.targets[0].entityId);
    if (!entity || (entity.kind !== "circle" && entity.kind !== "arc")) return null;
    const angle = placement
      ? angleOf(entity.center, placement)
      : entity.kind === "arc"
        ? angleOf(entity.center, arcMidpoint(entity))
        : Math.PI / 4;
    const rim = s(polar(entity.center, entity.radius, angle));
    const c = s(entity.center);
    const outward = normalize(sub(rim, c));
    const screenRadius = dist(rim, c);
    // A short leader outside the rim: a line from the center would cut through the shape.
    const labelDistance = placement
      ? Math.max(dist(s(placement), c), screenRadius + 16)
      : screenRadius + 24;
    const textAt = add(c, scale(outward, labelDistance));
    const leaderEnd = add(c, scale(outward, labelDistance - 11));
    if (constraint.type === "diameter") {
      const opposite = sub(c, sub(rim, c));
      return {
        ...base,
        arrows: [
          { at: rim, toward: opposite },
          { at: opposite, toward: rim },
        ],
        entityId: entity.id,
        extensions: [],
        segments: [[opposite, leaderEnd]],
        slide: outward,
        textAt,
      };
    }
    return {
      ...base,
      arrows: [{ at: rim, toward: c }],
      entityId: entity.id,
      extensions: [],
      segments: [[rim, leaderEnd]],
      slide: outward,
      textAt,
    };
  }

  if (constraint.type === "angle") {
    const first = scene.entityById.get(constraint.targets[0].entityId);
    const second = scene.entityById.get(constraint.targets[1].entityId);
    if (first?.kind !== "line" || second?.kind !== "line") return null;
    const origin = lineIntersection(first, second);
    if (!origin) return null;
    const o = s(origin);
    const d1 = awayDirection(s(first.start), s(first.end), o);
    const d2 = awayDirection(s(second.start), s(second.end), o);
    const radius = placement ? Math.max(18, dist(s(placement), o)) : 38;
    const a1 = Math.atan2(d1.y, d1.x);
    const a2 = Math.atan2(d2.y, d2.x);
    let sweep = positiveAngle(a2 - a1);
    let start = a1;
    if (sweep > Math.PI) {
      start = a2;
      sweep = Math.PI * 2 - sweep;
    }
    const from = polarScreen(o, radius, start);
    const to = polarScreen(o, radius, start + sweep);
    const arcPath = `M ${from.x} ${from.y} A ${radius} ${radius} 0 0 1 ${to.x} ${to.y}`;
    return {
      ...base,
      arcPath,
      arrows: [],
      extensions: [],
      segments: [],
      slide: polarScreen({ x: 0, y: 0 }, 1, start + sweep / 2),
      textAt: polarScreen(o, radius + 14, start + sweep / 2),
    };
  }
  return null;
}

function polarScreen(origin: ScreenPoint, radius: number, angle: number): ScreenPoint {
  return { x: origin.x + Math.cos(angle) * radius, y: origin.y + Math.sin(angle) * radius };
}

function awayDirection(a: ScreenPoint, b: ScreenPoint, origin: ScreenPoint) {
  const far = dist(a, origin) > dist(b, origin) ? a : b;
  return normalize(sub(far, origin));
}

function lineIntersection(
  first: Extract<ResolvedSketchEntity, { kind: "line" }>,
  second: Extract<ResolvedSketchEntity, { kind: "line" }>,
) {
  const r = sub(first.end, first.start);
  const q = sub(second.end, second.start);
  const denominator = cross(r, q);
  if (Math.abs(denominator) < 1e-12) return null;
  const t = cross(sub(second.start, first.start), q) / denominator;
  return lerp(first.start, first.end, t);
}

function defaultAxisLevel(a: number, b: number, center: number, axis: "x" | "y") {
  const outer = axis === "y" ? Math.min(a, b) : Math.max(a, b);
  const lower = axis === "y" ? Math.max(a, b) : Math.min(a, b);
  // Place on the side away from the drawing's center.
  if (axis === "y") return center < (a + b) / 2 ? lower + defaultOffsetPx : outer - defaultOffsetPx;
  return center > (a + b) / 2 ? lower - defaultOffsetPx : outer + defaultOffsetPx;
}

function extension(from: ScreenPoint, to: ScreenPoint): readonly [ScreenPoint, ScreenPoint] {
  const direction = normalize(sub(to, from));
  const length = dist(from, to);
  if (length < gapPx) return [to, to];
  return [add(from, scale(direction, gapPx)), add(to, scale(direction, overshootPx))];
}

/** Approximate label box, matching the canvas label (monospace 11.5 px). */
export function labelWidth(text: string) {
  return text.length * 7.2 + 12;
}

/**
 * Moves labels that would overlap an earlier one along their own slide
 * direction. Linear labels stay on their dimension line; radius labels move
 * outward along their leader.
 */
export function layoutDimensionLabels<T extends DimensionDrawable>(items: readonly T[]): T[] {
  const placed: { x: number; y: number; w: number; h: number }[] = [];
  const height = 18;
  const overlaps = (at: ScreenPoint, width: number) =>
    placed.some(
      (box) =>
        Math.abs(box.x - at.x) * 2 < box.w + width + 4 &&
        Math.abs(box.y - at.y) * 2 < box.h + height + 4,
    );
  return items.map((item) => {
    const width = labelWidth(item.text);
    const step = Math.abs(item.slide.x) * (width + 4) + Math.abs(item.slide.y) * (height + 4);
    const outwardOnly = item.entityId !== undefined;
    const tries = outwardOnly ? [0, 1, 2, 3, 4] : [0, 1, -1, 2, -2, 3, -3];
    let at = item.textAt;
    for (const k of tries) {
      const candidate = add(item.textAt, scale(item.slide, k * step));
      if (!overlaps(candidate, width)) {
        at = candidate;
        break;
      }
    }
    placed.push({ h: height, w: width, x: at.x, y: at.y });
    if (at === item.textAt) return item;
    // Keep the leader attached when a radius label moves outward.
    const segments = outwardOnly
      ? item.segments.map(
          ([from, to], index) =>
            (index === item.segments.length - 1
              ? [from, add(to, sub(at, item.textAt))]
              : [from, to]) as readonly [ScreenPoint, ScreenPoint],
        )
      : item.segments;
    return { ...item, segments, textAt: at };
  });
}
