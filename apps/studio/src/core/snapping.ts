import type { EntityId, PointId, SketchPoint } from "@lupinum/shape/model";
import {
  angleOf,
  arcMidpoint,
  dist,
  infiniteLineCrossings,
  intersectEntities,
  lerp,
  nearestOnEntity,
  polar,
} from "./geometry";
import type { Scene } from "./scene";

export type SnapKind =
  | "origin"
  | "endpoint"
  | "center"
  | "midpoint"
  | "quadrant"
  | "intersection"
  | "edge"
  | "helper"
  | "tracking"
  | "axis"
  | "grid"
  | "free";

export type TrackingGuide = { readonly from: SketchPoint; readonly to: SketchPoint };

export type Snap = {
  readonly point: SketchPoint;
  readonly kind: SnapKind;
  /** Existing point to weld to, when the snap lands on one. */
  readonly pointId?: PointId;
  readonly entityId?: EntityId;
  readonly label: string;
  readonly guides: readonly TrackingGuide[];
  /** Horizontal/vertical relation to the anchor that the tool may persist. */
  readonly inferred?: "horizontal" | "vertical";
};

export type SnapSettings = {
  readonly snap: boolean;
  readonly tracking: boolean;
  readonly grid: boolean;
};

export type SnapInput = {
  readonly scene: Scene;
  readonly cursor: SketchPoint;
  /** Model units per CSS pixel at the current zoom. */
  readonly unitsPerPixel: number;
  readonly settings: SnapSettings;
  /** The point the active command measures from (for H/V inference). */
  readonly anchor?: SketchPoint;
  /** Recently acquired points that project tracking lines. */
  readonly tracked: readonly SketchPoint[];
  readonly excludePointIds?: ReadonlySet<PointId>;
  readonly excludeEntityIds?: ReadonlySet<EntityId>;
  readonly gridStep: number;
};

const snapPixels = 10;
const trackingPixels = 7;
const axisDegrees = 3.5;

const kindLabel: Record<SnapKind, string> = {
  axis: "",
  center: "Center",
  edge: "On edge",
  endpoint: "Endpoint",
  free: "",
  grid: "Grid",
  helper: "On guide",
  intersection: "Intersection",
  midpoint: "Midpoint",
  origin: "Origin · locks the point",
  quadrant: "Quadrant",
  tracking: "",
};

export function resolveSnap(input: SnapInput): Snap {
  const { cursor, scene } = input;
  const radius = snapPixels * input.unitsPerPixel;
  const free: Snap = { guides: [], kind: "free", label: "", point: cursor };
  if (!input.settings.snap) return withAxis(free, input);

  const entities = scene.entities.filter(
    (entity) => !input.excludeEntityIds?.has(entity.id) && entity.hidden !== true,
  );

  // 1. Existing points weld.
  let best: { point: SketchPoint; pointId: PointId; kind: SnapKind; distance: number } | null =
    null;
  for (const [pointId, point] of scene.points) {
    if (input.excludePointIds?.has(pointId)) continue;
    const incidences = scene.incidences.get(pointId);
    if (!incidences || incidences.every((entry) => input.excludeEntityIds?.has(entry.entityId)))
      continue;
    const distance = dist(cursor, point);
    if (distance > radius || (best && distance >= best.distance)) continue;
    const kind: SnapKind = incidences.some((entry) => entry.node === "center")
      ? "center"
      : "endpoint";
    best = { distance, kind, point, pointId };
  }
  if (best) {
    return {
      guides: [],
      kind: best.kind,
      label: kindLabel[best.kind],
      point: best.point,
      pointId: best.pointId,
    };
  }

  // The origin anchors a sketch: a point placed on it is locked (Inventor's projected origin).
  if (!input.excludePointIds && dist(cursor, { x: 0, y: 0 }) <= radius)
    return { guides: [], kind: "origin", label: kindLabel.origin, point: { x: 0, y: 0 } };

  // 2. Derived points: midpoints and quadrants.
  let derived: { point: SketchPoint; kind: SnapKind; entityId: EntityId; distance: number } | null =
    null;
  const consider = (point: SketchPoint, kind: SnapKind, entityId: EntityId) => {
    const distance = dist(cursor, point);
    if (distance <= radius && (!derived || distance < derived.distance))
      derived = { distance, entityId, kind, point };
  };
  for (const entity of entities) {
    if (entity.kind === "line")
      consider(lerp(entity.start, entity.end, 0.5), "midpoint", entity.id);
    else if (entity.kind === "arc") consider(arcMidpoint(entity), "midpoint", entity.id);
    else if (entity.kind === "circle") {
      for (let quarter = 0; quarter < 4; quarter += 1)
        consider(
          polar(entity.center, entity.radius, (quarter * Math.PI) / 2),
          "quadrant",
          entity.id,
        );
    }
  }

  // 3. Intersections among nearby entities, including infinite helpers.
  const near = entities.filter(
    (entity) => nearestOnEntity(cursor, entity, true).distance <= radius * 2.5,
  );
  for (let first = 0; first < near.length; first += 1) {
    for (let second = first + 1; second < near.length; second += 1) {
      for (const point of intersectEntities(near[first]!, near[second]!, true))
        consider(point, "intersection", near[first]!.id);
    }
  }
  const derivedHit = derived as { point: SketchPoint; kind: SnapKind; entityId: EntityId } | null;
  if (derivedHit) {
    return {
      entityId: derivedHit.entityId,
      guides: [],
      kind: derivedHit.kind,
      label: kindLabel[derivedHit.kind],
      point: derivedHit.point,
    };
  }

  // 4. Tracking lines from acquired points (AutoCAD object snap tracking).
  if (input.settings.tracking) {
    const tracking = resolveTracking(input, near);
    if (tracking) return tracking;
  }

  // 5. On a helper line.
  for (const entity of near) {
    if (entity.kind !== "line" || !entity.construction) continue;
    const nearest = nearestOnEntity(cursor, entity, true);
    if (nearest.distance <= radius)
      return withAxis(
        {
          entityId: entity.id,
          guides: [],
          kind: "helper",
          label: kindLabel.helper,
          point: nearest.point,
        },
        input,
      );
  }

  // 6. On a drawn edge, where a new point joins it (a Figma vector network).
  // Horizontal or vertical from the anchor still holds where it crosses the edge.
  const axis = withAxis(free, input);
  let onEdge: { point: SketchPoint; entityId: EntityId; distance: number } | null = null;
  for (const entity of near) {
    if (entity.construction) continue;
    const nearest = nearestOnEntity(cursor, entity);
    if (nearest.distance <= radius && (!onEdge || nearest.distance < onEdge.distance))
      onEdge = { distance: nearest.distance, entityId: entity.id, point: nearest.point };
  }
  if (onEdge) {
    const edge = scene.entityById.get(onEdge.entityId)!;
    const anchor = input.anchor;
    if (axis.kind === "axis" && anchor) {
      const crossing = infiniteLineCrossings(anchor, axis.point, edge).find(
        (point) => dist(point, cursor) <= radius,
      );
      if (crossing)
        return {
          ...axis,
          entityId: edge.id,
          label: `${axis.label}, on edge`,
          point: crossing,
        };
    }
    return {
      entityId: edge.id,
      guides: [],
      kind: "edge",
      label: kindLabel.edge,
      point: onEdge.point,
    };
  }

  // 7. Horizontal / vertical from the anchor, then grid.
  if (axis.kind === "axis") return axis;
  if (input.settings.grid) {
    const step = input.gridStep;
    return {
      guides: [],
      kind: "grid",
      label: "",
      point: { x: Math.round(cursor.x / step) * step, y: Math.round(cursor.y / step) * step },
    };
  }
  return free;
}

function resolveTracking(input: SnapInput, near: Scene["entities"]): Snap | null {
  const { cursor } = input;
  const tolerance = trackingPixels * input.unitsPerPixel;
  const sources = [...(input.anchor ? [input.anchor] : []), ...input.tracked];
  let vertical: SketchPoint | null = null;
  let horizontal: SketchPoint | null = null;
  for (const source of sources) {
    if (
      !vertical &&
      Math.abs(cursor.x - source.x) <= tolerance &&
      Math.abs(cursor.y - source.y) > tolerance
    )
      vertical = source;
    if (
      !horizontal &&
      Math.abs(cursor.y - source.y) <= tolerance &&
      Math.abs(cursor.x - source.x) > tolerance
    )
      horizontal = source;
  }
  if (!vertical && !horizontal) return null;

  if (vertical && horizontal) {
    const point = { x: vertical.x, y: horizontal.y };
    return {
      guides: [
        { from: vertical, to: point },
        { from: horizontal, to: point },
      ],
      inferred: inferredFromAnchor(input.anchor, point),
      kind: "tracking",
      label: "Aligned with two points",
      point,
    };
  }

  const source = (vertical ?? horizontal)!;
  const isVertical = vertical !== null;
  const along = isVertical ? { x: source.x, y: cursor.y } : { x: cursor.x, y: source.y };
  // A tracking line crossing nearby geometry snaps to the crossing.
  const towards = isVertical ? { x: source.x, y: source.y + 1 } : { x: source.x + 1, y: source.y };
  for (const entity of near) {
    for (const point of infiniteLineCrossings(source, towards, entity)) {
      if (dist(point, cursor) <= snapPixels * input.unitsPerPixel) {
        return {
          entityId: entity.id,
          guides: [{ from: source, to: point }],
          inferred: inferredFromAnchor(input.anchor, point),
          kind: "tracking",
          label: isVertical ? "Vertical from point, on edge" : "Horizontal from point, on edge",
          point,
        };
      }
    }
  }
  const isAnchor = input.anchor !== undefined && source === input.anchor;
  return {
    guides: [{ from: source, to: along }],
    inferred: isAnchor
      ? isVertical
        ? "vertical"
        : "horizontal"
      : inferredFromAnchor(input.anchor, along),
    kind: isAnchor ? "axis" : "tracking",
    label: isAnchor
      ? isVertical
        ? "Vertical"
        : "Horizontal"
      : isVertical
        ? "Vertical from point"
        : "Horizontal from point",
    point: along,
  };
}

function inferredFromAnchor(anchor: SketchPoint | undefined, point: SketchPoint) {
  if (!anchor) return undefined;
  if (Math.abs(anchor.x - point.x) < 1e-9 && Math.abs(anchor.y - point.y) > 1e-9)
    return "vertical" as const;
  if (Math.abs(anchor.y - point.y) < 1e-9 && Math.abs(anchor.x - point.x) > 1e-9)
    return "horizontal" as const;
  return undefined;
}

/** Snaps to horizontal/vertical from the anchor when the pointer is within a few degrees. */
function withAxis(snap: Snap, input: SnapInput): Snap {
  if (!input.anchor || snap.kind !== "free") return snap;
  const angle = (angleOf(input.anchor, snap.point) * 180) / Math.PI;
  const length = dist(input.anchor, snap.point);
  if (length < 4 * input.unitsPerPixel) return snap;
  const nearHorizontal = Math.min(Math.abs(angle), Math.abs(180 - Math.abs(angle))) <= axisDegrees;
  const nearVertical = Math.abs(90 - Math.abs(angle)) <= axisDegrees;
  if (nearHorizontal) {
    const point = { x: snap.point.x, y: input.anchor.y };
    return {
      guides: [{ from: input.anchor, to: point }],
      inferred: "horizontal",
      kind: "axis",
      label: "Horizontal",
      point,
    };
  }
  if (nearVertical) {
    const point = { x: input.anchor.x, y: snap.point.y };
    return {
      guides: [{ from: input.anchor, to: point }],
      inferred: "vertical",
      kind: "axis",
      label: "Vertical",
      point,
    };
  }
  return snap;
}
