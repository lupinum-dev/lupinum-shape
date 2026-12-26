import type { CoreCommand, CoreResult } from "@lupinum/shape";
import {
  getDimension,
  getConstraint,
  type EntityId,
  type PointId,
  type RegionId,
  type SketchPoint,
  type SketchRegion,
} from "@lupinum/shape/model";
import { cross, dist, formatNumber, sub } from "../geometry";
import { planDimension } from "../dimensions";
import {
  entityName,
  relationAccepts,
  relationArity,
  joinSteps,
  openEnds,
  overlappingOpenEnd,
  relationCommand,
  relationInfo,
  relationPrompt,
  type Pick,
  type RelationKind,
} from "../relations";
import { cornerPoints } from "../corners";
import {
  loopContains,
  loopsCross,
  loopSeed,
  loopsMeet,
  type ClosedLoop,
  type Scene,
} from "../scene";
import { rebuildRegions } from "@lupinum/shape/geometry";
import {
  createdDimensionIds,
  createdEntityIds,
  Tool,
  type HudField,
  type Overlay,
  type Pointer,
  type ToolHost,
} from "./types";

function pickOf(pointer: Pointer): Pick | null {
  const hit = pointer.hit;
  if (!hit) return null;
  if (hit.kind === "point") return { kind: "point", pointId: hit.pointId };
  if (hit.kind === "entity") return { entityId: hit.entityId, kind: "entity" };
  return null;
}

function pickHighlights(picks: readonly Pick[]) {
  return {
    highlight: picks.flatMap((pick) => (pick.kind === "entity" ? [pick.entityId] : [])),
    highlightPoints: picks.flatMap((pick) => (pick.kind === "point" ? [pick.pointId] : [])),
  };
}

function committed(
  result: CoreResult | undefined,
): result is Extract<CoreResult, { status: "committed" }> {
  return result?.status === "committed";
}

/** Smart dimension: pick one or two things, then place the value. */
export class DimensionTool extends Tool {
  readonly id = "dimension" as const;
  readonly title = "Dimension";
  private picks: Pick[] = [];
  private pointerAt: SketchPoint | null = null;
  private hover: Pick | null = null;

  constructor(host: ToolHost) {
    super(host);
    // What was selected first is what gets measured.
    this.picks = host
      .selection()
      .flatMap((ref): Pick[] =>
        ref.kind === "entity"
          ? [{ entityId: ref.entityId, kind: "entity" }]
          : ref.kind === "point"
            ? [{ kind: "point", pointId: ref.pointId }]
            : [],
      )
      .slice(0, 2);
  }

  prompt() {
    if (this.picks.length === 0) return "Pick an edge, circle or point to measure";
    if (this.picks.length === 1)
      return "Pick a second item, or click empty space to place this one's size";
    return "Click to place the dimension";
  }

  snaps() {
    return false;
  }

  move(pointer: Pointer) {
    this.pointerAt = pointer.world;
    this.hover = pickOf(pointer);
  }

  down(pointer: Pointer) {
    const hit = pointer.hit;
    if (hit?.kind === "dimension" && this.picks.length === 0) {
      this.host.editDimension(hit.dimensionId);
      return;
    }
    const pick = pickOf(pointer);
    if (pick && this.picks.length < 2 && !this.picks.some((existing) => samePick(existing, pick))) {
      this.picks.push(pick);
      return;
    }
    if (this.picks.length === 0) return;
    this.place(pointer.world);
  }

  private place(at: SketchPoint) {
    const plan = planDimension(this.host.scene(), this.picks, at);
    this.picks = [];
    if (!plan.ok) {
      this.host.say(plan.reason, "warn");
      return;
    }
    const result = this.host.run(plan.command, plan.kind);
    if (!committed(result)) return;
    const [dimensionId] = createdDimensionIds(result);
    if (!dimensionId) return;
    this.host.placeDimension(dimensionId, at);
    const dimension = getDimension(result.after.sketch, dimensionId);
    const constraint = dimension
      ? getConstraint(result.after.sketch, dimension.constraintId)
      : undefined;
    if (constraint && "mode" in constraint && constraint.mode === "reference") {
      this.host.say(
        "Already defined by other rules. Added as a reference value, shown in parentheses.",
        "info",
      );
      return;
    }
    this.host.editDimension(dimensionId);
  }

  overlay(): Overlay {
    const base = pickHighlights(this.hover ? [...this.picks, this.hover] : this.picks);
    if (this.picks.length === 0 || !this.pointerAt) return base;
    const plan = planDimension(this.host.scene(), this.picks, this.pointerAt);
    if (!plan.ok) return { ...base, labels: [{ at: this.pointerAt, text: plan.reason }] };
    const preview = this.host.preview(plan.command);
    if (!committed(preview))
      return {
        ...base,
        labels: [
          { at: this.pointerAt, text: preview.status === "rejected" ? preview.message : plan.kind },
        ],
      };
    return { ...base, labels: [{ at: this.pointerAt, text: plan.kind }], previewDocument: preview };
  }

  escape() {
    if (this.picks.length > 0) {
      this.picks = [];
      return true;
    }
    return false;
  }
}

/** Command-first relation: pick the targets, the relation applies, the tool stays armed. */
export class RelationTool extends Tool {
  readonly id = "relation" as const;
  readonly title: string;
  private picks: Pick[] = [];
  private hover: Pick | null = null;

  readonly kind: RelationKind;

  constructor(host: ToolHost, kind: RelationKind) {
    super(host);
    this.kind = kind;
    this.title = relationInfo[kind].label;
  }

  prompt() {
    return `${this.title}: ${relationPrompt(this.kind, this.picks)}`;
  }

  snaps() {
    return false;
  }

  move(pointer: Pointer) {
    const pick = pickOf(pointer);
    this.hover = pick && relationAccepts(this.kind, this.host.scene(), pick) ? pick : null;
  }

  down(pointer: Pointer) {
    const pick = pickOf(pointer);
    if (!pick) return;
    const scene = this.host.scene();
    if (!relationAccepts(this.kind, scene, pick)) {
      this.host.say(
        `${this.title} does not apply to that. ${relationPrompt(this.kind, this.picks)}.`,
        "warn",
      );
      return;
    }
    if (this.picks.some((existing) => samePick(existing, pick))) return;
    // Two open ends on one spot: one pick joins them, as they cannot be told apart.
    const overlap =
      this.kind === "coincident" && pick.kind === "point" && this.picks.length === 0
        ? overlappingOpenEnd(scene, pick.pointId)
        : null;
    if (overlap && pick.kind === "point") {
      this.join(pick.pointId, overlap);
      return;
    }
    this.picks.push(pick);
    if (this.picks.length < relationArity(this.kind)) return;
    const [first, second] = this.picks;
    if (this.kind === "coincident" && first?.kind === "point" && second?.kind === "point") {
      this.picks = [];
      if (this.join(first.pointId, second.pointId)) return;
      this.picks = [first, second];
    }
    const command = relationCommand(this.kind, scene, this.picks);
    const picks = this.picks;
    this.picks = [];
    if (!command) {
      this.host.say(
        this.kind === "tangent" || this.kind === "smooth"
          ? `${this.title} needs two curves that share an end point. Join them first.`
          : `${this.title} cannot combine those picks.`,
        "warn",
      );
      return;
    }
    const result = this.host.run(command, this.title);
    if (committed(result)) {
      const names = picks
        .flatMap((pick) =>
          pick.kind === "entity" ? [entityName(scene.entityById.get(pick.entityId), scene)] : [],
        )
        .join(" and ");
      this.host.say(`${this.title}${names ? `: ${names}` : ""}`, "success");
    }
  }

  /** Merges two open ends into one point; false when they are not both open ends. */
  private join(first: PointId, second: PointId) {
    const steps = joinSteps(this.host.scene(), first, second);
    if (!steps) return false;
    const result = this.host.runAll(steps, "Join");
    if (result?.status === "committed") this.host.say("Joined into one point", "success");
    return true;
  }

  overlay(): Overlay {
    return pickHighlights(this.hover ? [...this.picks, this.hover] : this.picks);
  }

  escape() {
    if (this.picks.length > 0) {
      this.picks = [];
      return true;
    }
    return false;
  }
}

/** Trim (click the piece to remove) and Extend (click the end to lengthen). Shift swaps. */
export class TrimTool extends Tool {
  readonly id: "trim" | "extend";
  readonly title: string;
  private hover: { entityId: EntityId; parameter: number } | null = null;
  private swapped = false;

  readonly mode: "trim" | "extend";

  constructor(host: ToolHost, mode: "trim" | "extend") {
    super(host);
    this.mode = mode;
    this.id = mode;
    this.title = mode === "trim" ? "Trim" : "Extend";
  }

  private operation() {
    return (this.mode === "trim") !== this.swapped ? "trim" : "extend";
  }

  prompt() {
    return this.operation() === "trim"
      ? "Click the piece of a line to cut away · Shift extends instead"
      : "Click near the end of a line to extend it · Shift trims instead";
  }

  snaps() {
    return false;
  }

  private command(): CoreCommand | null {
    if (!this.hover) return null;
    return {
      payload: {
        operation: this.operation(),
        pickParameter: this.hover.parameter,
        targetEntityId: this.hover.entityId,
      },
      type: "modifyLine",
    };
  }

  move(pointer: Pointer) {
    this.swapped = pointer.shift;
    const hit = pointer.hit;
    const entity =
      hit?.kind === "entity" ? this.host.scene().entityById.get(hit.entityId) : undefined;
    this.hover =
      hit?.kind === "entity" && entity?.kind === "line"
        ? { entityId: hit.entityId, parameter: hit.parameter }
        : null;
  }

  down(pointer: Pointer) {
    this.move(pointer);
    const command = this.command();
    if (!command) return;
    this.host.run(command, this.operation() === "trim" ? "Trim" : "Extend");
  }

  overlay(): Overlay {
    const command = this.command();
    if (!command || !this.hover) return {};
    const preview = this.host.preview(command);
    if (!committed(preview)) {
      return {
        highlight: [this.hover.entityId],
        labels: [
          {
            at: this.labelAt(),
            text: preview.status === "rejected" ? preview.message : "Nothing to change here",
          },
        ],
      };
    }
    return {
      previewDocument: preview,
      ...(this.operation() === "trim" ? { danger: [this.hover.entityId] } : {}),
    };
  }

  private labelAt(): SketchPoint {
    const entity = this.hover ? this.host.scene().entityById.get(this.hover.entityId) : undefined;
    if (entity?.kind !== "line" || !this.hover) return { x: 0, y: 0 };
    return {
      x: entity.start.x + (entity.end.x - entity.start.x) * this.hover.parameter,
      y: entity.start.y + (entity.end.y - entity.start.y) * this.hover.parameter,
    };
  }

  cursor() {
    return this.operation() === "trim" ? "cell" : "crosshair";
  }
}

export class SplitTool extends Tool {
  readonly id = "split" as const;
  readonly title = "Split";
  private hover: { entityId: EntityId; parameter: number; point: SketchPoint } | null = null;

  prompt() {
    return "Click a line where it should break into two";
  }

  move(pointer: Pointer) {
    const hit = pointer.hit;
    const entity =
      hit?.kind === "entity" ? this.host.scene().entityById.get(hit.entityId) : undefined;
    if (hit?.kind !== "entity" || entity?.kind !== "line") {
      this.hover = null;
      return;
    }
    // Respect a midpoint or intersection snap on the same line.
    const snapPoint = pointer.snap.kind !== "free" ? pointer.snap.point : hit.point;
    const length = dist(entity.start, entity.end);
    const parameter =
      length === 0
        ? hit.parameter
        : ((snapPoint.x - entity.start.x) * (entity.end.x - entity.start.x) +
            (snapPoint.y - entity.start.y) * (entity.end.y - entity.start.y)) /
          (length * length);
    this.hover = { entityId: hit.entityId, parameter, point: snapPoint };
  }

  down(pointer: Pointer) {
    this.move(pointer);
    if (!this.hover) return;
    this.host.run(
      {
        payload: { entityId: this.hover.entityId, parameter: this.hover.parameter },
        type: "splitEdge",
      },
      "Split",
    );
  }

  overlay(): Overlay {
    if (!this.hover) return {};
    return {
      highlight: [this.hover.entityId],
      markers: [{ at: this.hover.point, style: "danger" }],
    };
  }
}

/**
 * Rounds the corner where two straight edges meet with the remembered radius.
 * The corner stays a point; sizes that measure to it keep working.
 */
export class FilletTool extends Tool {
  readonly id = "fillet" as const;
  readonly title = "Fillet";
  private corner: PointId | null = null;

  prompt() {
    return `Click a corner to round it · radius ${formatNumber(this.host.memory.filletRadius)} (type to change)`;
  }

  snaps() {
    return false;
  }

  fields(): HudField[] {
    return [
      {
        key: "radius",
        label: "Radius",
        locked: true,
        unit: "",
        value: this.host.memory.filletRadius,
      },
    ];
  }

  setField(key: string, value: number | null) {
    if (key === "radius" && value !== null && value > 0) this.host.memory.filletRadius = value;
  }

  commit() {
    this.host.say(
      `Fillet radius ${formatNumber(this.host.memory.filletRadius)}. Click a corner.`,
      "info",
    );
    return true;
  }

  private cornerAt(pointer: Pointer): PointId | null {
    const scene = this.host.scene();
    const corners = new Set(cornerPoints(scene));
    // A click on a rounded corner hits its point.
    if (pointer.hit?.kind === "point" && corners.has(pointer.hit.pointId))
      return pointer.hit.pointId;
    const reach = 16 * this.host.unitsPerPixel();
    let best: { pointId: PointId; distance: number } | null = null;
    for (const pointId of corners) {
      const point = scene.points.get(pointId);
      if (!point) continue;
      const distance = dist(point, pointer.world);
      if (distance <= reach && (!best || distance < best.distance)) best = { distance, pointId };
    }
    return best?.pointId ?? null;
  }

  private command(): CoreCommand | null {
    return this.corner
      ? {
          payload: { expression: String(this.host.memory.filletRadius), pointIds: [this.corner] },
          type: "setCorners",
        }
      : null;
  }

  move(pointer: Pointer) {
    this.corner = this.cornerAt(pointer);
  }

  down(pointer: Pointer) {
    this.corner = this.cornerAt(pointer);
    const command = this.command();
    if (!command) {
      this.host.say("Click closer to a corner where two straight edges meet", "warn");
      return;
    }
    const result = this.host.run(command, "Round corner");
    if (committed(result))
      this.host.say(
        `Rounded with radius ${formatNumber(this.host.memory.filletRadius)}. Select it to change the radius, or type corner = ${formatNumber(this.host.memory.filletRadius)} to link corners.`,
        "success",
      );
  }

  overlay(): Overlay {
    const command = this.command();
    if (!command || !this.corner) return {};
    const preview = this.host.preview(command);
    const point = this.host.scene().points.get(this.corner);
    if (!committed(preview))
      return point
        ? {
            highlightPoints: [this.corner],
            labels: [{ at: point, text: preview.status === "rejected" ? preview.message : "" }],
          }
        : {};
    return { highlightPoints: [this.corner], previewDocument: preview };
  }
}

/** Offset a line, arc, circle or closed contour by the remembered distance; the side follows the pointer. */
export class OffsetTool extends Tool {
  readonly id = "offset" as const;
  readonly title = "Offset";
  private hover: { entityId: EntityId; side: "inward" | "outward" | "left" | "right" } | null =
    null;

  prompt() {
    return `Point at an edge, move to the side, click · distance ${formatNumber(this.host.memory.offsetDistance)} (type to change)`;
  }

  snaps() {
    return false;
  }

  fields(): HudField[] {
    return [
      {
        key: "distance",
        label: "Distance",
        locked: true,
        unit: "",
        value: this.host.memory.offsetDistance,
      },
    ];
  }

  setField(key: string, value: number | null) {
    if (key === "distance" && value !== null && value > 0) this.host.memory.offsetDistance = value;
  }

  commit() {
    this.host.say(
      `Offset distance ${formatNumber(this.host.memory.offsetDistance)}. Point at an edge.`,
      "info",
    );
    return true;
  }

  private sideFor(scene: Scene, entityId: EntityId, cursor: SketchPoint) {
    const loop = scene.loops.find((candidate) => candidate.entityIds.includes(entityId));
    if (loop) return loopContains(scene, loop, cursor) ? ("inward" as const) : ("outward" as const);
    const entity = scene.entityById.get(entityId);
    if (entity?.kind === "circle")
      return dist(cursor, entity.center) < entity.radius
        ? ("inward" as const)
        : ("outward" as const);
    if (entity?.kind === "arc")
      return dist(cursor, entity.center) < entity.radius
        ? ("inward" as const)
        : ("outward" as const);
    if (entity?.kind === "line")
      return cross(sub(entity.end, entity.start), sub(cursor, entity.start)) > 0
        ? ("left" as const)
        : ("right" as const);
    return "left" as const;
  }

  move(pointer: Pointer) {
    const hit = pointer.hit;
    const scene = this.host.scene();
    if (hit?.kind === "entity") {
      this.hover = {
        entityId: hit.entityId,
        side: this.sideFor(scene, hit.entityId, pointer.world),
      };
    } else if (this.hover) {
      this.hover = { ...this.hover, side: this.sideFor(scene, this.hover.entityId, pointer.world) };
    }
  }

  private command(): CoreCommand | null {
    return this.hover
      ? {
          payload: {
            distance: this.host.memory.offsetDistance,
            seedEntityId: this.hover.entityId,
            side: this.hover.side,
          },
          type: "offsetContour",
        }
      : null;
  }

  down(pointer: Pointer) {
    this.move(pointer);
    const command = this.command();
    if (!command) return;
    this.host.run(command, "Offset");
  }

  overlay(): Overlay {
    const command = this.command();
    if (!command || !this.hover) return {};
    const preview = this.host.preview(command);
    if (!committed(preview)) return { highlight: [this.hover.entityId] };
    return { highlight: [this.hover.entityId], previewDocument: preview };
  }

  escape() {
    if (this.hover) {
      this.hover = null;
      return true;
    }
    return false;
  }
}

/** Mirror the selection across a line. The copies stay mirrored. */
/**
 * Mirror: the selection across a line, kept symmetric (Linked) or as a free
 * copy; or, with Draw symmetric, every edge drawn from now on.
 */
export class MirrorTool extends Tool {
  readonly id = "mirror" as const;
  readonly title = "Mirror";
  private axisHover: EntityId | null = null;

  private get mode() {
    return this.host.memory.mirrorMode;
  }

  private sources(): EntityId[] {
    return this.host.selection().flatMap((ref) => (ref.kind === "entity" ? [ref.entityId] : []));
  }

  prompt() {
    if (this.mode === "symmetric")
      return "Click a line to draw symmetric across, or empty space for a vertical axis (Shift: horizontal)";
    const count = this.sources().length;
    return count === 0
      ? "Click what to mirror, then the mirror line"
      : `Click the mirror line for ${count} item${count === 1 ? "" : "s"} · Shift-click adds`;
  }

  options() {
    return [
      {
        choices: [
          {
            hint: "Both sides stay symmetric when you edit either one",
            label: "Linked",
            value: "linked",
          },
          { hint: "An independent copy", label: "Copy", value: "copy" },
          {
            hint: "Draw half: every new edge gets its mirror image",
            label: "Draw symmetric",
            value: "symmetric",
          },
        ],
        key: "mode",
        label: "Mirror",
        value: this.mode,
      },
    ] as const;
  }

  setOption(key: string, value: string) {
    if (key === "mode" && (value === "linked" || value === "copy" || value === "symmetric"))
      this.host.memory.mirrorMode = value;
  }

  snaps() {
    return false;
  }

  move(pointer: Pointer) {
    const hit = pointer.hit;
    const entity =
      hit?.kind === "entity" ? this.host.scene().entityById.get(hit.entityId) : undefined;
    const axisWanted = this.mode === "symmetric" || (this.sources().length > 0 && !pointer.shift);
    this.axisHover =
      axisWanted && entity?.kind === "line" && !this.sources().includes(entity.id)
        ? entity.id
        : null;
  }

  down(pointer: Pointer) {
    const hit = pointer.hit;
    if (this.mode === "symmetric") {
      const axis = this.axisHover ?? this.placeAxis(pointer);
      if (!axis) return;
      this.host.drawSymmetric(axis);
      this.host.exit();
      return;
    }
    const sources = this.sources();
    if (sources.length > 0 && this.axisHover) {
      const axis = this.host.scene().entityById.get(this.axisHover);
      const linked = this.mode === "linked";
      const result = this.host.run(
        {
          payload: { axisEntityId: this.axisHover, linked, sourceEntityIds: sources },
          type: "mirrorEntities",
        },
        "Mirror",
      );
      if (committed(result)) {
        this.host.say(
          linked
            ? `Mirrored. Both sides stay symmetric when you edit either one.${axis && !axis.construction ? " The mirror line is now construction." : ""}`
            : "Mirrored as an independent copy.",
          "success",
        );
        this.host.select([]);
      }
      return;
    }
    if (hit?.kind === "entity") {
      const selection = this.host.selection();
      const exists = selection.some(
        (ref) => ref.kind === "entity" && ref.entityId === hit.entityId,
      );
      this.host.select(
        exists
          ? selection.filter((ref) => !(ref.kind === "entity" && ref.entityId === hit.entityId))
          : [...selection, { entityId: hit.entityId, kind: "entity" }],
      );
    }
  }

  /** A construction guide through the pointer, vertical (or horizontal with Shift), as the axis. */
  private placeAxis(pointer: Pointer): EntityId | null {
    const at = pointer.snap.point;
    const start = pointer.snap.pointId
      ? { kind: "existing" as const, pointId: pointer.snap.pointId }
      : { kind: "new" as const, point: at };
    const end = pointer.shift ? { x: at.x + 100, y: at.y } : { x: at.x, y: at.y + 100 };
    const result = this.host.run(
      {
        payload: {
          construction: true,
          end: { kind: "new", point: end },
          infinite: true,
          inferredConstraintType: pointer.shift ? "horizontal" : "vertical",
          start,
        },
        type: "createLine",
      },
      "Mirror axis",
    );
    return createdEntityIds(result)[0] ?? null;
  }

  overlay(): Overlay {
    const sources = this.sources();
    if (!this.axisHover) return { highlight: sources };
    if (this.mode === "symmetric") return { highlight: [this.axisHover] };
    const preview = this.host.preview({
      payload: {
        axisEntityId: this.axisHover,
        linked: this.mode === "linked",
        sourceEntityIds: sources,
      },
      type: "mirrorEntities",
    });
    return {
      highlight: [this.axisHover],
      ...(committed(preview) ? { previewDocument: preview } : {}),
    };
  }
}

/** Stroke: click an edge to give its whole path a width. The edges stay its centerline. */
export class StrokeTool extends Tool {
  readonly id = "stroke" as const;
  readonly title = "Stroke";
  private hover: EntityId | null = null;

  prompt() {
    return `Click an edge to stroke its path · width ${formatNumber(this.host.memory.strokeWidth)} (type to change)`;
  }

  fields(): HudField[] {
    return [
      { key: "width", label: "Width", locked: true, unit: "", value: this.host.memory.strokeWidth },
    ];
  }

  setField(key: string, value: number | null) {
    if (key === "width" && value !== null && value > 0) this.host.memory.strokeWidth = value;
  }

  snaps() {
    return false;
  }

  move(pointer: Pointer) {
    const hit = pointer.hit;
    this.hover = hit?.kind === "entity" ? hit.entityId : null;
  }

  down() {
    if (!this.hover) {
      this.host.say("Click an edge of the path to stroke", "warn");
      return;
    }
    const stroked = this.host
      .scene()
      .strokes.some(({ path }) => path.entityIds.includes(this.hover!));
    if (stroked) {
      this.host.say("This path is stroked already. Select it to change the width.", "info");
      return;
    }
    this.host.stroke([this.hover]);
    // Selected, the stroke's width, ends and corners show in the Inspector right away.
    this.host.select([{ entityId: this.hover, kind: "entity" }]);
  }

  overlay(): Overlay {
    return this.hover ? { highlight: [this.hover] } : {};
  }
}

/** Fill a closed shape; click a filled shape to clear it. Inner loops become holes. */
export class FillTool extends Tool {
  readonly id = "fill" as const;
  readonly title = "Fill";
  private hover: {
    outer: ClosedLoop;
    holes: ClosedLoop[];
    /** Outlines cross here: fill the area inside these loops and outside those. */
    area: { inside: ClosedLoop[]; outside: ClosedLoop[]; d: string | null } | null;
  } | null = null;
  private hoverRegion: string | null = null;
  /** The fill this tool made last; Shift-click grows it. */
  private lastRegion: RegionId | null = null;

  prompt() {
    return "Click inside a closed shape to fill it · Shift-click to add an area to the last fill · click a fill to clear it";
  }

  snaps() {
    return false;
  }

  cursor() {
    return "pointer";
  }

  move(pointer: Pointer) {
    const scene = this.host.scene();
    this.hoverRegion = pointer.hit?.kind === "region" ? pointer.hit.regionId : null;
    const containing = scene.loops
      .filter((loop) => loopContains(scene, loop, pointer.world))
      .sort((a, b) => a.area - b.area);
    const outer = containing[0];
    if (!outer) {
      this.hover = null;
      return;
    }
    const inner = scene.loops.filter(
      (loop) =>
        loop !== outer &&
        loop.area < outer.area &&
        !loopsMeet(loop, outer) &&
        sampleInside(scene, outer, loop) &&
        !containing.includes(loop),
    );
    // Only direct children: drop loops nested inside another inner loop.
    const holes = inner.filter(
      (loop) =>
        !inner.some(
          (other) => other !== loop && other.area > loop.area && sampleInside(scene, other, loop),
        ),
    );
    // Outlines that cross the clicked one turn the fill into an area: inside
    // every crossing loop around the click, outside the rest (and the holes).
    const crossing = scene.loops.filter((loop) => loop !== outer && loopsCross(scene, outer, loop));
    if (crossing.length === 0) {
      this.hover = { area: null, holes, outer };
      return;
    }
    const inside = [outer, ...crossing.filter((loop) => containing.includes(loop))];
    const outside = [...crossing.filter((loop) => !containing.includes(loop)), ...holes];
    const preview = this.host.preview(this.command(scene, inside, outside));
    const before = new Set(scene.doc.sketch.regions.map((region) => region.id));
    const d =
      preview.status === "committed"
        ? (rebuildRegions(preview.after.sketch).regions.find((region) => !before.has(region.id))
            ?.d ?? null)
        : null;
    this.hover = { area: { d, inside, outside }, holes, outer };
  }

  private clause(scene: Scene, inside: ClosedLoop[], outside: ClosedLoop[]) {
    const seed = (loop: ClosedLoop) => {
      const { direction, entityId } = loopSeed(scene, loop);
      return direction ? { direction, entityId } : { entityId };
    };
    return { inside: inside.map(seed), outside: outside.map(seed) };
  }

  private command(scene: Scene, inside: ClosedLoop[], outside: ClosedLoop[]): CoreCommand {
    return {
      payload: {
        area: this.clause(scene, inside, outside),
        fill: "currentColor",
        fillRule: "evenodd",
      },
      type: "createRegion",
    };
  }

  down(pointer: Pointer) {
    this.move(pointer);
    if (pointer.shift && this.grow()) return;
    if (this.hoverRegion) {
      const regionId = this.hoverRegion;
      const region = this.host.scene().regions.find((candidate) => candidate.id === regionId);
      if (region) {
        this.host.run({ payload: { regionId: region.id }, type: "deleteRegion" }, "Clear fill");
        return;
      }
    }
    if (!this.hover) {
      const scene = this.host.scene();
      const open = openEnds(scene);
      const at = open[0] ? scene.points.get(open[0]) : undefined;
      this.host.say(
        at
          ? `That spot is not inside a closed shape. ${open.length} open ends, one at ${formatNumber(at.x)}, ${formatNumber(at.y)}: click a path's first point to close it, or join two ends with Coincident (•).`
          : "That spot is not inside a closed shape. Close the outline first.",
        "warn",
      );
      return;
    }
    const { area, holes, outer } = this.hover;
    const scene = this.host.scene();
    const before = new Set(scene.doc.sketch.regions.map((region) => region.id));
    const remember = () => {
      this.lastRegion =
        this.host.scene().doc.sketch.regions.find((region) => !before.has(region.id))?.id ?? null;
    };
    if (area) {
      const result = this.host.run(this.command(scene, area.inside, area.outside), "Fill");
      if (committed(result)) {
        remember();
        this.host.say("Filled the area where the outlines overlap.", "success");
      }
      return;
    }
    const seed = loopSeed(scene, outer);
    const result = this.host.run(
      {
        payload: {
          fill: "currentColor",
          fillRule: "evenodd",
          holeSeedEntityIds: holes.map((loop) => loopSeed(scene, loop).entityId),
          outerSeedEntityId: seed.entityId,
          ...(seed.direction ? { outerSeedDirection: seed.direction } : {}),
        },
        type: "createRegion",
      },
      "Fill",
    );
    if (committed(result)) remember();
    if (committed(result))
      this.host.say(
        holes.length > 0
          ? `Filled, with ${holes.length} hole${holes.length === 1 ? "" : "s"}.`
          : "Filled.",
        "success",
      );
  }

  /**
   * Adds the area under the pointer to the last fill, so a shape built from
   * overlapping parts fills as one, with one outline. False when there is
   * nothing to grow.
   */
  private grow(): boolean {
    const scene = this.host.scene();
    const record = scene.doc.sketch.regions.find((region) => region.id === this.lastRegion);
    if (!record || !this.hover) return false;
    if (this.hoverRegion) {
      this.host.say("That area is already filled", "info");
      return true;
    }
    const { area, holes, outer } = this.hover;
    const clause = area
      ? this.clause(scene, area.inside, area.outside)
      : this.clause(scene, [outer], holes);
    // A classic fill becomes an area: its outline and holes are the first clause.
    const base: NonNullable<SketchRegion["area"]> = record.area ?? {
      inside: [
        record.outerSeedDirection
          ? { direction: record.outerSeedDirection, entityId: record.outerSeedEntityId }
          : { entityId: record.outerSeedEntityId },
      ],
      outside: record.holeSeedEntityIds.map((entityId) => ({ entityId })),
    };
    const result = this.host.run(
      {
        payload: {
          area: { ...base, alternatives: [...(base.alternatives ?? []), clause] },
          fill: record.fill,
          fillRule: "evenodd",
          holeSeedEntityIds: [...record.holeSeedEntityIds],
          outerSeedEntityId: record.outerSeedEntityId,
          regionId: record.id,
        },
        type: "setRegionIntent",
      },
      "Add to fill",
    );
    if (committed(result)) this.host.say("Added to the fill: one shape, one outline.", "success");
    return true;
  }

  overlay(): Overlay {
    if (this.hoverRegion || !this.hover) return {};
    const d = this.hover.area
      ? this.hover.area.d
      : [this.hover.outer.d, ...this.hover.holes.map((loop) => loop.d)].join(" ");
    if (!d) return {};
    return { paths: [{ d, fill: true, style: "accent" }] };
  }
}

function sampleInside(scene: Scene, outer: ClosedLoop, inner: ClosedLoop) {
  const entity = scene.entityById.get(inner.entityIds[0]!);
  if (!entity) return false;
  const probe =
    entity.kind === "line"
      ? entity.start
      : entity.kind === "bezier"
        ? entity.start
        : entity.kind === "arc"
          ? entity.start
          : { x: entity.center.x + ("radius" in entity ? entity.radius : 0), y: entity.center.y };
  return loopContains(scene, outer, probe);
}

function samePick(first: Pick, second: Pick) {
  return first.kind === "point"
    ? second.kind === "point" && second.pointId === first.pointId
    : second.kind === "entity" && second.entityId === first.entityId;
}
