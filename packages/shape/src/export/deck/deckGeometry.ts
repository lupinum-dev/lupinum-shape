import type { Bounds } from "../../geometry/bounds";
import { rebuildRegions } from "../../geometry/regions";
import type { ResolvedSketchEntity } from "../../model/entity";
import type { RegionArea } from "../../model/region";
import type { ShapeDocument } from "../../model/shapeDocument";
import { resolveEntities } from "../../model/resolveEntity";
import type { Deck, DeckAnchor } from "../../schema/deckSchema";
import type { SlideSink } from "./deckSvg";

export type Point = { readonly x: number; readonly y: number };
export type Circle = { readonly center: Point; readonly radius: number };

/** What the tools read from the mark: its entities (never a hidden one) and points by id, and the deck's unit. */
export type MarkModel = {
  readonly document: ShapeDocument;
  readonly entities: ReadonlyMap<string, ResolvedSketchEntity>;
  readonly points: ReadonlyMap<string, Point>;
  /** Model units per deck unit, and its symbol. */
  readonly unit: { readonly value: number; readonly symbol: string };
  /** The box of everything the mark paints, in model units. */
  readonly painted: Bounds;
  /** Clause outlines already rebuilt in this render, by fill, clauses and skipped loops. */
  readonly outlines: Map<
    string,
    { readonly d: string; readonly fillRule: "evenodd" | "nonzero" } | null
  >;
};

export function markModel(
  document: ShapeDocument,
  deck: Deck,
  painted: Bounds,
  sink: SlideSink,
): MarkModel {
  const entities = new Map(
    resolveEntities(document.sketch)
      .filter((entity) => !entity.hidden)
      .map((entity) => [String(entity.id), entity]),
  );
  const points = new Map(
    document.sketch.points.map((point) => [String(point.id), { x: point.x, y: point.y }]),
  );
  return {
    document,
    entities,
    points,
    unit: deckUnit(deck, entities, sink),
    painted,
    outlines: new Map(),
  };
}

function deckUnit(
  deck: Deck,
  entities: ReadonlyMap<string, ResolvedSketchEntity>,
  sink: SlideSink,
): MarkModel["unit"] {
  const unit = deck.unit;
  if (!unit) return { value: 1, symbol: "" };
  if ("value" in unit) return { value: unit.value, symbol: unit.symbol };
  const entity = entities.get(unit.of);
  const circle = entity ? circleOf(entity) : null;
  if (!circle) {
    sink.issue("missing-ref", `The unit names "${unit.of}", which is not a circle or arc`);
    return { value: 1, symbol: unit.symbol };
  }
  return {
    value: unit.measure === "radius" ? circle.radius : circle.radius * 2,
    symbol: unit.symbol,
  };
}

export function circleOf(entity: ResolvedSketchEntity): Circle | null {
  return entity.kind === "circle" || entity.kind === "arc"
    ? { center: entity.center, radius: entity.radius }
    : null;
}

export function circleById(model: MarkModel, id: string, sink: SlideSink): Circle | null {
  const entity = model.entities.get(id);
  const circle = entity ? circleOf(entity) : null;
  if (!circle) sink.issue("missing-ref", `No circle or arc "${id}"`);
  return circle;
}

/** A point on the screen at `degrees` counterclockwise from the right (y grows downward). */
export function onCircle(circle: Circle, degrees: number, extra = 0): Point {
  const radians = (degrees * Math.PI) / 180;
  const radius = circle.radius + extra;
  return {
    x: circle.center.x + Math.cos(radians) * radius,
    y: circle.center.y - Math.sin(radians) * radius,
  };
}

/** Circles closer than this share of the larger radius to touching still touch. */
const touchShare = 1e-4;

/** Where an anchor is now, in model units; null (and an issue) when it no longer exists. */
export function anchorPoint(model: MarkModel, anchor: DeckAnchor, sink: SlideSink): Point | null {
  const base = basePoint(model, anchor, sink);
  if (!base || "x" in anchor) return base;
  return { x: base.x + (anchor.dx ?? 0), y: base.y + (anchor.dy ?? 0) };
}

function basePoint(model: MarkModel, anchor: DeckAnchor, sink: SlideSink): Point | null {
  if ("point" in anchor) {
    const point = model.points.get(anchor.point);
    if (!point) sink.issue("missing-ref", `No point "${anchor.point}"`);
    return point ?? null;
  }
  if ("center" in anchor) {
    const entity = model.entities.get(anchor.center);
    if (entity && (entity.kind === "circle" || entity.kind === "arc" || entity.kind === "ellipse"))
      return entity.center;
    sink.issue("missing-ref", `No circle, arc or ellipse "${anchor.center}"`);
    return null;
  }
  if ("around" in anchor) {
    const circle = circleById(model, anchor.around, sink);
    if (!circle) return null;
    if ("angle" in anchor) return onCircle(circle, anchor.angle);
    const other = circleById(model, anchor.facing, sink);
    if (!other) return null;
    const dx = other.center.x - circle.center.x;
    const dy = other.center.y - circle.center.y;
    const length = Math.hypot(dx, dy);
    if (length === 0) return null;
    return {
      x: circle.center.x + (dx / length) * circle.radius,
      y: circle.center.y + (dy / length) * circle.radius,
    };
  }
  if ("touch" in anchor) {
    const a = circleById(model, anchor.touch, sink);
    const b = circleById(model, anchor.with, sink);
    if (!a || !b) return null;
    const point = touchPoint(a, b);
    if (!point) sink.issue("not-tangent", `"${anchor.touch}" and "${anchor.with}" no longer touch`);
    return point;
  }
  if ("cross" in anchor) {
    const a = circleById(model, anchor.cross, sink);
    const b = circleById(model, anchor.with, sink);
    if (!a || !b) return null;
    const points = crossPoints(a, b);
    if (!points.length)
      sink.issue("not-tangent", `"${anchor.cross}" and "${anchor.with}" do not cross`);
    return points[anchor.index ?? 0] ?? points[0] ?? null;
  }
  return { x: anchor.x, y: anchor.y };
}

/** Where two circles cross, the upper point first (the left one when level). */
export function crossPoints(a: Circle, b: Circle): Point[] {
  const dx = b.center.x - a.center.x;
  const dy = b.center.y - a.center.y;
  const d = Math.hypot(dx, dy);
  if (d === 0 || d > a.radius + b.radius || d < Math.abs(a.radius - b.radius)) return [];
  const along = (a.radius ** 2 - b.radius ** 2 + d ** 2) / (2 * d);
  const half = Math.sqrt(Math.max(0, a.radius ** 2 - along ** 2));
  const mx = a.center.x + (dx * along) / d;
  const my = a.center.y + (dy * along) / d;
  const points = [
    { x: mx + (dy * half) / d, y: my - (dx * half) / d },
    { x: mx - (dy * half) / d, y: my + (dx * half) / d },
  ];
  return points.sort((p, q) => (Math.abs(p.y - q.y) > 1e-9 ? p.y - q.y : p.x - q.x));
}

/** Where two circles touch, from outside or inside; null when they do not. */
export function touchPoint(a: Circle, b: Circle): Point | null {
  const dx = b.center.x - a.center.x;
  const dy = b.center.y - a.center.y;
  const distance = Math.hypot(dx, dy);
  const tolerance = touchShare * Math.max(a.radius, b.radius);
  if (distance < tolerance) return null;
  const ux = dx / distance;
  const uy = dy / distance;
  if (Math.abs(distance - (a.radius + b.radius)) <= tolerance)
    return { x: a.center.x + ux * a.radius, y: a.center.y + uy * a.radius };
  if (Math.abs(distance - Math.abs(a.radius - b.radius)) <= tolerance) {
    // Inside: the contact lies on the far side of the smaller circle, seen from the larger centre.
    const big = a.radius >= b.radius ? a : b;
    const sign = big === a ? 1 : -1;
    return { x: big.center.x + ux * sign * big.radius, y: big.center.y + uy * sign * big.radius };
  }
  return null;
}

export function unionBounds(all: readonly (Bounds | null)[]): Bounds | null {
  return all.reduce<Bounds | null>(
    (sum, next) =>
      !next
        ? sum
        : !sum
          ? next
          : {
              minX: Math.min(sum.minX, next.minX),
              minY: Math.min(sum.minY, next.minY),
              maxX: Math.max(sum.maxX, next.maxX),
              maxY: Math.max(sum.maxY, next.maxY),
            },
    null,
  );
}

/** The outline of some clauses of a fill, rebuilt from the live geometry like the fill itself. */
export function clauseOutline(
  model: MarkModel,
  regionId: string,
  clauses: readonly number[] | undefined,
  sink: SlideSink,
  skip: readonly string[] = [],
): { readonly d: string; readonly fillRule: "evenodd" | "nonzero" } | null {
  const key = JSON.stringify([regionId, clauses ?? null, skip]);
  const known = model.outlines.get(key);
  if (known !== undefined) return known;
  const outline = rebuildClauses(model, regionId, clauses, sink, skip);
  model.outlines.set(key, outline);
  return outline;
}

function rebuildClauses(
  model: MarkModel,
  regionId: string,
  clauses: readonly number[] | undefined,
  sink: SlideSink,
  skip: readonly string[],
): { readonly d: string; readonly fillRule: "evenodd" | "nonzero" } | null {
  const region = model.document.sketch.regions.find((entry) => String(entry.id) === regionId);
  if (!region) {
    sink.issue("missing-ref", `No fill "${regionId}"`);
    return null;
  }
  const area = region.area;
  const kept = (seeds: RegionArea["inside"]) =>
    seeds.filter((seed) => !skip.includes(String(seed.entityId)));
  const all: RegionArea[] = area
    ? [{ inside: area.inside, outside: area.outside }, ...(area.alternatives ?? [])].map(
        (clause) => ({ inside: kept(clause.inside), outside: kept(clause.outside) }),
      )
    : [];
  const picked = clauses ?? all.map((_, index) => index);
  if (!area) {
    if (clauses) sink.issue("bad-clause", `Fill "${regionId}" has no clauses`);
    const whole = rebuildRegions(model.document.sketch).regions.find(
      (entry) => String(entry.id) === regionId,
    );
    return whole ? { d: whole.d, fillRule: whole.fillRule } : null;
  }
  const chosen = picked.flatMap((index) => {
    const clause = all[index];
    if (!clause) sink.issue("bad-clause", `Fill "${regionId}" has no clause ${index}`);
    return clause ? [clause] : [];
  });
  const [first, ...rest] = chosen;
  if (!first) return null;
  const rebuilt = rebuildRegions({
    ...model.document.sketch,
    regions: [{ ...region, area: { ...first, ...(rest.length ? { alternatives: rest } : {}) } }],
  });
  const outline = rebuilt.regions[0];
  return outline ? { d: outline.d, fillRule: outline.fillRule } : null;
}

/** A measure in deck units, as words: whole numbers stay whole, others keep two decimals. */
export function formatUnits(model: MarkModel, value: number) {
  return formatNumber(value / model.unit.value);
}

export function formatNumber(value: number) {
  const whole = Math.round(value);
  if (Math.abs(value - whole) < 1e-6) return Object.is(whole, -0) ? "0" : String(whole);
  return String(Math.round(value * 100) / 100);
}
