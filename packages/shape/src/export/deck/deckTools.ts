import { entityAppearance, type ResolvedSketchEntity } from "../../model/entity";
import type { DeckElement } from "../../schema/deckSchema";
import { entityToPathData } from "../svgExport";
import { parseSupportedSvgPath, svgIdentityMatrix, type SvgPathSegment } from "../svgPathData";
import {
  anchorPoint,
  circleById,
  circleOf,
  clauseOutline,
  formatNumber,
  formatUnits,
  onCircle,
  type MarkModel,
  type Point,
} from "./deckGeometry";
import { shadowFilter, type MarkPart, type Placement } from "./deckMark";
import {
  color,
  lineAttributes,
  look,
  opacityAttribute,
  paint,
  round,
  strokeAttributes,
  textSvg,
  type SlideSink,
  type TextLook,
} from "./deckSvg";
import { fillTemplate, rgbOf } from "./deckText";

export type SlideContext = {
  readonly sink: SlideSink;
  readonly model: MarkModel;
  readonly parts: readonly MarkPart[];
  readonly placements: ReadonlyMap<string, Placement>;
  /** Lines and words without a paint of their own. */
  readonly ink: string;
};

type Tool<Name extends DeckElement["tool"]> = Extract<DeckElement, { tool: Name }>;

const format = (value: number) => round(value);

function placementOf(context: SlideContext, id: string) {
  const placement = context.placements.get(id);
  if (!placement) context.sink.issue("missing-ref", `No mark "${id}" on this slide`);
  return placement;
}

function clipped(placement: Placement, on: boolean | undefined, inner: string, opacity?: number) {
  const clip = on === false ? "" : ` clip-path="url(#${placement.clipId})"`;
  return `<g${clip}${opacityAttribute(opacity)}>${inner}</g>`;
}

/** The circles, arcs and guide lines behind the fills: by default all that paint nothing. */
export function shapesTool(tool: Tool<"shapes">, context: SlideContext): string {
  const { sink, model, ink } = context;
  const placement = placementOf(context, tool.on);
  if (!placement) return "";
  const ids =
    tool.ids ??
    [...model.entities.values()]
      .filter((entity) => entity.construction || entityAppearance(entity).stroke === "none")
      .map((entity) => String(entity.id));
  const entities = ids.flatMap((id) => {
    const entity = model.entities.get(id);
    if (!entity) sink.issue("missing-ref", `No entity "${id}"`);
    return entity ? [entity] : [];
  });
  const shapes = entities
    .map((entity) => {
      if (entity.kind === "circle" || (entity.kind === "arc" && tool.whole))
        return `<circle cx="${round(entity.center.x)}" cy="${round(entity.center.y)}" r="${round(entity.radius)}" />`;
      return `<path d="${entityToPathData(entity, format)}" />`;
    })
    .join("");
  const stroke = strokeAttributes(sink, tool.line, { paint: ink, width: 1 }, placement.scale);
  const fill = tool.paint === undefined ? "none" : paint(sink, tool.paint);
  const moved = tool.move
    ? ` transform="translate(${round(tool.move.x)} ${round(tool.move.y)})"`
    : "";
  const parts = [
    `<g transform="${placement.transform}"><g fill="${fill}" ${stroke}${moved}>${shapes}</g></g>`,
  ];
  const circles = entities.flatMap((entity) => {
    const circle = circleOf(entity);
    return circle ? [{ entity, circle }] : [];
  });
  if (tool.centers) {
    const size = tool.centers.size;
    const crossPaint = paint(sink, tool.centers.paint ?? tool.line?.paint ?? ink);
    parts.push(
      circles
        .map(({ circle }) => {
          const c = placement.toSlide(circle.center);
          return `<path d="M${round(c.x - size)} ${round(c.y)}H${round(c.x + size)}M${round(c.x)} ${round(c.y - size)}V${round(c.y + size)}" fill="none" stroke="${crossPaint}" stroke-width="1" />`;
        })
        .join(""),
    );
  }
  if (tool.labels) {
    const labels = tool.labels;
    const text = look(sink, labels.font, { style: "label" in sink.styles ? "label" : undefined });
    const angle = labels.angle ?? 90;
    const taken: Point[] = [];
    parts.push(
      circles
        .map(({ entity, circle }) => {
          const rim = placement.toSlide(onCircle(circle, angle));
          const center = placement.toSlide(circle.center);
          const at = clearOf(
            taken,
            rim,
            unit({ x: rim.x - center.x, y: rim.y - center.y }),
            labels.offset ?? 10,
            text.size,
          );
          const words = fillTemplate(labels.text, model, sink, {
            r: formatUnits(model, circle.radius),
            d: formatUnits(model, circle.radius * 2),
            name: entity.label ?? String(entity.id),
          });
          return placedText(sink, at, angle, words, text);
        })
        .join(""),
    );
  }
  return clipped(placement, tool.clip, parts.join(""), tool.opacity);
}

/**
 * A place for a label `offset` pixels out from `rim` along `away`, moved further out while it
 * would sit on a label already placed: two edges of one size meeting at a point stay readable.
 */
function clearOf(taken: Point[], rim: Point, away: Vector, offset: number, size: number): Point {
  let at = along(rim, away, offset);
  for (let step = 1; step <= 4; step++) {
    if (!taken.some((other) => Math.hypot(other.x - at.x, other.y - at.y) < size * 1.6)) break;
    at = along(rim, away, offset + Math.sign(offset || 1) * size * 1.3 * step);
  }
  taken.push(at);
  return at;
}

/** Words beside a point, set off in the direction `angle` (degrees) points. */
function placedText(sink: SlideSink, at: Point, angle: number, words: string, text: TextLook) {
  const radians = (angle * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const align = cos > 0.35 ? "start" : cos < -0.35 ? "end" : "middle";
  // Middle-aligned words sit above or below the point; others centre on it.
  const y =
    align === "middle" ? (sin > 0 ? at.y : at.y + text.size * 0.75) : at.y + text.size * 0.35;
  return textSvg(sink, at.x, y, words, { ...text, align });
}

type Edge = {
  readonly start: Point;
  readonly segment: SvgPathSegment;
  /** The entity the edge is cut from, when one matches. */
  readonly source: ResolvedSketchEntity | null;
};

type Join = { readonly point: Point; readonly smooth: boolean };

/** Directions within this many degrees meet without a corner. */
const smoothDegrees = 1;

/**
 * The edges of the painted outline, each matched to the circle or line it lies on, and the
 * joins between them: smooth where the outline keeps its direction.
 */
export function outlineEdges(
  parts: readonly MarkPart[],
  model: MarkModel,
  tolerance: number,
): { edges: Edge[]; joins: Join[] } {
  const entities = [...model.entities.values()];
  const edges: Edge[] = [];
  const joins: Join[] = [];
  for (const part of parts) {
    const parsed = parseSupportedSvgPath(part.d, svgIdentityMatrix);
    if (!parsed.ok) continue;
    for (const subpath of parsed.subpaths) {
      let cursor: Point = subpath.start;
      const segments: SvgPathSegment[] = [...subpath.segments];
      const last = subpath.segments.at(-1)?.end ?? cursor;
      // A closed outline that stops short of its start closes with a straight edge.
      if (subpath.closed && Math.hypot(cursor.x - last.x, cursor.y - last.y) > tolerance)
        segments.push({ kind: "line", end: subpath.start });
      const own: Edge[] = [];
      for (const segment of segments) {
        own.push({
          start: cursor,
          segment,
          source: sourceOf(cursor, segment, entities, tolerance),
        });
        cursor = segment.end;
      }
      own.forEach((edge, index) => {
        const next = own[index + 1] ?? (subpath.closed ? own[0] : undefined);
        // One circle drawn in two arcs has no joint where they meet.
        if (!next || sameCircle(edge.segment, next.segment, tolerance)) return;
        const out = direction(edge, "end");
        const into = direction(next, "start");
        const cosine = out.x * into.x + out.y * into.y;
        // Nor has a straight edge where another shape ends on it.
        if (edge.segment.kind === "line" && next.segment.kind === "line" && cosine > 1 - 1e-9)
          return;
        joins.push({
          point: next.start,
          smooth: cosine >= Math.cos((smoothDegrees * Math.PI) / 180),
        });
      });
      edges.push(...own);
    }
  }
  return { edges, joins };
}

function sameCircle(a: SvgPathSegment, b: SvgPathSegment, tolerance: number) {
  return (
    a.kind === "arc" &&
    b.kind === "arc" &&
    Math.hypot(a.center.x - b.center.x, a.center.y - b.center.y) <= tolerance
  );
}

/** Unit direction of travel along an edge at its start or end. */
function direction(edge: Edge, at: "start" | "end"): Vector {
  const { start, segment } = edge;
  if (segment.kind === "line")
    return unit({ x: segment.end.x - start.x, y: segment.end.y - start.y });
  if (segment.kind === "bezier") {
    const [from, to] =
      at === "start"
        ? [
            start,
            Math.hypot(segment.control1.x - start.x, segment.control1.y - start.y) > 1e-9
              ? segment.control1
              : segment.control2,
          ]
        : [
            Math.hypot(segment.end.x - segment.control2.x, segment.end.y - segment.control2.y) >
            1e-9
              ? segment.control2
              : segment.control1,
            segment.end,
          ];
    return unit({ x: to.x - from.x, y: to.y - from.y });
  }
  const p = at === "start" ? start : segment.end;
  const turn = segment.sweepDirection === "positive" ? 1 : -1;
  // Travel along a circle runs square to its radius; a positive sweep turns clockwise on screen.
  return unit({ x: -(p.y - segment.center.y) * turn, y: (p.x - segment.center.x) * turn });
}

function sourceOf(
  start: Point,
  segment: SvgPathSegment,
  entities: readonly ResolvedSketchEntity[],
  tolerance: number,
): ResolvedSketchEntity | null {
  if (segment.kind === "arc") {
    const radius = Math.hypot(start.x - segment.center.x, start.y - segment.center.y);
    return (
      entities.find((entity) => {
        const circle = circleOf(entity);
        return (
          circle !== null &&
          Math.hypot(circle.center.x - segment.center.x, circle.center.y - segment.center.y) <=
            tolerance &&
          Math.abs(circle.radius - radius) <= tolerance
        );
      }) ?? null
    );
  }
  if (segment.kind === "line")
    return (
      entities.find(
        (entity) =>
          entity.kind === "line" &&
          distanceToLine(start, entity.start, entity.end) <= tolerance &&
          distanceToLine(segment.end, entity.start, entity.end) <= tolerance,
      ) ?? null
    );
  return null;
}

function distanceToLine(point: Point, a: Point, b: Point) {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length === 0) return Math.hypot(point.x - a.x, point.y - a.y);
  return Math.abs((b.x - a.x) * (a.y - point.y) - (a.x - point.x) * (b.y - a.y)) / length;
}

/** Turn of an arc edge from its start to its end, radians; positive runs clockwise on screen. */
function arcTurn(start: Point, segment: Extract<SvgPathSegment, { kind: "arc" }>) {
  const a0 = Math.atan2(start.y - segment.center.y, start.x - segment.center.x);
  const a1 = Math.atan2(segment.end.y - segment.center.y, segment.end.x - segment.center.x);
  let delta = a1 - a0;
  if (segment.sweepDirection === "positive") while (delta <= 0) delta += 2 * Math.PI;
  else while (delta >= 0) delta -= 2 * Math.PI;
  return { a0, delta };
}

function edgePath(edge: Edge) {
  const { start, segment } = edge;
  const head = `M${round(start.x)} ${round(start.y)}`;
  if (segment.kind === "line") return `${head}L${round(segment.end.x)} ${round(segment.end.y)}`;
  if (segment.kind === "bezier")
    return `${head}C${round(segment.control1.x)} ${round(segment.control1.y)} ${round(segment.control2.x)} ${round(segment.control2.y)} ${round(segment.end.x)} ${round(segment.end.y)}`;
  const radius = Math.hypot(start.x - segment.center.x, start.y - segment.center.y);
  const { delta } = arcTurn(start, segment);
  return `${head}A${round(radius)} ${round(radius)} 0 ${Math.abs(delta) > Math.PI ? 1 : 0} ${delta > 0 ? 1 : 0} ${round(segment.end.x)} ${round(segment.end.y)}`;
}

/** The finished outline edge by edge, painted and labelled by the circle each edge is cut from. */
export function edgesTool(tool: Tool<"edges">, context: SlideContext): string {
  const { sink, model, ink } = context;
  const placement = placementOf(context, tool.on);
  if (!placement) return "";
  for (const id of tool.parts ?? [])
    if (!context.parts.some((part) => part.id === id)) sink.issue("missing-ref", `No part "${id}"`);
  for (const id of [...(tool.sources ?? []), ...Object.keys(tool.paints ?? {})])
    if (!model.entities.has(id)) sink.issue("missing-ref", `No entity "${id}"`);
  const parts = context.parts.filter(
    (part) => part.fill !== null && (!tool.parts || tool.parts.includes(part.id)),
  );
  const size = Math.max(
    model.painted.maxX - model.painted.minX,
    model.painted.maxY - model.painted.minY,
  );
  const outline = outlineEdges(parts, model, size * 1e-4);
  const edges = outline.edges.filter(
    (edge) =>
      !tool.sources || (edge.source !== null && tool.sources.includes(String(edge.source.id))),
  );
  const out = edges.map((edge) => {
    const own = edge.source ? tool.paints?.[String(edge.source.id)] : undefined;
    const stroke = strokeAttributes(
      sink,
      { ...tool.line, ...(own === undefined ? {} : { paint: own }) },
      { paint: ink, width: 2 },
      placement.scale,
    );
    return `<path d="${edgePath(edge)}" fill="none" stroke-linecap="round" ${stroke} />`;
  });
  const drawn = [`<g transform="${placement.transform}">${out.join("")}</g>`];
  if (tool.labels) {
    const labels = tool.labels;
    const text = look(sink, labels.font, { style: "label" in sink.styles ? "label" : undefined });
    const taken: Point[] = [];
    for (const edge of edges) {
      const circle = edge.source ? circleOf(edge.source) : null;
      if (edge.segment.kind !== "arc" || !circle || !edge.source) continue;
      const { a0, delta } = arcTurn(edge.start, edge.segment);
      const middle = a0 + delta / 2;
      const center = placement.toSlide(circle.center);
      const rim = placement.toSlide({
        x: circle.center.x + Math.cos(middle) * circle.radius,
        y: circle.center.y + Math.sin(middle) * circle.radius,
      });
      const away = unit({ x: rim.x - center.x, y: rim.y - center.y });
      const at = clearOf(taken, rim, away, labels.offset ?? 12, text.size);
      const words = fillTemplate(labels.text, model, sink, {
        r: formatUnits(model, circle.radius),
        d: formatUnits(model, circle.radius * 2),
        name: edge.source.label ?? String(edge.source.id),
      });
      const sign = Math.sign(labels.offset ?? 12) || 1;
      drawn.push(
        placedText(
          sink,
          at,
          (Math.atan2(-away.y * sign, away.x * sign) * 180) / Math.PI,
          words,
          text,
        ),
      );
    }
  }
  if (tool.joins) {
    const { size, show = "all" } = tool.joins;
    const fill = paint(sink, tool.joins.paint ?? tool.line?.paint ?? ink);
    const placed: Point[] = [];
    for (const join of outline.joins) {
      if ((show === "smooth" && !join.smooth) || (show === "corners" && join.smooth)) continue;
      const p = placement.toSlide(join.point);
      // Both ends of a small rounding would print as one blot; one dot says the same.
      if (placed.some((other) => Math.hypot(other.x - p.x, other.y - p.y) < size * 2.4)) continue;
      placed.push(p);
      drawn.push(
        join.smooth
          ? `<circle cx="${round(p.x)}" cy="${round(p.y)}" r="${round(size)}" fill="${fill}" />`
          : `<circle cx="${round(p.x)}" cy="${round(p.y)}" r="${round(size * 1.5)}" fill="none" stroke="${fill}" stroke-width="1.25" />`,
      );
    }
  }
  return clipped(placement, tool.clip, drawn.join(""), tool.opacity);
}

/** Some clauses of a fill, as an area of their own. */
export function areaTool(tool: Tool<"area">, context: SlideContext): string {
  const { sink, model, ink } = context;
  const placement = placementOf(context, tool.on);
  if (!placement) return "";
  for (const id of tool.skip ?? [])
    if (!model.entities.has(id)) sink.issue("missing-ref", `No entity "${id}" to skip`);
  const outline = clauseOutline(model, tool.region, tool.clauses, sink, tool.skip);
  if (!outline) return "";
  const fill = tool.paint === undefined ? "none" : paint(sink, tool.paint);
  const stroke = tool.line
    ? strokeAttributes(sink, tool.line, { paint: ink, width: 1 }, placement.scale)
    : "";
  const path = `<path d="${outline.d}" fill-rule="${outline.fillRule}" fill="${fill}" ${stroke} />`;
  const moved = tool.move
    ? `<g transform="translate(${round(tool.move.x)} ${round(tool.move.y)})">${path}</g>`
    : path;
  return clipped(
    placement,
    tool.clip,
    `<g transform="${placement.transform}">${moved}</g>`,
    tool.opacity,
  );
}

type Vector = { x: number; y: number };
const unit = (v: Vector): Vector => {
  const length = Math.hypot(v.x, v.y) || 1;
  return { x: v.x / length, y: v.y / length };
};
const along = (p: Point, v: Vector, length: number): Point => ({
  x: p.x + v.x * length,
  y: p.y + v.y * length,
});

/** An end of a line at `p`, the line arriving along `direction`; it grows with the line. */
function end(
  kind: "arrow" | "tick" | "dot" | "none",
  p: Point,
  direction: Vector,
  fill: string,
  width = 1,
) {
  if (kind === "none") return "";
  if (kind === "dot")
    return `<circle cx="${round(p.x)}" cy="${round(p.y)}" r="2.5" fill="${fill}" />`;
  const n = { x: -direction.y, y: direction.x };
  if (kind === "tick") {
    const slant = unit({ x: direction.x + n.x, y: direction.y + n.y });
    const a = along(p, slant, -5);
    const b = along(p, slant, 5);
    return `<path d="M${round(a.x)} ${round(a.y)}L${round(b.x)} ${round(b.y)}" stroke="${fill}" stroke-width="1.25" />`;
  }
  const back = along(p, direction, -(6 + width * 3));
  const left = along(back, n, 2 + width * 1.25);
  const right = along(back, n, -(2 + width * 1.25));
  return `<path d="M${round(p.x)} ${round(p.y)}L${round(left.x)} ${round(left.y)}L${round(right.x)} ${round(right.y)}Z" fill="${fill}" />`;
}

function segment(a: Point, b: Point) {
  return `M${round(a.x)} ${round(a.y)}L${round(b.x)} ${round(b.y)}`;
}

/** Radius, diameter, distance or angle, measured from the mark as it is now. */
export function measureTool(tool: Tool<"measure">, context: SlideContext): string {
  const { sink, model, ink } = context;
  const placement = placementOf(context, tool.on);
  if (!placement) return "";
  const text = look(sink, tool.font, { style: "measure" in sink.styles ? "measure" : undefined });
  const linePaint = paint(sink, tool.line?.paint ?? ink);
  const lineAttrs = lineAttributes(sink, tool.line, { paint: ink, width: 1 });
  const words = (value: string, fallback: string) =>
    fillTemplate(tool.text ?? fallback, model, sink, { value, unit: model.unit.symbol });
  const T = placement.toSlide;
  const out: string[] = [];

  if (tool.kind === "radius" || tool.kind === "diameter") {
    if (!tool.of) {
      sink.issue("missing-ref", `A ${tool.kind} needs "of"`);
      return "";
    }
    const circle = circleById(model, tool.of, sink);
    if (!circle) return "";
    const angle = tool.angle ?? 45;
    const center = T(circle.center);
    const edge = T(onCircle(circle, angle));
    const dir = unit({ x: edge.x - center.x, y: edge.y - center.y });
    const ends = tool.ends ?? "arrow";
    if (tool.kind === "radius") {
      out.push(`<path d="${segment(center, edge)}" ${lineAttrs} />`);
      out.push(end(ends, edge, dir, linePaint));
      out.push(
        `<circle cx="${round(center.x)}" cy="${round(center.y)}" r="2" fill="${linePaint}" />`,
      );
      const value = words(formatUnits(model, circle.radius), "R{value}");
      out.push(lineLabel(sink, center, edge, value, text, tool.at ?? "end"));
    } else {
      const start = T(onCircle(circle, angle + 180));
      out.push(`<path d="${segment(start, edge)}" ${lineAttrs} />`);
      out.push(end(ends, edge, dir, linePaint));
      out.push(end(ends, start, { x: -dir.x, y: -dir.y }, linePaint));
      const value = words(formatUnits(model, circle.radius * 2), "⌀{value}");
      out.push(lineLabel(sink, start, edge, value, text, tool.at ?? "middle"));
    }
  } else if (tool.kind === "distance") {
    const from = tool.from ? anchorPoint(model, tool.from, sink) : null;
    const to = tool.to ? anchorPoint(model, tool.to, sink) : null;
    if (!tool.from || !tool.to) sink.issue("missing-ref", `A distance needs "from" and "to"`);
    if (!from || !to) return "";
    const a = T(from);
    const b = T(to);
    const offset = tool.offset ?? 0;
    const thin = lineAttributes(
      sink,
      { ...tool.line, width: (tool.line?.width ?? 1) * 0.75 },
      { paint: ink, width: 1 },
    );
    // A linear dimension sits square to its axis, past both points; an aligned one runs from
    // point to point, positive offsets to the left of travel (above a measure drawn rightward).
    let p1: Point;
    let p2: Point;
    let length: number;
    if (tool.axis === "x") {
      const y = offset >= 0 ? Math.min(a.y, b.y) - offset : Math.max(a.y, b.y) - offset;
      p1 = { x: a.x, y };
      p2 = { x: b.x, y };
      length = Math.abs(to.x - from.x);
    } else if (tool.axis === "y") {
      const x = offset >= 0 ? Math.max(a.x, b.x) + offset : Math.min(a.x, b.x) + offset;
      p1 = { x, y: a.y };
      p2 = { x, y: b.y };
      length = Math.abs(to.y - from.y);
    } else {
      const dir = unit({ x: b.x - a.x, y: b.y - a.y });
      const n = { x: dir.y, y: -dir.x };
      p1 = along(a, n, offset);
      p2 = along(b, n, offset);
      length = Math.hypot(to.x - from.x, to.y - from.y);
    }
    for (const [point, foot] of [
      [a, p1],
      [b, p2],
    ] satisfies [Point, Point][]) {
      const reach = Math.hypot(foot.x - point.x, foot.y - point.y);
      if (reach <= 6) continue;
      const out1 = unit({ x: foot.x - point.x, y: foot.y - point.y });
      out.push(`<path d="${segment(along(point, out1, 5), along(foot, out1, 7))}" ${thin} />`);
    }
    out.push(`<path d="${segment(p1, p2)}" ${lineAttrs} />`);
    const dir = unit({ x: p2.x - p1.x, y: p2.y - p1.y });
    const ends = tool.ends ?? "tick";
    out.push(end(ends, p2, dir, linePaint), end(ends, p1, { x: -dir.x, y: -dir.y }, linePaint));
    const value = words(formatUnits(model, length), "{value}");
    // The words go on the far side of the dimension line, away from what it measures.
    const sign = offset >= 0 ? 1 : -1;
    const away =
      tool.axis === "x"
        ? { x: 0, y: -sign }
        : tool.axis === "y"
          ? { x: sign, y: 0 }
          : { x: dir.y * sign, y: -dir.x * sign };
    const side: 1 | -1 = dir.y * away.x - dir.x * away.y >= 0 ? 1 : -1;
    out.push(lineLabel(sink, p1, p2, value, text, "middle", side));
  } else {
    const vertex = tool.vertex ? anchorPoint(model, tool.vertex, sink) : null;
    const from = tool.from ? anchorPoint(model, tool.from, sink) : null;
    const to = tool.to ? anchorPoint(model, tool.to, sink) : null;
    if (!tool.vertex || !tool.from || !tool.to)
      sink.issue("missing-ref", `An angle needs "vertex", "from" and "to"`);
    if (!vertex || !from || !to) return "";
    const v = T(vertex);
    const a = T(from);
    const b = T(to);
    const ta = Math.atan2(a.y - v.y, a.x - v.x);
    let delta = Math.atan2(b.y - v.y, b.x - v.x) - ta;
    while (delta <= -Math.PI) delta += 2 * Math.PI;
    while (delta > Math.PI) delta -= 2 * Math.PI;
    const radius = tool.offset ?? 60;
    const point = (angle: number, r: number) => ({
      x: v.x + Math.cos(angle) * r,
      y: v.y + Math.sin(angle) * r,
    });
    const start = point(ta, radius);
    const stop = point(ta + delta, radius);
    out.push(
      `<path d="${segment(v, point(ta, radius + 14))}${segment(v, point(ta + delta, radius + 14))}" ${lineAttributes(sink, { ...tool.line, width: (tool.line?.width ?? 1) * 0.75 }, { paint: ink, width: 1 })} />`,
      `<path d="M${round(start.x)} ${round(start.y)}A${round(radius)} ${round(radius)} 0 0 ${delta > 0 ? 1 : 0} ${round(stop.x)} ${round(stop.y)}" ${lineAttrs} />`,
    );
    const middle = ta + delta / 2;
    const at = point(middle, radius + 12);
    const value = words(formatNumber((Math.abs(delta) * 180) / Math.PI), "{value}°");
    out.push(placedText(sink, at, (-middle * 180) / Math.PI, value, text));
  }
  return `<g${opacityAttribute(tool.opacity)}>${out.join("")}</g>`;
}

/** Words for a measure line from `a` to `b`: past its end, or upright over its middle. */
function lineLabel(
  sink: SlideSink,
  a: Point,
  b: Point,
  words: string,
  text: TextLook,
  at: "end" | "middle",
  side: 1 | -1 = 1,
) {
  const dir = unit({ x: b.x - a.x, y: b.y - a.y });
  if (at === "end") {
    const angle = (Math.atan2(-dir.y, dir.x) * 180) / Math.PI;
    return placedText(sink, along(b, dir, 8), angle, words, text);
  }
  // Upright, and read from below on a vertical line, as drawings do.
  let degrees = (Math.atan2(dir.y, dir.x) * 180) / Math.PI;
  if (degrees >= 90 - 1e-9) degrees -= 180;
  if (degrees < -90 - 1e-9) degrees += 180;
  const n = { x: dir.y * side, y: -dir.x * side };
  const up = { x: Math.sin((degrees * Math.PI) / 180), y: -Math.cos((degrees * Math.PI) / 180) };
  const facing = n.x * up.x + n.y * up.y > 0;
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const p = along(mid, n, facing ? 8 : 8 + text.size * 0.75);
  return textSvg(
    sink,
    p.x,
    p.y,
    words,
    { ...text, align: "middle" },
    ` transform="rotate(${round(degrees)} ${round(p.x)} ${round(p.y)})"`,
  );
}

/** A line through two places on the mark: it follows them when the mark changes. */
export function linkTool(tool: Tool<"link">, context: SlideContext): string {
  const { sink, model, ink } = context;
  const placement = placementOf(context, tool.on);
  if (!placement) return "";
  const from = anchorPoint(model, tool.from, sink);
  const to = anchorPoint(model, tool.to, sink);
  if (!from || !to) return "";
  const a = placement.toSlide(from);
  const b = placement.toSlide(to);
  const dir = unit({ x: b.x - a.x, y: b.y - a.y });
  const extend = tool.extend ?? 0;
  const p1 = along(a, dir, -extend);
  const p2 = along(b, dir, extend);
  const fill = paint(sink, tool.line?.paint ?? ink);
  const width = tool.line?.width ?? 1;
  // The line stops where the arrowhead starts, so a thick line keeps a sharp point.
  const head = (kind: string | undefined) => (kind === "arrow" ? 6 + width * 3 : 0);
  const q1 = along(p1, dir, head(tool.start) * 0.8);
  const q2 = along(p2, dir, -head(tool.end) * 0.8);
  const inner = `<path d="${segment(q1, q2)}" ${lineAttributes(sink, tool.line, { paint: ink, width: 1 })} />${end(tool.end ?? "none", p2, dir, fill, width)}${end(tool.start ?? "none", p1, { x: -dir.x, y: -dir.y }, fill, width)}`;
  return tool.clip
    ? clipped(placement, true, inner, tool.opacity)
    : `<g${opacityAttribute(tool.opacity)}>${inner}</g>`;
}

/** Words tied to a place on the mark, with a leader to it. */
export function labelTool(tool: Tool<"label">, context: SlideContext): string {
  const { sink, model, ink } = context;
  const placement = placementOf(context, tool.on);
  if (!placement) return "";
  const point = anchorPoint(model, tool.at, sink);
  if (!point) return "";
  const p = placement.toSlide(point);
  const text = look(sink, tool.font, { style: "label" in sink.styles ? "label" : undefined });
  const q = { x: p.x + tool.dx, y: p.y + tool.dy };
  const words = fillTemplate(tool.text, model, sink, { unit: model.unit.symbol });
  const out = [textSvg(sink, q.x, q.y, words, text)];
  const leader = tool.leader ?? "line";
  const linePaint = paint(sink, tool.line?.paint ?? ink);
  const ring = tool.ring;
  if (ring)
    out.push(
      `<circle cx="${round(p.x)}" cy="${round(p.y)}" r="${round(ring.radius)}" ${lineAttributes(sink, ring.line ?? tool.line, { paint: ink, width: 1 })} />`,
    );
  if (leader !== "none") {
    const sign = text.align === "end" ? 1 : -1;
    const attach =
      text.align === "middle"
        ? { x: q.x, y: tool.dy < 0 ? q.y + text.size * 0.4 : q.y - text.size * 1.05 }
        : { x: q.x + sign * 8, y: q.y - text.size * 0.32 };
    // With a ring, the leader starts on the ring, facing the words.
    const knee =
      leader === "elbow" && text.align !== "middle"
        ? { x: attach.x + sign * 22, y: attach.y }
        : attach;
    const from = ring ? along(p, unit({ x: knee.x - p.x, y: knee.y - p.y }), ring.radius) : p;
    if (Math.hypot(attach.x - from.x, attach.y - from.y) > 6) {
      const d =
        knee !== attach
          ? `M${round(from.x)} ${round(from.y)}L${round(knee.x)} ${round(knee.y)}L${round(attach.x)} ${round(attach.y)}`
          : segment(from, attach);
      out.push(`<path d="${d}" ${lineAttributes(sink, tool.line, { paint: ink, width: 1 })} />`);
    }
  }
  const dot = tool.dot ?? (ring ? 0 : 2.5);
  if (dot > 0)
    out.push(
      `<circle cx="${round(p.x)}" cy="${round(p.y)}" r="${round(dot)}" fill="${linePaint}" />`,
    );
  return `<g${opacityAttribute(tool.opacity)}>${out.join("")}</g>`;
}

export function textTool(tool: Tool<"text">, context: SlideContext): string {
  const { sink, model } = context;
  const text = look(sink, tool.font, { style: "body" in sink.styles ? "body" : undefined });
  const words = fillTemplate(tool.text, model, sink, { unit: model.unit.symbol });
  return textSvg(sink, tool.x, tool.y, words, text, opacityAttribute(tool.opacity));
}

export function swatchTool(tool: Tool<"swatch">, context: SlideContext): string {
  const { sink, model, ink } = context;
  let fill: string;
  let hex: string | null = null;
  let name = "";
  if (typeof tool.paint === "object" && "region" in tool.paint) {
    const id = tool.paint.region;
    const region = model.document.sketch.regions.find((entry) => String(entry.id) === id);
    if (!region) sink.issue("missing-ref", `No fill "${id}"`);
    const own =
      region && typeof region.fill === "string" && region.fill.startsWith("#") ? region.fill : null;
    fill = own ?? ink;
    hex = own;
    name = id;
  } else {
    fill = paint(sink, tool.paint);
    if (typeof tool.paint === "string") {
      hex = color(sink, tool.paint);
      name = tool.paint.startsWith("#") ? "" : tool.paint;
    }
  }
  const out = [
    `<rect x="${round(tool.x)}" y="${round(tool.y)}" width="${round(tool.w)}" height="${round(tool.h)}"${tool.radius ? ` rx="${round(tool.radius)}"` : ""} fill="${fill}"${tool.line ? ` ${strokeAttributes(sink, tool.line, { paint: ink, width: 1 })}` : ""} />`,
  ];
  if (tool.text) {
    const text = look(sink, tool.font, { style: "label" in sink.styles ? "label" : undefined });
    const words = fillTemplate(tool.text, model, sink, {
      hex: hex ? hex.toUpperCase() : "",
      rgb: hex ? rgbOf(hex) : "",
      name,
    });
    const x =
      text.align === "middle"
        ? tool.x + tool.w / 2
        : text.align === "end"
          ? tool.x + tool.w
          : tool.x;
    out.push(textSvg(sink, x, tool.y + tool.h + (tool.gap ?? 30), words, text));
  }
  return `<g${opacityAttribute(tool.opacity)}>${out.join("")}</g>`;
}

/** A module grid on the mark, in deck units from an origin that follows the mark. */
export function gridTool(tool: Tool<"grid">, context: SlideContext): string {
  const { sink, model, ink } = context;
  const placement = placementOf(context, tool.on);
  if (!placement) return "";
  const origin = tool.origin ? anchorPoint(model, tool.origin, sink) : { x: 0, y: 0 };
  if (!origin) return "";
  const axis = (value: number | { readonly x: number; readonly y: number }) =>
    typeof value === "number" ? { x: value, y: value } : value;
  const steps = axis(tool.step);
  const cells = axis(tool.cell ?? 0);
  const stepX = steps.x * model.unit.value;
  const stepY = steps.y * model.unit.value;
  const cellX = cells.x * model.unit.value;
  const cellY = cells.y * model.unit.value;
  const { frame } = placement;
  const corners = [
    placement.toModel({ x: frame.x, y: frame.y }),
    placement.toModel({ x: frame.x + frame.w, y: frame.y }),
    placement.toModel({ x: frame.x, y: frame.y + frame.h }),
    placement.toModel({ x: frame.x + frame.w, y: frame.y + frame.h }),
  ];
  const minX = Math.min(...corners.map((c) => c.x));
  const maxX = Math.max(...corners.map((c) => c.x));
  const minY = Math.min(...corners.map((c) => c.y));
  const maxY = Math.max(...corners.map((c) => c.y));
  const first = (min: number, start: number, step: number) => Math.ceil((min - start) / step);
  const last = (max: number, start: number, step: number) => Math.floor((max - start) / step);
  const columns = range(first(minX, origin.x, stepX), last(maxX, origin.x, stepX));
  const rows = range(first(minY, origin.y, stepY), last(maxY, origin.y, stepY));
  if (columns.length * rows.length > 40000) return "";
  const every = tool.major?.every;
  const isMajor = (index: number) => every !== undefined && index % every === 0;
  const bands =
    tool.bands === undefined
      ? ""
      : (() => {
          // Include partial cells crossing the frame boundary; the placement clip trims them.
          const columns = range(
            Math.floor((minX - origin.x - (cellX || stepX)) / stepX) + 1,
            Math.ceil((maxX - origin.x) / stepX) - 1,
          );
          const rows = range(
            Math.floor((minY - origin.y - (cellY || stepY)) / stepY) + 1,
            Math.ceil((maxY - origin.y) / stepY) - 1,
          );
          if (columns.length * rows.length > 40000) return "";
          const fill = paint(sink, tool.bands);
          return columns
            .flatMap((i) =>
              rows.map(
                (j) =>
                  `<rect x="${round(origin.x + i * stepX)}" y="${round(origin.y + j * stepY)}" width="${round(cellX || stepX)}" height="${round(cellY || stepY)}" fill="${fill}" />`,
              ),
            )
            .join("");
        })();
  if (tool.kind === "dots") {
    const r = tool.dot ?? 1.5;
    const fill = paint(sink, tool.line?.paint ?? ink);
    const dots = columns
      .flatMap((i) =>
        rows.map((j) => {
          const p = placement.toSlide({ x: origin.x + i * stepX, y: origin.y + j * stepY });
          return `<circle cx="${round(p.x)}" cy="${round(p.y)}" r="${round(isMajor(i) && isMajor(j) ? r * 1.6 : r)}" />`;
        }),
      )
      .join("");
    return clipped(
      placement,
      tool.clip,
      `${bands ? `<g transform="${placement.transform}">${bands}</g>` : ""}<g fill="${fill}">${dots}</g>`,
      tool.opacity,
    );
  }
  const extraColumns =
    cellX > 0
      ? range(first(minX, origin.x + cellX, stepX), last(maxX, origin.x + cellX, stepX))
      : [];
  const extraRows =
    cellY > 0
      ? range(first(minY, origin.y + cellY, stepY), last(maxY, origin.y + cellY, stepY))
      : [];
  const lines = (major: boolean) =>
    [
      ...columns
        .filter((i) => isMajor(i) === major)
        .map((i) => `M${round(origin.x + i * stepX)} ${round(minY)}V${round(maxY)}`),
      ...rows
        .filter((j) => isMajor(j) === major)
        .map((j) => `M${round(minX)} ${round(origin.y + j * stepY)}H${round(maxX)}`),
      ...extraColumns
        .filter((i) => isMajor(i) === major)
        .map((i) => `M${round(origin.x + i * stepX + cellX)} ${round(minY)}V${round(maxY)}`),
      ...extraRows
        .filter((j) => isMajor(j) === major)
        .map((j) => `M${round(minX)} ${round(origin.y + j * stepY + cellY)}H${round(maxX)}`),
    ].join("");
  const minor = lines(false);
  const majorPath = every === undefined ? "" : lines(true);
  const inner = [
    bands,
    minor
      ? `<path d="${minor}" ${lineAttributes(sink, tool.line, { paint: ink, width: 0.75 }, placement.scale)} />`
      : "",
    majorPath
      ? `<path d="${majorPath}" ${lineAttributes(sink, tool.major?.line ?? tool.line, { paint: ink, width: 1.25 }, placement.scale)} />`
      : "",
  ].join("");
  return clipped(
    placement,
    tool.clip,
    `<g transform="${placement.transform}">${inner}</g>`,
    tool.opacity,
  );
}

function range(from: number, to: number) {
  return to < from ? [] : Array.from({ length: to - from + 1 }, (_, index) => from + index);
}

export function boxTool(tool: Tool<"box">, context: SlideContext): string {
  const { sink, ink } = context;
  const fill = tool.paint === undefined ? "none" : paint(sink, tool.paint);
  const stroke = tool.line ? strokeAttributes(sink, tool.line, { paint: ink, width: 1 }) : "";
  const shadow = tool.shadow ? shadowFilter(tool.shadow, sink) : "";
  return `<rect x="${round(tool.x)}" y="${round(tool.y)}" width="${round(tool.w)}" height="${round(tool.h)}"${tool.radius ? ` rx="${round(tool.radius)}"` : ""} fill="${fill}" ${stroke}${shadow}${opacityAttribute(tool.opacity)} />`;
}

export function ruleTool(tool: Tool<"rule">, context: SlideContext): string {
  const { sink, ink } = context;
  const a = { x: tool.x1, y: tool.y1 };
  const b = { x: tool.x2, y: tool.y2 };
  const dir = unit({ x: b.x - a.x, y: b.y - a.y });
  const fill = paint(sink, tool.line?.paint ?? ink);
  const width = tool.line?.width ?? 1;
  const head = (kind: string | undefined) => (kind === "arrow" ? (6 + width * 3) * 0.8 : 0);
  const q1 = along(a, dir, head(tool.start));
  const q2 = along(b, dir, -head(tool.end));
  return `<g${opacityAttribute(tool.opacity)}><path d="${segment(q1, q2)}" ${lineAttributes(sink, tool.line, { paint: ink, width: 1 })} />${end(tool.end ?? "none", b, dir, fill, width)}${end(tool.start ?? "none", a, { x: -dir.x, y: -dir.y }, fill, width)}</g>`;
}

/** Clear space: a band around the mark's box, `by` deck units wide. */
export function zoneTool(tool: Tool<"zone">, context: SlideContext): string {
  const { sink, model, ink } = context;
  const placement = placementOf(context, tool.on);
  if (!placement) return "";
  const grow = tool.by * model.unit.value;
  const inner = placement.bounds;
  const a = placement.toSlide({ x: inner.minX, y: inner.minY });
  const b = placement.toSlide({ x: inner.maxX, y: inner.maxY });
  const c = placement.toSlide({ x: inner.minX - grow, y: inner.minY - grow });
  const d = placement.toSlide({ x: inner.maxX + grow, y: inner.maxY + grow });
  const rect = (p: Point, q: Point) =>
    `M${round(p.x)} ${round(p.y)}H${round(q.x)}V${round(q.y)}H${round(p.x)}Z`;
  const out: string[] = [];
  const tint = tool.paint ?? ink;
  if (tool.hatch !== false) {
    const id = sink.id("hatch");
    sink.defs.push(
      `<pattern id="${id}" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0V10" stroke="${paint(sink, tint)}" stroke-width="1" /></pattern>`,
    );
    out.push(`<path d="${rect(c, d)}${rect(a, b)}" fill="url(#${id})" fill-rule="evenodd" />`);
  }
  out.push(
    `<path d="${rect(c, d)}" ${lineAttributes(sink, tool.line, { paint: tint, width: 1 })} />`,
  );
  return `<g${opacityAttribute(tool.opacity)}>${out.join("")}</g>`;
}
