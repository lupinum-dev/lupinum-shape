import { getDimensionConstraint } from "../constraints/dimensions";
import { computeEntityBounds, mergeBounds, pointsBounds, type Bounds } from "../geometry/bounds";
import { resolvedArcSpan } from "../geometry/arcSweep";
import { strokePath } from "../geometry/strokePath";
import { cubicBezierPoint } from "../geometry/transforms";
import { parseSupportedSvgPath, svgIdentityMatrix } from "./svgPathData";
import type { SketchDimension } from "../model/dimension";
import type { SketchPoint } from "../model/point";
import { getResolvedEntity, resolveEntitySelection } from "../model/resolveEntity";
import { dimensionValue, getPoint, type SketchState } from "../model/sketch";
import type { ResolvedPresentationStyle } from "./presentationStyle";
import { entityToPathData, escapeXml } from "./svgExport";

const add = (p: SketchPoint, u: SketchPoint, length: number): SketchPoint => ({
  x: p.x + u.x * length,
  y: p.y + u.y * length,
});
const subtract = (a: SketchPoint, b: SketchPoint): SketchPoint => ({ x: a.x - b.x, y: a.y - b.y });
const dot = (a: SketchPoint, b: SketchPoint) => a.x * b.x + a.y * b.y;
const cross = (a: SketchPoint, b: SketchPoint) => a.x * b.y - a.y * b.x;
const unit = (p: SketchPoint): SketchPoint => {
  const length = Math.hypot(p.x, p.y);
  return length ? { x: p.x / length, y: p.y / length } : { x: 1, y: 0 };
};
const middle = (a: SketchPoint, b: SketchPoint): SketchPoint => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
});

/** Geometry is scaled, but values are measured in the original sketch and offsets are sheet units. */
export function renderPresentationAnnotations(
  original: SketchState,
  sketch: SketchState,
  bounds: Bounds,
  style: ResolvedPresentationStyle,
  f: (value: number) => string,
  scale: number,
  markBounds: Bounds | null,
) {
  const dimensions: string[] = [];
  const labels: string[] = [];
  const warnings: string[] = [];
  const d = style.dimensions;
  const center = middle({ x: bounds.minX, y: bounds.minY }, { x: bounds.maxX, y: bounds.maxY });
  let annotationBounds: Bounds | null = null;
  const include = (extent: Bounds, padding = d.width / 2) => {
    annotationBounds = mergeBounds(annotationBounds, {
      minX: extent.minX - padding,
      minY: extent.minY - padding,
      maxX: extent.maxX + padding,
      maxY: extent.maxY + padding,
    });
  };
  const placements = automaticAxisPlacements(original, sketch, bounds, d.textSize, d.precision);
  const font =
    d.font === "sans" ? "Inter, Helvetica, Arial, sans-serif" : "ui-monospace, Menlo, monospace";
  const formatted = (value: number) => value.toFixed(d.precision) + (d.unit ? ` ${d.unit}` : "");
  const text = (value: string, position: SketchPoint, angle = 0) => {
    let degrees = (angle * 180) / Math.PI;
    degrees = ((((degrees + 90) % 180) + 180) % 180) - 90;
    if (degrees === -90) degrees = 90;
    const theta = (degrees * Math.PI) / 180;
    const halfWidth = (d.textSize * 0.6 * Array.from(value).length) / 2;
    const halfHeight = d.textSize / 2;
    const x = Math.abs(Math.cos(theta)) * halfWidth + Math.abs(Math.sin(theta)) * halfHeight;
    const y = Math.abs(Math.sin(theta)) * halfWidth + Math.abs(Math.cos(theta)) * halfHeight;
    include(
      { minX: position.x - x, maxX: position.x + x, minY: position.y - y, maxY: position.y + y },
      d.textSize * 0.25,
    );
    return `<text x="${f(position.x)}" y="${f(position.y)}" transform="rotate(${f(degrees)} ${f(position.x)} ${f(position.y)})" font-family="${font}" font-size="${f(d.textSize)}" fill="${d.textColor}" text-anchor="middle" dominant-baseline="central" paint-order="stroke" stroke="${style.sheet.background}" stroke-width="${f(d.textSize * 0.5)}">${escapeXml(value)}</text>`;
  };
  let bottomLevel = bounds.maxY;
  let rightLevel = bounds.maxX;
  const line = (a: SketchPoint, b: SketchPoint, className: string) => {
    if (className === "dimension-line") {
      bottomLevel = Math.max(bottomLevel, a.y, b.y);
      rightLevel = Math.max(rightLevel, a.x, b.x);
    }
    include(pointsBounds([a, b]));
    return `<line class="${className}" x1="${f(a.x)}" y1="${f(a.y)}" x2="${f(b.x)}" y2="${f(b.y)}" />`;
  };
  // The direction points from the triangle base to its tip at the measured endpoint.
  const terminator = (tip: SketchPoint, direction: SketchPoint) => {
    const s = d.terminatorSize;
    const u = unit(direction);
    const n = { x: -u.y, y: u.x };
    const base = add(tip, u, -s);
    const a = add(base, n, s * 0.35);
    const b = add(base, n, -s * 0.35);
    const path = `M ${f(a.x)} ${f(a.y)} L ${f(tip.x)} ${f(tip.y)} L ${f(b.x)} ${f(b.y)}`;
    switch (d.terminator) {
      case "arrow":
        include(pointsBounds([a, tip, b]), 0);
        return `<path class="terminator" d="${path} Z" fill="${d.color}" stroke="none" />`;
      case "openArrow":
        include(pointsBounds([a, tip, b]));
        return `<path class="terminator" d="${path}" />`;
      case "tick": {
        const slash = unit(add(u, n, 1));
        return line(add(tip, slash, -s * 0.6), add(tip, slash, s * 0.6), "terminator");
      }
      case "dot":
        include(computeEntityBounds({ kind: "circle", center: tip, radius: s / 2 }), 0);
        return `<circle class="terminator" cx="${f(tip.x)}" cy="${f(tip.y)}" r="${f(s / 2)}" fill="${d.color}" stroke="none" />`;
      case "none":
        return "";
    }
  };
  for (const annotation of sketch.annotations ?? []) {
    const target = getPoint(sketch, annotation.target);
    if (!target) {
      warnings.push(`Annotation ${annotation.id} target is missing`);
      continue;
    }
    const end = { x: target.x + annotation.at.x, y: target.y + annotation.at.y };
    const right = annotation.at.x >= 0;
    const x = end.x + (right ? 1 : -1) * d.textSize * 0.5;
    const lines = annotation.text.split("\n");
    const lineHeight = d.textSize * 1.2;
    const firstY = end.y - ((lines.length - 1) * lineHeight) / 2;
    const width = Math.max(...lines.map((value) => Array.from(value).length)) * d.textSize * 0.6;
    const halfHeight = ((lines.length - 1) * lineHeight + d.textSize) / 2;
    include(
      {
        minX: right ? x : x - width,
        maxX: right ? x + width : x,
        minY: end.y - halfHeight,
        maxY: end.y + halfHeight,
      },
      d.textSize * 0.25,
    );
    const radius = d.terminatorSize / 2;
    include(computeEntityBounds({ kind: "circle", center: target, radius }), 0);
    labels.push(
      `<g class="annotation" data-annotation-id="${escapeXml(annotation.id)}" stroke="${d.color}" stroke-width="${f(d.width)}" fill="none">${line(target, end, "annotation-leader")}<circle class="annotation-target" cx="${f(target.x)}" cy="${f(target.y)}" r="${f(radius)}" fill="${d.color}" stroke="none" /><text x="${f(x)}" y="${f(end.y)}" font-family="${font}" font-size="${f(d.textSize)}" fill="${d.textColor}" text-anchor="${right ? "start" : "end"}" dominant-baseline="central" paint-order="stroke" stroke="${style.sheet.background}" stroke-width="${f(d.textSize * 0.5)}">${lines.map((value, index) => `<tspan x="${f(x)}" y="${f(firstY + index * lineHeight)}">${escapeXml(value)}</tspan>`).join("")}</text></g>`,
    );
  }
  const label = (dimension: Pick<SketchDimension, "name" | "expression">, value: string) => {
    switch (d.label) {
      case "value":
        return value;
      case "name":
        return dimension.name || value;
      case "nameValue":
        return dimension.name ? `${dimension.name} = ${value}` : value;
      case "formula":
        return dimension.expression || value;
    }
  };
  const dimensionedExtents = new Set<"width" | "height">();
  for (const dimension of sketch.dimensions) {
    if (dimension.sheet?.hidden) continue;
    const constraint = getDimensionConstraint(sketch, dimension);
    if (!constraint) continue;
    const measured =
      constraint.mode === "driving" ? constraint.value : dimensionValue(original, dimension);
    if (measured === null || !Number.isFinite(measured)) continue;
    const linear =
      constraint.type === "distance" ||
      constraint.type === "horizontalDistance" ||
      constraint.type === "verticalDistance";
    if (linear && roundsToZero(measured, d.precision)) continue;
    const value = label(dimension, formatted(measured));
    const parts: string[] = [];
    if (
      constraint.type === "distance" ||
      constraint.type === "horizontalDistance" ||
      constraint.type === "verticalDistance"
    ) {
      const a = getPoint(sketch, constraint.targets[0].pointId);
      const b = getPoint(sketch, constraint.targets[1].pointId);
      if (!a || !b) continue;
      if (
        markBounds &&
        (constraint.type === "horizontalDistance" || constraint.type === "verticalDistance")
      ) {
        const axis = constraint.type === "horizontalDistance" ? "x" : "y";
        const min = axis === "x" ? markBounds.minX : markBounds.minY;
        const max = axis === "x" ? markBounds.maxX : markBounds.maxY;
        const extent = (max - min) / scale;
        const tolerance = 1e-6 * Math.abs(extent);
        if (
          Math.abs(measured - extent) <= tolerance &&
          Math.abs(Math.min(a[axis], b[axis]) - min) <= tolerance * scale &&
          Math.abs(Math.max(a[axis], b[axis]) - max) <= tolerance * scale
        )
          dimensionedExtents.add(axis === "x" ? "width" : "height");
      }
      const placement = placements.get(dimension.id);
      const u = placement
        ? { x: -placement.outward.y, y: placement.outward.x }
        : constraint.type === "horizontalDistance"
          ? { x: 1, y: 0 }
          : constraint.type === "verticalDistance"
            ? { x: 0, y: 1 }
            : unit(subtract(b, a));
      let n = constraint.type === "horizontalDistance" ? { x: 0, y: -1 } : { x: -u.y, y: u.x };
      if (dimension.sheet?.offset === undefined && dot(subtract(center, middle(a, b)), n) > 0)
        n = add({ x: 0, y: 0 }, n, -1);
      const offset = dimension.sheet?.offset ?? 40;
      const side = offset < 0 ? -1 : 1;
      const outward = placement?.outward ?? add({ x: 0, y: 0 }, n, side);
      // Axis dimensions share a baseline beyond the point furthest in the selected direction.
      const level =
        placement?.level ?? Math.max(dot(a, outward), dot(b, outward)) + Math.abs(offset);
      const endA = add(a, outward, level - dot(a, outward));
      const endB = add(b, outward, level - dot(b, outward));
      parts.push(line(endA, endB, "dimension-line"));
      for (const [point, end] of [
        [a, endA],
        [b, endB],
      ])
        parts.push(
          line(
            add(point, outward, d.extensionGap),
            add(end, outward, d.extensionOvershoot),
            "extension-line",
          ),
        );
      const direction = unit(subtract(endB, endA));
      parts.push(terminator(endA, add({ x: 0, y: 0 }, direction, -1)), terminator(endB, direction));
      parts.push(
        text(value, add(middle(endA, endB), outward, d.textSize * 0.85), Math.atan2(u.y, u.x)),
      );
    } else if (constraint.type === "radius" || constraint.type === "diameter") {
      const entity = getResolvedEntity(sketch, constraint.targets[0].entityId);
      if (!entity || (entity.kind !== "circle" && entity.kind !== "arc")) continue;
      const u = { x: Math.SQRT1_2, y: -Math.SQRT1_2 };
      const end = add(entity.center, u, entity.radius);
      const start =
        constraint.type === "radius" ? entity.center : add(entity.center, u, -entity.radius);
      parts.push(line(start, end, "dimension-line"), terminator(end, u));
      if (constraint.type === "diameter") parts.push(terminator(start, add({ x: 0, y: 0 }, u, -1)));
      parts.push(
        text(`${constraint.type === "radius" ? "R" : "⌀"} ${value}`, add(end, u, d.textSize * 2)),
      );
    } else if (constraint.type === "angle") {
      const a = getResolvedEntity(sketch, constraint.targets[0].entityId);
      const b = getResolvedEntity(sketch, constraint.targets[1].entityId);
      if (!a || !b || a.kind !== "line" || b.kind !== "line") continue;
      const av = subtract(a.end, a.start);
      const bv = subtract(b.end, b.start);
      const determinant = cross(av, bv);
      if (Math.abs(determinant) <= 1e-10 * Math.hypot(av.x, av.y) * Math.hypot(bv.x, bv.y)) {
        warnings.push(`Dimension ${dimension.id}: parallel lines have no angle intersection`);
        continue;
      }
      const intersection = add(a.start, av, cross(subtract(b.start, a.start), bv) / determinant);
      const toward = (start: SketchPoint, end: SketchPoint) => {
        const v = subtract(middle(start, end), intersection);
        return Math.hypot(v.x, v.y) > 1e-10 ? v : subtract(end, intersection);
      };
      const first = toward(a.start, a.end);
      const second = toward(b.start, b.end);
      const angle = Math.atan2(first.y, first.x);
      const delta = Math.atan2(cross(first, second), dot(first, second));
      const radius = Math.abs(dimension.sheet?.offset ?? 60);
      const radial = (theta: number) => ({ x: Math.cos(theta), y: Math.sin(theta) });
      const start = add(intersection, radial(angle), radius);
      const end = add(intersection, radial(angle + delta), radius);
      const sign = delta < 0 ? -1 : 1;
      include(
        computeEntityBounds({
          kind: "arc",
          center: intersection,
          radius,
          startAngle: angle,
          endAngle: angle + delta,
          sweepDirection: delta < 0 ? "negative" : "positive",
        }),
      );
      parts.push(
        `<path class="dimension-line" d="M ${f(start.x)} ${f(start.y)} A ${f(radius)} ${f(radius)} 0 0 ${delta < 0 ? 0 : 1} ${f(end.x)} ${f(end.y)}" />`,
      );
      const tangent = (theta: number) => ({
        x: -Math.sin(theta) * sign,
        y: Math.cos(theta) * sign,
      });
      parts.push(
        terminator(start, add({ x: 0, y: 0 }, tangent(angle), -1)),
        terminator(end, tangent(angle + delta)),
      );
      parts.push(
        text(value, add(intersection, radial(angle + delta / 2), radius + d.textSize * 0.85)),
      );
    }
    dimensions.push(
      `<g class="dimension" data-dimension-id="${escapeXml(dimension.id)}" fill="none" stroke="${d.color}" stroke-width="${f(d.width)}">${parts.join("\n")}</g>`,
    );
  }
  if (d.strokeWidths) {
    for (const stroke of sketch.strokes ?? []) {
      const path = strokePath(sketch, stroke).path;
      if (
        !path ||
        !path.entityIds.every((id) =>
          sketch.entities.some((entity) => entity.id === id && !entity.hidden),
        )
      )
        continue;
      const seed = getResolvedEntity(sketch, stroke.seedEntityId);
      // An ellipse's opposite endpoint is exactly halfway around by symmetry.
      const midpoint =
        seed?.kind === "ellipse"
          ? {
              point: { x: seed.center.x - seed.radiusX, y: seed.center.y },
              tangent: { x: 0, y: -1 },
            }
          : pathMiddle(path.d);
      if (!midpoint) continue;
      const normal = { x: -midpoint.tangent.y, y: midpoint.tangent.x };
      const halfWidth = (stroke.width * scale) / 2;
      const a = add(midpoint.point, normal, -halfWidth);
      const b = add(midpoint.point, normal, halfWidth);
      const value = label(
        { name: "stroke", ...(stroke.expression ? { expression: stroke.expression } : {}) },
        formatted(stroke.width),
      );
      // Put the entire text beyond the measured edge, including its background knockout.
      const textDistance = halfWidth + d.textSize * (0.3 * Array.from(value).length + 0.75);
      dimensions.push(
        `<g class="stroke-width" data-stroke-id="${escapeXml(stroke.id)}" fill="none" stroke="${d.color}" stroke-width="${f(d.width)}">${line(a, b, "dimension-line")}${terminator(a, add({ x: 0, y: 0 }, normal, -1))}${terminator(b, normal)}${text(value, add(midpoint.point, normal, textDistance), Math.atan2(normal.y, normal.x))}</g>`,
      );
    }
  }
  if (d.overall && markBounds) {
    const laneGap = 2.2 * d.textSize;
    const bottom = Math.max(bounds.maxY + 2.5 * d.textSize, bottomLevel + laneGap);
    const right = Math.max(bounds.maxX + 2.5 * d.textSize, rightLevel + laneGap);
    for (const [name, a, b, outward, level, value] of [
      [
        "width",
        { x: markBounds.minX, y: markBounds.maxY },
        { x: markBounds.maxX, y: markBounds.maxY },
        { x: 0, y: 1 },
        bottom,
        (markBounds.maxX - markBounds.minX) / scale,
      ],
      [
        "height",
        { x: markBounds.maxX, y: markBounds.minY },
        { x: markBounds.maxX, y: markBounds.maxY },
        { x: 1, y: 0 },
        right,
        (markBounds.maxY - markBounds.minY) / scale,
      ],
    ] as const) {
      if (dimensionedExtents.has(name)) continue;
      const endA = add(a, outward, level - dot(a, outward));
      const endB = add(b, outward, level - dot(b, outward));
      const direction = unit(subtract(endB, endA));
      dimensions.push(
        `<g class="overall-${name}" fill="none" stroke="${d.color}" stroke-width="${f(d.width)}">${line(endA, endB, "dimension-line")}${line(add(a, outward, d.extensionGap), add(endA, outward, d.extensionOvershoot), "extension-line")}${line(add(b, outward, d.extensionGap), add(endB, outward, d.extensionOvershoot), "extension-line")}${terminator(endA, add({ x: 0, y: 0 }, direction, -1))}${terminator(endB, direction)}${text(label({ name }, formatted(value)), add(middle(endA, endB), outward, d.textSize * 0.85), Math.atan2(direction.y, direction.x))}</g>`,
      );
    }
  }
  const circularEntities = resolveEntitySelection(
    sketch,
    sketch.entities.filter((entity) => !entity.hidden),
  ).filter((entity) => entity.kind === "circle" || entity.kind === "arc");
  if (d.arcAngles) {
    const strokedIds = new Set(
      (sketch.strokes ?? []).flatMap((stroke) => strokePath(sketch, stroke).path?.entityIds ?? []),
    );
    for (const arc of circularEntities) {
      if (arc.kind !== "arc" || (arc.construction && !strokedIds.has(arc.id))) continue;
      const span = resolvedArcSpan(arc) || Math.PI * 2;
      const sign = arc.sweepDirection === "negative" ? -1 : 1;
      const radial = (angle: number) => ({ x: Math.cos(angle), y: Math.sin(angle) });
      const outerRadius = arc.radius + 3 * d.textSize;
      const endAngle = arc.startAngle + sign * span;
      const outerBounds = computeEntityBounds({ ...arc, radius: outerRadius, endAngle });
      const margin = style.sheet.margin;
      const leavesSheet =
        outerBounds.minX - d.textSize < bounds.minX - margin ||
        outerBounds.minY - d.textSize < bounds.minY - margin ||
        outerBounds.maxX + d.textSize > bounds.maxX + margin ||
        outerBounds.maxY + d.textSize > bounds.maxY + margin;
      // Small arcs cannot accommodate an inset; their annotations widen the sheet instead.
      const radius =
        leavesSheet && arc.radius > 3 * d.textSize ? arc.radius - 3 * d.textSize : outerRadius;
      const start = add(arc.center, radial(arc.startAngle), radius);
      const end = add(arc.center, radial(endAngle), radius);
      const annotation = { ...arc, radius, start, end, endAngle };
      include(computeEntityBounds(annotation));
      const tangent = (angle: number) => ({
        x: -Math.sin(angle) * sign,
        y: Math.cos(angle) * sign,
      });
      const opposite = add(arc.center, radial(arc.startAngle + sign * Math.PI), radius);
      const sweep = sign > 0 ? 1 : 0;
      const path =
        span === Math.PI * 2
          ? `M ${f(start.x)} ${f(start.y)} A ${f(radius)} ${f(radius)} 0 1 ${sweep} ${f(opposite.x)} ${f(opposite.y)} A ${f(radius)} ${f(radius)} 0 1 ${sweep} ${f(end.x)} ${f(end.y)}`
          : entityToPathData(annotation, f);
      dimensions.push(
        `<g class="arc-angle" data-entity-id="${escapeXml(arc.id)}" fill="none" stroke="${d.color}" stroke-width="${f(d.width)}"><path class="dimension-line" d="${path}" />${terminator(start, add({ x: 0, y: 0 }, tangent(arc.startAngle), -1))}${terminator(end, tangent(endAngle))}${text(`${Number(((span * 180) / Math.PI).toFixed(d.precision))}°`, add(arc.center, radial(arc.startAngle + (sign * span) / 2), radius))}</g>`,
      );
    }
  }
  const circles = circularEntities.filter((entity) => entity.radius >= d.textSize);
  const smallest = Math.min(...circles.map((entity) => entity.radius));
  const placedLabelBoxes: Bounds[] = [];
  const circleLabels = new Map<string, string>();
  const margin = 0.15 * d.textSize;
  for (const circle of [...circles].sort((a, b) => b.radius - a.radius)) {
    let value = "";
    // A radius dimension already says it; a second "R" at the centre would repeat it.
    const dimensioned = sketch.dimensions.some((dimension) => {
      const constraint = getDimensionConstraint(sketch, dimension);
      return (
        !dimension.sheet?.hidden &&
        constraint !== undefined &&
        (constraint.type === "radius" || constraint.type === "diameter") &&
        constraint.targets[0].entityId === circle.id
      );
    });
    if (style.circleLabels === "radius") {
      if (dimensioned) continue;
      const originalCircle = getResolvedEntity(original, circle.id);
      if (originalCircle && (originalCircle.kind === "circle" || originalCircle.kind === "arc"))
        value = `R ${formatted(originalCircle.radius)}`;
    } else if (style.circleLabels === "ratio")
      value = String(Number((circle.radius / smallest).toFixed(2)));
    else if (style.circleLabels === "name") {
      value =
        sketch.dimensions.find((dimension) => {
          const constraint = getDimensionConstraint(sketch, dimension);
          return (
            dimension.name &&
            constraint &&
            (constraint.type === "radius" || constraint.type === "diameter") &&
            constraint.targets[0].entityId === circle.id
          );
        })?.name ?? "";
    }
    if (!value) continue;
    const angles =
      circle.kind === "circle" || resolvedArcSpan(circle) === Math.PI * 2
        ? Array.from({ length: 8 }, (_, index) => -Math.PI / 2 + (index * Math.PI) / 4)
        : [
            circle.startAngle +
              ((circle.sweepDirection === "positive" ? 1 : -1) * resolvedArcSpan(circle)) / 2,
            circle.startAngle,
            circle.endAngle,
          ];
    const candidates = [
      circle.center,
      ...angles.map((angle) =>
        add(circle.center, { x: Math.cos(angle), y: Math.sin(angle) }, circle.radius * 0.5),
      ),
    ];
    const halfWidth = (value.length * 0.6 * d.textSize) / 2;
    const halfHeight = d.textSize / 2;
    for (const anchor of candidates) {
      const box = {
        minX: anchor.x - halfWidth,
        maxX: anchor.x + halfWidth,
        minY: anchor.y - halfHeight,
        maxY: anchor.y + halfHeight,
      };
      if (
        placedLabelBoxes.some(
          (placed) =>
            box.minX <= placed.maxX + margin &&
            box.maxX + margin >= placed.minX &&
            box.minY <= placed.maxY + margin &&
            box.maxY + margin >= placed.minY,
        )
      )
        continue;
      placedLabelBoxes.push(box);
      circleLabels.set(circle.id, text(value, anchor));
      break;
    }
  }
  // Keep SVG order unchanged when largest-first placement leaves labels at their centres.
  for (const circle of circles) {
    const rendered = circleLabels.get(circle.id);
    if (rendered) labels.push(rendered);
  }
  return { dimensions, labels, warnings, bounds: annotationBounds };
}

/** Lane spans are in sheet units, independent of the sketch's original scale. */
/** A size that reads 0 at the sheet's precision says nothing; the sheet leaves it out. */
function roundsToZero(value: number, precision: number) {
  return Math.abs(value) < 0.5 * 10 ** -precision;
}

function automaticAxisPlacements(
  original: SketchState,
  sketch: SketchState,
  bounds: Bounds,
  textSize: number,
  precision: number,
) {
  type Side = "top" | "bottom" | "left" | "right";
  type Span = { min: number; max: number };
  const candidates: { dimension: SketchDimension; side: Side; span: Span; length: number }[] = [];
  const center = middle({ x: bounds.minX, y: bounds.minY }, { x: bounds.maxX, y: bounds.maxY });
  const tolerance = 1e-6 * Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
  for (const dimension of sketch.dimensions) {
    if (dimension.sheet?.hidden || dimension.sheet?.offset !== undefined) continue;
    const constraint = getDimensionConstraint(sketch, dimension);
    if (
      !constraint ||
      (constraint.type !== "horizontalDistance" &&
        constraint.type !== "verticalDistance" &&
        constraint.type !== "distance")
    )
      continue;
    const measured =
      constraint.mode === "driving" ? constraint.value : dimensionValue(original, dimension);
    if (measured === null || !Number.isFinite(measured) || roundsToZero(measured, precision))
      continue;
    const a = getPoint(sketch, constraint.targets[0].pointId);
    const b = getPoint(sketch, constraint.targets[1].pointId);
    if (!a || !b) continue;
    const horizontal =
      constraint.type === "horizontalDistance" ||
      (constraint.type === "distance" && Math.abs(a.y - b.y) <= tolerance);
    const vertical =
      constraint.type === "verticalDistance" ||
      (constraint.type === "distance" && Math.abs(a.x - b.x) <= tolerance);
    if (!horizontal && !vertical) continue;
    const side: Side = horizontal
      ? (a.y + b.y) / 2 < center.y
        ? "top"
        : "bottom"
      : (a.x + b.x) / 2 < center.x
        ? "left"
        : "right";
    const first = horizontal ? a.x : a.y;
    const second = horizontal ? b.x : b.y;
    candidates.push({
      dimension,
      side,
      span: { min: Math.min(first, second), max: Math.max(first, second) },
      length: Math.abs(measured),
    });
  }
  const placements = new Map<SketchDimension["id"], { outward: SketchPoint; level: number }>();
  for (const side of ["top", "bottom", "left", "right"] as const) {
    const lanes: Span[][] = [];
    const outward =
      side === "top"
        ? { x: 0, y: -1 }
        : side === "bottom"
          ? { x: 0, y: 1 }
          : side === "left"
            ? { x: -1, y: 0 }
            : { x: 1, y: 0 };
    const edge =
      side === "top"
        ? -bounds.minY
        : side === "bottom"
          ? bounds.maxY
          : side === "left"
            ? -bounds.minX
            : bounds.maxX;
    const sorted = candidates
      .filter((candidate) => candidate.side === side)
      .sort((a, b) => a.length - b.length || a.span.min - b.span.min || a.span.max - b.span.max);
    for (const candidate of sorted) {
      const overlaps = (span: Span) => {
        // Consecutive widths can share their endpoint and extension line.
        if (candidate.span.max === span.min || candidate.span.min === span.max) return false;
        return (
          candidate.span.min - textSize < span.max + textSize &&
          candidate.span.max + textSize > span.min - textSize
        );
      };
      let lane = lanes.findIndex((spans) => !spans.some(overlaps));
      if (lane === -1) {
        lane = lanes.length;
        lanes.push([]);
      }
      lanes[lane].push(candidate.span);
      placements.set(candidate.dimension.id, {
        outward,
        level: edge + 2.5 * textSize + lane * 2.2 * textSize,
      });
    }
  }
  return placements;
}

/** Halfway by path length; cubic lengths use a sheet-space sampling table, tangents are analytic. */
function pathMiddle(path: string): { point: SketchPoint; tangent: SketchPoint } | null {
  const parsed = parseSupportedSvgPath(path, svgIdentityMatrix);
  if (!parsed.ok) return null;
  const pieces: {
    length: number;
    at: (t: number) => { point: SketchPoint; tangent: SketchPoint };
  }[] = [];
  for (const subpath of parsed.subpaths) {
    let start = subpath.start;
    for (const segment of subpath.segments) {
      const origin = start;
      if (segment.kind === "line") {
        const vector = subtract(segment.end, origin);
        pieces.push({
          length: Math.hypot(vector.x, vector.y),
          at: (t) => ({ point: add(origin, vector, t), tangent: unit(vector) }),
        });
      } else if (segment.kind === "arc") {
        const angle = Math.atan2(origin.y - segment.center.y, origin.x - segment.center.x);
        const endAngle = Math.atan2(
          segment.end.y - segment.center.y,
          segment.end.x - segment.center.x,
        );
        const sign = segment.sweepDirection === "positive" ? 1 : -1;
        const turn = Math.PI * 2;
        const delta = sign * ((((sign * (endAngle - angle)) % turn) + turn) % turn);
        const radius = Math.hypot(origin.x - segment.center.x, origin.y - segment.center.y);
        pieces.push({
          length: Math.abs(delta) * radius,
          at: (t) => {
            const theta = angle + delta * t;
            return {
              point: add(segment.center, { x: Math.cos(theta), y: Math.sin(theta) }, radius),
              tangent: { x: -Math.sin(theta) * sign, y: Math.cos(theta) * sign },
            };
          },
        });
      } else {
        const curve = { ...segment, start: origin };
        const at = (t: number) => {
          const mt = 1 - t;
          const tangent = {
            x:
              3 * mt * mt * (segment.control1.x - origin.x) +
              6 * mt * t * (segment.control2.x - segment.control1.x) +
              3 * t * t * (segment.end.x - segment.control2.x),
            y:
              3 * mt * mt * (segment.control1.y - origin.y) +
              6 * mt * t * (segment.control2.y - segment.control1.y) +
              3 * t * t * (segment.end.y - segment.control2.y),
          };
          return { point: cubicBezierPoint(curve, t), tangent: unit(tangent) };
        };
        // Each interval retains its parameter range so placement uses the true curve and tangent.
        let previous = origin;
        const samples = 256;
        for (let i = 1; i <= samples; i++) {
          const next = at(i / samples).point;
          const vector = subtract(next, previous);
          const index = i;
          pieces.push({
            length: Math.hypot(vector.x, vector.y),
            at: (t) => at((index - 1 + t) / samples),
          });
          previous = next;
        }
      }
      start = segment.end;
    }
  }
  let remaining = pieces.reduce((total, piece) => total + piece.length, 0) / 2;
  for (const piece of pieces) {
    if (piece.length > 0 && remaining <= piece.length) return piece.at(remaining / piece.length);
    remaining -= piece.length;
  }
  return null;
}
