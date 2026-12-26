import { computed, reactive, shallowRef, triggerRef, watch } from "vue";
import {
  createDocument,
  createShapeDocument,
  executeCommand,
  type CoreCommand,
  type CoreResult,
} from "@lupinum/shape";
import {
  applyCommands,
  emptyHistory,
  flippedLine,
  previewCoreCommand,
  recordStep,
  redoStep,
  undoStep,
  type ApplyResult,
  type CommandSource,
  type History,
  type Step,
} from "@lupinum/shape/commands";
import {
  exportPresentationSvg,
  projectJsonFromDocument,
  exportSketchSvg,
  type Presentation,
  applyProposals,
  importSupportedSvg,
  makeExact,
  proposeExact,
} from "@lupinum/shape/export";
import {
  evaluateParameterTable,
  getEntity,
  getPoint,
  parameterNamePattern,
  type DimensionId,
  type EntityId,
  type PointId,
  type RegionId,
  type SelectionRef,
  type SketchRegion,
  type StrokeId,
  type ShapeDocument,
  type SketchPoint,
} from "@lupinum/shape/model";
import { createAgentBridge } from "./agentBridge";
import { canonicalJson } from "@lupinum/shape-mcp/attached-protocol";
import { fileSlug } from "./files";
import {
  pickProjectFile,
  writeProjectFile,
  rememberProjectFile,
  restoreProjectFile,
  type ProjectFile,
} from "./fileAccess";
import { decodeProjectJson } from "./projectFile";
import { loadReference, readReferenceFile, saveReference, type Reference } from "./reference";
import {
  fitBounds,
  gridStep,
  panBy,
  screenToWorld,
  worldToScreen,
  zoomAt,
  type Camera,
  type ScreenPoint,
} from "../core/camera";
import { cornerParameter, lengthDimensionOf, radiusDimensionOf } from "../core/corners";
import {
  dimensionDrawables,
  planDimension,
  type DimensionDrawable,
  type DimensionPlan,
} from "../core/dimensions";
import {
  layoutCommand,
  missingParallels,
  missingRadii,
  planLayoutLock,
  type RuleSuggestion,
} from "../core/layout";
import { dist, entityMidpoint, formatNumber, nearestOnEntity } from "../core/geometry";
import {
  entityName,
  joinSteps,
  overlappingOpenEnd,
  relationCommand,
  relationInfo,
  type Pick,
  type RelationKind,
} from "../core/relations";
import { buildScene, type Scene, type SceneDimension } from "../core/scene";
import { resolveSnap, type Snap } from "../core/snapping";
import { ArcTool, CircleTool, LineTool, RectangleTool } from "../core/tools/drawTools";
import { GoldenTool } from "../core/tools/goldenTool";
import { NoteTool } from "../core/tools/noteTool";
import { PenTool } from "../core/tools/penTool";
import {
  DimensionTool,
  FillTool,
  FilletTool,
  MirrorTool,
  StrokeTool,
  OffsetTool,
  RelationTool,
  SplitTool,
  TrimTool,
} from "../core/tools/pickTools";
import { MoveTool, SelectTool, TransformTool } from "../core/tools/selectTool";
import type {
  Hit,
  Overlay,
  Pointer,
  Tone,
  Tool,
  ToolHost,
  ToolId,
  ToolMemory,
} from "../core/tools/types";

type Message = { readonly id: number; readonly text: string; readonly tone: Tone };

const storageKey = "lupinum-studio:project";
const unreadableKey = "lupinum-studio:project:unreadable";
const settingsKey = "lupinum-studio:settings";

export type ViewSettings = {
  snap: boolean;
  tracking: boolean;
  grid: boolean;
  helperMode: boolean;
  preview: boolean;
  /** Present mode: the slides that show how the mark is built. */
  present: boolean;
  allRelations: boolean;
  allDimensions: boolean;
  previewBackground: "light" | "dark";
};

export type Studio = ReturnType<typeof createStudio>;

/** The modifier keys a pointer event carries; all the Studio reads from it. */
type PointerKeys = {
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
};

export function createStudio() {
  const { document: savedDocument, unreadable } = loadSavedDocument();
  const doc = shallowRef<ShapeDocument>(
    savedDocument ?? createDocument({ title: "Untitled mark" }),
  );
  const file = shallowRef<ProjectFile | null>(null);
  const savedJson = shallowRef(projectJsonFromDocument(doc.value));
  const dirty = computed(() => projectJson() !== savedJson.value);
  /** Whether the browser keeps every change; when it cannot, only a file does. */
  const autosaved = shallowRef(true);
  let fileRevision = 0;
  const restoredFile = restoreProjectFile().then((saved) => {
    if (fileRevision !== 0 || !saved || !savedDocument) return;
    file.value = { name: saved.name, handle: saved.handle };
    savedJson.value = saved.json;
  });
  // Plain arrays in shallow refs: deep reactivity would erase the branded id types.
  const history = shallowRef<History>(emptyHistory);
  let revision = 0;
  watch(
    doc,
    () => {
      revision += 1;
    },
    { flush: "sync" },
  );
  const selection = shallowRef<readonly SelectionRef[]>([]);
  const selectedRegion = shallowRef<RegionId | null>(null);
  const camera = shallowRef<Camera>({ center: { x: 0, y: 0 }, height: 600, scale: 2, width: 800 });
  const hover = shallowRef<Hit | null>(null);
  const snap = shallowRef<Snap | null>(null);
  const pointer = shallowRef<Pointer | null>(null);
  const tracked = shallowRef<readonly SketchPoint[]>([]);
  const messages = shallowRef<readonly Message[]>([]);
  const placements = shallowRef(new Map<DimensionId, SketchPoint>());
  /** Draw half: each new edge gets a live mirror image across this line. */
  const symmetryAxis = shallowRef<EntityId | null>(null);
  const editing = shallowRef<{ dimensionId: DimensionId; text: string } | null>(null);
  /** Geometry a panel row points at while hovered, so the canvas can show it. */
  const emphasis = shallowRef<readonly EntityId[]>([]);
  /** Corner points a panel row points at while hovered. */
  const emphasisPoints = shallowRef<readonly PointId[]>([]);
  const reference = shallowRef<Reference | null>(loadReference());
  const settings = reactive<ViewSettings>({
    allDimensions: false,
    allRelations: false,
    grid: false,
    helperMode: false,
    preview: false,
    present: false,
    previewBackground: "light",
    snap: true,
    tracking: true,
    ...loadSettings(),
  });
  const memory = reactive<ToolMemory>({
    filletRadius: 10,
    mirrorMode: "linked",
    offsetDistance: 8,
    strokeWidth: 8,
  });
  const toolRef = shallowRef<Tool | null>(null);
  const toolVersion = shallowRef(0);
  let messageId = 0;
  let commandSerial = 0;
  let lastToolFactory: (() => Tool) | null = null;
  /** Set when a click lands on the origin snap; the next created point there gets locked. */
  let originPlaced = false;

  const scene = computed<Scene>(() => buildScene(doc.value));
  const canUndo = computed(() => history.value.undo.length > 0);
  const canRedo = computed(() => history.value.redo.length > 0);

  const previewCache = new Map<string, CoreResult>();
  let previewCacheDoc: ShapeDocument | null = null;

  function symmetricCopies(before: ShapeDocument, after: ShapeDocument): CoreCommand | null {
    const axisId = symmetryAxis.value;
    if (!axisId) return null;
    const axis = getEntity(after.sketch, axisId);
    if (axis?.kind !== "line") {
      symmetryAxis.value = null;
      say("The mirror axis is gone; symmetric drawing stopped", "info");
      return null;
    }
    const known = new Set(before.sketch.entities.map((entity) => entity.id));
    const start = getPoint(after.sketch, axis.startPointId);
    const end = getPoint(after.sketch, axis.endPointId);
    if (!start || !end) return null;
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    const offAxis = (point: SketchPoint | undefined) =>
      !!point &&
      Math.abs((end.x - start.x) * (point.y - start.y) - (end.y - start.y) * (point.x - start.x)) /
        length >
        1e-6 * Math.max(1, length);
    const fresh = after.sketch.entities.filter((entity) => {
      if (known.has(entity.id) || entity.construction || entity.id === axisId) return false;
      // An edge lying on the axis is its own mirror image.
      if (entity.kind !== "line") return true;
      return (
        offAxis(getPoint(after.sketch, entity.startPointId)) ||
        offAxis(getPoint(after.sketch, entity.endPointId))
      );
    });
    if (fresh.length === 0) return null;
    return {
      payload: { axisEntityId: axisId, sourceEntityIds: fresh.map((entity) => entity.id) },
      type: "mirrorEntities",
    };
  }

  /**
   * Strokes the paths through these edges, one stroke per path: the centerline
   * stays the source.
   */
  function addStroke(entityIds: readonly EntityId[]) {
    const result = runAll(
      entityIds.map(
        (entityId) => (current: Scene) =>
          current.strokes.some(({ path }) => path.entityIds.includes(entityId))
            ? null
            : {
                payload: {
                  cap: "round" as const,
                  join: "round" as const,
                  seedEntityId: entityId,
                  width: memory.strokeWidth,
                },
                type: "createStroke" as const,
              },
      ),
      "Stroke",
    );
    if (result?.status === "committed")
      say(
        `Stroked ${formatNumber(memory.strokeWidth)} wide. Change the width any time.`,
        "success",
      );
  }

  /** A number sets the width; anything else is a formula, like `stroke * 2`. */
  function setStrokeWidth(strokeId: StrokeId, text: string) {
    const value = Number(text);
    const payload = Number.isFinite(value)
      ? value > 0
        ? { expression: null, strokeId, width: value }
        : null
      : { expression: text.trim(), strokeId };
    if (!payload) {
      say("A stroke needs a width above 0", "warn");
      return;
    }
    const result = run({ payload, type: "setStroke" }, "Stroke width");
    if (result.status === "committed" && Number.isFinite(value)) memory.strokeWidth = value;
  }

  /** Changes a shape's paint and nothing else: its outline, holes or area stay. */
  function setRegionFill(regionId: RegionId, fill: SketchRegion["fill"]) {
    const record = doc.value.sketch.regions.find((candidate) => candidate.id === regionId);
    if (!record) return;
    run(
      {
        payload: {
          fill,
          fillRule: record.fillRule,
          holeSeedEntityIds: [...record.holeSeedEntityIds],
          outerSeedEntityId: record.outerSeedEntityId,
          ...(record.outerSeedDirection ? { outerSeedDirection: record.outerSeedDirection } : {}),
          ...(record.area ? { area: record.area } : {}),
          regionId: record.id,
        },
        type: "setRegionIntent",
      },
      "Fill color",
    );
  }

  function setSymmetryAxis(entityId: EntityId | null) {
    symmetryAxis.value = entityId;
    say(
      entityId
        ? "Draw half: every new edge gets its mirror image across the axis"
        : "Symmetric drawing stopped",
      "info",
    );
  }

  function say(text: string, tone: Tone = "info") {
    const message = { id: ++messageId, text, tone };
    messages.value = [...messages.value.slice(-5), message];
  }

  /**
   * Everything Studio adds to a change: the mirror image of new edges while drawing half a
   * mark, and the lock on a point placed on the origin snap. The engine adds joins and holes.
   */
  function studioExpansions(before: ShapeDocument, after: ShapeDocument): CoreCommand[] {
    const commands: CoreCommand[] = [];
    const mirrored = symmetricCopies(before, after);
    if (mirrored) commands.push(mirrored);
    if (originPlaced) {
      originPlaced = false;
      const known = new Set(before.sketch.points.map((point) => point.id));
      const atOrigin = after.sketch.points.filter(
        (point) => !known.has(point.id) && point.x === 0 && point.y === 0 && !point.locked,
      );
      if (atOrigin.length > 0) {
        commands.push({
          payload: { locked: true, pointIds: atOrigin.map((point) => point.id) },
          type: "setPointLocked",
        });
        say("Anchored to the origin", "info");
      }
    }
    return commands;
  }

  /** Applies commands as one undo step and reports the result in words. */
  function apply(commands: readonly CommandSource[], label?: string): ApplyResult {
    const outcome = applyCommands(doc.value, commands, {
      ...(label ? { label } : {}),
      author: "designer",
      commandIdPrefix: "studio",
      expand: studioExpansions,
    });
    if (outcome.status === "rejected") {
      if (outcome.flipped) {
        const name = entityName(scene.value.entityById.get(outcome.flipped), scene.value);
        say(
          `That value would turn ${name} inside out: it is too short to absorb the change. Try a smaller step, or change the rule that sets it.`,
          "error",
        );
      } else say(outcome.message, "error");
      return outcome;
    }
    if (outcome.status === "no-op") {
      say(outcome.message, "info");
      return outcome;
    }
    const joined = outcome.events.filter((event) => event.kind === "joined").length;
    if (joined > 0)
      say(
        joined === 1 ? "Joined to the edge it lands on" : `Joined ${joined} points to edges`,
        "info",
      );
    for (const event of outcome.events)
      if (event.kind === "hole") say("The new outline is a hole in the filled shape", "info");
    history.value = recordStep(history.value, outcome.step);
    setDocument(outcome.after);
    if (outcome.selection) selection.value = outcome.selection;
    return outcome;
  }

  function setDocument(next: ShapeDocument) {
    doc.value = next;
    // A hovered panel row may vanish with the change; never leave its highlight behind.
    emphasis.value = [];
    emphasisPoints.value = [];
    pruneSelection();
    persist();
  }

  function execute(document: ShapeDocument, command: CoreCommand) {
    return executeCommand(document, command, {
      commandId: `studio-${++commandSerial}`,
    });
  }

  /** One command as one undo step. Returns the command's own result, as tools expect it. */
  function run(command: CoreCommand, label?: string): CoreResult {
    const outcome = apply([command], label);
    if (outcome.status === "committed") return outcome.results[0] ?? execute(doc.value, command);
    if (outcome.status === "rejected")
      return (
        outcome.result ?? {
          after: outcome.before,
          before: outcome.before,
          command,
          diagnostics: [],
          message: outcome.message,
          ok: false,
          status: "rejected",
          transaction: null,
        }
      );
    return {
      after: outcome.before,
      before: outcome.before,
      command,
      diagnostics: [],
      message: outcome.message,
      ok: true,
      status: "no-op",
      transaction: null,
    };
  }

  /** Several commands as one undo step; each step sees the scene the ones before it made. */
  function runAll(
    steps: readonly ((scene: Scene) => CoreCommand | null)[],
    label: string,
  ): CoreResult | null {
    const outcome = apply(
      steps.map((step) => (current: ShapeDocument) => step(buildScene(current, scene.value))),
      label,
    );
    if (outcome.status === "committed") return outcome.results.at(-1) ?? null;
    if (outcome.status === "rejected") return outcome.result ?? null;
    return null;
  }

  /** The scene after these commands, without committing them; null when one is refused. */
  function runPreview(commands: readonly CoreCommand[]): Scene | null {
    let current = doc.value;
    for (const command of commands) {
      const result = execute(current, command);
      if (result.status === "rejected") return null;
      if (result.status === "committed") current = result.after;
    }
    return buildScene(current, scene.value);
  }

  function preview(command: CoreCommand): CoreResult {
    if (previewCacheDoc !== doc.value) {
      previewCache.clear();
      previewCacheDoc = doc.value;
    }
    const key = JSON.stringify(command);
    const cached = previewCache.get(key);
    if (cached) return cached;
    const result = previewCoreCommand(doc.value, command, {
      commandId: "studio-preview",
    });
    if (previewCache.size > 64) previewCache.clear();
    previewCache.set(key, result);
    return result;
  }

  function undo() {
    const undone = undoStep(doc.value, history.value);
    if (!undone) return;
    history.value = undone.history;
    leaveFileOf(undone.step);
    setDocument(undone.document);
    say(`Undid ${stepName(undone.step)}`);
    bumpTool();
  }

  function redo() {
    const redone = redoStep(doc.value, history.value);
    if (!redone) return;
    history.value = redone.history;
    leaveFileOf(redone.step);
    setDocument(redone.document);
    say(`Redid ${stepName(redone.step)}`);
    bumpTool();
  }

  function stepName(step: Step) {
    return step.author === "agent" ? `Agent: ${step.label}` : step.label;
  }

  function pruneSelection() {
    const sketch = doc.value.sketch;
    const entities = new Set(sketch.entities.map((entity) => entity.id));
    const points = new Set(sketch.points.map((point) => point.id));
    const dimensions = new Set(sketch.dimensions.map((dimension) => dimension.id));
    const constraints = new Set(sketch.constraints.map((constraint) => constraint.id));
    const kept = selection.value.filter((ref) =>
      ref.kind === "entity" || ref.kind === "handle"
        ? entities.has(ref.entityId)
        : ref.kind === "point"
          ? points.has(ref.pointId)
          : ref.kind === "dimension"
            ? dimensions.has(ref.dimensionId)
            : constraints.has(ref.constraintId),
    );
    if (kept.length !== selection.value.length) selection.value = kept;
    if (
      selectedRegion.value &&
      !sketch.regions.some((region) => region.id === selectedRegion.value)
    )
      selectedRegion.value = null;
    if (editing.value && !dimensions.has(editing.value.dimensionId)) editing.value = null;
  }

  const host: ToolHost = {
    editDimension(dimensionId) {
      const entry = scene.value.dimensions.find(
        (candidate) => candidate.dimension.id === dimensionId,
      );
      if (!entry) return;
      const value = entry.constraint.type === "angle" ? (entry.value * 180) / Math.PI : entry.value;
      editing.value = {
        dimensionId,
        text: entry.dimension.expression ?? String(Number(value.toFixed(4))),
      };
    },
    exit() {
      setTool("select");
    },
    helperMode: () => settings.helperMode,
    memory,
    placeDimension(dimensionId, at) {
      const next = new Map(placements.value);
      next.set(dimensionId, at);
      placements.value = next;
    },
    preview,
    run,
    runAll,
    say,
    scene: () => scene.value,
    select(refs) {
      selection.value = refs;
      if (refs.length > 0) selectedRegion.value = null;
    },
    selectRegion(regionId) {
      selectedRegion.value = regionId;
      if (regionId) selection.value = [];
    },
    selection: () => selection.value,
    stroke: (entityIds) => addStroke(entityIds),
    drawSymmetric: (axisEntityId) => setSymmetryAxis(axisEntityId),
    unitsPerPixel: () => 1 / camera.value.scale,
  };

  const toolFactories: Record<Exclude<ToolId, "relation">, () => Tool> = {
    arc: () => new ArcTool(host),
    circle: () => new CircleTool(host),
    copy: () => new MoveTool(host, true),
    dimension: () => new DimensionTool(host),
    extend: () => new TrimTool(host, "extend"),
    fill: () => new FillTool(host),
    fillet: () => new FilletTool(host),
    golden: () => new GoldenTool(host),
    note: () => new NoteTool(host),
    helper: () => new LineTool(host, true),
    line: () => new LineTool(host),
    pen: () => new PenTool(host),
    mirror: () => new MirrorTool(host),
    move: () => new MoveTool(host, false),
    offset: () => new OffsetTool(host),
    rectangle: () => new RectangleTool(host),
    rotate: () => new TransformTool(host, "rotate"),
    scale: () => new TransformTool(host, "scale"),
    select: () => new SelectTool(host),
    stroke: () => new StrokeTool(host),
    split: () => new SplitTool(host),
    trim: () => new TrimTool(host, "trim"),
  };

  function setTool(id: Exclude<ToolId, "relation">) {
    const factory = toolFactories[id];
    toolRef.value = factory();
    originPlaced = false;
    if (id !== "select") lastToolFactory = factory;
    editing.value = null;
    snap.value = null;
    bumpTool();
  }

  /** Apply a relation to the current selection, or start the command-first relation tool. */
  function relation(kind: RelationKind) {
    const picks: Pick[] = selection.value.flatMap((ref): Pick[] =>
      ref.kind === "entity"
        ? [{ entityId: ref.entityId, kind: "entity" }]
        : ref.kind === "point"
          ? [{ kind: "point", pointId: ref.pointId }]
          : [],
    );
    if (kind === "coincident") {
      const points = picks.flatMap((pick) => (pick.kind === "point" ? [pick.pointId] : []));
      const [first, second] =
        points.length === 1 ? [points[0]!, overlappingOpenEnd(scene.value, points[0]!)] : points;
      const steps = first && second ? joinSteps(scene.value, first, second) : null;
      if (steps) {
        const result = runAll(steps, "Join");
        if (result?.status === "committed") say("Joined into one point", "success");
        return;
      }
    }
    if (picks.length > 0) {
      const command = relationCommand(kind, scene.value, picks);
      if (command) {
        const result = run(command, relationInfo[kind].label);
        if (result.status === "committed") say(`${relationInfo[kind].label} applied`, "success");
        return;
      }
    }
    selection.value = [];
    const factory = () => new RelationTool(host, kind);
    toolRef.value = factory();
    lastToolFactory = factory;
    bumpTool();
  }

  function repeatLastTool() {
    if (!lastToolFactory) return;
    toolRef.value = lastToolFactory();
    bumpTool();
  }

  function bumpTool() {
    toolVersion.value += 1;
    triggerRef(toolRef);
  }

  const tool = computed(() => {
    toolVersion.value;
    return toolRef.value ?? (toolRef.value = new SelectTool(host));
  });

  const overlay = computed<Overlay>(() => {
    toolVersion.value;
    doc.value;
    return tool.value.overlay();
  });

  /** The scene to draw: the committed one, or a live preview while a tool shows one. */
  const drawnScene = computed<Scene>(() => {
    const previewResult = overlay.value.previewDocument;
    if (previewResult?.status === "committed") return buildScene(previewResult.after, scene.value);
    return scene.value;
  });

  const dimensions = computed<DimensionDrawable[]>(() =>
    dimensionDrawables(drawnScene.value, camera.value, placements.value),
  );

  const prompt = computed(() => {
    toolVersion.value;
    selection.value;
    return tool.value.prompt();
  });

  const fields = computed(() => {
    toolVersion.value;
    return tool.value.fields();
  });

  // ---------------------------------------------------------------- pointer

  function hitAt(screen: ScreenPoint, domHit: Hit | null): Hit | null {
    const current = scene.value;
    const world = screenToWorld(camera.value, screen);
    const units = 1 / camera.value.scale;
    let bestPoint: { pointId: PointId; point: SketchPoint; distance: number } | null = null;
    for (const [pointId, point] of current.points) {
      if (!current.incidences.has(pointId)) continue;
      const distance = dist(point, world);
      if (distance <= 7 * units && (!bestPoint || distance < bestPoint.distance))
        bestPoint = { distance, point, pointId };
    }
    if (bestPoint) return { kind: "point", point: bestPoint.point, pointId: bestPoint.pointId };
    if (domHit?.kind === "dimension") return domHit;
    // A rounded corner is its point: clicking the arc selects the corner.
    for (const rounding of current.roundings.values()) {
      const reach = dist(rounding.tangents[0][1], rounding.vertex) + 6 * units;
      if (
        Math.abs(dist(world, rounding.center) - rounding.radius) <= 6 * units &&
        dist(world, rounding.vertex) <= reach
      )
        return { kind: "point", point: rounding.vertex, pointId: rounding.pointId };
    }
    let bestEntity: { hit: Hit; distance: number } | null = null;
    for (const entity of current.entities) {
      const nearest = nearestOnEntity(world, entity);
      if (nearest.distance <= 6 * units && (!bestEntity || nearest.distance < bestEntity.distance))
        bestEntity = {
          distance: nearest.distance,
          hit: {
            entityId: entity.id,
            kind: "entity",
            parameter: nearest.parameter,
            point: nearest.point,
          },
        };
    }
    // Inside a filled shape, a helper line running through it (a mirror axis)
    // does not steal the click: the shape is what people mean.
    if (bestEntity?.hit.kind === "entity" && domHit?.kind === "region") {
      const entity = current.entityById.get(bestEntity.hit.entityId);
      if (entity?.construction) return domHit;
    }
    if (bestEntity) return bestEntity.hit;
    return domHit;
  }

  function makePointer(screen: ScreenPoint, event: PointerKeys, domHit: Hit | null): Pointer {
    const world = screenToWorld(camera.value, screen);
    const hit = hitAt(screen, domHit);
    const active = tool.value;
    const resolved =
      // ⌘ or Ctrl places freely (Ctrl-click opens the context menu on a Mac).
      active.snaps() && !(event.metaKey || event.ctrlKey)
        ? resolveSnap({
            anchor: active.anchor(),
            cursor: world,
            excludePointIds: active.excludedPoints(),
            gridStep: gridStep(camera.value, 24),
            scene: scene.value,
            settings,
            tracked: tracked.value,
            unitsPerPixel: 1 / camera.value.scale,
          })
        : ({ guides: [], kind: "free", label: "", point: world } satisfies Snap);
    return {
      alt: event.altKey,
      hit,
      mod: event.metaKey || event.ctrlKey,
      screen,
      shift: event.shiftKey,
      snap: resolved,
      world,
    };
  }

  let acquireTimer: ReturnType<typeof setTimeout> | null = null;

  function acquireTracking(candidate: Snap) {
    if (acquireTimer) clearTimeout(acquireTimer);
    acquireTimer = null;
    if (!settings.tracking) return;
    if (
      candidate.kind !== "endpoint" &&
      candidate.kind !== "center" &&
      candidate.kind !== "midpoint" &&
      candidate.kind !== "intersection"
    )
      return;
    const point = candidate.point;
    acquireTimer = setTimeout(() => {
      if (tracked.value.some((existing) => dist(existing, point) < 1e-9)) return;
      tracked.value = [point, ...tracked.value].slice(0, 4);
    }, 350);
  }

  function pointerMove(screen: ScreenPoint, event: PointerKeys, domHit: Hit | null) {
    const next = makePointer(screen, event, domHit);
    pointer.value = next;
    hover.value = next.hit;
    snap.value = tool.value.snaps() ? next.snap : null;
    if (tool.value.snaps()) acquireTracking(next.snap);
    tool.value.move(next);
    bumpTool();
  }

  /** Points under the last click, to step through ones that lie on top of each other. */
  let lastPick: { screen: ScreenPoint; pointIds: PointId[]; index: number; at: number } | null =
    null;

  /**
   * Clicking the same spot again picks the next point under the pointer: a
   * curve handle that sits on or near its anchor stays reachable.
   */
  function cycledHit(screen: ScreenPoint, hit: Hit | null): Hit | null {
    if (tool.value.id !== "select" || hit?.kind !== "point") {
      lastPick = null;
      return hit;
    }
    const world = screenToWorld(camera.value, screen);
    const reach = 7 / camera.value.scale;
    const pointIds = [...scene.value.points]
      .filter(
        ([pointId, point]) => scene.value.incidences.has(pointId) && dist(point, world) <= reach,
      )
      .sort(([, a], [, b]) => dist(a, world) - dist(b, world))
      .map(([pointId]) => pointId);
    const now = performance.now();
    // A double-click is one pick, not two.
    const again =
      lastPick !== null &&
      now - lastPick.at > 350 &&
      Math.hypot(lastPick.screen.x - screen.x, lastPick.screen.y - screen.y) <= 3 &&
      lastPick.pointIds.join() === pointIds.join();
    const index = again && lastPick ? (lastPick.index + 1) % pointIds.length : 0;
    lastPick = { at: now, index, pointIds, screen };
    const pointId = pointIds[index];
    const point = pointId ? scene.value.points.get(pointId) : undefined;
    return pointId && point ? { kind: "point", point, pointId } : hit;
  }

  function pointerDown(screen: ScreenPoint, event: PointerKeys, domHit: Hit | null) {
    if (editing.value) commitDimensionEdit();
    const made = makePointer(screen, event, domHit);
    const next = { ...made, hit: cycledHit(screen, made.hit) };
    pointer.value = next;
    if (next.snap.kind === "origin") originPlaced = true;
    tool.value.down(next);
    bumpTool();
  }

  function pointerUp(screen: ScreenPoint, event: PointerKeys, domHit: Hit | null) {
    const made = makePointer(screen, event, domHit);
    // A click releases where it pressed: keep the point the press picked.
    const pressed = pointer.value;
    const next =
      lastPick &&
      pressed?.hit?.kind === "point" &&
      Math.hypot(lastPick.screen.x - screen.x, lastPick.screen.y - screen.y) <= 3
        ? { ...made, hit: pressed.hit }
        : made;
    tool.value.up(next);
    bumpTool();
  }

  function pointerLeave() {
    hover.value = null;
    snap.value = null;
  }

  // ---------------------------------------------------------------- view

  function resize(width: number, height: number) {
    const first = camera.value.width === 800 && camera.value.height === 600;
    camera.value = { ...camera.value, height, width };
    if (first) fit();
  }

  function fit() {
    // The reference counts too: tracing starts with it in view.
    const ref = reference.value;
    const geometry = scene.value.bounds;
    const bounds = ref
      ? {
          maxX: Math.max(ref.x + ref.width, geometry?.maxX ?? -Infinity),
          maxY: Math.max(ref.y + ref.height, geometry?.maxY ?? -Infinity),
          minX: Math.min(ref.x, geometry?.minX ?? Infinity),
          minY: Math.min(ref.y, geometry?.minY ?? Infinity),
        }
      : geometry;
    camera.value = bounds
      ? fitBounds(
          camera.value,
          bounds,
          Math.min(camera.value.width, camera.value.height) * 0.2 + 40,
        )
      : { ...camera.value, center: { x: 60, y: 40 }, scale: 4 };
  }

  function zoom(screen: ScreenPoint, factor: number) {
    camera.value = zoomAt(camera.value, screen, factor);
  }

  function zoomCenter(factor: number) {
    zoom({ x: camera.value.width / 2, y: camera.value.height / 2 }, factor);
  }

  function pan(dx: number, dy: number) {
    camera.value = panBy(camera.value, dx, dy);
  }

  function toScreen(point: SketchPoint) {
    return worldToScreen(camera.value, point);
  }

  // ---------------------------------------------------------------- editing

  function commitDimensionEdit() {
    const current = editing.value;
    if (!current) return;
    editing.value = null;
    applyParameterText(current.dimensionId, current.text);
  }

  type ParameterEdit =
    | {
        readonly ok: true;
        readonly commands: readonly CoreCommand[];
        readonly label: string;
        readonly success: string;
      }
    | { readonly ok: false; readonly message?: string };

  /**
   * Reads what the person typed for a dimension: `22`, a formula such as
   * `gap * 2`, a parameter name such as `corner`, or `gap = 22` to name it and
   * set it in one step. Returns the engine commands, or why nothing happens.
   */
  function parameterEdit(entry: SceneDimension, raw: string): ParameterEdit {
    const dimensionId = entry.dimension.id;
    const text = raw.trim();
    if (text === "") return { ok: false };
    const named = text.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    const name = named && named[1] !== dimensionId ? named[1]! : undefined;
    const valueText = named ? named[2]!.trim() : text;
    const current = entry.dimension;
    const label = name ?? current.name ?? current.id;

    if (entry.constraint.type === "angle") {
      const degreesValue = Number(valueText);
      if (valueText !== "" && !Number.isFinite(degreesValue))
        return { message: "Angles take a number of degrees", ok: false };
      const commands: CoreCommand[] = [];
      if (name && name !== current.name)
        commands.push({ payload: { dimensionId, name }, type: "setDimensionParameter" });
      if (valueText !== "")
        commands.push({
          payload: { dimensionId, value: (degreesValue * Math.PI) / 180 },
          type: "editDimension",
        });
      return commands.length
        ? { commands, label: `Set ${label}`, ok: true, success: `${label} = ${valueText}°` }
        : { ok: false };
    }
    if (!entry.driving && valueText !== "" && !name)
      return {
        message: "This is a reference value: other rules already define it, so it only measures.",
        ok: false,
      };
    const sameName = !name || name === current.name;
    const sameValue =
      valueText === "" ||
      !entry.driving ||
      (current.expression === undefined && Number(valueText) === Number(entry.value.toFixed(6))) ||
      valueText === current.expression;
    if (sameName && sameValue) return { ok: false };
    const isFormula = valueText !== "" && !Number.isFinite(Number(valueText));
    return {
      commands: [
        {
          payload: {
            dimensionId,
            ...(name && name !== current.name ? { name } : {}),
            ...(!sameValue ? { expression: valueText } : {}),
          },
          type: "setDimensionParameter",
        },
      ],
      label: `Set ${label}`,
      ok: true,
      success: isFormula
        ? `${label} = ${valueText}. It follows when those values change.`
        : `${label} = ${valueText || formatDimension(entry)}`,
    };
  }

  /** Runs commands on a copy of the document; null when one is rejected. */
  function simulate(commands: readonly CoreCommand[]): ShapeDocument | null {
    let current = doc.value;
    for (const command of commands) {
      const result = execute(current, command);
      if (result.status === "rejected") return null;
      if (result.status === "committed") current = result.after;
    }
    return current;
  }

  /**
   * When a new number would turn an edge inside out, finds how far the value
   * can go instead, so the message says what fits rather than only "no".
   */
  function largestFittingValue(entry: SceneDimension, target: number): number | null {
    const start = entry.value;
    const fits = (value: number) => {
      const after = simulate([
        {
          payload: { dimensionId: entry.dimension.id, expression: String(value) },
          type: "setDimensionParameter",
        },
      ]);
      return !!after && !flippedLine(doc.value, after);
    };
    let good = start;
    let bad = target;
    for (let step = 0; step < 12; step += 1) {
      const middle = (good + bad) / 2;
      if (fits(middle)) good = middle;
      else bad = middle;
    }
    const rounded = Number(
      (target > start ? Math.floor(good * 10) / 10 : Math.ceil(good * 10) / 10).toFixed(1),
    );
    return Math.abs(rounded - start) > 1e-9 ? rounded : null;
  }

  function applyParameterText(dimensionId: DimensionId, raw: string) {
    const entry = scene.value.dimensionById.get(dimensionId);
    if (!entry) return;
    const edit = parameterEdit(entry, raw);
    if (!edit.ok) {
      if (edit.message) say(edit.message, "warn");
      return;
    }
    const target = Number(raw.trim().replace(/^[A-Za-z_][A-Za-z0-9_]*\s*=\s*/, ""));
    if (entry.constraint.type !== "angle" && Number.isFinite(target)) {
      const after = simulate(edit.commands);
      const flippedId = after ? flippedLine(doc.value, after) : null;
      const flipped = flippedId
        ? entityName(scene.value.entityById.get(flippedId), scene.value)
        : null;
      if (!after || flipped) {
        // Too big or too small for the layout: say how far it can go instead of only "no".
        const limit = largestFittingValue(entry, target);
        const label = entry.dimension.name ?? entry.dimension.id;
        const why = flipped
          ? `would turn ${flipped} inside out`
          : "does not fit: the edges and roundings it drives cannot all be made";
        const next = flipped
          ? `change the rule that sets ${flipped}`
          : "change a rule that limits it";
        say(
          `${label} = ${formatNumber(target)} ${why}.` +
            (limit !== null
              ? ` The ${target > entry.value ? "largest" : "smallest"} value that fits is ${formatNumber(limit)}; beyond that, ${next}.`
              : ` To go further, ${next} first.`),
          "error",
        );
        return;
      }
    }
    const result = runAll(
      edit.commands.map((command) => () => command),
      edit.label,
    );
    if (result?.status === "committed") say(edit.success, "success");
  }

  /**
   * Sets a line's length or an arc's radius from the inspector. Adds the
   * dimension first when there is none, in the same undo step.
   */
  function setMeasure(entityId: EntityId, raw: string) {
    const current = scene.value;
    const existing = lengthDimensionOf(current, entityId) ?? radiusDimensionOf(current, entityId);
    if (existing) {
      applyParameterText(existing.dimension.id, raw);
      return;
    }
    const entity = current.entityById.get(entityId);
    if (!entity) return;
    // The length of a line runs along it; a plan by placement could give its width or height.
    const plan: DimensionPlan =
      entity.kind === "line"
        ? {
            command: {
              payload: {
                dimensions: [{ lineId: entity.id, mode: "aligned" }],
                role: "reference-if-redundant",
              },
              type: "addLineDimensions",
            },
            kind: "Length",
            ok: true,
          }
        : planDimension(current, [{ entityId, kind: "entity" }], entityMidpoint(entity));
    if (!plan.ok) {
      say(plan.reason, "warn");
      return;
    }
    const before = new Set(current.doc.sketch.dimensions.map((dimension) => dimension.id));
    let message: string | undefined;
    const result = runAll(
      [
        () => plan.command,
        (next) => {
          const created = next.dimensions.find((entry) => !before.has(entry.dimension.id));
          if (!created) return null;
          const edit = parameterEdit(created, raw);
          if (!edit.ok) {
            message = edit.message;
            return null;
          }
          message = edit.success;
          return edit.commands[0] ?? null;
        },
      ],
      plan.kind,
    );
    if (result?.status === "committed" && message) say(message, "success");
  }

  /** Moves one point to exact coordinates; the solver keeps every rule on it. */
  function movePoint(pointId: PointId, target: SketchPoint) {
    const point = scene.value.points.get(pointId);
    if (!point || (point.x === target.x && point.y === target.y)) return;
    const result = run(
      {
        payload: {
          basePoint: point,
          selection: [{ kind: "point", pointId }],
          targetPoint: { x: target.x, y: target.y },
        },
        type: "moveSelection",
      },
      "Move point",
    );
    if (result.status === "committed") {
      const moved = scene.value.points.get(pointId);
      if (moved && (Math.abs(moved.x - target.x) > 1e-6 || Math.abs(moved.y - target.y) > 1e-6))
        say("Its rules hold it, so it moved as close as they allow", "info");
    }
  }

  /** A parameter-table entry by name, with its current value. */
  function tableParameter(name: string) {
    const parameters = doc.value.sketch.parameters;
    const entry = parameters?.find((parameter) => parameter.name === name);
    if (!entry) return undefined;
    const table = evaluateParameterTable(parameters);
    return { ...entry, value: table.ok ? table.values.get(name) : undefined };
  }

  /**
   * Rounds corners. A number or formula applies to each; `name = value` sets a
   * table parameter and links the corners to it; a number typed for corners
   * that all follow one name changes that name. 0 or `sharp` removes rounding.
   */
  function setCorners(pointIds: readonly PointId[], raw: string) {
    const text = raw.trim();
    if (!text || pointIds.length === 0) return;
    const count = pointIds.length;
    const plural = `${count} corner${count === 1 ? "" : "s"}`;
    const points = [...pointIds];
    if (text === "0" || /^sharp$/i.test(text)) {
      const result = run(
        { payload: { expression: null, pointIds: points }, type: "setCorners" },
        "Sharp corners",
      );
      if (result.status === "committed") say(`${plural} made sharp`, "success");
      return;
    }
    const named = text.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/);
    if (named) {
      const name = named[1]!;
      const value = named[2]!.trim();
      if (dimensionByName(name)) {
        say(`${name} is a dimension. Type ${name} to follow it.`, "warn");
        return;
      }
      const result = runAll(
        [
          () => ({ payload: { expression: value, name }, type: "setParameter" }),
          () => ({ payload: { expression: name, pointIds: points }, type: "setCorners" }),
        ],
        `Corners follow ${name}`,
      );
      if (result?.status === "committed") say(`${plural} follow ${name} = ${value}`, "success");
      return;
    }
    const followed = new Set(
      points.map((pointId) => cornerParameter(scene.value.cornerSpecs.get(pointId)?.expression)),
    );
    const [only] = followed;
    // A number for every corner that follows a name changes the name; for
    // some of them it overrides just those, as a Figma field detaches.
    const followers = only
      ? [...scene.value.cornerSpecs].filter(([, spec]) => cornerParameter(spec.expression) === only)
      : [];
    const wholeGroup = followers.every(([pointId]) => pointIds.includes(pointId));
    const isNumber = Number.isFinite(Number(text));
    if (followed.size === 1 && only && isNumber && wholeGroup && setNamedValue(only, text)) return;
    const result = run(
      { payload: { expression: text, pointIds: points }, type: "setCorners" },
      count === 1 ? "Corner radius" : `Round ${count} corners`,
    );
    if (result.status !== "committed") return;
    say(
      followed.size === 1 && only && isNumber
        ? `${plural} set to ${text}; ${count === 1 ? "it no longer follows" : "they no longer follow"} ${only}`
        : `${plural} set to ${text}`,
      "success",
    );
  }

  /**
   * `name = value` from a field or the command line: changes a table parameter
   * or a named dimension. False when no such name exists.
   */
  function setNamedValue(name: string, text: string): boolean {
    if (tableParameter(name)) {
      const result = run(
        { payload: { expression: text.trim(), name }, type: "setParameter" },
        `Set ${name}`,
      );
      if (result.status === "committed") say(`${name} = ${text.trim()}`, "success");
      return true;
    }
    const entry = dimensionByName(name);
    if (!entry) return false;
    applyParameterText(entry.dimension.id, text);
    return true;
  }

  /** Adds a table parameter, for a value no single dimension owns (`band = 330`). */
  function addParameter(name: string, text: string) {
    const result = run(
      { payload: { expression: text.trim(), name }, type: "setParameter" },
      `Add ${name}`,
    );
    if (result.status === "committed")
      say(`${name} = ${text.trim()} added to Parameters`, "success");
  }

  function formatDimension(entry: Scene["dimensions"][number]) {
    return String(Number(entry.value.toFixed(4)));
  }

  /**
   * Ties every straight edge to its neighbours with width, gap and span
   * dimensions, so later edits move only what they should.
   */
  function lockLayout() {
    const parallels = missingParallels(scene.value);
    // Parallel first: the sizes the plan skips rely on those slopes.
    const withParallels = parallels.length
      ? runPreview(
          parallels.map(([lead, member]) => ({
            payload: { firstLineId: lead, relation: "parallel", secondLineId: member },
            type: "applyLineRelationConstraint",
          })),
        )
      : scene.value;
    const links = withParallels ? planLayoutLock(withParallels) : [];
    const radii = missingRadii(scene.value);
    if (links.length === 0 && parallels.length === 0 && radii.length === 0) {
      say("Every straight edge is already tied to the others", "info");
      return;
    }
    const before = scene.value.analysis.degreesOfFreedom;
    const steps: ((next: Scene) => CoreCommand | null)[] = parallels.map(
      ([lead, member]) =>
        (): CoreCommand => ({
          payload: { firstLineId: lead, relation: "parallel", secondLineId: member },
          type: "applyLineRelationConstraint",
        }),
    );
    for (const link of links) steps.push(() => layoutCommand(link));
    // Circles and arcs keep their size; implied ones become reference sizes.
    for (const entityId of radii)
      steps.push(() => ({
        payload: { entityId, role: "reference-if-redundant" },
        type: "addRadialDimension",
      }));
    const result = runAll(steps, "Define layout");
    if (result?.status !== "committed") return;
    const after = scene.value.analysis.degreesOfFreedom;
    const count = (kind: string) => links.filter((link) => link.kind === kind).length;
    const aligned = count("align");
    say(
      `Defined ${count("width")} widths, ${count("gap")} gaps and ${count("span")} other sizes` +
        (aligned ? `, and aligned ${aligned} corners on shared lines` : "") +
        (radii.length
          ? `; ${radii.length} ${radii.length === 1 ? "circle or arc keeps its" : "circles and arcs keep their"} radius`
          : "") +
        (parallels.length ? `; ${parallels.length} slanted edges keep their slope` : "") +
        `. Free: ${before} → ${after}.`,
      "success",
    );
  }

  /**
   * Links a group of equal sizes or corners to one name. For sizes the first
   * dimension carries the name; corners follow a new table parameter.
   */
  function linkRule(rule: Extract<RuleSuggestion, { type: "link" }>, rawName: string) {
    const name = rawName.trim();
    if (!parameterNamePattern.test(name)) {
      say("Names use letters, digits and _, and start with a letter (e.g. gap)", "warn");
      return;
    }
    if (dimensionByName(name) || tableParameter(name)) {
      say(`${name} already exists. Pick another name, or type ${name} into each value.`, "warn");
      return;
    }
    if (rule.pointIds.length > 0) {
      setCorners(rule.pointIds, `${name} = ${formatNumber(rule.value, 6)}`);
      return;
    }
    const [first, ...rest] = rule.dimensionIds;
    if (!first) return;
    const result = runAll(
      [
        () => ({ payload: { dimensionId: first, name }, type: "setDimensionParameter" }),
        ...rest.map((dimensionId) => (): CoreCommand => ({
          payload: { dimensionId, expression: name },
          type: "setDimensionParameter",
        })),
      ],
      `Link ${name}`,
    );
    if (result?.status === "committed")
      say(
        `${rule.dimensionIds.length} sizes follow ${name}. Change ${name} to change them all.`,
        "success",
      );
  }

  /** Sets one formula on a group in one step, e.g. corners that follow `corner + gap`. */
  function applyFormula(rule: Extract<RuleSuggestion, { type: "formula" }>) {
    if (rule.pointIds.length > 0) {
      setCorners(rule.pointIds, rule.expression);
      return;
    }
    const result = runAll(
      rule.dimensionIds.map((dimensionId) => (): CoreCommand => ({
        payload: { dimensionId, expression: rule.expression },
        type: "setDimensionParameter",
      })),
      `Follow ${rule.expression}`,
    );
    if (result?.status === "committed")
      say(`${rule.dimensionIds.length} sizes follow ${rule.expression}`, "success");
  }

  /** Nudges a driving dimension by a step (arrow keys in value fields). */
  function nudgeDimension(dimensionId: DimensionId, step: number) {
    const entry = scene.value.dimensionById.get(dimensionId);
    if (!entry || !entry.driving) return;
    const root = entry.dimension.expression
      ? dimensionByName(entry.dimension.expression.trim())
      : undefined;
    const target = root ?? entry;
    if (target.dimension.expression !== undefined) {
      say(
        `${target.dimension.name ?? target.dimension.id} is a formula; change what it uses`,
        "info",
      );
      return;
    }
    const factor = target.constraint.type === "angle" ? 180 / Math.PI : 1;
    const next = Number((target.value * factor + step).toFixed(6));
    if (next <= 0 && target.constraint.type !== "angle") return;
    applyParameterText(target.dimension.id, String(next));
  }

  function setDimension(dimensionId: DimensionId, text: string) {
    applyParameterText(dimensionId, text);
  }

  /** Finds a dimension by its parameter name or id. */
  function dimensionByName(name: string) {
    return scene.value.dimensions.find(
      (entry) => entry.dimension.name === name || entry.dimension.id === name,
    );
  }

  function deleteSelection() {
    if (selectedRegion.value) {
      run({ payload: { regionId: selectedRegion.value }, type: "deleteRegion" }, "Clear fill");
      return;
    }
    if (selection.value.length === 0) return;
    const result = run(
      { payload: { selection: [...selection.value] }, type: "deleteSelection" },
      "Delete",
    );
    if (result.status === "committed") selection.value = [];
  }

  function toggleHelper() {
    const entityIds = selection.value.flatMap((ref) =>
      ref.kind === "entity" ? [ref.entityId] : [],
    );
    if (entityIds.length === 0) {
      settings.helperMode = !settings.helperMode;
      say(
        settings.helperMode
          ? "Construction on: new geometry is drawn as construction, never exported"
          : "Construction off: new geometry is drawn as edges",
        "info",
      );
      bumpTool();
      return;
    }
    const allHelpers = entityIds.every((id) => scene.value.entityById.get(id)?.construction);
    run(
      { payload: { construction: !allHelpers, entityIds }, type: "setEntityConstruction" },
      allHelpers ? "Make edges" : "Make construction",
    );
  }

  function deleteConstraint(constraintId: string) {
    run(
      {
        payload: { selection: [{ constraintId: constraintId as never, kind: "constraint" }] },
        type: "deleteSelection",
      },
      "Remove relation",
    );
  }

  function renameEntity(entityId: string, label: string) {
    run({ payload: { entityId: entityId as never, label }, type: "renameEntity" }, "Rename");
  }

  function setTitle(title: string) {
    if (!title.trim()) return;
    run({ payload: { title: title.trim() }, type: "renameDocument" }, "Rename document");
  }

  // ---------------------------------------------------------------- files

  function persist() {
    try {
      localStorage.setItem(storageKey, projectJsonFromDocument(doc.value));
      autosaved.value = true;
    } catch {
      // Storage can be full or blocked (private mode); the session still works.
      if (autosaved.value)
        say("This browser cannot keep your changes. Save them to a file (⌘S).", "error");
      autosaved.value = false;
    }
  }

  function setReference(next: Reference | null) {
    reference.value = next;
    if (!saveReference(next) && next)
      say("The reference is too large to keep after a reload; it stays for this session.", "warn");
  }

  async function loadReferenceFile(file: File) {
    const next = await readReferenceFile(file).catch(() => null);
    if (!next) {
      say("That file is not an SVG or image the Studio can show", "error");
      return;
    }
    setReference(next);
    fit();
    say(
      `Reference ${next.name} is under the canvas. Move or fade it in the panel on the right.`,
      "success",
    );
  }

  function saveSettings() {
    try {
      localStorage.setItem(settingsKey, JSON.stringify(settings));
    } catch {
      // Settings are a convenience only.
    }
  }

  /**
   * An SVG logo becomes shapes you can edit, as one undo step: undo brings back the mark that was
   * open. What cannot be edited (text, images, filters) is refused with the reason.
   */
  function importSvg(text: string, name: string) {
    const imported = importSupportedSvg(text);
    if (!imported.ok) {
      say(
        `${name} cannot become shapes: ${imported.losses[0]?.detail ?? "unsupported SVG"}. Put it under the canvas with Reference instead.`,
        "error",
      );
      return false;
    }
    const title = name.replace(/\.svg$/i, "") || "Imported mark";
    const document = createShapeDocument(imported.sketch, {}, title);
    const outcome = apply([{ payload: { document }, type: "replaceDocument" }], `Import ${name}`);
    if (outcome.status !== "committed") return false;
    detachFile();
    selection.value = [];
    placements.value = new Map();
    settings.preview = false;
    settings.present = false;
    // The original stays under the canvas, so Preview can say how close the edited mark is.
    void readReferenceFile(new File([text], name, { type: "image/svg+xml" })).then((original) => {
      if (original) setReference({ ...original, name: `${name} (original)`, opacity: 0.2 });
    });
    fit();
    const found = proposals.value.length;
    // Flaws too small to see (points a hair apart, a segment that doubles back) were repaired on
    // the way in; the designer is told, so nothing changes silently.
    const repairs = imported.notices.filter((notice) => notice.code === "geometry-repaired").length;
    say(
      [
        `${name} is now shapes you can edit.`,
        repairs
          ? `Repaired ${repairs} invisible ${repairs === 1 ? "flaw" : "flaws"} in the drawing.`
          : "",
        found
          ? `${found} ${found === 1 ? "rule is" : "rules are"} nearly there: see Found rules on the right.`
          : "Undo brings back the previous mark.",
      ]
        .filter(Boolean)
        .join(" "),
      "success",
    );
    return true;
  }

  /** Rules the drawing nearly follows, for Make exact. Ignored ones stay hidden this session. */
  const ignoredProposals = shallowRef<ReadonlySet<string>>(new Set());
  const allProposals = computed(() => proposeExact(doc.value));
  const proposals = computed(() =>
    allProposals.value.filter((proposal) => !ignoredProposals.value.has(proposal.id)),
  );

  function ignoreProposals(ids: readonly string[]) {
    ignoredProposals.value = new Set([...ignoredProposals.value, ...ids]);
  }

  /**
   * Makes rules exact and keeps them, as one undo step. With no ids it takes every safe rule,
   * again and again until none is left: once curves are arcs, rules about those arcs appear.
   */
  function acceptProposals(ids?: readonly string[]) {
    const result = ids
      ? applyProposals(doc.value, proposeExact(doc.value), ids)
      : makeExact(doc.value, { ignored: ignoredProposals.value });
    const lastSkip = result.skipped.at(-1)?.message ?? "";
    const skipped = result.skipped.length;
    if (result.status === "no-op") {
      say(lastSkip || "Nothing safe to make exact; the rules left need a look", "info");
      return;
    }
    const made = result.applied.length;
    const largest = result.largestChange;
    history.value = recordStep(history.value, result.step);
    setDocument(result.after);
    const size = scene.value.bounds
      ? Math.hypot(
          scene.value.bounds.maxX - scene.value.bounds.minX,
          scene.value.bounds.maxY - scene.value.bounds.minY,
        )
      : 1;
    const moved =
      largest < 1e-6
        ? "The outline did not move."
        : `The outline moved at most ${formatNumber(largest)} (${formatNumber((largest / size) * 100)} % of the mark).`;
    const left = proposals.value.length;
    say(
      [
        `Made ${made} ${made === 1 ? "rule" : "rules"} exact.`,
        moved,
        skipped ? `${skipped} stayed as drawn: ${lastSkip.toLowerCase()}.` : "",
        left ? `${left} ${left === 1 ? "needs" : "need"} a look.` : "One undo reverts it.",
      ]
        .filter(Boolean)
        .join(" "),
      skipped ? "warn" : "success",
    );
  }

  /** The step Undo and Redo would take, for their tooltips. */
  const undoLabel = computed(() => {
    const step = history.value.undo.at(-1);
    return step ? stepName(step) : null;
  });
  const redoLabel = computed(() => {
    const step = history.value.redo.at(-1);
    return step ? stepName(step) : null;
  });

  /** Another document takes the place of this one, as one undo step that brings this one back. */
  function replaceDocument(next: ShapeDocument, label: string) {
    const result = execute(doc.value, { payload: { document: next }, type: "replaceDocument" });
    if (result.status === "committed")
      history.value = recordStep(history.value, {
        author: "designer",
        label,
        transactions: [result.transaction],
      });
    else if (result.status === "rejected") history.value = emptyHistory;
    detachFile();
    selection.value = [];
    placements.value = new Map();
    setDocument(next);
  }

  function newDocument() {
    const unsaved = dirty.value;
    replaceDocument(createDocument({ title: "Untitled mark" }), "New mark");
    savedJson.value = projectJson();
    // A new mark starts in Build, where a reference and the tools show.
    settings.preview = false;
    settings.present = false;
    fit();
    say(
      [
        "New mark.",
        unsaved ? "Undo brings back the previous one." : "",
        reference.value
          ? "The reference stays under the canvas; remove it in the Reference panel."
          : "",
      ]
        .filter(Boolean)
        .join(" "),
      "info",
    );
  }

  function openProject(json: string) {
    const opened = decodeProjectJson(json);
    if (!opened.ok) {
      say(
        opened.reason === "newer"
          ? "This file was made by a newer Shape Studio. Update the app to open it."
          : "That file is not a Lupinum Shape project",
        "error",
      );
      return false;
    }
    replaceDocument(opened.document, `Open ${opened.document.title}`);
    savedJson.value = projectJson();
    fit();
    say(`Opened ${opened.document.title}`, "success");
    return true;
  }

  /** Undo past an opened, new or imported mark shows another mark: Save must not write it here. */
  function leaveFileOf(step: Step) {
    const replaced = step.transactions.some((transaction) =>
      transaction.documentPatches?.some((patch) => patch.kind === "documentReplace"),
    );
    if (replaced) detachFile();
  }

  function detachFile() {
    fileRevision += 1;
    file.value = null;
    void rememberProjectFile(null);
  }

  async function open() {
    try {
      const picked = await pickProjectFile();
      if (!picked) return;
      if (picked.name.toLowerCase().endsWith(".svg") || picked.type === "image/svg+xml") {
        importSvg(picked.text, picked.name);
      } else if (openProject(picked.text)) {
        file.value = { name: picked.name, handle: picked.handle };
        await rememberProjectFile({ ...file.value, json: savedJson.value });
      }
    } catch (error) {
      say(error instanceof Error ? error.message : "Could not open the project", "error");
    }
  }

  async function saveFile(mode: "save" | "saveAs") {
    const currentRevision = fileRevision;
    await restoredFile;
    if (currentRevision !== fileRevision) return;
    const json = projectJson();
    const target = file.value ?? { name: `${fileSlug(doc.value.title)}.lshape.json`, handle: null };
    try {
      const written = await writeProjectFile(target, json, mode);
      if (!written || currentRevision !== fileRevision) return;
      file.value = written;
      savedJson.value = json;
      await rememberProjectFile({ ...written, json });
      say(`Saved ${written.name}`, "success");
    } catch (error) {
      say(error instanceof Error ? error.message : "Could not save the project", "error");
    }
  }

  function save() {
    return saveFile("save");
  }
  function saveAs() {
    return saveFile("saveAs");
  }

  function projectJson() {
    return projectJsonFromDocument(doc.value);
  }

  /** The technical sheet as it exports; its editor shows exactly this. */
  const sheet = computed(() => exportPresentationSvg(doc.value));
  /** The technical sheet is open for editing (notes, dimensions), in place of the slides. */
  const sheetOpen = shallowRef(false);
  /** The Deliver dialog is open. */
  const deliverOpen = shallowRef(false);

  function setPresentation(presentation: Presentation | null, label = "Sheet style") {
    run({ payload: { presentation }, type: "setPresentation" }, label);
  }

  function svg() {
    return exportSketchSvg(doc.value.sketch, {
      ...doc.value.exportSettings,
      title: doc.value.title,
    }).svg;
  }

  const agentPort = {
    document: () => doc.value,
    revision: () => revision,
    preview: (command: CoreCommand, commandId: string) =>
      previewCoreCommand(doc.value, command, {
        commandId,
      }),
    refuseCommit: (result: Extract<CoreResult, { readonly status: "committed" }>) => {
      const outcome = agentStep(result, result.transaction.label);
      return typeof outcome === "string" ? outcome : null;
    },
    commit: (result: Extract<CoreResult, { readonly status: "committed" }>, label: string) => {
      const outcome = agentStep(result, label);
      if (typeof outcome === "string") return outcome;
      history.value = recordStep(history.value, {
        ...outcome.step,
        transactions: [result.transaction],
      });
      setDocument(outcome.after);
      if (outcome.selection) selection.value = outcome.selection;
      bumpTool();
      say(`Agent: ${label}`);
      return null;
    },
    commitStep: (
      before: ShapeDocument,
      after: ShapeDocument,
      step: Step,
      refs?: readonly SelectionRef[],
    ) => {
      if (before !== doc.value) return "The designer changed the mark since; preview again";
      history.value = recordStep(history.value, step);
      setDocument(after);
      if (refs) selection.value = refs;
      bumpTool();
      say(`Agent: ${step.label}`);
      return null;
    },
    undoAgent: () => agentHistory("undo"),
    redoAgent: () => agentHistory("redo"),
    select: (refs: readonly SelectionRef[]) => {
      selection.value = [...refs];
    },
  };

  /** The history step of one previewed command, or why it cannot be one. */
  function agentStep(result: Extract<CoreResult, { readonly status: "committed" }>, label: string) {
    if (result.before !== doc.value) return "The designer changed the mark since; preview again";
    const outcome = applyCommands(doc.value, [result.command], {
      author: "agent",
      label,
      commandIdPrefix: "agent",
    });
    if (outcome.status !== "committed") return outcome.message;
    // Single-command preview evidence cannot describe extra engine follow-ups.
    return outcome.step.transactions.length === 1 &&
      canonicalJson(outcome.after) === canonicalJson(result.after)
      ? outcome
      : "This command needs additional engine changes; send it with apply_batch instead";
  }

  function agentHistory(direction: "undo" | "redo") {
    const step = history.value[direction].at(-1);
    if (step && step.author !== "agent")
      return {
        message: "The designer changed the mark since; ask them to undo",
        transactions: [],
      };
    if (direction === "undo") undo();
    else redo();
    return { message: null, transactions: step?.transactions ?? [] };
  }

  const agentBridge = createAgentBridge({
    agentPort,
    canUndo,
    canRedo,
    dirty,
    selection,
    tool,
  });

  if (unreadable)
    say(
      `The mark this browser kept cannot be read by this version. A copy stays in its storage as "${unreadableKey}".`,
      "error",
    );

  return {
    file,
    dirty,
    open,
    save,
    saveAs,
    agentBridge,
    agentPort,
    history,
    importSvg,
    proposals,
    acceptProposals,
    ignoreProposals,
    undoLabel,
    redoLabel,
    setRegionFill,
    addStroke,
    setStrokeWidth,
    symmetryAxis,
    setSymmetryAxis,
    sheet,
    sheetOpen,
    deliverOpen,
    setPresentation,
    bumpTool,
    camera,
    canRedo,
    canUndo,
    commitDimensionEdit,
    deleteConstraint,
    deleteSelection,
    dimensions,
    doc,
    drawnScene,
    editing,
    emphasis,
    emphasisPoints,
    loadReferenceFile,
    reference,
    setReference,
    fields,
    fit,
    host,
    hover,
    memory,
    messages,
    newDocument,
    openProject,
    overlay,
    pan,
    placements,
    pointer,
    pointerDown,
    pointerLeave,
    pointerMove,
    pointerUp,
    projectJson,
    prompt,
    redo,
    relation,
    renameEntity,
    repeatLastTool,
    resize,
    run,
    saveSettings,
    say,
    scene,
    selectedRegion,
    selection,
    applyFormula,
    linkRule,
    lockLayout,
    addParameter,
    movePoint,
    setCorners,
    setNamedValue,
    tableParameter,
    setDimension,
    setMeasure,
    nudgeDimension,
    dimensionByName,
    setTitle,
    setTool,
    settings,
    snap,
    svg,
    autosaved,
    toScreen,
    toggleHelper,
    tool,
    toolVersion,
    tracked,
    undo,
    zoom,
    zoomCenter,
  };
}

/** The mark this browser kept. One that cannot be read is put aside before autosave replaces it. */
function loadSavedDocument(): { document: ShapeDocument | null; unreadable: boolean } {
  try {
    const json = localStorage.getItem(storageKey);
    if (!json) return { document: null, unreadable: false };
    const decoded = decodeProjectJson(json);
    if (decoded.ok) return { document: decoded.document, unreadable: false };
    localStorage.setItem(unreadableKey, json);
    return { document: null, unreadable: true };
  } catch {
    return { document: null, unreadable: false };
  }
}

function loadSettings(): Partial<ViewSettings> {
  try {
    const raw = localStorage.getItem(settingsKey);
    return raw ? (JSON.parse(raw) as Partial<ViewSettings>) : {};
  } catch {
    return {};
  }
}
