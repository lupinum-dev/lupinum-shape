import type { CoreResult } from "@lupinum/shape";
import {
  getEntity,
  type PointId,
  type PointPlacement,
  type SketchPoint,
} from "@lupinum/shape/model";
import {
  angleOf,
  degrees,
  dist,
  formatNumber,
  nearestOnEntity,
  polar,
  radians,
  screenAngleOf,
} from "../geometry";
import type { Snap } from "../snapping";
import {
  createdEntityIds,
  Tool,
  type HudField,
  type Overlay,
  type Pointer,
  type ToolHost,
} from "./types";

export type Placed = { readonly placement: PointPlacement; readonly point: SketchPoint };

export function placedFromSnap(snap: Snap): Placed {
  return {
    placement: snap.pointId
      ? { kind: "existing", pointId: snap.pointId }
      : { kind: "new", point: snap.point },
    point: snap.point,
  };
}

/**
 * Where a click lands. On the path's first point it closes the path even with
 * snapping switched off: closing hit-tests the point, as in Figma. With ⌘ held
 * the click is placed exactly, so it closes only on the point itself.
 */
export function placedAt(host: ToolHost, pointer: Pointer, closesOn: PointId | null): Placed {
  // By distance, not by hit: another point on the same spot must not win.
  const first = closesOn ? host.scene().points.get(closesOn) : undefined;
  const reach = (pointer.mod ? 1 : 7) * host.unitsPerPixel();
  if (closesOn && first && dist(first, pointer.world) <= reach)
    return { placement: { kind: "existing", pointId: closesOn }, point: first };
  return placedFromSnap(pointer.snap);
}

function placedPoint(point: SketchPoint): Placed {
  return { placement: { kind: "new", point }, point };
}

/**
 * A typed point that lands on an existing point reuses it, the same as a click
 * that snaps to it. Typing the start point of a chain therefore closes it.
 * One within half a pixel of an edge sits exactly on it, so it joins the edge.
 */
export function placedTyped(host: ToolHost, point: SketchPoint): Placed {
  const tolerance = 1e-6 * Math.max(1, Math.abs(point.x), Math.abs(point.y));
  const scene = host.scene();
  for (const [pointId, existing] of scene.points)
    if (Math.abs(existing.x - point.x) <= tolerance && Math.abs(existing.y - point.y) <= tolerance)
      return { placement: { kind: "existing", pointId }, point: existing };
  const reach = host.unitsPerPixel() / 2;
  for (const entity of scene.entities) {
    if (entity.construction || entity.kind === "ellipse") continue;
    const nearest = nearestOnEntity(point, entity);
    if (nearest.distance <= reach) return placedPoint(nearest.point);
  }
  return placedPoint(point);
}

function existingId(placed: Placed): PointId | null {
  return placed.placement.kind === "existing" ? placed.placement.pointId : null;
}

type Typed = Record<string, number | null>;

/** Heads-up X/Y for the first point of a command, so a shape can start at exact coordinates. */
function firstPointFields(typed: Typed, cursor: SketchPoint | null): HudField[] {
  return [
    field("x", "X", cursor ? round(cursor.x) : null, typed),
    field("y", "Y", cursor ? round(cursor.y) : null, typed),
  ];
}

function typedFirstPoint(typed: Typed, cursor: SketchPoint | null): SketchPoint | null {
  if (typed.x == null && typed.y == null) return null;
  return { x: typed.x ?? cursor?.x ?? 0, y: typed.y ?? cursor?.y ?? 0 };
}

function field(
  key: string,
  label: string,
  live: number | null,
  typed: Typed,
  unit: HudField["unit"] = "",
): HudField {
  const value = typed[key] ?? null;
  return { key, label, locked: value !== null, unit, value: value ?? live };
}

function endPointOf(result: CoreResult, host: ToolHost): PointId | null {
  const [created] = createdEntityIds(result);
  if (!created) return null;
  const entity = getEntity(result.after.sketch, created);
  if (!entity) return null;
  host;
  return entity.kind === "line"
    ? entity.endPointId
    : entity.kind === "arc"
      ? entity.endPointId
      : null;
}

function startPointOf(result: CoreResult): PointId | null {
  const [created] = createdEntityIds(result);
  const entity = created ? getEntity(result.after.sketch, created) : undefined;
  return entity?.kind === "line" ? entity.startPointId : null;
}

/** Line, chained like AutoCAD: each click starts the next segment from the last end. */
export class LineTool extends Tool {
  readonly id: "line" | "helper";
  readonly title: string;
  private start: Placed | null = null;
  private chainFirst: PointId | null = null;
  private cursorSnap: Snap | null = null;
  private typed: Typed = { angle: null, length: null };
  private first: Typed = { x: null, y: null };

  readonly helper: boolean;

  constructor(host: ToolHost, helper = false) {
    super(host);
    this.helper = helper;
    this.id = helper ? "helper" : "line";
    this.title = helper ? "Guide" : "Line";
  }

  prompt() {
    if (this.helper)
      return this.start
        ? "Pick a direction, or type an angle · Enter to place"
        : "Pick a point the guide passes through";
    return this.start
      ? "Pick the next point, or type a length · Esc ends the chain"
      : "Pick the first point, or type X and Y";
  }

  private target(): SketchPoint | null {
    if (!this.start) return null;
    const cursor = this.cursorSnap?.point ?? this.start.point;
    const length =
      this.typed.length ??
      (this.helper ? Math.max(dist(this.start.point, cursor), 10) : dist(this.start.point, cursor));
    const angle =
      this.typed.angle !== null ? -radians(this.typed.angle) : angleOf(this.start.point, cursor);
    if (this.typed.length === null && this.typed.angle === null) return cursor;
    return polar(this.start.point, length, angle);
  }

  fields(): HudField[] {
    if (!this.start) return firstPointFields(this.first, this.cursorSnap?.point ?? null);
    const target = this.target() ?? this.start.point;
    const angle = screenAngleOf(this.start.point, target);
    return this.helper
      ? [field("angle", "Angle", round(degrees(angle)), this.typed, "°")]
      : [
          field("length", "Length", round(dist(this.start.point, target)), this.typed),
          field("angle", "Angle", round(degrees(angle)), this.typed, "°"),
        ];
  }

  setField(key: string, value: number | null) {
    if (!this.start) this.first = { ...this.first, [key]: value };
    else this.typed = { ...this.typed, [key]: value };
  }

  anchor() {
    return this.start?.point;
  }

  move(pointer: Pointer) {
    this.cursorSnap = pointer.snap;
  }

  down(pointer: Pointer) {
    if (!this.start) {
      this.start = placedFromSnap(pointer.snap);
      this.chainFirst = pointer.snap.pointId ?? null;
      return;
    }
    this.place(
      this.typedActive()
        ? placedTyped(this.host, this.target()!)
        : placedAt(this.host, pointer, this.chainFirst),
      pointer.snap.inferred,
    );
  }

  commit() {
    if (!this.start) {
      const point = typedFirstPoint(this.first, this.cursorSnap?.point ?? null);
      if (!point) return false;
      this.start = placedTyped(this.host, point);
      this.chainFirst = existingId(this.start);
      this.first = { x: null, y: null };
      return true;
    }
    if (!this.typedActive()) return false;
    const angle = this.typed.angle;
    // A typed angle on an axis, or a pointer resting on an axis, keeps the H/V relation.
    const inferred =
      angle !== null && Math.abs(Math.sin(radians(angle))) < 1e-12
        ? ("horizontal" as const)
        : angle !== null && Math.abs(Math.cos(radians(angle))) < 1e-12
          ? ("vertical" as const)
          : angle === null
            ? this.cursorSnap?.inferred
            : undefined;
    this.place(placedTyped(this.host, this.target()!), inferred);
    return true;
  }

  typePoint(point: SketchPoint) {
    if (!this.start) {
      this.start = placedTyped(this.host, point);
      this.chainFirst = existingId(this.start);
      this.first = { x: null, y: null };
      return true;
    }
    this.typed = { angle: null, length: null };
    this.place(placedTyped(this.host, point));
    return true;
  }

  close() {
    if (!this.start || !this.chainFirst || existingId(this.start) === this.chainFirst) return false;
    const first = this.host.scene().points.get(this.chainFirst);
    if (!first) return false;
    this.typed = { angle: null, length: null };
    this.place({ placement: { kind: "existing", pointId: this.chainFirst }, point: first });
    return true;
  }

  private typedActive() {
    return this.typed.length !== null || this.typed.angle !== null;
  }

  private place(end: Placed, inferred?: "horizontal" | "vertical") {
    if (!this.start) return;
    if (dist(this.start.point, end.point) < 1e-6) {
      this.host.say("Pick a point away from the start", "warn");
      return;
    }
    // A segment that lands exactly on an axis keeps that intent, however it was placed.
    const length = dist(this.start.point, end.point);
    inferred ??=
      Math.abs(end.point.y - this.start.point.y) <= 1e-9 * length
        ? "horizontal"
        : Math.abs(end.point.x - this.start.point.x) <= 1e-9 * length
          ? "vertical"
          : undefined;
    const result = this.host.run(
      {
        payload: {
          construction: this.helper || this.host.helperMode(),
          ...(this.helper ? { infinite: true } : {}),
          end: end.placement,
          start: this.start.placement,
          ...(inferred ? { inferredConstraintType: inferred } : {}),
        },
        type: "createLine",
      },
      this.helper ? "Guide" : "Line",
    );
    this.typed = { angle: null, length: null };
    if (result.status !== "committed") return;
    if (this.helper) {
      this.start = null;
      return;
    }
    // The first segment of a chain fixes the point that closes it.
    this.chainFirst ??= startPointOf(result);
    const closes = end.placement.kind === "existing" && end.placement.pointId === this.chainFirst;
    const endPointId = endPointOf(result, this.host);
    if (closes || !endPointId) {
      this.start = null;
      this.chainFirst = null;
      this.host.say("Closed shape. Pick a new start point.", "success");
      return;
    }
    this.start = { placement: { kind: "existing", pointId: endPointId }, point: end.point };
  }

  overlay(): Overlay {
    const target = this.target();
    if (!this.start) {
      const typedPoint = typedFirstPoint(this.first, this.cursorSnap?.point ?? null);
      return typedPoint ? { markers: [{ at: typedPoint, style: "accent" }] } : {};
    }
    if (!target) return {};
    return {
      lines: [
        {
          a: this.start.point,
          b: target,
          infinite: this.helper,
          style: this.helper || this.host.helperMode() ? "helper" : "preview",
        },
      ],
      markers: [{ at: this.start.point, style: "accent" }],
    };
  }

  escape() {
    if (this.typedActive() || this.first.x !== null || this.first.y !== null) {
      this.typed = { angle: null, length: null };
      this.first = { x: null, y: null };
      return true;
    }
    if (this.start) {
      this.start = null;
      this.chainFirst = null;
      return true;
    }
    return false;
  }
}

export class RectangleTool extends Tool {
  readonly id = "rectangle" as const;
  readonly title = "Rectangle";
  private first: Placed | null = null;
  private pointerAt: SketchPoint | null = null;
  private cursorSnap: Snap | null = null;
  private typed: Typed = { height: null, width: null };
  private start: Typed = { x: null, y: null };

  prompt() {
    return this.first
      ? "Pick the opposite corner, or type width and height"
      : "Pick the first corner, or type X and Y";
  }

  anchor() {
    return this.first?.point;
  }

  private opposite(): SketchPoint | null {
    if (!this.first) return null;
    const cursor = this.pointerAt ?? this.first.point;
    const signX = cursor.x >= this.first.point.x ? 1 : -1;
    const signY = cursor.y >= this.first.point.y ? 1 : -1;
    return {
      x: this.typed.width !== null ? this.first.point.x + signX * this.typed.width : cursor.x,
      y: this.typed.height !== null ? this.first.point.y + signY * this.typed.height : cursor.y,
    };
  }

  fields(): HudField[] {
    if (!this.first) return firstPointFields(this.start, this.pointerAt);
    const opposite = this.opposite();
    if (!opposite) return [];
    return [
      field("width", "Width", round(Math.abs(opposite.x - this.first.point.x)), this.typed),
      field("height", "Height", round(Math.abs(opposite.y - this.first.point.y)), this.typed),
    ];
  }

  setField(key: string, value: number | null) {
    if (!this.first) this.start = { ...this.start, [key]: value };
    else this.typed = { ...this.typed, [key]: value === null ? null : Math.abs(value) };
  }

  move(pointer: Pointer) {
    this.pointerAt = pointer.snap.point;
    this.cursorSnap = pointer.snap;
  }

  down(pointer: Pointer) {
    if (!this.first) {
      this.first = placedFromSnap(pointer.snap);
      return;
    }
    const typed = this.typed.width !== null || this.typed.height !== null;
    this.place(
      typed
        ? placedTyped(this.host, this.opposite()!)
        : placedFromSnap(this.cursorSnap ?? pointer.snap),
    );
  }

  commit() {
    if (!this.first) {
      const point = typedFirstPoint(this.start, this.pointerAt);
      if (!point) return false;
      this.first = placedTyped(this.host, point);
      this.start = { x: null, y: null };
      return true;
    }
    if (this.typed.width === null && this.typed.height === null) return false;
    this.place(placedTyped(this.host, this.opposite()!));
    return true;
  }

  typePoint(point: SketchPoint) {
    if (!this.first) {
      this.first = placedTyped(this.host, point);
      this.start = { x: null, y: null };
      return true;
    }
    this.place(placedTyped(this.host, point));
    return true;
  }

  private place(second: Placed) {
    if (!this.first) return;
    if (
      Math.abs(second.point.x - this.first.point.x) < 1e-6 ||
      Math.abs(second.point.y - this.first.point.y) < 1e-6
    ) {
      this.host.say("A rectangle needs width and height", "warn");
      return;
    }
    this.host.run(
      {
        payload: {
          construction: this.host.helperMode(),
          first: this.first.placement,
          second: second.placement,
        },
        type: "createRectangle",
      },
      "Rectangle",
    );
    this.first = null;
    this.typed = { height: null, width: null };
  }

  overlay(): Overlay {
    const opposite = this.opposite();
    if (!this.first || !opposite) return {};
    const a = this.first.point;
    const corners = [a, { x: opposite.x, y: a.y }, opposite, { x: a.x, y: opposite.y }];
    const style = this.host.helperMode() ? "helper" : "preview";
    return {
      lines: corners.map((corner, index) => ({ a: corner, b: corners[(index + 1) % 4]!, style })),
      markers: [{ at: a, style: "accent" }],
    };
  }

  escape() {
    if (this.typed.width !== null || this.typed.height !== null) {
      this.typed = { height: null, width: null };
      return true;
    }
    if (this.first) {
      this.first = null;
      return true;
    }
    return false;
  }
}

export class CircleTool extends Tool {
  readonly id = "circle" as const;
  readonly title = "Circle";
  private center: Placed | null = null;
  private pointerAt: SketchPoint | null = null;
  private typed: Typed = { radius: null };
  private start: Typed = { x: null, y: null };

  prompt() {
    return this.center
      ? "Pick a point on the circle, or type the radius"
      : "Pick the center, or type X and Y";
  }

  anchor() {
    return this.center?.point;
  }

  private radius() {
    if (!this.center) return 0;
    return this.typed.radius ?? dist(this.center.point, this.pointerAt ?? this.center.point);
  }

  fields(): HudField[] {
    if (!this.center) return firstPointFields(this.start, this.pointerAt);
    return [field("radius", "Radius", round(this.radius()), this.typed)];
  }

  setField(key: string, value: number | null) {
    if (!this.center) this.start = { ...this.start, [key]: value };
    else this.typed = { ...this.typed, [key]: value === null ? null : Math.abs(value) };
  }

  move(pointer: Pointer) {
    this.pointerAt = pointer.snap.point;
  }

  down(pointer: Pointer) {
    if (!this.center) {
      this.center = placedFromSnap(pointer.snap);
      return;
    }
    this.place();
  }

  commit() {
    if (!this.center) {
      const point = typedFirstPoint(this.start, this.pointerAt);
      if (!point) return false;
      this.center = placedTyped(this.host, point);
      this.start = { x: null, y: null };
      return true;
    }
    if (this.typed.radius === null) return false;
    this.place();
    return true;
  }

  typePoint(point: SketchPoint) {
    if (!this.center) {
      this.center = placedTyped(this.host, point);
      this.start = { x: null, y: null };
      return true;
    }
    this.typed = { radius: dist(this.center.point, point) };
    this.place();
    return true;
  }

  private place() {
    if (!this.center) return;
    const radius = this.radius();
    if (radius < 1e-6) {
      this.host.say("A circle needs a radius", "warn");
      return;
    }
    this.host.run(
      {
        payload: { center: this.center.placement, construction: this.host.helperMode(), radius },
        type: "createCircle",
      },
      "Circle",
    );
    this.center = null;
    this.typed = { radius: null };
  }

  overlay(): Overlay {
    if (!this.center) return {};
    const radius = this.radius();
    return {
      circles:
        radius > 0
          ? [
              {
                center: this.center.point,
                radius,
                style: this.host.helperMode() ? "helper" : "preview",
              },
            ]
          : [],
      markers: [{ at: this.center.point, style: "accent" }],
    };
  }

  escape() {
    if (this.typed.radius !== null) {
      this.typed = { radius: null };
      return true;
    }
    if (this.center) {
      this.center = null;
      return true;
    }
    return false;
  }
}

/** Arc by center, start and end. The direction follows the pointer's first movement. */
export class ArcTool extends Tool {
  readonly id = "arc" as const;
  readonly title = "Arc";
  private center: Placed | null = null;
  private start: Placed | null = null;
  private pointerAt: SketchPoint | null = null;
  private cursorSnap: Snap | null = null;
  private travel = 0;
  private lastAngle: number | null = null;
  /** A typed sweep in degrees, counter-clockwise on screen when positive. */
  private sweep: number | null = null;
  /** A typed radius: the start then lies at this distance, toward the pointer. */
  private radius: number | null = null;

  prompt() {
    if (!this.center) return "Pick the arc center, or type X,Y";
    if (!this.start) return "Pick where the arc starts, or type X,Y";
    return "Pick where the arc ends, or type its sweep in degrees (Enter) · typed points take the shorter way";
  }

  fields(): HudField[] {
    if (!this.center) return [];
    if (!this.start)
      return [
        {
          key: "radius",
          label: "Radius",
          locked: this.radius !== null,
          unit: "",
          value: this.radius ?? round(dist(this.center.point, this.pointerAt ?? this.center.point)),
        },
      ];
    // Counter-clockwise on screen reads positive, like every typed angle.
    const live = this.travel !== 0 ? round(degrees(-this.travel)) : null;
    return [
      {
        key: "sweep",
        label: "Sweep",
        locked: this.sweep !== null,
        unit: "°",
        value: this.sweep ?? live,
      },
    ];
  }

  setField(key: string, value: number | null) {
    if (key === "sweep") this.sweep = value;
    if (key === "radius") this.radius = value !== null && value > 0 ? value : null;
  }

  /** The start at the typed radius, in the pointer's direction (to the right if none). */
  private startAtRadius(toward: SketchPoint | null): Placed | null {
    if (!this.center || this.radius === null) return null;
    const angle =
      toward && dist(toward, this.center.point) > 1e-6 ? angleOf(this.center.point, toward) : 0;
    return placedPoint(polar(this.center.point, this.radius, angle));
  }

  private beginAt(start: Placed) {
    this.start = start;
    this.travel = 0;
    this.lastAngle = this.center ? angleOf(this.center.point, start.point) : null;
  }

  commit() {
    if (this.center && !this.start && this.radius !== null) {
      const start = this.startAtRadius(this.pointerAt);
      if (start) this.beginAt(start);
      return true;
    }
    if (!this.center || !this.start || this.sweep === null || this.sweep === 0) return false;
    // Counter-clockwise on screen is the negative direction in model space (y down).
    const endAngle = angleOf(this.center.point, this.start.point) - radians(this.sweep);
    const radius = dist(this.center.point, this.start.point);
    this.place(
      placedPoint(polar(this.center.point, radius, endAngle)),
      this.sweep > 0 ? "negative" : "positive",
    );
    return true;
  }

  anchor() {
    return this.start ? undefined : this.center?.point;
  }

  move(pointer: Pointer) {
    this.pointerAt = pointer.snap.point;
    this.cursorSnap = pointer.snap;
    if (this.center && this.start) {
      const angle = angleOf(this.center.point, pointer.snap.point);
      if (this.lastAngle !== null) {
        let delta = angle - this.lastAngle;
        if (delta > Math.PI) delta -= Math.PI * 2;
        if (delta < -Math.PI) delta += Math.PI * 2;
        this.travel += delta;
      }
      this.lastAngle = angle;
    }
  }

  down(pointer: Pointer) {
    if (!this.center) {
      this.center = placedFromSnap(pointer.snap);
      return;
    }
    if (!this.start) {
      const typed = this.startAtRadius(pointer.snap.point);
      if (typed) {
        this.beginAt(typed);
        return;
      }
      if (dist(pointer.snap.point, this.center.point) < 1e-6) return;
      this.beginAt(placedFromSnap(pointer.snap));
      return;
    }
    this.finish(placedFromSnap(this.cursorSnap ?? pointer.snap));
  }

  /** Center, start and end typed as points; a typed end takes the shorter way round. */
  typePoint(point: SketchPoint) {
    if (!this.center) this.center = placedTyped(this.host, point);
    else if (!this.start) {
      if (dist(point, this.center.point) < 1e-6) return true;
      this.start = placedTyped(this.host, point);
      this.travel = 0;
      this.lastAngle = angleOf(this.center.point, point);
    } else this.finish(placedTyped(this.host, point));
    return true;
  }

  private finish(target: Placed) {
    if (!this.center || !this.start) return;
    const endAngle = angleOf(this.center.point, target.point);
    // The pointer's travel sets the direction; without it, the shorter way round.
    let turn = endAngle - angleOf(this.center.point, this.start.point);
    turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    const positive = this.travel !== 0 ? this.travel > 0 : turn >= 0;
    this.place(target, positive ? "positive" : "negative");
  }

  private place(target: Placed, sweepDirection: "positive" | "negative") {
    if (!this.center || !this.start) return;
    const radius = dist(this.center.point, this.start.point);
    const endAngle = angleOf(this.center.point, target.point);
    const onCircle =
      Math.abs(dist(this.center.point, target.point) - radius) < 1e-6 * Math.max(1, radius);
    const end: Placed =
      onCircle && target.placement.kind === "existing"
        ? target
        : placedPoint(polar(this.center.point, radius, endAngle));
    this.host.run(
      {
        payload: {
          center: this.center.placement,
          construction: this.host.helperMode(),
          end: end.placement,
          start: this.start.placement,
          sweepDirection,
        },
        type: "createArc",
      },
      "Arc",
    );
    this.center = null;
    this.start = null;
    this.sweep = null;
    this.radius = null;
  }

  overlay(): Overlay {
    if (!this.center) return {};
    const markers = [{ at: this.center.point, style: "accent" as const }];
    if (!this.start) {
      const reach = this.startAtRadius(this.pointerAt)?.point ?? this.pointerAt;
      return reach
        ? { lines: [{ a: this.center.point, b: reach, style: "ghost" }], markers }
        : { markers };
    }
    const radius = dist(this.center.point, this.start.point);
    const startAngle = angleOf(this.center.point, this.start.point);
    const span = this.travel;
    const end = polar(this.center.point, radius, startAngle + span);
    const large = Math.abs(span) > Math.PI ? 1 : 0;
    const sweep = span >= 0 ? 1 : 0;
    const d = `M ${this.start.point.x} ${this.start.point.y} A ${radius} ${radius} 0 ${large} ${sweep} ${end.x} ${end.y}`;
    return {
      lines: [{ a: this.center.point, b: this.start.point, style: "ghost" }],
      markers,
      paths: [{ d, style: this.host.helperMode() ? "helper" : "preview" }],
    };
  }

  escape() {
    if (this.start) {
      this.start = null;
      return true;
    }
    if (this.center) {
      this.center = null;
      this.radius = null;
      return true;
    }
    return false;
  }
}

function round(value: number) {
  return Number(formatNumber(value, 2));
}
