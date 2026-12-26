import type { CoreCommand } from "@lupinum/shape";
import type { EntityId, PointId, SketchPoint } from "@lupinum/shape/model";
import { dist } from "../geometry";
import type { Scene } from "../scene";
import { placedAt, placedTyped, type Placed } from "./drawTools";
import { Tool, type Overlay, type Pointer } from "./types";

/** How far the pointer must travel before a click becomes a drag (screen pixels). */
const dragThreshold = 4;

const lerp = (a: SketchPoint, b: SketchPoint, t: number): SketchPoint => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});
const mirror = (handle: SketchPoint, around: SketchPoint): SketchPoint => ({
  x: 2 * around.x - handle.x,
  y: 2 * around.y - handle.y,
});

/**
 * Pen, as in Figma: click places a corner, click and drag places a smooth
 * point with mirrored handles, and ⌥-drag places a corner with only the
 * outgoing handle. A segment with a handle at either end is a curve,
 * otherwise a straight edge. A smooth point keeps its two segments tangent
 * through later edits. Clicking the first point closes the path.
 */
export class PenTool extends Tool {
  readonly id = "pen" as const;
  readonly title = "Pen";
  /** The first point, before any segment exists. */
  private start: Placed | null = null;
  /** The last placed point, once a segment ends there. */
  private last: { pointId: PointId; point: SketchPoint } | null = null;
  /** Handle leaving the last point, when it was dragged. */
  private lastOut: SketchPoint | null = null;
  /** Whether the last point joins its segments without a kink. */
  private lastSmooth = false;
  /** The segment that ends at the last point. */
  private lastEntity: EntityId | null = null;
  /** The path's first point; `out` is its handle when it was dragged. */
  private first: {
    pointId: PointId;
    out: SketchPoint | null;
    smooth: boolean;
    entity: EntityId;
  } | null = null;
  private press: { placed: Placed; screen: { x: number; y: number } } | null = null;
  private drag: SketchPoint | null = null;
  private alt = false;
  private pointerAt: SketchPoint | null = null;

  prompt() {
    if (!this.start && !this.last) return "Click a corner, or click and drag a smooth point";
    // Short enough for the status line; closing on the first point shows as you hover it.
    return "Click corner · drag curve · ⌥-drag one side · drag again: out handle";
  }

  anchor() {
    return this.last?.point ?? this.start?.point;
  }

  move(pointer: Pointer) {
    this.pointerAt = pointer.snap.point;
    this.alt = pointer.alt;
    if (
      this.press &&
      Math.hypot(pointer.screen.x - this.press.screen.x, pointer.screen.y - this.press.screen.y) >
        dragThreshold
    )
      this.drag = pointer.world;
  }

  down(pointer: Pointer) {
    this.press = {
      placed: placedAt(this.host, pointer, this.first?.pointId ?? null),
      screen: pointer.screen,
    };
    this.drag = null;
  }

  up(pointer: Pointer) {
    this.move(pointer);
    const press = this.press;
    if (!press) return;
    this.press = null;
    const handle = this.drag;
    this.drag = null;
    this.place(press.placed, handle, pointer.alt);
  }

  typePoint(point: SketchPoint) {
    this.place(placedTyped(this.host, point), null, false);
    return true;
  }

  commit() {
    if (!this.start && !this.last) return false;
    this.reset();
    this.host.say("Path ended", "info");
    return true;
  }

  escape() {
    if (this.press) {
      this.press = null;
      this.drag = null;
      return true;
    }
    if (!this.start && !this.last) return false;
    this.reset();
    return true;
  }

  private reset() {
    this.start = null;
    this.last = null;
    this.lastOut = null;
    this.lastSmooth = false;
    this.lastEntity = null;
    this.first = null;
  }

  /**
   * Places a point; `handle` is where its outgoing handle was dragged to.
   * A `broken` handle (⌥-drag) leaves the incoming segment as it is.
   */
  private place(end: Placed, handle: SketchPoint | null, broken: boolean) {
    const from: Placed | null = this.last
      ? { placement: { kind: "existing", pointId: this.last.pointId }, point: this.last.point }
      : this.start;
    if (!from) {
      this.start = end;
      this.lastOut = handle;
      this.lastSmooth = !!handle && !broken;
      return;
    }
    const onFrom =
      (end.placement.kind === "existing" &&
        from.placement.kind === "existing" &&
        end.placement.pointId === from.placement.pointId) ||
      // Placed freely (⌘): only a click on the very spot counts; a tiny
      // segment a few pixels long is still a segment.
      dist(from.point, end.point) <= this.host.unitsPerPixel();
    if (onFrom) {
      // On the point just placed: a drag reshapes its handle, a click removes
      // it, so the next segment leaves straight (as in Figma).
      this.lastOut = handle;
      this.lastSmooth &&= !!handle && !broken;
      this.host.say(handle ? "Handle changed" : "Next segment starts straight", "info");
      return;
    }
    const closes =
      !!this.first &&
      end.placement.kind === "existing" &&
      end.placement.pointId === this.first.pointId;
    // Closing on a smooth first point arrives along its own handle.
    const handleIn = handle
      ? broken
        ? null
        : mirror(handle, end.point)
      : closes && this.first?.smooth && this.first.out
        ? mirror(this.first.out, end.point)
        : null;
    const construction = this.host.helperMode();
    const command: CoreCommand =
      this.lastOut || handleIn
        ? {
            payload: {
              construction,
              // A missing handle sits a third of the way along, so the curve
              // leaves a corner without a kink of its own.
              control1: {
                kind: "new",
                point: this.lastOut ?? lerp(from.point, handleIn ?? end.point, 1 / 3),
              },
              control2: {
                kind: "new",
                point: handleIn ?? lerp(end.point, this.lastOut ?? from.point, 1 / 3),
              },
              end: end.placement,
              start: from.placement,
            },
            type: "createBezier",
          }
        : {
            payload: { construction, end: end.placement, start: from.placement },
            type: "createLine",
          };

    const before = new Set(this.host.scene().entities.map((entity) => entity.id));
    let created: EntityId | null = null;
    const createdIn = (scene: Scene) => {
      created ??= scene.entities.find((entity) => !before.has(entity.id))?.id ?? null;
      return created;
    };
    const tangent = (
      first: EntityId,
      firstEnd: "start" | "end",
      second: EntityId,
      secondEnd: "start" | "end",
    ): CoreCommand => ({
      payload: {
        continuity: "tangent",
        first: { entityId: first, kind: "node", node: firstEnd },
        second: { entityId: second, kind: "node", node: secondEnd },
      },
      type: "applyContinuityConstraint",
    });
    const previous = this.lastEntity;
    const smoothHere = this.lastSmooth && !!previous;
    const closeSmooth = closes && !!handleIn && !!this.first?.smooth;
    const firstEntity = this.first?.entity;
    const result = this.host.runAll(
      [
        () => command,
        (scene) => {
          const segment = createdIn(scene);
          return smoothHere && segment ? tangent(previous!, "end", segment, "start") : null;
        },
        (scene) => {
          const segment = createdIn(scene);
          return closeSmooth && segment && firstEntity
            ? tangent(segment, "end", firstEntity, "start")
            : null;
        },
      ],
      "Pen",
    );
    if (result?.status !== "committed") return;
    const scene = this.host.scene();
    const segment = createdIn(scene);
    const entity = segment ? scene.entityById.get(segment) : undefined;
    if (!entity || (entity.kind !== "line" && entity.kind !== "bezier")) return;
    if (closes) {
      this.reset();
      this.host.say("Closed path. Fill it with B.", "success");
      return;
    }
    this.first ??= {
      entity: entity.id,
      out: this.lastOut,
      pointId: entity.startPointId,
      smooth: this.lastSmooth,
    };
    this.last = { point: end.point, pointId: entity.endPointId };
    this.lastOut = handle;
    this.lastSmooth = !!handle && !broken;
    this.lastEntity = entity.id;
    this.start = null;
  }

  overlay(): Overlay {
    const from = this.last?.point ?? this.start?.point;
    const lines: NonNullable<Overlay["lines"]>[number][] = [];
    const markers: NonNullable<Overlay["markers"]>[number][] = [];
    const paths: NonNullable<Overlay["paths"]>[number][] = [];
    const handleAt = (point: SketchPoint, handle: SketchPoint) => {
      lines.push({ a: point, b: handle, style: "accent" });
      markers.push({ at: handle, style: "accent" });
    };
    if (from && this.lastOut) handleAt(from, this.lastOut);
    const target = this.press ? this.press.placed.point : this.pointerAt;
    const handleIn =
      this.press && this.drag && !this.alt ? mirror(this.drag, this.press.placed.point) : null;
    if (this.press && this.drag) handleAt(this.press.placed.point, this.drag);
    if (this.press && handleIn) handleAt(this.press.placed.point, handleIn);
    if (from && target && dist(from, target) > 1e-9) {
      if (this.lastOut || handleIn) {
        const c1 = this.lastOut ?? lerp(from, handleIn ?? target, 1 / 3);
        const c2 = handleIn ?? lerp(target, this.lastOut ?? from, 1 / 3);
        paths.push({
          d: `M ${from.x} ${from.y} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${target.x} ${target.y}`,
          style: "preview",
        });
      } else lines.push({ a: from, b: target, style: "preview" });
    }
    if (from) markers.push({ at: from, style: "accent" });
    return { lines, markers, paths };
  }
}
