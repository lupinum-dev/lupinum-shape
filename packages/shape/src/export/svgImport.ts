import { Effect, Schema } from "effect";
import { validateSketchStructure } from "../constraints/validate";
import type { ArcEntity, BezierEntity, LineEntity, SketchEntity } from "../model/entity";
import { regionSeedEntityIds, type SketchRegion } from "../model/region";
import { DocumentDecodeError } from "../schema/documentErrors";
import { decodeEntityId, decodePointId, decodeRegionId, decodeStrokeId } from "../schema/ids";
import { strictDecodeOptions } from "../schema/decodeOptions";
import { SketchStateSchema } from "../schema/shapeDocument";
import type { SketchPointRecord } from "../model/point";
import type { SketchState } from "../model/sketch";
import { normalizeSvgPaint, scanSvgPaths } from "./svgElementTree";
import {
  parseSupportedSvgPath,
  svgSimilarityScale,
  svgIdentityMatrix,
  type SvgPathParseResult,
} from "./svgPathData";
import { svgBasicGeometry, svgSubpathBounds } from "./svgBasicElements";
import { scanSvgGradients, importSvgGradient } from "./svgGradient";
import { svgSolidColour } from "./svgPaint";
import type { SketchStroke } from "../model/stroke";
import { computeEntitiesBounds } from "../geometry/bounds";
import { resolveEntities } from "../model/resolveEntity";
import { createShapeDocument } from "../model/shapeDocument";
import type { SupportedSvgLoss, SupportedSvgNotice } from "./svgImportTypes";
import { importSvgArrangement, type SvgPathPaint } from "./svgImportArrangement";
import { splitSvgPinches } from "./svgImportContours";
import { repairSvgPath } from "./svgImportRepairs";
import { svgImportFailureDetail, svgImportRoles } from "./svgImportRoles";

export type { SupportedSvgLoss, SupportedSvgNotice } from "./svgImportTypes";

export type SupportedSvgImportResult =
  | { readonly ok: false; readonly losses: readonly SupportedSvgLoss[] }
  | {
      readonly ok: true;
      readonly losses: readonly [];
      readonly notices: readonly SupportedSvgNotice[];
      readonly sketch: SketchState;
    };

/** Imports flat SVG geometry and paints, reporting unsupported appearance explicitly. */
export function importSupportedSvg(svg: string): SupportedSvgImportResult {
  const losses: SupportedSvgLoss[] = [];
  const notices: SupportedSvgNotice[] = [];
  const paths = scanSvgPaths(svg, losses);
  const gradients = scanSvgGradients(svg, losses);
  if (paths.length === 0) {
    losses.push({ code: "malformed-path", detail: "SVG contains no supported geometry element" });
  }

  const points: SketchPointRecord[] = [];
  const entities: SketchEntity[] = [];
  const regions: SketchRegion[] = [];
  const strokes: SketchStroke[] = [];
  const paints: SvgPathPaint[] = [];
  let pointSerial = 1;
  let entitySerial = 1;
  let regionSerial = 1;
  const point = (x: number, y: number) => {
    const value = { id: decodePointId(`svg-p${pointSerial}`), x, y };
    pointSerial += 1;
    points.push(value);
    return value;
  };
  const entityId = () => {
    const value = decodeEntityId(`svg-e${entitySerial}`);
    entitySerial += 1;
    return value;
  };

  for (const [pathIndex, path] of paths.entries()) {
    const geometry = svgBasicGeometry(path);
    if (!geometry || (geometry.d !== undefined && !geometry.d)) {
      losses.push({
        code: "malformed-path",
        detail: `${path.name} has missing or invalid geometry`,
      });
      continue;
    }
    const parsedPath: SvgPathParseResult =
      geometry.d !== undefined
        ? parseSupportedSvgPath(geometry.d, path.transform)
        : { ok: true, subpaths: [] };
    if (!parsedPath.ok) {
      losses.push(parsedPath.loss);
      continue;
    }
    const gradientId =
      path.name === "line"
        ? undefined
        : /^url\(\s*#([^ )]+)\s*\)$/.exec(path.presentation.fill.value)?.[1];
    let fill: SketchRegion["fill"] | null =
      path.name === "line"
        ? "none"
        : gradientId
          ? "none"
          : normalizeSvgPaint(path.presentation.fill, "fill", notices, losses);
    const fillRule = path.presentation.fillRule.value;
    const strokeColour = svgSolidColour(path.presentation.stroke.value);
    const stroke = strokeColour
      ? "currentColor"
      : normalizeSvgPaint(path.presentation.stroke, "stroke", notices, losses);
    const useStroke =
      strokeColour !== null ||
      (stroke !== "none" &&
        (path.presentation.strokeLinecap.value !== "round" ||
          path.presentation.strokeLinejoin.value !== "round"));
    if (path.name === "line" && stroke === "none") {
      losses.push({ code: "unsupported-attribute", detail: "SVG line needs a stroke" });
    }
    const strokeWidth = Number(path.presentation.strokeWidth.value);
    if (fillRule !== "evenodd" && fillRule !== "nonzero")
      losses.push({
        code: "unsupported-fill",
        detail: `Path fill-rule ${fillRule} is unsupported`,
      });
    if (!validStrokeWidth(strokeWidth))
      losses.push({
        code: "unsupported-attribute",
        detail: "Path stroke-width must be positive and at most 1000",
      });
    const cap = path.presentation.strokeLinecap.value;
    const join = path.presentation.strokeLinejoin.value;
    if (!["butt", "round", "square"].includes(cap) || !["miter", "round", "bevel"].includes(join))
      losses.push({
        code: "unsupported-attribute",
        detail: "Path stroke cap or join is unsupported",
      });
    if (fill === null || stroke === null || losses.length > 0) continue;
    const canonicalFillRule = fillRule === "evenodd" ? "evenodd" : "nonzero";

    const similarity = svgSimilarityScale(path.transform);
    if (stroke !== "none" && !similarity) {
      losses.push({
        code: "transform",
        detail: "Non-similarity transforms cannot preserve SVG stroke width",
      });
      continue;
    }

    const appearance = {
      stroke: useStroke ? "none" : stroke,
      strokeWidth: strokeWidth * (similarity ?? 1),
    };
    const entityStart = entities.length;
    const closedSeeds: ReturnType<typeof decodeEntityId>[] = [];
    if (geometry.circle) {
      const { center, radius } = geometry.circle;
      const centerPoint = point(center.x, center.y);
      const id = entityId();
      entities.push({
        ...base(id, appearance),
        kind: "circle",
        centerPointId: centerPoint.id,
        radius,
      });
      closedSeeds.push(id);
    }
    const repaired = repairSvgPath(
      parsedPath.subpaths,
      path.viewport ? 1e-4 * Math.max(path.viewport.width, path.viewport.height) : 0,
      `${path.name} ${pathIndex + 1}`,
      notices,
    );
    const subpaths = repaired.flatMap((subpath) =>
      fill !== "none" || gradientId !== undefined ? splitSvgPinches(subpath) : [subpath],
    );
    if (stroke !== "none" && subpaths.length !== repaired.length) {
      const contact = subpaths.find((subpath) => !repaired.includes(subpath))!.start;
      losses.push({
        code: "invalid-topology",
        detail: `Cannot split contour at (${contact.x}, ${contact.y}) without changing stroke joins`,
      });
      continue;
    }
    for (const subpath of subpaths) {
      const closed = subpath.closed || fill !== "none" || gradientId !== undefined;
      const start = point(subpath.start.x, subpath.start.y);
      let current = start;
      let subpathSeed: ReturnType<typeof decodeEntityId> | null = null;
      for (const [index, segment] of subpath.segments.entries()) {
        if (segment.kind === "line" && current.x === segment.end.x && current.y === segment.end.y)
          continue;
        // A closed subpath whose last segment already returns to the start ends on the start
        // point; Z then adds nothing (a closing line would have zero length). Relative path data
        // can land a rounding error away from the start, hence the tolerance.
        const returns =
          closed &&
          index === subpath.segments.length - 1 &&
          Math.hypot(segment.end.x - subpath.start.x, segment.end.y - subpath.start.y) <=
            1e-9 * Math.max(1, Math.abs(subpath.start.x), Math.abs(subpath.start.y));
        const end = returns ? start : point(segment.end.x, segment.end.y);
        if (segment.kind === "line") {
          const nextLine = line(entityId(), current.id, end.id, appearance);
          entities.push(nextLine);
          subpathSeed ??= nextLine.id;
        } else if (segment.kind === "bezier") {
          const control1 = point(segment.control1.x, segment.control1.y);
          const control2 = point(segment.control2.x, segment.control2.y);
          const bezier: BezierEntity = {
            ...base(entityId(), appearance),
            control1PointId: control1.id,
            control2PointId: control2.id,
            endPointId: end.id,
            kind: "bezier",
            startPointId: current.id,
          };
          entities.push(bezier);
          subpathSeed ??= bezier.id;
        } else {
          const center = point(segment.center.x, segment.center.y);
          const arc: ArcEntity = {
            ...base(entityId(), appearance),
            centerPointId: center.id,
            endPointId: end.id,
            kind: "arc",
            startPointId: current.id,
            sweepDirection: segment.sweepDirection,
          };
          entities.push(arc);
          subpathSeed ??= arc.id;
        }
        current = end;
      }
      if (closed && subpathSeed) {
        if (current !== start) entities.push(line(entityId(), current.id, start.id, appearance));
        closedSeeds.push(subpathSeed);
      }
    }
    const pathEntities = entities.slice(entityStart);
    const worldBounds = computeEntitiesBounds(
      resolveEntities({
        constraints: [],
        dimensions: [],
        entities: pathEntities,
        points,
        regions: [],
      }),
    );
    if (gradientId && worldBounds) {
      const localGeometry = svgBasicGeometry({ ...path, transform: svgIdentityMatrix });
      const localParsed =
        localGeometry?.d !== undefined
          ? parseSupportedSvgPath(localGeometry.d, svgIdentityMatrix)
          : null;
      const circle = localGeometry?.circle;
      const localBounds = circle
        ? {
            minX: circle.center.x - circle.radius,
            maxX: circle.center.x + circle.radius,
            minY: circle.center.y - circle.radius,
            maxY: circle.center.y + circle.radius,
          }
        : localParsed?.ok
          ? svgSubpathBounds(localParsed.subpaths)
          : null;
      if (localBounds)
        fill = importSvgGradient(
          gradientId,
          gradients,
          path,
          localBounds,
          worldBounds,
          notices,
          losses,
        );
    }
    if (useStroke && pathEntities.length && stroke !== "none") {
      // A stroke is seeded per connected subpath, so multiple moves remain independent.
      const seeds = geometry.circle
        ? closedSeeds
        : pathEntities
            .filter((entity, index) => {
              if (entity.kind !== "line" && entity.kind !== "arc" && entity.kind !== "bezier")
                return true;
              const previous = pathEntities[index - 1];
              return (
                !previous ||
                !("endPointId" in previous) ||
                previous.endPointId !== entity.startPointId
              );
            })
            .map((entity) => entity.id);
      for (const seed of seeds)
        strokes.push({
          id: decodeStrokeId(`svg-s${strokes.length + 1}`),
          seedEntityId: seed,
          width: appearance.strokeWidth,
          paint: strokeColour ?? "currentColor",
          cap: cap === "round" ? "round" : cap === "square" ? "square" : "butt",
          join: join === "round" ? "round" : join === "bevel" ? "bevel" : "miter",
        });
    }
    paints.push({
      name: `${path.name} ${paints.length + 1}`,
      entities: pathEntities,
      fill: fill ?? "none",
      fillRule: canonicalFillRule,
    });
    if (fill !== null && fill !== "none" && closedSeeds.length > 0) {
      const roles = svgImportRoles(
        { constraints: [], dimensions: [], entities: pathEntities, points, regions: [] },
        closedSeeds,
        canonicalFillRule,
        losses,
        notices,
      );
      for (const role of roles) {
        regions.push({
          ...role,
          fill,
          fillRule: canonicalFillRule,
          id: decodeRegionId(`svg-r${regionSerial}`),
        });
        regionSerial += 1;
      }
    }
  }

  if (losses.length > 0) return { losses: dedupeLosses(losses), ok: false };

  const classic: SketchState = {
    constraints: [],
    dimensions: [],
    entities,
    points,
    regions,
    ...(strokes.length ? { strokes } : {}),
  };
  const arranged = importSvgArrangement(classic, paints);
  if (!arranged.ok) return arranged;
  const sketch = arranged.sketch;
  const structuralErrors = validateSketchStructure(sketch).filter(
    (diagnostic) => diagnostic.severity === "error",
  );
  if (structuralErrors.length > 0)
    return {
      losses: structuralErrors.map((diagnostic): SupportedSvgLoss => {
        const region = sketch.regions.find((candidate) => candidate.id === diagnostic.regionId);
        return {
          code: "invalid-topology",
          detail: svgImportFailureDetail(
            sketch,
            region ? regionSeedEntityIds(region) : [],
            diagnostic.message,
          ),
        };
      }),
      ok: false,
    };

  // An import that cannot become a document is not a success, whatever step let it through.
  const invalid = createShapeDocumentResultError(sketch);
  if (invalid) return { losses: [{ code: "invalid-topology", detail: invalid }], ok: false };
  return { losses: [], notices: dedupeNotices(notices), ok: true, sketch };
}

function createShapeDocumentResultError(sketch: SketchState) {
  try {
    createShapeDocument(sketch);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "The imported drawing is not a valid document";
  }
}

export const importSupportedSvgEffect = Effect.fn("importSupportedSvgEffect")(function* (
  input: unknown,
) {
  const svg = yield* Schema.decodeUnknownEffect(Schema.String)(input).pipe(
    Effect.mapError(() =>
      DocumentDecodeError.make({ documentType: "SVG", message: "SVG input must be text" }),
    ),
  );
  const result = importSupportedSvg(svg);
  if (!result.ok) return result;
  const sketch = yield* Schema.decodeUnknownEffect(SketchStateSchema)(
    result.sketch,
    strictDecodeOptions,
  ).pipe(
    Effect.mapError(() =>
      DocumentDecodeError.make({
        documentType: "SVG",
        message: "SVG import did not produce a valid canonical sketch",
      }),
    ),
  );
  return { ...result, sketch };
});

function base(id: ReturnType<typeof decodeEntityId>, appearance: object) {
  return { appearance, construction: false, id };
}

function line(
  id: ReturnType<typeof decodeEntityId>,
  startPointId: ReturnType<typeof decodePointId>,
  endPointId: ReturnType<typeof decodePointId>,
  appearance: object,
): LineEntity {
  return { ...base(id, appearance), endPointId, kind: "line", startPointId };
}

function validStrokeWidth(value: number) {
  return Number.isFinite(value) && value > 0 && value <= 1000;
}

function dedupeLosses(losses: readonly SupportedSvgLoss[]) {
  return losses.filter(
    (loss, index) =>
      losses.findIndex(
        (candidate) => candidate.code === loss.code && candidate.detail === loss.detail,
      ) === index,
  );
}

function dedupeNotices(notices: readonly SupportedSvgNotice[]) {
  return notices.filter(
    (notice, index) =>
      notices.findIndex(
        (candidate) => candidate.code === notice.code && candidate.detail === notice.detail,
      ) === index,
  );
}
