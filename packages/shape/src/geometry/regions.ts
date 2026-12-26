import type { ResolvedSketchEntity } from "../model/entity";
import type { EntityId, PointId, RegionId } from "../model/ids";
import { unsafeBrandRegionId } from "../model/ids";
import type { SketchPoint } from "../model/point";
import type { LoopSeed, SketchRegion } from "../model/region";
import { regionSeedEntityIds } from "../model/region";
import type { SketchState } from "../model/sketch";
import { resolveEntities } from "../model/resolveEntity";
import {
  approximateClosedContour,
  refineApproximationSegment,
  type ApproximationSegment,
  type ClosedContourApproximation,
} from "./contourApproximation";
import { planCornerRoundings, type CornerRounding } from "./cornerRounding";
import { serializeContourPath } from "./contourPaths";
import {
  rebuildClosedContours,
  type ConnectivityDiagnostic,
  type ContourDirection,
  type DerivedContour,
} from "./connectivity";
import {
  type ArrangementFace,
  buildArrangementFromEntities,
  containingLoopsFromEntities,
  mergeArrangementFaces,
} from "./arrangement";
import { modelCoordinateTolerance, modelPointsCoincide } from "./numericPolicy";
import { distanceToSegment } from "./distanceToEntity";
import { pathLoops, pointInLoops } from "./pathLoops";
import { intersectLineSegments } from "./segmentIntersections";

export type RegionDiagnosticCode =
  | "region.approximation-ambiguous"
  | "region.boundary-touch"
  | "region.branched-contour"
  | "region.duplicate-boundary-role"
  | "region.hole-outside-outer"
  | "region.missing-seed"
  | "region.overlapping-fills"
  | "region.open-contour"
  | "region.self-intersection"
  | "region.shared-edge"
  | "region.unsupported-boundary"
  | "region.zero-area";

export type RegionDiagnostic = {
  readonly code: RegionDiagnosticCode;
  readonly contourIds: readonly string[];
  readonly entityIds: readonly EntityId[];
  readonly message: string;
  readonly regionId: RegionId;
};

export type DerivedRegion = {
  readonly d: string;
  readonly entityIds: readonly EntityId[];
  readonly fill: SketchRegion["fill"];
  readonly fillRule: "evenodd" | "nonzero";
  readonly holeContourIds: readonly string[];
  readonly id: RegionId;
  readonly outerContourId: string;
};

export type RegionRebuildResult = {
  readonly diagnostics: readonly RegionDiagnostic[];
  readonly regions: readonly DerivedRegion[];
};

export type RegionIntent = {
  readonly area?: SketchRegion["area"];
  readonly fillRule: SketchRegion["fillRule"];
  readonly holeSeedEntityIds: readonly EntityId[];
  readonly outerSeedEntityId: EntityId;
  readonly outerSeedDirection?: ContourDirection;
  readonly replacingRegionId?: RegionId;
};

export type RegionIntentDiagnostic = Omit<RegionDiagnostic, "regionId">;

export type RegionIntentEvaluation = {
  readonly diagnostics: readonly RegionIntentDiagnostic[];
  readonly valid: boolean;
};

export type RegionPointMembership = "boundary" | "indeterminate" | "inside" | "outside";

export type RegionPointMembershipResult = {
  readonly diagnostics: readonly RegionDiagnostic[];
  readonly membership: RegionPointMembership;
  readonly regionId: RegionId;
};

type SupportedContour = {
  readonly approximation: ClosedContourApproximation;
  readonly bounds: ApproximationBounds;
  readonly contour: DerivedContour;
  readonly path: string;
};

type ApproximationBounds = {
  readonly maxX: number;
  readonly maxY: number;
  readonly minX: number;
  readonly minY: number;
};

/**
 * One command checks and draws the same sketch several times. Points, entities and Regions are
 * replaced, never changed, so the same ones in the same order give the same result. The lists
 * themselves may be edited in place (the studio store does), so they are compared by member.
 */
const lastRebuild = new WeakMap<
  object,
  { inputs: readonly object[]; result: RegionRebuildResult }
>();

/** Rebuilds durable Region intent from canonical topology without appearance inference. */
export function rebuildRegions(
  state: SketchState,
  format: (value: number) => string = String,
): RegionRebuildResult {
  const key = state.regions[0];
  if (!key) return { diagnostics: [], regions: [] };
  if (format !== String) return computeRegions(state, format);
  const inputs = [...state.points, ...state.entities, ...state.regions];
  const last = lastRebuild.get(key);
  if (last?.inputs.length === inputs.length && last.inputs.every((item, i) => item === inputs[i]))
    return last.result;
  const result = computeRegions(state, format);
  lastRebuild.set(key, { inputs, result });
  return result;
}

function computeRegions(
  state: SketchState,
  format: (value: number) => string,
): RegionRebuildResult {
  const entities = resolveEntities(state);
  const { roundings } = planCornerRoundings(state.points, entities);
  const entityById = new Map(entities.map((entity) => [entity.id, entity]));
  const connectivity = rebuildClosedContours(entities);
  const contourByEntityId = indexContours(connectivity.contours);

  const diagnostics: RegionDiagnostic[] = [];
  const candidates: Array<{
    holes: DerivedContour[];
    outer: DerivedContour;
    region: SketchRegion;
  }> = [];

  for (const region of [...state.regions].sort((first, second) =>
    first.id.localeCompare(second.id),
  )) {
    if (region.area) continue;
    const outer = contourForSeed(
      region,
      region.outerSeedEntityId,
      contourByEntityId,
      connectivity.diagnostics,
      diagnostics,
      region.outerSeedDirection,
    );
    const holes = region.holeSeedEntityIds.map((seed) =>
      contourForSeed(region, seed, contourByEntityId, connectivity.diagnostics, diagnostics),
    );
    if (!outer || holes.some((hole) => hole === null)) continue;
    candidates.push({
      holes: holes.filter((hole): hole is DerivedContour => hole !== null),
      outer,
      region,
    });
  }

  const invalidRegionIds = duplicateBoundaryRegions(candidates, diagnostics);
  const supportedCache = new Map<string, SupportedContour | null>();
  const prepared: Array<{
    readonly candidate: (typeof candidates)[number];
    readonly holes: readonly SupportedContour[];
    readonly outer: SupportedContour;
  }> = [];
  for (const candidate of candidates) {
    if (invalidRegionIds.has(candidate.region.id)) continue;
    const outer = validateSupportedContour(
      candidate.region,
      candidate.outer,
      entityById,
      supportedCache,
      diagnostics,
    );
    const holes = candidate.holes
      .map((contour) =>
        validateSupportedContour(
          candidate.region,
          contour,
          entityById,
          supportedCache,
          diagnostics,
        ),
      )
      .filter((contour): contour is SupportedContour => contour !== null);
    if (!outer || holes.length !== candidate.holes.length) continue;
    if (!validateHoleRelations(candidate.region, outer, holes, diagnostics)) continue;
    prepared.push({ candidate, holes, outer });
  }
  validateOuterRelations(prepared, invalidRegionIds, diagnostics);

  const faceSelections = selectRegionFaces(
    [
      ...prepared.map(({ candidate }) => candidate.region),
      ...state.regions.filter((region) => region.area),
    ],
    entities,
    diagnostics,
  );
  validateFaceRelations(state.regions, faceSelections, invalidRegionIds, diagnostics);

  const regions: DerivedRegion[] = [];
  for (const { candidate, holes, outer } of prepared) {
    if (invalidRegionIds.has(candidate.region.id)) continue;
    const orderedHoles = [...holes].sort((first, second) =>
      first.contour.id.localeCompare(second.contour.id),
    );
    regions.push({
      d: [
        orientedContourPath(outer, 1, entities, format, roundings),
        ...orderedHoles.map((hole) => orientedContourPath(hole, -1, entities, format, roundings)),
      ].join(" "),
      entityIds: [
        ...candidate.outer.entityIds,
        ...orderedHoles.flatMap((hole) => hole.contour.entityIds),
      ],
      fill: candidate.region.fill,
      fillRule: candidate.region.fillRule,
      holeContourIds: orderedHoles.map((hole) => hole.contour.id),
      id: candidate.region.id,
      outerContourId: candidate.outer.id,
    });
  }

  regions.push(
    ...rebuildAreaRegions(
      state.regions,
      entities,
      diagnostics,
      format,
      roundings,
      faceSelections,
    ).filter((region) => !invalidRegionIds.has(region.id)),
  );
  regions.sort((first, second) => first.id.localeCompare(second.id));
  diagnostics.sort((first, second) => diagnosticKey(first).localeCompare(diagnosticKey(second)));
  return { diagnostics, regions };
}

/** One face selection is shared by validation and area path rebuilding. */
function selectRegionFaces(
  intents: readonly SketchRegion[],
  entities: readonly ResolvedSketchEntity[],
  diagnostics: RegionDiagnostic[],
): ReadonlyMap<RegionId, readonly ArrangementFace[]> {
  const selections = new Map<RegionId, readonly ArrangementFace[]>();
  if (!intents.some((region) => region.area)) return selections;
  const drawn = entities.filter((entity) => !entity.hidden && !entity.construction);
  const connectivity = rebuildClosedContours(drawn);
  const loopByEntityId = indexContours(connectivity.contours);
  const arrangement = buildArrangementFromEntities(drawn);
  const memberships = new Map(
    arrangement.faces.map((face) => [
      face.id,
      new Set(containingLoopsFromEntities(drawn, face.samplePoint).map((loop) => loop.id)),
    ]),
  );
  for (const region of intents) {
    const resolveSeed = (seed: LoopSeed) =>
      contourForSeed(
        region,
        seed.entityId,
        loopByEntityId,
        connectivity.diagnostics,
        diagnostics,
        seed.direction,
      );
    const insideSeeds = region.area?.inside ?? [
      {
        entityId: region.outerSeedEntityId,
        ...(region.outerSeedDirection === undefined
          ? {}
          : { direction: region.outerSeedDirection }),
      },
    ];
    const outsideSeeds =
      region.area?.outside ?? region.holeSeedEntityIds.map((entityId) => ({ entityId }));
    const clauses = [
      { inside: insideSeeds, outside: outsideSeeds },
      ...(region.area?.alternatives ?? []),
    ].map((clause) => ({
      inside: clause.inside.map(resolveSeed),
      outside: clause.outside.map(resolveSeed),
    }));
    if (clauses.some((clause) => [...clause.inside, ...clause.outside].includes(null))) continue;
    selections.set(
      region.id,
      arrangement.faces.filter((face) => {
        const containing = memberships.get(face.id)!;
        return clauses.some(
          ({ inside, outside }) =>
            inside.every((loop) => loop && containing.has(loop.id)) &&
            outside.every((loop) => loop && !containing.has(loop.id)),
        );
      }),
    );
  }
  return selections;
}

function validateFaceRelations(
  regions: readonly SketchRegion[],
  selections: ReadonlyMap<RegionId, readonly ArrangementFace[]>,
  invalid: Set<RegionId>,
  diagnostics: RegionDiagnostic[],
) {
  for (let firstIndex = 0; firstIndex < regions.length; firstIndex += 1) {
    const first = regions[firstIndex]!;
    const firstFaces = new Set(selections.get(first.id)?.map((face) => face.id));
    for (const second of regions.slice(firstIndex + 1)) {
      if (!first.area && !second.area) continue;
      if (!selections.get(second.id)?.some((face) => firstFaces.has(face.id))) continue;
      for (const region of [first, second]) {
        invalid.add(region.id);
        diagnostics.push({
          code: "region.overlapping-fills",
          contourIds: [],
          entityIds: [...new Set([first, second].flatMap(regionSeedEntityIds))].sort(),
          message: `These fills overlap; each area can have one fill (${first.id}, ${second.id})`,
          regionId: region.id,
        });
      }
    }
  }
}

function rebuildAreaRegions(
  intents: readonly SketchRegion[],
  entities: readonly ResolvedSketchEntity[],
  diagnostics: RegionDiagnostic[],
  format: (value: number) => string,
  roundings?: ReadonlyMap<PointId, CornerRounding>,
  selections = selectRegionFaces(intents, entities, diagnostics),
): DerivedRegion[] {
  const regions: DerivedRegion[] = [];
  for (const region of intents) {
    if (!region.area) continue;
    const selected = selections.get(region.id);
    if (!selected) continue;
    const boundaries = mergeArrangementFaces(entities, selected, format, roundings);
    if (!boundaries.length) continue;
    const outers = boundaries.filter((boundary) => boundary.area < 0);
    regions.push({
      id: region.id,
      fill: region.fill,
      fillRule: region.fillRule,
      d: boundaries.map((boundary) => boundary.d).join(" "),
      entityIds: [...new Set(boundaries.flatMap((boundary) => boundary.entityIds))],
      outerContourId: outers.map((boundary) => boundary.id).join("|"),
      holeContourIds: boundaries
        .filter((boundary) => boundary.area > 0)
        .map((boundary) => boundary.id),
    });
  }
  return regions;
}

/**
 * Projects Region paths from topology that has already passed command/import
 * validation. This deliberately skips pairwise boundary classification, so it
 * is suitable for interactive rendering while `rebuildRegions` remains the
 * authority at mutation, import, inspection, and export boundaries.
 */
export function projectValidatedRegions(
  regions: readonly SketchRegion[],
  entities: readonly ResolvedSketchEntity[],
  contours: readonly DerivedContour[],
  format: (value: number) => string = String,
  roundings?: ReadonlyMap<PointId, CornerRounding>,
): readonly DerivedRegion[] {
  const entityById = new Map(entities.map((entity) => [entity.id, entity]));
  const contourByEntityId = indexContours(contours);

  const areaRegions = new Map(
    rebuildAreaRegions(regions, entities, [], format, roundings).map((region) => [
      region.id,
      region,
    ]),
  );
  return [...regions]
    .sort((first, second) => first.id.localeCompare(second.id))
    .flatMap((region) => {
      if (region.area) {
        const derived = areaRegions.get(region.id);
        return derived ? [derived] : [];
      }
      const outerContour = selectContour(
        contourByEntityId.get(region.outerSeedEntityId),
        region.outerSeedEntityId,
        region.outerSeedDirection,
      );
      const holeContours = region.holeSeedEntityIds.map((seed) =>
        selectContour(contourByEntityId.get(seed), seed),
      );
      if (!outerContour || holeContours.some((contour) => contour === undefined)) return [];
      const outer = supportedContourForClassification(outerContour, entityById);
      const holes = holeContours
        .map((contour) => (contour ? supportedContourForClassification(contour, entityById) : null))
        .filter((contour): contour is SupportedContour => contour !== null)
        .sort((first, second) => first.contour.id.localeCompare(second.contour.id));
      if (!outer || holes.length !== holeContours.length) return [];

      return [
        {
          d: [
            orientedContourPath(outer, 1, entities, format, roundings),
            ...holes.map((hole) => orientedContourPath(hole, -1, entities, format, roundings)),
          ].join(" "),
          entityIds: [
            ...outerContour.entityIds,
            ...holes.flatMap((hole) => hole.contour.entityIds),
          ],
          fill: region.fill,
          fillRule: region.fillRule,
          holeContourIds: holes.map((hole) => hole.contour.id),
          id: region.id,
          outerContourId: outerContour.id,
        } satisfies DerivedRegion,
      ];
    });
}

/** Evaluates proposed Region intent without adding durable state or allocating an ID. */
export function evaluateRegionIntent(
  state: SketchState,
  intent: RegionIntent,
): RegionIntentEvaluation {
  const candidateId = unusedCandidateRegionId(state);
  const candidate: SketchRegion = {
    ...(intent.area === undefined ? {} : { area: intent.area }),
    fill: "currentColor",
    fillRule: intent.fillRule,
    holeSeedEntityIds: [...intent.holeSeedEntityIds],
    id: candidateId,
    outerSeedEntityId: intent.outerSeedEntityId,
    ...(intent.outerSeedDirection === undefined
      ? {}
      : { outerSeedDirection: intent.outerSeedDirection }),
  };
  const retainedRegions = intent.replacingRegionId
    ? state.regions.filter((region) => region.id !== intent.replacingRegionId)
    : state.regions;
  const result = rebuildRegions({ ...state, regions: [...retainedRegions, candidate] });
  const diagnostics = result.diagnostics
    .filter((diagnostic) => diagnostic.regionId === candidateId)
    .map(({ code, contourIds, entityIds, message }) => ({
      code,
      contourIds,
      entityIds,
      message,
    }));
  return { diagnostics, valid: diagnostics.length === 0 };
}

/**
 * Where a model-space point lies in a Region: asked of the path the Region is drawn with, so the
 * answer agrees with the picture, rounded corners included.
 */
export function classifyPointInRegion(
  state: SketchState,
  regionId: RegionId,
  point: SketchPoint,
): RegionPointMembershipResult {
  const rebuilt = rebuildRegions(state);
  const diagnostics = rebuilt.diagnostics.filter((diagnostic) => diagnostic.regionId === regionId);
  const region = rebuilt.regions.find((candidate) => candidate.id === regionId);
  const loops = region && pathLoops(region.d);
  return {
    diagnostics,
    membership: loops
      ? pointInLoops(
          loops.map((loop) => loop.pieces),
          region.fillRule,
          point,
        )
      : "indeterminate",
    regionId,
  };
}

function unusedCandidateRegionId(state: SketchState): RegionId {
  let serial = 0;
  while (state.regions.some((region) => region.id === `__candidate-region-${serial}__`))
    serial += 1;
  return unsafeBrandRegionId(`__candidate-region-${serial}__`);
}

function validateOuterRelations(
  prepared: readonly {
    readonly candidate: { readonly region: SketchRegion };
    readonly holes: readonly SupportedContour[];
    readonly outer: SupportedContour;
  }[],
  invalid: Set<RegionId>,
  diagnostics: RegionDiagnostic[],
) {
  for (let firstIndex = 0; firstIndex < prepared.length; firstIndex += 1) {
    for (let secondIndex = firstIndex + 1; secondIndex < prepared.length; secondIndex += 1) {
      const first = prepared[firstIndex]!;
      const second = prepared[secondIndex]!;
      const sharedEdges = first.outer.contour.entityIds.some((id) =>
        second.outer.contour.entityIds.includes(id),
      );
      const boundary = boundaryRelation(first.outer, second.outer, sharedEdges, true);
      const secondInsideFirst = hasInteriorBoundaryPoint(second.outer, first.outer);
      const firstInsideSecond = hasInteriorBoundaryPoint(first.outer, second.outer);
      const secondIsIsland =
        secondInsideFirst &&
        first.holes.some(
          (hole) =>
            boundaryRelation(hole, second.outer, false, true) === null &&
            boundaryOtherwiseInside(second.outer, hole),
        );
      const firstIsIsland =
        firstInsideSecond &&
        second.holes.some(
          (hole) =>
            boundaryRelation(hole, first.outer, false, true) === null &&
            boundaryOtherwiseInside(first.outer, hole),
        );
      if (
        !boundary &&
        (!secondInsideFirst || secondIsIsland) &&
        (!firstInsideSecond || firstIsIsland)
      ) {
        continue;
      }
      invalid.add(first.candidate.region.id);
      invalid.add(second.candidate.region.id);
      const code =
        boundary === "region.shared-edge" ? "region.shared-edge" : "region.boundary-touch";
      addPairDiagnostic(
        first.candidate.region,
        first.outer,
        second.outer,
        diagnostics,
        code,
        "Region outer contours intersect or overlap",
      );
      addPairDiagnostic(
        second.candidate.region,
        first.outer,
        second.outer,
        diagnostics,
        code,
        "Region outer contours intersect or overlap",
      );
    }
  }
}

function indexContours(contours: readonly DerivedContour[]) {
  const index = new Map<EntityId, DerivedContour[]>();
  for (const contour of contours) {
    for (const id of contour.entityIds) {
      const entries = index.get(id) ?? [];
      entries.push(contour);
      index.set(id, entries);
    }
  }
  return index;
}

function selectContour(
  contours: readonly DerivedContour[] | undefined,
  seed: EntityId,
  direction?: ContourDirection,
) {
  const choices =
    direction === undefined
      ? contours
      : contours?.filter((contour) =>
          contour.edges.some((edge) => edge.entityId === seed && edge.direction === direction),
        );
  return choices?.length === 1 ? choices[0] : undefined;
}

function contourForSeed(
  region: SketchRegion,
  seed: EntityId,
  contours: ReadonlyMap<EntityId, readonly DerivedContour[]>,
  connectivityDiagnostics: readonly ConnectivityDiagnostic[],
  diagnostics: RegionDiagnostic[],
  direction?: ContourDirection,
) {
  const choices = contours.get(seed);
  const contour = selectContour(choices, seed, direction);
  if (contour) return contour;
  if (choices?.length) {
    diagnostics.push({
      code: "region.shared-edge",
      contourIds: choices.map((choice) => choice.id),
      entityIds: [seed],
      message:
        direction === undefined
          ? "This edge borders two faces; say which side to fill"
          : "This edge does not border a face in the requested direction",
      regionId: region.id,
    });
    return null;
  }
  const connectivity = connectivityDiagnostics.find((item) => item.entityIds.includes(seed));
  const code =
    connectivity?.code === "open"
      ? "region.open-contour"
      : connectivity?.code === "branched"
        ? "region.branched-contour"
        : connectivity?.code === "duplicate-edge"
          ? "region.shared-edge"
          : connectivity
            ? "region.unsupported-boundary"
            : "region.missing-seed";
  diagnostics.push({
    code,
    contourIds: [],
    entityIds: connectivity?.entityIds ?? [seed],
    message: connectivity?.message ?? `Region seed ${seed} does not resolve to a closed contour`,
    regionId: region.id,
  });
  return null;
}

function duplicateBoundaryRegions(
  candidates: readonly {
    holes: readonly DerivedContour[];
    outer: DerivedContour;
    region: SketchRegion;
  }[],
  diagnostics: RegionDiagnostic[],
) {
  const owners = new Map<string, Array<{ regionId: RegionId; entityIds: readonly EntityId[] }>>();
  for (const candidate of candidates) {
    for (const contour of [candidate.outer, ...candidate.holes]) {
      const entries = owners.get(contour.id) ?? [];
      entries.push({ entityIds: contour.entityIds, regionId: candidate.region.id });
      owners.set(contour.id, entries);
    }
  }
  const invalid = new Set<RegionId>();
  for (const [contourId, entries] of owners) {
    if (entries.length < 2) continue;
    for (const entry of entries) {
      invalid.add(entry.regionId);
      diagnostics.push({
        code: "region.duplicate-boundary-role",
        contourIds: [contourId],
        entityIds: [...entry.entityIds],
        message: "A contour can own only one Region boundary role",
        regionId: entry.regionId,
      });
    }
  }
  return invalid;
}

function validateSupportedContour(
  region: SketchRegion,
  contour: DerivedContour,
  entityById: ReadonlyMap<EntityId, ResolvedSketchEntity>,
  cache: Map<string, SupportedContour | null>,
  diagnostics: RegionDiagnostic[],
): SupportedContour | null {
  if (cache.has(contour.id)) return cache.get(contour.id) ?? null;
  const approximation = approximateClosedContour(contour, entityById);
  const path = serializeContourPath(contour, [...entityById.values()]);
  if (!approximation.ok || !path) {
    addContourDiagnostic(
      region,
      contour,
      diagnostics,
      "region.unsupported-boundary",
      approximation.ok ? "Contour cannot be serialized" : approximation.reason,
    );
    cache.set(contour.id, null);
    return null;
  }
  const intersection =
    contour.kind === "intrinsic" ? null : contourSelfIntersection(approximation.value);
  if (intersection) {
    addContourDiagnostic(
      region,
      contour,
      diagnostics,
      intersection.code,
      intersection.code === "region.shared-edge"
        ? "Region contour contains overlapping edges"
        : intersection.code === "region.approximation-ambiguous"
          ? "Region contour is too close to classify safely"
          : "Region contour self-intersects or touches",
    );
    cache.set(contour.id, null);
    return null;
  }
  if (
    Math.abs(approximation.value.signedArea) <=
    approximation.value.areaErrorBound +
      approximation.value.tolerance * Math.max(approximation.value.perimeter, 1)
  ) {
    addContourDiagnostic(
      region,
      contour,
      diagnostics,
      "region.zero-area",
      "Region contour has zero area",
    );
    cache.set(contour.id, null);
    return null;
  }
  const supported = {
    approximation: approximation.value,
    bounds: approximationBounds(approximation.value),
    contour,
    path,
  };
  cache.set(contour.id, supported);
  return supported;
}

export function contourSelfIntersection(
  approximation: ClosedContourApproximation,
): { code: RegionDiagnosticCode; point?: SketchPoint } | null {
  const segments = approximation.segments;
  const lengths = segments.map((segment) => {
    const curve = segment.curve;
    if (curve?.kind === "arc") return curve.radius * Math.abs(curve.endAngle - curve.startAngle);
    const points = curve?.kind === "bezier" ? curve.points : [segment.start, segment.end];
    // Control-polygon length bounds curve length from above; adjacency never
    // skips a connecting path whose true length could exceed T.
    return points
      .slice(1)
      .reduce(
        (sum, point, index) =>
          sum + Math.hypot(point.x - points[index]!.x, point.y - points[index]!.y),
        0,
      );
  });
  const offsets = [0];
  for (const length of lengths) offsets.push(offsets.at(-1)! + length);
  const perimeter = offsets.at(-1)!;
  for (let first = 0; first < segments.length; first += 1) {
    for (let second = first + 1; second < segments.length; second += 1) {
      // Only the intervening path counts: two long edges can meet through a tiny seam.
      const gap = offsets[second]! - offsets[first + 1]!;
      const wrappedGap = perimeter - offsets[second + 1]! + offsets[first]!;
      if (Math.min(gap, wrappedGap) < approximation.tolerance) continue;
      const relation = refinedSegmentRelation(
        segments[first]!,
        segments[second]!,
        approximation.tolerance,
      );
      if (relation === "touch" || relation === "point") {
        const hit = intersectLineSegments(segments[first]!, segments[second]!);
        return {
          code: "region.self-intersection",
          ...(hit.kind === "intersections" ? { point: hit.hits[0].point } : {}),
        };
      }
      if (relation === "overlap") return { code: "region.shared-edge" };
      if (relation === "ambiguous") return { code: "region.approximation-ambiguous" };
    }
  }
  return null;
}

/** T selects candidates; only the model tolerance decides contact after refinement. */
function refinedSegmentRelation(
  a: ApproximationSegment,
  b: ApproximationSegment,
  tolerance: number,
  depth = 0,
): "point" | "touch" | "overlap" | "ambiguous" | null {
  const coordinateTolerance = modelCoordinateTolerance(
    [a.start, a.end, b.start, b.end],
    Math.max(
      Math.hypot(a.end.x - a.start.x, a.end.y - a.start.y),
      Math.hypot(b.end.x - b.start.x, b.end.y - b.start.y),
    ),
  );
  const deviation = a.maxDeviation + b.maxDeviation;
  if (!segmentsMayInteract(a, b, deviation + (depth === 0 ? tolerance : coordinateTolerance)))
    return null;
  const intersection = intersectLineSegments(a, b);
  const distance =
    intersection.kind === "intersections" || intersection.kind === "overlap"
      ? 0
      : segmentDistance(a, b);
  if (distance > deviation + coordinateTolerance) return null;
  if (deviation === 0 || distance + deviation <= coordinateTolerance) {
    if (intersection.kind === "overlap" && deviation === 0) return "overlap";
    if (distance > coordinateTolerance) return null;
    // A source vertex may meet another boundary at one point. Contacts in the
    // interiors of both source edges remain uncertified crossings/tangencies.
    const endpoints = (segment: ApproximationSegment) => [
      ...(segment.t0 === 0 ? [segment.start] : []),
      ...(segment.t1 === 1 ? [segment.end] : []),
    ];
    const hit = intersection.kind === "intersections" ? intersection.hits[0].point : undefined;
    if (hit && [...endpoints(a), ...endpoints(b)].some((point) => modelPointsCoincide(point, hit)))
      return "point";
    if (
      endpoints(a).some((point) => endpoints(b).some((other) => modelPointsCoincide(point, other)))
    )
      return "point";
    return "touch";
  }
  if (depth >= 12) return "ambiguous";
  let ambiguous = false;
  let pointContact = false;
  for (const first of refineApproximationSegment(a)) {
    for (const second of refineApproximationSegment(b)) {
      const relation = refinedSegmentRelation(first, second, tolerance, depth + 1);
      if (relation === "touch" || relation === "overlap") return relation;
      ambiguous ||= relation === "ambiguous";
      pointContact ||= relation === "point";
    }
  }
  return ambiguous ? "ambiguous" : pointContact ? "point" : null;
}

function validateHoleRelations(
  region: SketchRegion,
  outer: SupportedContour,
  holes: readonly SupportedContour[],
  diagnostics: RegionDiagnostic[],
) {
  for (const hole of holes) {
    const boundary = boundaryRelation(outer, hole, false, true);
    if (boundary) {
      addPairDiagnostic(
        region,
        outer,
        hole,
        diagnostics,
        boundary,
        boundary === "region.shared-edge"
          ? "Region boundaries overlap"
          : "Region boundaries touch or intersect",
      );
      return false;
    }
    if (!boundaryOtherwiseInside(hole, outer)) {
      addPairDiagnostic(
        region,
        outer,
        hole,
        diagnostics,
        "region.hole-outside-outer",
        "Region hole must be strictly inside its outer contour",
      );
      return false;
    }
  }
  for (let first = 0; first < holes.length; first += 1) {
    for (let second = first + 1; second < holes.length; second += 1) {
      const a = holes[first]!;
      const b = holes[second]!;
      const boundary = boundaryRelation(a, b);
      if (boundary || containsPoint(a, witness(b)) || containsPoint(b, witness(a))) {
        addPairDiagnostic(
          region,
          a,
          b,
          diagnostics,
          boundary ?? "region.boundary-touch",
          "Region holes must be disjoint and non-nested",
        );
        return false;
      }
    }
  }
  return true;
}

function boundaryRelation(
  first: SupportedContour,
  second: SupportedContour,
  allowSharedBoundary = false,
  allowPointContact = false,
): RegionDiagnosticCode | null {
  const sharedIds = allowSharedBoundary
    ? new Set(first.contour.entityIds.filter((id) => second.contour.entityIds.includes(id)))
    : new Set<EntityId>();
  for (const id of sharedIds) {
    const firstEdge = first.contour.edges.find((edge) => edge.entityId === id)!;
    const secondEdge = second.contour.edges.find((edge) => edge.entityId === id)!;
    const sameDirection = firstEdge.direction === secondEdge.direction;
    const sameOrientation =
      Math.sign(first.approximation.signedArea) === Math.sign(second.approximation.signedArea);
    // On the same side of a shared edge the two interiors necessarily overlap.
    if (sameDirection === sameOrientation) return "region.shared-edge";
  }
  const sharedEndpoints = first.approximation.segments
    .filter((segment) => sharedIds.has(segment.sourceEntityId))
    .flatMap((segment) => [
      ...(segment.t0 === 0 ? [segment.start] : []),
      ...(segment.t1 === 1 ? [segment.end] : []),
    ]);
  const contourMargin =
    first.approximation.maxDeviation +
    second.approximation.maxDeviation +
    Math.max(first.approximation.tolerance, second.approximation.tolerance);
  if (!boundsMayInteract(first.bounds, second.bounds, contourMargin)) return null;
  for (const a of first.approximation.segments) {
    for (const b of second.approximation.segments) {
      if (a.sourceEntityId === b.sourceEntityId && sharedIds.has(a.sourceEntityId)) continue;
      const margin =
        a.maxDeviation +
        b.maxDeviation +
        Math.max(first.approximation.tolerance, second.approximation.tolerance);
      if (!segmentsMayInteract(a, b, margin)) continue;
      const result = intersectLineSegments(a, b);
      const sharedEndpoint = sharedEndpoints.some(
        (point) =>
          [a.start, a.end].some(
            (endpoint) => Math.hypot(endpoint.x - point.x, endpoint.y - point.y) <= margin,
          ) &&
          [b.start, b.end].some(
            (endpoint) => Math.hypot(endpoint.x - point.x, endpoint.y - point.y) <= margin,
          ),
      );
      if (sharedEndpoint && result.kind !== "overlap") continue;
      const relation = refinedSegmentRelation(
        a,
        b,
        Math.max(first.approximation.tolerance, second.approximation.tolerance),
      );
      if (relation === "overlap") return "region.shared-edge";
      if (relation === "touch" || (relation === "point" && !allowPointContact))
        return "region.boundary-touch";
      if (relation === "ambiguous") return "region.approximation-ambiguous";
    }
  }
  return null;
}

/** Contact vertices are not containment witnesses; every other boundary sample must be inside. */
function boundaryOtherwiseInside(first: SupportedContour, second: SupportedContour) {
  const classifications = boundarySamples(first).map((point) =>
    classifyPointInContour(second, point),
  );
  return classifications.includes("inside") && !classifications.includes("outside");
}

function boundarySamples(contour: SupportedContour) {
  return contour.approximation.segments.flatMap((segment) => [
    segment.start,
    { x: (segment.start.x + segment.end.x) / 2, y: (segment.start.y + segment.end.y) / 2 },
  ]);
}

function hasInteriorBoundaryPoint(first: SupportedContour, second: SupportedContour) {
  return boundarySamples(first).some((point) => classifyPointInContour(second, point) === "inside");
}

function containsPoint(contour: SupportedContour, point: SketchPoint) {
  let inside = false;
  const points = contour.approximation.vertices;
  for (let index = 0; index < points.length; index += 1) {
    const first = points[index]!;
    const second = points[(index + 1) % points.length]!;
    if (first.y > point.y !== second.y > point.y) {
      const x = first.x + ((point.y - first.y) * (second.x - first.x)) / (second.y - first.y);
      if (x > point.x) inside = !inside;
    }
  }
  return inside;
}

function supportedContourForClassification(
  contour: DerivedContour | undefined,
  entityById: ReadonlyMap<EntityId, ResolvedSketchEntity>,
): SupportedContour | null {
  if (!contour) return null;
  const approximation = approximateClosedContour(contour, entityById);
  const path = serializeContourPath(contour, [...entityById.values()]);
  return approximation.ok && path
    ? {
        approximation: approximation.value,
        bounds: approximationBounds(approximation.value),
        contour,
        path,
      }
    : null;
}

function classifyPointInContour(
  contour: SupportedContour,
  point: SketchPoint,
): "boundary" | "inside" | "outside" {
  const boundaryDistance = contour.approximation.segments.reduce(
    (minimum, segment) => Math.min(minimum, distanceToSegment(point, segment.start, segment.end)),
    Number.POSITIVE_INFINITY,
  );
  const uncertainty = contour.approximation.tolerance + contour.approximation.maxDeviation;
  if (boundaryDistance <= uncertainty) return "boundary";
  return containsPoint(contour, point) ? "inside" : "outside";
}

function witness(contour: SupportedContour): SketchPoint {
  return contour.approximation.vertices[0]!;
}

function orientedContourPath(
  contour: SupportedContour,
  desiredSign: 1 | -1,
  entities: readonly ResolvedSketchEntity[],
  format: (value: number) => string,
  roundings?: ReadonlyMap<PointId, CornerRounding>,
) {
  const reverse = contour.approximation.signedArea * desiredSign < 0;
  return (
    serializeContourPath(contour.contour, entities, format, reverse, roundings) ?? contour.path
  );
}

function addContourDiagnostic(
  region: SketchRegion,
  contour: DerivedContour,
  diagnostics: RegionDiagnostic[],
  code: RegionDiagnosticCode,
  message: string,
) {
  diagnostics.push({
    code,
    contourIds: [contour.id],
    entityIds: [...contour.entityIds],
    message,
    regionId: region.id,
  });
}

function addPairDiagnostic(
  region: SketchRegion,
  first: SupportedContour,
  second: SupportedContour,
  diagnostics: RegionDiagnostic[],
  code: RegionDiagnosticCode,
  message: string,
) {
  diagnostics.push({
    code,
    contourIds: [first.contour.id, second.contour.id].sort(),
    entityIds: [...first.contour.entityIds, ...second.contour.entityIds].sort(),
    message,
    regionId: region.id,
  });
}

function diagnosticKey(diagnostic: RegionDiagnostic) {
  return `${diagnostic.regionId}:${diagnostic.code}:${diagnostic.contourIds.join(":")}:${diagnostic.entityIds.join(":")}`;
}

function segmentDistance(
  first: { readonly start: SketchPoint; readonly end: SketchPoint },
  second: { readonly start: SketchPoint; readonly end: SketchPoint },
) {
  return Math.min(
    distanceToSegment(first.start, second.start, second.end),
    distanceToSegment(first.end, second.start, second.end),
    distanceToSegment(second.start, first.start, first.end),
    distanceToSegment(second.end, first.start, first.end),
  );
}

function approximationBounds(approximation: ClosedContourApproximation): ApproximationBounds {
  return approximation.vertices.reduce(
    (bounds, point) => ({
      maxX: Math.max(bounds.maxX, point.x),
      maxY: Math.max(bounds.maxY, point.y),
      minX: Math.min(bounds.minX, point.x),
      minY: Math.min(bounds.minY, point.y),
    }),
    {
      maxX: Number.NEGATIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
      minX: Number.POSITIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
    },
  );
}

function segmentsMayInteract(
  first: { readonly start: SketchPoint; readonly end: SketchPoint },
  second: { readonly start: SketchPoint; readonly end: SketchPoint },
  margin: number,
) {
  return boundsMayInteract(segmentBounds(first), segmentBounds(second), margin);
}

function segmentBounds(segment: {
  readonly start: SketchPoint;
  readonly end: SketchPoint;
}): ApproximationBounds {
  return {
    maxX: Math.max(segment.start.x, segment.end.x),
    maxY: Math.max(segment.start.y, segment.end.y),
    minX: Math.min(segment.start.x, segment.end.x),
    minY: Math.min(segment.start.y, segment.end.y),
  };
}

function boundsMayInteract(
  first: ApproximationBounds,
  second: ApproximationBounds,
  margin: number,
) {
  return !(
    first.maxX + margin < second.minX ||
    second.maxX + margin < first.minX ||
    first.maxY + margin < second.minY ||
    second.maxY + margin < first.minY
  );
}
