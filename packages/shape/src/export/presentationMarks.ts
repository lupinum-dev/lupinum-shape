import type { SketchState } from "../model/sketch";
import type { SketchPoint } from "../model/point";
import type { ResolvedSketchEntity } from "../model/entity";
import { resolvedArcSpan } from "../geometry/arcSweep";
import { planCornerRoundings } from "../geometry/cornerRounding";
import { serializeRoundedEdgePath } from "../geometry/contourPaths";
import type { PointId } from "../model/ids";
import { resolveEntitySelection } from "../model/resolveEntity";
import {
  computeEntityBounds,
  mergeBounds,
  paddedBounds,
  pointsBounds,
  type Bounds,
} from "../geometry/bounds";
import type { ResolvedPresentationStyle } from "./presentationStyle";
import { entityToPathData, escapeXml } from "./svgExport";

export function renderPresentationOutlines(
  sketch: SketchState,
  style: ResolvedPresentationStyle,
  f: (value: number) => string,
) {
  const paths: string[] = [];
  let bounds: Bounds | null = null;
  if (!style.guides.outlines) return { paths, bounds };
  const entities = resolveEntitySelection(
    sketch,
    sketch.entities.filter((candidate) => !candidate.construction && !candidate.hidden),
  );
  const { roundings } = planCornerRoundings(sketch.points, entities);
  for (const entity of entities) {
    // Coincident arc endpoints resolve to zero travel; show their full circular outline.
    const outline: ResolvedSketchEntity =
      entity.kind === "arc" &&
      (resolvedArcSpan(entity) === 0 || resolvedArcSpan(entity) === Math.PI * 2)
        ? { ...entity, kind: "circle" }
        : entity;
    paths.push(
      `<path class="entity-outline" data-entity-id="${escapeXml(entity.id)}" d="${serializeRoundedEdgePath(outline, roundings, f) ?? entityToPathData(outline, f)}" />`,
    );
    bounds = mergeBounds(
      bounds,
      paddedBounds(computeEntityBounds(outline), style.guides.width / 2),
    );
  }
  return { paths, bounds };
}

export function renderPresentationHandles(
  sketch: SketchState,
  style: ResolvedPresentationStyle,
  f: (value: number) => string,
) {
  const paths: string[] = [];
  let bounds: Bounds | null = null;
  if (!style.guides.handles) return { paths, bounds };
  const radius = style.dimensions.terminatorSize * 0.45;
  const side = style.dimensions.terminatorSize * 0.8;
  const anchors = new Map<PointId, SketchPoint>();
  for (const entity of resolveEntitySelection(
    sketch,
    sketch.entities.filter((candidate) => !candidate.construction && !candidate.hidden),
  )) {
    if (entity.kind !== "line" && entity.kind !== "arc" && entity.kind !== "bezier") continue;
    anchors.set(entity.startPointId, entity.start);
    anchors.set(entity.endPointId, entity.end);
    if (entity.kind !== "bezier") continue;
    for (const [anchor, control] of [
      [entity.start, entity.control1],
      [entity.end, entity.control2],
    ]) {
      if (anchor.x !== control.x || anchor.y !== control.y) {
        paths.push(
          `<line class="bezier-handle" x1="${f(anchor.x)}" y1="${f(anchor.y)}" x2="${f(control.x)}" y2="${f(control.y)}" stroke-dasharray="none" />`,
        );
        bounds = mergeBounds(
          bounds,
          paddedBounds(pointsBounds([anchor, control]), style.guides.width / 2),
        );
      }
      paths.push(
        `<circle class="bezier-control" cx="${f(control.x)}" cy="${f(control.y)}" r="${f(radius)}" fill="${style.sheet.background}" stroke-dasharray="none" />`,
      );
      bounds = mergeBounds(
        bounds,
        paddedBounds(pointsBounds([control]), radius + style.guides.width / 2),
      );
    }
  }
  // Anchors are shared sketch points, so junctions get one marker regardless of edge count.
  for (const anchor of anchors.values()) {
    paths.push(
      `<rect class="entity-anchor" x="${f(anchor.x - side / 2)}" y="${f(anchor.y - side / 2)}" width="${f(side)}" height="${f(side)}" fill="${style.guides.color}" stroke="none" />`,
    );
    bounds = mergeBounds(bounds, paddedBounds(pointsBounds([anchor]), side / 2));
  }
  return { paths, bounds };
}
