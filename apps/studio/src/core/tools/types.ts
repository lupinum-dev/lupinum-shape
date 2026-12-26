import type { CoreCommand, CoreResult } from "@lupinum/shape";
import type {
  DimensionId,
  EntityId,
  PointId,
  RegionId,
  SelectionRef,
  SketchPoint,
} from "@lupinum/shape/model";
import type { ScreenPoint } from "../camera";
import type { Scene } from "../scene";
import type { Snap } from "../snapping";

export type ToolId =
  | "select"
  | "line"
  | "pen"
  | "rectangle"
  | "circle"
  | "arc"
  | "helper"
  | "golden"
  | "note"
  | "dimension"
  | "relation"
  | "trim"
  | "extend"
  | "split"
  | "fillet"
  | "offset"
  | "mirror"
  | "move"
  | "copy"
  | "rotate"
  | "scale"
  | "fill"
  | "stroke";

/** What the pointer is over, resolved by the canvas before snapping. */
export type Hit =
  | { readonly kind: "point"; readonly pointId: PointId; readonly point: SketchPoint }
  | {
      readonly kind: "entity";
      readonly entityId: EntityId;
      readonly point: SketchPoint;
      readonly parameter: number;
    }
  | { readonly kind: "dimension"; readonly dimensionId: DimensionId }
  | { readonly kind: "region"; readonly regionId: RegionId };

export type Pointer = {
  readonly world: SketchPoint;
  readonly screen: ScreenPoint;
  readonly snap: Snap;
  readonly hit: Hit | null;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly mod: boolean;
};

export type OverlayStyle = "preview" | "helper" | "danger" | "accent" | "ghost";

/** Transient drawing in model coordinates, rendered above the document. */
export type Overlay = {
  readonly lines?: readonly {
    readonly a: SketchPoint;
    readonly b: SketchPoint;
    readonly style: OverlayStyle;
    readonly infinite?: boolean;
  }[];
  readonly circles?: readonly {
    readonly center: SketchPoint;
    readonly radius: number;
    readonly style: OverlayStyle;
  }[];
  readonly paths?: readonly {
    readonly d: string;
    readonly style: OverlayStyle;
    readonly fill?: boolean;
  }[];
  readonly markers?: readonly { readonly at: SketchPoint; readonly style: OverlayStyle }[];
  readonly labels?: readonly { readonly at: SketchPoint; readonly text: string }[];
  /** Entities to emphasize (for example the current pick). */
  readonly highlight?: readonly EntityId[];
  readonly highlightPoints?: readonly PointId[];
  /** Entities that the pending action removes or changes destructively. */
  readonly danger?: readonly EntityId[];
  /** Document shown instead of the committed one, for live previews. */
  readonly previewDocument?: CoreResult;
};

export type HudField = {
  readonly key: string;
  readonly label: string;
  /** Live value from the pointer, or the typed value when locked. */
  readonly value: number | null;
  readonly locked: boolean;
  readonly unit: "" | "°";
};

export type Tone = "info" | "success" | "warn" | "error";

/** Settings a tool reuses between invocations (last fillet radius, offset distance…). */
export type MirrorMode = "linked" | "copy" | "symmetric";

export type ToolMemory = {
  filletRadius: number;
  offsetDistance: number;
  strokeWidth: number;
  /** Mirror's last choice, kept while you leave the tool to draw an axis. */
  mirrorMode: MirrorMode;
};

export interface ToolHost {
  scene(): Scene;
  /** Commit one engine command as one undo step. */
  run(command: CoreCommand, label?: string): CoreResult;
  /** Commit several commands as one undo step; stops at the first rejection. */
  runAll(
    commands: readonly ((scene: Scene) => CoreCommand | null)[],
    label: string,
  ): CoreResult | null;
  preview(command: CoreCommand): CoreResult;
  selection(): readonly SelectionRef[];
  select(refs: readonly SelectionRef[]): void;
  selectRegion(regionId: RegionId | null): void;
  say(text: string, tone?: Tone): void;
  exit(): void;
  helperMode(): boolean;
  memory: ToolMemory;
  placeDimension(dimensionId: DimensionId, at: SketchPoint): void;
  editDimension(dimensionId: DimensionId): void;
  unitsPerPixel(): number;
  /** Strokes the paths through these edges, one stroke per path, as one undo step. */
  stroke(entityIds: readonly EntityId[]): void;
  /** Mirrors every new edge across this line from now on; null stops. */
  drawSymmetric(axisEntityId: EntityId | null): void;
}

/** A choice that changes what a tool does (Mirror: Linked, Copy, Draw symmetric). */
export type ToolOption = {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly choices: readonly {
    readonly value: string;
    readonly label: string;
    readonly hint: string;
  }[];
};

export abstract class Tool {
  abstract readonly id: ToolId;
  abstract readonly title: string;
  protected readonly host: ToolHost;
  constructor(host: ToolHost) {
    this.host = host;
  }

  /** The command line prompt: what the tool expects next. */
  abstract prompt(): string;
  fields(): readonly HudField[] {
    return [];
  }
  /** Set (or clear with null) a typed heads-up value. */
  setField(_key: string, _value: number | null): void {}
  /** Choices that change what the tool does, shown next to its prompt. */
  options(): readonly ToolOption[] {
    return [];
  }
  setOption(_key: string, _value: string): void {}
  /**
   * Places the next point at exact coordinates, typed in the command line
   * (`30,40`, `@36,0`, `@36<90`). Returns false when the tool takes no points.
   */
  typePoint(_point: SketchPoint): boolean {
    return false;
  }
  /** Joins an open chain back to its start (the `close` command). */
  close(): boolean {
    return false;
  }
  /** Enter with typed values, or Enter on an empty prompt. Returns true if handled. */
  commit(): boolean {
    return false;
  }
  overlay(): Overlay {
    return {};
  }
  /** The point measured from, for horizontal/vertical inference and tracking. */
  anchor(): SketchPoint | undefined {
    return undefined;
  }
  /** Points the snapper must ignore (for example the one being dragged). */
  excludedPoints(): ReadonlySet<PointId> | undefined {
    return undefined;
  }
  /** Whether pointer positions snap to geometry. Pick-only tools return false. */
  snaps(): boolean {
    return true;
  }
  move(_pointer: Pointer): void {}
  down(_pointer: Pointer): void {}
  up(_pointer: Pointer): void {}
  /** Escape: unwind one level. Returns false when there is nothing left to unwind. */
  escape(): boolean {
    return false;
  }
  cursor(): string {
    return "crosshair";
  }
}

/** Ids of entities that a committed result created. */
export function createdEntityIds(result: CoreResult): EntityId[] {
  if (result.status !== "committed") return [];
  const before = new Set(result.before.sketch.entities.map((entity) => entity.id));
  return result.after.sketch.entities.flatMap((entity) =>
    before.has(entity.id) ? [] : [entity.id],
  );
}

export function createdDimensionIds(result: CoreResult): DimensionId[] {
  if (result.status !== "committed") return [];
  const before = new Set(result.before.sketch.dimensions.map((dimension) => dimension.id));
  return result.after.sketch.dimensions.flatMap((dimension) =>
    before.has(dimension.id) ? [] : [dimension.id],
  );
}
