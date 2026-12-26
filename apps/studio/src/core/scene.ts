import {
  analyzeSketchConstraints,
  analyzeSketchFreedom,
  isDimensionalConstraint,
  type SketchConstraintAnalysis,
  type SketchFreedomAnalysis,
} from "@lupinum/shape/constraints";
import {
  computeEntitiesBounds,
  planCornerRoundings,
  rebuildClosedContours,
  rebuildRegions,
  serializeContourPath,
  strokePath,
  type StrokePath,
  type Bounds,
  type ContourDirection,
  type CornerRounding,
  type DerivedContour,
  type DerivedRegion,
} from "@lupinum/shape/geometry";
import {
  constraintTargets,
  type SketchStroke,
  dimensionValue,
  getConstraint,
  pointIdForEntityNode,
  resolveEntities,
  type ConstraintId,
  type DimensionalSketchConstraint,
  type DimensionId,
  type EntityId,
  type EntityNodeRef,
  type NodeKind,
  type PointId,
  type ResolvedSketchEntity,
  type ShapeDocument,
  type SketchConstraint,
  type SketchDimension,
  type SketchPoint,
  type SketchPointRecord,
} from "@lupinum/shape/model";

/** How finished a piece of geometry is, in the words the canvas shows. */
export type DefinitionState = "defined" | "free" | "conflict" | "helper";

export type Incidence = { readonly entityId: EntityId; readonly node: NodeKind };

export type ClosedLoop = {
  readonly contour: DerivedContour;
  /** SVG path data in model coordinates. */
  readonly d: string;
  readonly entityIds: readonly EntityId[];
  readonly area: number;
};

export type SceneDimension = {
  readonly dimension: SketchDimension;
  readonly constraint: DimensionalSketchConstraint;
  readonly value: number;
  readonly driving: boolean;
};

export type Scene = {
  readonly doc: ShapeDocument;
  readonly entities: readonly ResolvedSketchEntity[];
  readonly entityById: ReadonlyMap<EntityId, ResolvedSketchEntity>;
  readonly points: ReadonlyMap<PointId, SketchPoint>;
  readonly lockedPointIds: ReadonlySet<PointId>;
  readonly incidences: ReadonlyMap<PointId, readonly Incidence[]>;
  readonly loops: readonly ClosedLoop[];
  /** Rounded corners as drawn: tangent points, radius (after clamping) and center. */
  readonly roundings: ReadonlyMap<PointId, CornerRounding>;
  /** The corner each point asks for: radius and the formula it follows. */
  readonly cornerSpecs: ReadonlyMap<PointId, NonNullable<SketchPointRecord["corner"]>>;
  /** Corners that cannot round: not between two straight edges, or on a straight line. */
  readonly unroundable: ReadonlySet<PointId>;
  readonly regions: readonly DerivedRegion[];
  /** Stroked paths: each stroke with the chain of edges it runs along. */
  readonly strokes: readonly { readonly stroke: SketchStroke; readonly path: StrokePath }[];
  readonly regionByEntity: ReadonlyMap<EntityId, DerivedRegion>;
  readonly constraintsByEntity: ReadonlyMap<EntityId, readonly SketchConstraint[]>;
  readonly constraintsByPoint: ReadonlyMap<PointId, readonly SketchConstraint[]>;
  readonly dimensions: readonly SceneDimension[];
  readonly dimensionByConstraint: ReadonlyMap<ConstraintId, SceneDimension>;
  readonly dimensionById: ReadonlyMap<DimensionId, SceneDimension>;
  readonly analysis: SketchConstraintAnalysis;
  readonly freedom: SketchFreedomAnalysis;
  readonly definition: ReadonlyMap<EntityId, DefinitionState>;
  /**
   * Every size and relation is set; only the whole mark can still slide (two
   * degrees of freedom, every point free on both axes). Designers call this done.
   */
  readonly positionOnly: boolean;
  readonly bounds: Bounds | null;
  /** Display names: the entity label, or "Line 3" numbered per kind in drawing order. */
  readonly names: ReadonlyMap<EntityId, string>;
};

const candidateNodes: Record<ResolvedSketchEntity["kind"], readonly NodeKind[]> = {
  arc: ["center", "arcStart", "arcEnd"],
  bezier: ["start", "control1", "control2", "end"],
  circle: ["center"],
  ellipse: ["center"],
  line: ["start", "end"],
};

/**
 * Derives everything the canvas needs from one document revision. Pass
 * `inherit` for transient previews: they reuse its solve analysis instead of
 * re-running the solver on every pointer move.
 */
export function buildScene(doc: ShapeDocument, inherit?: Scene): Scene {
  const sketch = doc.sketch;
  const entities = resolveEntities(sketch).filter((entity) => entity.hidden !== true);
  const entityById = new Map(entities.map((entity) => [entity.id, entity]));
  const points = new Map(sketch.points.map((point) => [point.id, { x: point.x, y: point.y }]));
  const lockedPointIds = new Set(
    sketch.points.flatMap((point) => (point.locked === true ? [point.id] : [])),
  );

  const incidences = new Map<PointId, Incidence[]>();
  for (const entity of entities) {
    for (const node of candidateNodes[entity.kind]) {
      const pointId = pointIdForEntityNode(entity, node);
      if (!pointId) continue;
      const list = incidences.get(pointId) ?? [];
      list.push({ entityId: entity.id, node });
      incidences.set(pointId, list);
    }
  }

  const cornerPlan = planCornerRoundings(sketch.points, entities);
  const cornerSpecs = new Map(
    sketch.points.flatMap((point) => (point.corner ? [[point.id, point.corner] as const] : [])),
  );
  const loopSource = entities.filter((entity) => !entity.construction);
  const connectivity = rebuildClosedContours(loopSource);
  const loops: ClosedLoop[] = connectivity.contours.flatMap((contour) => {
    const d = serializeContourPath(contour, loopSource, String, false, cornerPlan.roundings);
    if (!d) return [];
    return [
      {
        area: Math.abs(polygonArea(sampleLoop(contour, entityById))),
        contour,
        d,
        entityIds: contour.entityIds,
      },
    ];
  });

  const regions = sketch.regions.length > 0 ? rebuildRegions(sketch).regions : [];
  const strokes = (sketch.strokes ?? []).flatMap((stroke) => {
    const { path } = strokePath(sketch, stroke);
    return path ? [{ path, stroke }] : [];
  });
  const regionByEntity = new Map<EntityId, DerivedRegion>();
  for (const region of regions) for (const id of region.entityIds) regionByEntity.set(id, region);

  const constraintsByEntity = new Map<EntityId, SketchConstraint[]>();
  const constraintsByPoint = new Map<PointId, SketchConstraint[]>();
  for (const constraint of sketch.constraints) {
    for (const target of constraintTargets(constraint)) {
      if (target.kind === "point") {
        pushTo(constraintsByPoint, target.pointId, constraint);
        for (const incidence of incidences.get(target.pointId) ?? [])
          pushTo(constraintsByEntity, incidence.entityId, constraint);
      } else {
        pushTo(constraintsByEntity, target.entityId, constraint);
      }
    }
  }

  const dimensions: SceneDimension[] = sketch.dimensions.flatMap((dimension) => {
    const constraint = getConstraint(sketch, dimension.constraintId);
    if (!constraint || !isDimensionalConstraint(constraint)) return [];
    return [
      {
        constraint,
        dimension,
        driving: constraint.mode === "driving",
        value: dimensionValue(sketch, dimension) ?? 0,
      },
    ];
  });
  const dimensionByConstraint = new Map(dimensions.map((entry) => [entry.constraint.id, entry]));
  const dimensionById = new Map(dimensions.map((entry) => [entry.dimension.id, entry]));

  const analysis = inherit ? inherit.analysis : analyzeSketchConstraints(sketch);
  const freedom = inherit ? inherit.freedom : analyzeSketchFreedom(sketch);
  const conflictEntities = new Set<EntityId>();
  for (const constraintId of analysis.conflictConstraintIds) {
    const constraint = getConstraint(sketch, constraintId);
    if (!constraint) continue;
    for (const target of constraintTargets(constraint)) {
      if (target.kind === "point") {
        for (const incidence of incidences.get(target.pointId) ?? [])
          conflictEntities.add(incidence.entityId);
      } else conflictEntities.add(target.entityId);
    }
  }
  const positionOnly =
    analysis.status === "under-constrained" &&
    analysis.degreesOfFreedom === 2 &&
    freedom.status === "solved" &&
    freedom.points.size > 0 &&
    [...freedom.points.values()].every((point) => point.freeAxes === 2);
  const definition = new Map<EntityId, DefinitionState>();
  for (const entity of entities) {
    const inherited = inherit?.definition.get(entity.id);
    definition.set(
      entity.id,
      inherited && !entity.construction
        ? inherited
        : conflictEntities.has(entity.id)
          ? "conflict"
          : entity.construction
            ? "helper"
            : positionOnly ||
                (freedom.status === "solved" && freedom.definedEntityIds.has(entity.id))
              ? "defined"
              : "free",
    );
  }

  const names = new Map<EntityId, string>();
  const counters = new Map<string, number>();
  for (const entity of entities) {
    const kind = kindName(entity);
    const next = (counters.get(kind) ?? 0) + 1;
    counters.set(kind, next);
    names.set(entity.id, entity.label || `${kind} ${next}`);
  }

  return {
    analysis,
    names,
    bounds: entities.length > 0 ? computeEntitiesBounds(entities) : null,
    constraintsByEntity,
    constraintsByPoint,
    cornerSpecs,
    definition,
    positionOnly,
    dimensionByConstraint,
    dimensionById,
    dimensions,
    doc,
    entities,
    entityById,
    freedom,
    incidences,
    lockedPointIds,
    loops,
    points,
    regionByEntity,
    regions,
    strokes,
    roundings: cornerPlan.roundings,
    unroundable: new Set(cornerPlan.skipped.map((corner) => corner.pointId)),
  };
}

export function nodeRefForPoint(
  scene: Scene,
  entityId: EntityId,
  pointId: PointId,
): EntityNodeRef | null {
  const incidence = scene.incidences.get(pointId)?.find((entry) => entry.entityId === entityId);
  return incidence ? { entityId, kind: "node", node: incidence.node } : null;
}

/** Points shared by two entities (their welded joints). */
export function sharedPoints(scene: Scene, first: EntityId, second: EntityId): PointId[] {
  const shared: PointId[] = [];
  for (const [pointId, list] of scene.incidences) {
    if (
      list.some((entry) => entry.entityId === first) &&
      list.some((entry) => entry.entityId === second)
    )
      shared.push(pointId);
  }
  return shared;
}

/** Every point id that belongs to an entity, including arc and circle centers. */
export function entityPoints(scene: Scene, entityId: EntityId): PointId[] {
  const result: PointId[] = [];
  for (const [pointId, list] of scene.incidences) {
    if (list.some((entry) => entry.entityId === entityId)) result.push(pointId);
  }
  return result;
}

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) {
    if (!list.includes(value)) list.push(value);
  } else map.set(key, [value]);
}

function sampleLoop(
  contour: DerivedContour,
  entityById: ReadonlyMap<EntityId, ResolvedSketchEntity>,
) {
  const samples: SketchPoint[] = [];
  for (const edge of contour.edges) {
    const entity = entityById.get(edge.entityId);
    if (!entity) continue;
    const local: SketchPoint[] = [];
    if (entity.kind === "line") local.push(entity.start, entity.end);
    else if (entity.kind === "circle") {
      for (let index = 0; index < 32; index += 1) {
        const angle = (index / 32) * Math.PI * 2;
        local.push({
          x: entity.center.x + Math.cos(angle) * entity.radius,
          y: entity.center.y + Math.sin(angle) * entity.radius,
        });
      }
    } else if (entity.kind === "arc") {
      const direction = entity.sweepDirection === "positive" ? 1 : -1;
      let span = direction * (entity.endAngle - entity.startAngle);
      span = ((span % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) || Math.PI * 2;
      for (let index = 0; index <= 16; index += 1) {
        const angle = entity.startAngle + direction * span * (index / 16);
        local.push({
          x: entity.center.x + Math.cos(angle) * entity.radius,
          y: entity.center.y + Math.sin(angle) * entity.radius,
        });
      }
    } else if (entity.kind === "bezier") {
      for (let index = 0; index <= 16; index += 1) {
        const t = index / 16;
        const u = 1 - t;
        local.push({
          x:
            u ** 3 * entity.start.x +
            3 * u * u * t * entity.control1.x +
            3 * u * t * t * entity.control2.x +
            t ** 3 * entity.end.x,
          y:
            u ** 3 * entity.start.y +
            3 * u * u * t * entity.control1.y +
            3 * u * t * t * entity.control2.y +
            t ** 3 * entity.end.y,
        });
      }
    }
    if (edge.direction === "reverse") local.reverse();
    samples.push(...local);
  }
  return samples;
}

function polygonArea(points: readonly SketchPoint[]) {
  let area = 0;
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index]!;
    const b = points[(index + 1) % points.length]!;
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}

/** Point-in-loop test on the sampled outline (even-odd). */
/**
 * The edge a region uses to name a loop. An edge that two faces share also
 * says which way the loop runs along it, so the region knows its side.
 */
export function loopSeed(
  scene: Scene,
  loop: ClosedLoop,
): { entityId: EntityId; direction?: ContourDirection } {
  const shared = (entityId: EntityId) =>
    scene.loops.some((other) => other !== loop && other.entityIds.includes(entityId));
  const own = loop.contour.edges.find((edge) => !shared(edge.entityId));
  if (own) return { entityId: own.entityId };
  const edge = loop.contour.edges[0]!;
  return { direction: edge.direction, entityId: edge.entityId };
}

/**
 * Whether two outlines cross without sharing points: part of `other` lies
 * inside `loop` and part outside (a bite, a Venn lens). Sampled, so a touch
 * at one point does not count.
 */
export function loopsCross(scene: Scene, loop: ClosedLoop, other: ClosedLoop) {
  if (loopsMeet(loop, other)) return false;
  let inside = false;
  let outside = false;
  for (const point of sampleLoop(other.contour, scene.entityById)) {
    if (loopContains(scene, loop, point)) inside = true;
    else outside = true;
    if (inside && outside) return true;
  }
  return false;
}

/** Whether two loops meet: faces cut from one outline share points, a hole never does. */
export function loopsMeet(first: ClosedLoop, second: ClosedLoop) {
  const shared = new Set<PointId>(second.contour.pointIds);
  return first.contour.pointIds.some((pointId) => shared.has(pointId));
}

/** The loop a region seed names, or undefined when the seed is ambiguous or gone. */
export function seededLoop(scene: Scene, entityId: EntityId, direction?: ContourDirection) {
  const matches = scene.loops.filter((loop) =>
    loop.contour.edges.some(
      (edge) => edge.entityId === entityId && (!direction || edge.direction === direction),
    ),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

export function loopContains(scene: Scene, loop: ClosedLoop, point: SketchPoint) {
  const polygon = sampleLoop(loop.contour, scene.entityById);
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const a = polygon[index]!;
    const b = polygon[previous]!;
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    )
      inside = !inside;
  }
  return inside;
}

/** The word people use for an entity's kind: "Line", "Curve", "Construction". */
export function kindName(entity: { readonly kind: string; readonly construction?: boolean }) {
  if (entity.construction) return "Construction";
  if (entity.kind === "bezier") return "Curve";
  return entity.kind[0]!.toUpperCase() + entity.kind.slice(1);
}
