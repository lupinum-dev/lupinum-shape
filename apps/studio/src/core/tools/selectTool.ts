import type { CoreCommand, CoreResult } from "@lupinum/shape";
import type { EntityId, PointId, SelectionRef, SketchPoint } from "@lupinum/shape/model";
import type { ScreenPoint } from "../camera";
import { angleOf, degrees, dist, formatNumber, nearestOnEntity, radians } from "../geometry";
import { Tool, type HudField, type Hit, type Overlay, type Pointer, type ToolHost } from "./types";

type Press = {
  readonly hit: Hit | null;
  readonly world: SketchPoint;
  readonly screen: ScreenPoint;
  readonly shift: boolean;
};
type Drag = {
  readonly refs: readonly SelectionRef[];
  readonly base: SketchPoint;
  readonly pointId: PointId | null;
};

function refForHit(hit: Hit): SelectionRef | null {
  if (hit.kind === "point") return { kind: "point", pointId: hit.pointId };
  if (hit.kind === "entity") return { entityId: hit.entityId, kind: "entity" };
  if (hit.kind === "dimension") return { dimensionId: hit.dimensionId, kind: "dimension" };
  return null;
}

function sameRef(first: SelectionRef, second: SelectionRef) {
  if (first.kind !== second.kind) return false;
  switch (first.kind) {
    case "entity":
      return second.kind === "entity" && second.entityId === first.entityId;
    case "point":
      return second.kind === "point" && second.pointId === first.pointId;
    case "dimension":
      return second.kind === "dimension" && second.dimensionId === first.dimensionId;
    case "constraint":
      return second.kind === "constraint" && second.constraintId === first.constraintId;
    case "handle":
      return (
        second.kind === "handle" &&
        second.entityId === first.entityId &&
        second.handle === first.handle
      );
  }
}

export class SelectTool extends Tool {
  readonly id = "select" as const;
  readonly title = "Select";
  private press: Press | null = null;
  private drag: Drag | null = null;
  private box: { start: SketchPoint; current: SketchPoint } | null = null;
  private target: SketchPoint | null = null;
  private snapPointId: PointId | null = null;
  private held = false;

  prompt() {
    if (this.drag) return this.held ? "Held in place by its rules" : "Drag · release to place";
    const count = this.host.selection().length;
    return count === 0
      ? "Select geometry · drag to move · drag empty space to box-select"
      : `${count} selected · Delete removes · X makes construction · drag to move`;
  }

  snaps() {
    return this.drag?.pointId !== null && this.drag !== null;
  }

  excludedPoints() {
    return this.drag?.pointId ? new Set([this.drag.pointId]) : undefined;
  }

  cursor() {
    return this.drag ? "grabbing" : "default";
  }

  down(pointer: Pointer) {
    this.press = {
      hit: pointer.hit,
      screen: pointer.screen,
      shift: pointer.shift,
      world: pointer.world,
    };
  }

  move(pointer: Pointer) {
    if (!this.press) return;
    if (!this.drag && !this.box && dist(pointer.screen, this.press.screen) > 3) {
      const hit = this.press.hit;
      const ref = hit ? refForHit(hit) : null;
      if (ref && (ref.kind === "point" || ref.kind === "entity")) {
        const selection = this.host.selection();
        const movable = selection.filter((item) => item.kind === "point" || item.kind === "entity");
        const refs = movable.some((item) => sameRef(item, ref)) ? movable : [ref];
        if (!movable.some((item) => sameRef(item, ref))) this.host.select([ref]);
        const pointId = refs.length === 1 && ref.kind === "point" ? ref.pointId : null;
        const base = pointId
          ? (this.host.scene().points.get(pointId) ?? this.press.world)
          : this.press.world;
        this.drag = { base, pointId, refs };
      } else if (!hit || hit.kind === "region") {
        this.box = { current: pointer.world, start: this.press.world };
      }
    }
    if (this.drag) {
      this.target = this.drag.pointId ? pointer.snap.point : pointer.world;
      this.snapPointId = this.drag.pointId ? (pointer.snap.pointId ?? null) : null;
    }
    if (this.box) this.box = { ...this.box, current: pointer.world };
  }

  private moveCommand(): CoreCommand | null {
    if (!this.drag || !this.target) return null;
    return {
      payload: {
        basePoint: this.drag.base,
        selection: [...this.drag.refs],
        targetPoint: this.target,
      },
      type: "moveSelection",
    };
  }

  up(pointer: Pointer) {
    const press = this.press;
    this.press = null;
    if (this.drag) {
      const command = this.moveCommand();
      const drag = this.drag;
      const snapPointId = this.snapPointId;
      this.drag = null;
      this.target = null;
      this.held = false;
      if (!command) return;
      if (drag.pointId && snapPointId && snapPointId !== drag.pointId) {
        const draggedPoint = drag.pointId;
        this.host.runAll(
          [
            () => command,
            () => ({
              payload: {
                first: { kind: "point", pointId: draggedPoint },
                second: { kind: "point", pointId: snapPointId },
              },
              type: "applyCoincidentConstraint",
            }),
          ],
          "Join points",
        );
        return;
      }
      const result = this.host.run(command, "Move");
      if (result.status !== "committed") this.explainHeld(drag);
      return;
    }
    if (this.box) {
      this.finishBox(this.box, pointer.shift);
      this.box = null;
      return;
    }
    if (!press) return;
    this.click(press);
  }

  private explainHeld(drag: Drag) {
    const scene = this.host.scene();
    const entityId = drag.refs.find((ref) => ref.kind === "entity");
    const definition =
      entityId?.kind === "entity" ? scene.definition.get(entityId.entityId) : undefined;
    this.host.say(
      definition === "defined"
        ? "Fully defined: its dimensions and relations hold it in place. Edit a dimension to change it."
        : "It can only move where its relations allow.",
      "info",
    );
  }

  private click(press: Press) {
    const hit = press.hit;
    if (hit?.kind === "region") {
      this.host.selectRegion(hit.regionId);
      return;
    }
    const ref = hit ? refForHit(hit) : null;
    const selection = this.host.selection();
    if (!ref) {
      if (!press.shift) {
        this.host.select([]);
        this.host.selectRegion(null);
      }
      return;
    }
    if (press.shift) {
      this.host.select(
        selection.some((item) => sameRef(item, ref))
          ? selection.filter((item) => !sameRef(item, ref))
          : [...selection, ref],
      );
    } else {
      this.host.select([ref]);
    }
  }

  private finishBox(box: { start: SketchPoint; current: SketchPoint }, additive: boolean) {
    const scene = this.host.scene();
    const minX = Math.min(box.start.x, box.current.x);
    const maxX = Math.max(box.start.x, box.current.x);
    const minY = Math.min(box.start.y, box.current.y);
    const maxY = Math.max(box.start.y, box.current.y);
    // Left-to-right selects what is fully inside; right-to-left also takes what it touches.
    const crossing = box.current.x < box.start.x;
    const inside = (point: SketchPoint) =>
      point.x >= minX && point.x <= maxX && point.y >= minY && point.y <= maxY;
    const picked: EntityId[] = [];
    for (const entity of scene.entities) {
      const samples = sampleEntity(entity);
      const hit = crossing
        ? samples.some(inside) || crossesBox(entity, { maxX, maxY, minX, minY })
        : samples.every(inside);
      if (hit) picked.push(entity.id);
    }
    const refs: SelectionRef[] = picked.map((entityId) => ({ entityId, kind: "entity" }));
    const selection = this.host.selection();
    this.host.select(
      additive
        ? [...selection, ...refs.filter((ref) => !selection.some((item) => sameRef(item, ref)))]
        : refs,
    );
  }

  overlay(): Overlay {
    if (this.box) {
      const { current, start } = this.box;
      const d = `M ${start.x} ${start.y} L ${current.x} ${start.y} L ${current.x} ${current.y} L ${start.x} ${current.y} Z`;
      return { paths: [{ d, fill: true, style: current.x < start.x ? "ghost" : "accent" }] };
    }
    const command = this.moveCommand();
    if (!command) return {};
    const preview = this.host.preview(command);
    this.held = preview.status !== "committed";
    return preview.status === "committed" ? { previewDocument: preview } : {};
  }

  escape() {
    if (this.drag || this.box) {
      this.drag = null;
      this.box = null;
      this.press = null;
      return true;
    }
    if (this.host.selection().length > 0) {
      this.host.select([]);
      return true;
    }
    return false;
  }
}

function sampleEntity(entity: ReturnType<ToolHost["scene"]>["entities"][number]): SketchPoint[] {
  switch (entity.kind) {
    case "line":
      return [entity.start, entity.end];
    case "circle":
      return [0, 1, 2, 3].map((quarter) => ({
        x: entity.center.x + Math.cos((quarter * Math.PI) / 2) * entity.radius,
        y: entity.center.y + Math.sin((quarter * Math.PI) / 2) * entity.radius,
      }));
    case "ellipse":
      return [
        { x: entity.center.x + entity.radiusX, y: entity.center.y },
        { x: entity.center.x - entity.radiusX, y: entity.center.y },
        { x: entity.center.x, y: entity.center.y + entity.radiusY },
        { x: entity.center.x, y: entity.center.y - entity.radiusY },
      ];
    case "arc":
      return [entity.start, entity.end];
    case "bezier":
      return [entity.start, entity.control1, entity.control2, entity.end];
  }
}

function crossesBox(
  entity: ReturnType<ToolHost["scene"]>["entities"][number],
  box: { minX: number; minY: number; maxX: number; maxY: number },
) {
  const center = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
  const nearest = nearestOnEntity(center, entity);
  const p = nearest.point;
  return p.x >= box.minX && p.x <= box.maxX && p.y >= box.minY && p.y <= box.maxY;
}

/** Move or copy the selected geometry from a base point to a target point. */
export class MoveTool extends Tool {
  readonly id: "move" | "copy";
  readonly title: string;
  private base: SketchPoint | null = null;
  private target: SketchPoint | null = null;
  private typed: { dx: number | null; dy: number | null } = { dx: null, dy: null };

  readonly copy: boolean;

  constructor(host: ToolHost, copy: boolean) {
    super(host);
    this.copy = copy;
    this.id = copy ? "copy" : "move";
    this.title = copy ? "Copy" : "Move";
  }

  private entityIds(): EntityId[] {
    return this.host.selection().flatMap((ref) => (ref.kind === "entity" ? [ref.entityId] : []));
  }

  prompt() {
    if (this.entityIds().length === 0)
      return `${this.title}: select geometry first (click, Shift-click)`;
    if (!this.base) return `${this.title}: pick the base point · Shift-click adds more`;
    return `${this.title}: pick the target point, or type the offset`;
  }

  anchor() {
    return this.base ?? undefined;
  }

  private destination(): SketchPoint | null {
    if (!this.base) return null;
    const target = this.target ?? this.base;
    return {
      x: this.typed.dx !== null ? this.base.x + this.typed.dx : target.x,
      y: this.typed.dy !== null ? this.base.y + this.typed.dy : target.y,
    };
  }

  fields(): HudField[] {
    const destination = this.destination();
    if (!this.base || !destination) return [];
    return [
      {
        key: "dx",
        label: "ΔX",
        locked: this.typed.dx !== null,
        unit: "",
        value: this.typed.dx ?? Number(formatNumber(destination.x - this.base.x)),
      },
      {
        key: "dy",
        label: "ΔY",
        locked: this.typed.dy !== null,
        unit: "",
        value: this.typed.dy ?? Number(formatNumber(destination.y - this.base.y)),
      },
    ];
  }

  setField(key: string, value: number | null) {
    if (key === "dx" || key === "dy") this.typed = { ...this.typed, [key]: value };
  }

  private command(): CoreCommand | null {
    const destination = this.destination();
    const entityIds = this.entityIds();
    if (!this.base || !destination || entityIds.length === 0) return null;
    return this.copy
      ? {
          payload: { basePoint: this.base, entityIds, targetPoint: destination },
          type: "copyEntities",
        }
      : {
          payload: {
            basePoint: this.base,
            selection: entityIds.map((entityId) => ({ entityId, kind: "entity" as const })),
            targetPoint: destination,
          },
          type: "moveSelection",
        };
  }

  move(pointer: Pointer) {
    this.target = pointer.snap.point;
  }

  down(pointer: Pointer) {
    const hit = pointer.hit;
    // Before the base point, a click (or Shift-click) on geometry adds it to what moves.
    if (!this.base && hit?.kind === "entity" && (this.entityIds().length === 0 || pointer.shift)) {
      const selection = this.host.selection();
      const picked = selection.some(
        (ref) => ref.kind === "entity" && ref.entityId === hit.entityId,
      );
      this.host.select(
        picked
          ? selection.filter((ref) => !(ref.kind === "entity" && ref.entityId === hit.entityId))
          : [...selection, { entityId: hit.entityId, kind: "entity" }],
      );
      return;
    }
    if (this.entityIds().length === 0) return;
    if (!this.base) {
      this.base = pointer.snap.point;
      return;
    }
    this.target = pointer.snap.point;
    this.apply();
  }

  commit() {
    if (!this.base || (this.typed.dx === null && this.typed.dy === null)) return false;
    this.apply();
    return true;
  }

  private apply() {
    const command = this.command();
    if (!command) return;
    const result: CoreResult = this.host.run(command, this.title);
    this.base = null;
    this.typed = { dx: null, dy: null };
    if (result.status === "committed" && !this.copy) this.host.exit();
  }

  overlay(): Overlay {
    const command = this.command();
    const destination = this.destination();
    if (!command || !this.base || !destination) return { highlight: this.entityIds() };
    const preview = this.host.preview(command);
    return {
      lines: [{ a: this.base, b: destination, style: "ghost" }],
      markers: [{ at: this.base, style: "accent" }],
      ...(preview.status === "committed" ? { previewDocument: preview } : {}),
    };
  }

  escape() {
    if (this.base) {
      this.base = null;
      this.typed = { dx: null, dy: null };
      return true;
    }
    return false;
  }
}

/**
 * Rotate or scale the selected geometry about a base point. After the base,
 * type the angle or factor (Enter), or click a reference point and then the
 * target, as in AutoCAD's Reference option.
 */
export class TransformTool extends Tool {
  readonly id: "rotate" | "scale";
  readonly title: string;
  private base: SketchPoint | null = null;
  private reference: SketchPoint | null = null;
  private pointerAt: SketchPoint | null = null;
  private typed: number | null = null;

  constructor(host: ToolHost, kind: "rotate" | "scale") {
    super(host);
    this.id = kind;
    this.title = kind === "rotate" ? "Rotate" : "Scale";
  }

  private entityIds(): EntityId[] {
    return this.host.selection().flatMap((ref) => (ref.kind === "entity" ? [ref.entityId] : []));
  }

  prompt() {
    if (this.entityIds().length === 0) return `${this.title}: click what to ${this.id}`;
    if (!this.base) return `${this.title}: pick the base point · Shift-click adds more`;
    const value = this.id === "rotate" ? "angle in degrees" : "factor";
    if (!this.reference) return `Type the ${value} (Enter), or pick a reference point`;
    return `Pick the target, or type the ${value} (Enter)`;
  }

  anchor() {
    return this.base ?? undefined;
  }

  /** Rotation in model radians, or the scale factor, from typing or the pointer. */
  private amount(): number | null {
    if (this.typed !== null) return this.id === "rotate" ? -radians(this.typed) : this.typed;
    if (!this.base || !this.reference || !this.pointerAt) return null;
    if (this.id === "rotate")
      return angleOf(this.base, this.pointerAt) - angleOf(this.base, this.reference);
    const from = dist(this.base, this.reference);
    return from > 1e-9 ? dist(this.base, this.pointerAt) / from : null;
  }

  fields(): HudField[] {
    if (!this.base) return [];
    const amount = this.amount();
    if (this.id === "rotate")
      return [
        {
          key: "angle",
          label: "Angle",
          locked: this.typed !== null,
          unit: "°",
          // Counter-clockwise on screen reads positive, like every typed angle.
          value: this.typed ?? (amount === null ? null : Number(formatNumber(degrees(-amount), 2))),
        },
      ];
    return [
      {
        key: "factor",
        label: "Factor",
        locked: this.typed !== null,
        unit: "",
        value: this.typed ?? (amount === null ? null : Number(formatNumber(amount, 4))),
      },
    ];
  }

  setField(key: string, value: number | null) {
    if (key === "angle" || key === "factor") this.typed = value;
  }

  private command(): CoreCommand | null {
    const amount = this.amount();
    const entityIds = this.entityIds();
    if (!this.base || amount === null || entityIds.length === 0) return null;
    if (this.id === "rotate")
      return {
        payload: { angleRadians: amount, basePoint: this.base, entityIds },
        type: "rotateEntities",
      };
    if (!(amount > 0)) return null;
    return { payload: { basePoint: this.base, entityIds, factor: amount }, type: "scaleEntities" };
  }

  move(pointer: Pointer) {
    this.pointerAt = pointer.snap.point;
  }

  down(pointer: Pointer) {
    const hit = pointer.hit;
    if (!this.base && hit?.kind === "entity" && (this.entityIds().length === 0 || pointer.shift)) {
      const selection = this.host.selection();
      const picked = selection.some(
        (ref) => ref.kind === "entity" && ref.entityId === hit.entityId,
      );
      this.host.select(
        picked
          ? selection.filter((ref) => !(ref.kind === "entity" && ref.entityId === hit.entityId))
          : [...selection, { entityId: hit.entityId, kind: "entity" }],
      );
      return;
    }
    if (this.entityIds().length === 0) return;
    if (!this.base) this.base = pointer.snap.point;
    else if (!this.reference) {
      if (dist(pointer.snap.point, this.base) > 1e-9) this.reference = pointer.snap.point;
    } else {
      this.pointerAt = pointer.snap.point;
      this.apply();
    }
  }

  typePoint(point: SketchPoint) {
    if (this.entityIds().length === 0) return false;
    if (!this.base) this.base = point;
    else if (!this.reference) this.reference = point;
    else {
      this.pointerAt = point;
      this.apply();
    }
    return true;
  }

  commit() {
    if (!this.base || this.typed === null) return false;
    this.apply();
    return true;
  }

  private apply() {
    const command = this.command();
    if (!command) {
      this.host.say(this.id === "scale" ? "Scale needs a factor above 0" : "Pick an angle", "warn");
      return;
    }
    // Horizontal and vertical relations on what turns would hold it still; they go, in
    // the same undo step, and the message says so.
    const blocking = this.id === "rotate" ? this.axisRelations() : [];
    const result = blocking.length
      ? this.host.runAll(
          [
            () => ({
              payload: {
                selection: blocking.map((constraintId) => ({
                  constraintId,
                  kind: "constraint" as const,
                })),
              },
              type: "deleteSelection",
            }),
            () => command,
          ],
          this.title,
        )
      : this.host.run(command, this.title);
    if (result?.status === "rejected") this.host.say(result.message, "warn");
    else if (result?.status === "committed" && blocking.length)
      this.host.say(
        `Rotated. ${blocking.length} horizontal or vertical relation${blocking.length === 1 ? "" : "s"} no longer held and ${blocking.length === 1 ? "was" : "were"} removed.`,
        "info",
      );
    this.base = null;
    this.reference = null;
    this.typed = null;
    if (result?.status === "committed") this.host.exit();
  }

  /** Horizontal and vertical relations on the selected edges, which a turn breaks. */
  private axisRelations() {
    const selected = new Set<string>(this.entityIds());
    return this.host
      .scene()
      .doc.sketch.constraints.filter(
        (constraint) =>
          (constraint.type === "horizontal" || constraint.type === "vertical") &&
          constraint.targets.some(
            (target) => target.kind === "entity" && selected.has(target.entityId),
          ),
      )
      .map((constraint) => constraint.id);
  }

  escape() {
    if (this.reference) {
      this.reference = null;
      return true;
    }
    if (this.base) {
      this.base = null;
      this.typed = null;
      return true;
    }
    return false;
  }

  overlay(): Overlay {
    const command = this.command();
    if (!this.base) return { highlight: this.entityIds() };
    const markers = [{ at: this.base, style: "accent" as const }];
    const lines = this.reference
      ? [
          { a: this.base, b: this.reference, style: "ghost" as const },
          ...(this.pointerAt ? [{ a: this.base, b: this.pointerAt, style: "ghost" as const }] : []),
        ]
      : [];
    if (!command) return { highlight: this.entityIds(), lines, markers };
    const preview = this.host.preview(command);
    return {
      lines,
      markers,
      ...(preview.status === "committed" ? { previewDocument: preview } : {}),
    };
  }
}
