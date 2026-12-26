import {
  createShapeDocument,
  type EntityId,
  type PointId,
  type RegionId,
  type ShapeDocument,
  type SketchEntity,
  type SketchPointRecord,
  type SketchRegion,
} from "@lupinum/shape/model";
import { rebuildRegions } from "@lupinum/shape/geometry";
import { subtract, unite, loopArea, type Area } from "./area";
import { boundsOf, joinBounds, type Box } from "./bounds";
import { LogoError, nearest } from "./errors";
import { evaluate, type NumberInput } from "./expression";
import { loadFont, setText } from "./fonts";
import {
  add,
  contains,
  cross,
  crossings,
  distance,
  end,
  fixed,
  moveLoop,
  onCircle,
  sample,
  shift,
  start,
  sub,
  tangent,
  tau,
  times,
  unit,
  type Arc,
  type Loop,
  type Piece,
  type Point,
} from "./outline";
import { drawShapes, shapeFont, type NamedLoop, type Shape } from "./shapes";
import { type FillInput, type LogoSpec } from "./spec";
import { readPath, writePath } from "./svgPath";

export type Paint =
  | string
  | { readonly angle: number; readonly stops: readonly { offset: number; color: string }[] };
export type Fill = {
  readonly id: string;
  /** `null` takes the ink of wherever the mark is placed. */
  readonly paint: Paint | null;
  readonly d: string;
  readonly outline: readonly Loop[];
  readonly area: Area;
  readonly box: Box;
};
/** The fill that paints the wordmark in the project. */
export const wordId = "word";
export type Word = {
  readonly loops: readonly NamedLoop[];
  readonly area: Area;
  readonly capHeight: number;
  readonly gap: number;
  readonly baseline: number;
  readonly d: string;
  readonly box: Box;
  readonly paint: Paint | null;
  readonly family: string;
  readonly openLicence: boolean;
  readonly place: "right" | "below";
};
export type Logo = {
  readonly spec: LogoSpec;
  readonly document: ShapeDocument;
  readonly shapes: readonly Shape[];
  /** Radius arcs that round a corner of a fill. */
  readonly roundings: readonly { readonly fill: string; readonly arc: Arc }[];
  readonly fills: readonly Fill[];
  readonly box: Box;
  readonly word: Word | null;
  readonly unit: number | null;
  readonly numbers: ReadonlyMap<string, number>;
  readonly notes: readonly string[];
  /** A simpler drawing of the same mark for small sizes; the workspace adds it. */
  readonly small?: Logo;
  /** All fills as one path, for one ink: colours that touch would show a hairline between them. */
  readonly silhouette: string;
  /** Circles under the round parts of bands, bends and rounded shapes, as construction lines. */
  readonly implied: readonly Implied[];
};
export type Implied = {
  readonly id: string;
  readonly from: Shape | null;
  readonly c: Point;
  readonly r: number;
};

export async function buildLogo(spec: LogoSpec): Promise<Logo> {
  const shapes = await drawShapes(
    spec,
    (name, shape) =>
      outlineFills(
        [name],
        [shape.area],
        new Map(shape.loops.map(({ id, loop }) => [id, loop] as const)),
      )[0]!,
  );
  const notes: string[] = [];
  const loops = new Map<string, Loop>();
  for (const shape of shapes.all())
    for (const { id, loop } of shape.loops) if (!loops.has(id)) loops.set(id, loop);

  const ids = spec.mark.map(
    (fill, i) => fill.id ?? (spec.mark.length === 1 ? "mark" : `fill${i + 1}`),
  );
  if (ids.includes(wordId))
    throw new LogoError(`"${wordId}" is the id of the wordmark; name the fill otherwise`);
  if (new Set(ids).size !== ids.length) throw new LogoError("Two fills share one id");
  const roundings: { fill: string; arc: Arc }[] = [];
  const areas = spec.mark.map((fill, i) => shapes.area(fill.area, `Fill "${ids[i]}"`));
  let outlines = outlineFills(ids, areas, loops);
  spec.mark.forEach((fill, i) => {
    if (fill.round === undefined) return;
    const where = `Fill "${ids[i]}" round`;
    const taken = new Map<Piece, number>();
    for (const request of roundRequests(fill, outlines[i]!, shapes, where)) {
      const attempt = (radius: number) => roundCorner(request.corner, radius, outlines[i]!, where);
      let cut: ReturnType<typeof attempt>;
      try {
        cut = attempt(request.r);
      } catch (error) {
        if (!(error instanceof LogoError)) throw error;
        throw new LogoError(`${error.message}${largestRadius(attempt, request.r)}`);
      }
      for (const { edge, length } of cut.takes) {
        const sum = (taken.get(edge) ?? 0) + length;
        const whole = distance(start(edge), end(edge));
        taken.set(edge, sum);
        if (sum > whole * 1.0001)
          throw new LogoError(
            `${where} at [${fixed(request.corner.p.x)}, ${fixed(request.corner.p.y)}]: the roundings of two neighbouring corners overlap at radius ${fixed(request.r)}. The largest here is ${Math.floor((request.r * whole * 100) / sum) / 100}`,
          );
      }
      const id = `${ids[i]}-round-${roundings.length}`;
      loops.set(id, cut.loop);
      areas[i] = cut.adds ? unite(areas[i]!, loopArea(id)) : subtract(areas[i]!, loopArea(id));
      roundings.push({ fill: ids[i]!, arc: cut.arc });
    }
  });
  // Fills are painted in order; the engine wants them side by side, so what a later one covers is
  // cut from the ones below.
  let covered = false;
  areas.forEach((area, i) => {
    let left = area;
    for (let j = i + 1; j < areas.length; j += 1)
      if (overlap(boxOfAll(outlines[i]!), boxOfAll(outlines[j]!))) {
        left = subtract(left, areas[j]!);
        covered = true;
      }
    if (!left.length) throw new LogoError(`Fill "${ids[i]}" is hidden under later fills`);
    areas[i] = left;
  });
  if (roundings.length || covered) outlines = outlineFills(ids, areas, loops);

  const used = new Set(
    areas.flatMap((area) => area.flatMap((clause) => [...clause.inside, ...clause.outside])),
  );
  const fills = spec.mark.map((fill, i): Fill => {
    const outline = outlines[i]!;
    return {
      id: ids[i]!,
      paint: readPaint(fill.fill, spec, `Fill "${ids[i]}"`),
      d: writePath(outline),
      outline,
      area: areas[i]!,
      box: joinBounds(outline.map(boundsOf))!,
    };
  });
  const box = joinBounds(fills.map((fill) => fill.box))!;
  const silhouette =
    fills.length === 1
      ? fills[0]!.d
      : writePath(
          outlineFills(["mark"], [areas.reduce((sum, area) => unite(sum, area))], loops)[0]!,
        );
  const word = spec.word ? await setWord(spec, box, shapes.number, notes) : null;
  const implied = impliedCircles(fills, shapes.all(), roundings, box);
  const drawn = [
    ...[...loops].map(([id, loop]) => ({ id, loop })),
    ...implied.map(({ id, c, r }): NamedLoop => ({ id, loop: { kind: "circle", c, r } })),
  ];
  word?.loops.forEach((entry) => {
    drawn.push(entry);
    used.add(entry.id);
  });
  const sketch = {
    constraints: [],
    dimensions: [],
    ...sketchOf(drawn, used, shapes.all()),
    regions: [
      ...fills.map((fill) => regionOf(fill)),
      ...(word ? [regionOf({ id: wordId, area: word.area, paint: word.paint })] : []),
    ],
  };
  const unit = spec.unit === undefined ? null : shapes.number(spec.unit, '"unit"');
  for (const [name, shape] of Object.entries(spec.shapes))
    if ("text" in shape) {
      const font = await shapeFont(shape, `Shape "${name}"`);
      if (!font.open) notes.push(licenceNote(font.family));
    }
  return {
    spec,
    document: createShapeDocument(sketch, {}, spec.title),
    shapes: shapes.all(),
    roundings,
    fills,
    box,
    word,
    unit,
    numbers: shapes.numbers,
    notes: [...new Set(notes)],
    implied,
    silhouette,
  };
}

/** Small corner radii are details, not construction; so are the short arcs. */
function impliedCircles(
  fills: readonly Fill[],
  shapes: readonly Shape[],
  roundings: readonly { readonly arc: Arc }[],
  box: Box,
): Implied[] {
  const size = Math.max(box.maxX - box.minX, box.maxY - box.minY);
  const same = (a: { c: Point; r: number }, b: { c: Point; r: number }) =>
    distance(a.c, b.c) < 1e-3 * size && Math.abs(a.r - b.r) < 1e-3 * size;
  const arcsOf = (loops: readonly Loop[]) =>
    loops.flatMap((loop) =>
      loop.kind === "pieces"
        ? loop.pieces.filter((piece): piece is Arc => piece.kind === "arc")
        : [],
    );
  // The offset of a circle is a gap, not one more circle.
  const offsets = arcsOf(
    shapes
      .filter((shape) => shape.kind === "grow")
      .flatMap((shape) => shape.loops.map(({ loop }) => loop)),
  );
  const named = shapes.flatMap((shape) =>
    shape.loops.flatMap(({ loop }) => (loop.kind === "circle" ? [loop] : [])),
  );
  const found: { c: Point; r: number; sweep: number }[] = [];
  for (const arc of arcsOf(fills.flatMap((fill) => fill.outline))) {
    const sweep = Math.abs(arc.to - arc.from);
    const known = found.find((entry) => same(entry, arc));
    if (known) known.sweep += sweep;
    else found.push({ c: arc.c, r: arc.r, sweep });
  }
  return found
    .filter(
      (entry) =>
        entry.sweep > 0.6 &&
        entry.r > 0.05 * size &&
        !named.some((circle) => same(circle, entry)) &&
        !offsets.some((arc) => same(arc, entry)) &&
        !roundings.some(({ arc }) => same(arc, entry)),
    )
    .map((entry, i) => {
      const from =
        shapes.find(
          (shape) =>
            shape.kind !== "text" &&
            arcsOf(shape.loops.map(({ loop }) => loop)).some((arc) => same(arc, entry)),
        ) ?? null;
      const exact =
        from && arcsOf(from.loops.map(({ loop }) => loop)).find((arc) => same(arc, entry));
      return { id: `arc-${i + 1}`, from, c: exact?.c ?? entry.c, r: exact?.r ?? entry.r };
    });
}

const licenceNote = (family: string) =>
  /trial|demo/i.test(family)
    ? `"${family}" is a trial version, for drafts only: buy a licence before the logo is used`
    : `"${family}" is an installed font: check that its licence allows logo use`;

const boxOfAll = (loops: readonly Loop[]) => joinBounds(loops.map(boundsOf))!;
const overlap = (a: Box, b: Box) =>
  a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;

// ---- outlines through the engine ------------------------------------------------------------

function outlineFills(
  ids: readonly string[],
  areas: readonly Area[],
  loops: ReadonlyMap<string, Loop>,
) {
  return areas.map((area, i) => {
    const used = new Set(area.flatMap((clause) => [...clause.inside, ...clause.outside]));
    const named = [...used].map((id) => ({ id, loop: loops.get(id)! }));
    const sketch = {
      constraints: [],
      dimensions: [],
      ...sketchOf(named, used, []),
      regions: [regionOf({ id: ids[i]!, area, paint: null })],
    };
    const { regions, diagnostics } = rebuildRegions(sketch);
    const d = regions[0]?.d;
    if (!d) {
      const reason = diagnostics.map((diagnostic) => diagnostic.message).join("; ");
      throw new LogoError(
        `Fill "${ids[i]}" ${reason ? `cannot be drawn: ${reason}` : "covers nothing: the shapes do not overlap the way its area asks"}`,
      );
    }
    return withoutSlivers(readPath(d, `Fill "${ids[i]}"`));
  });
}

/** Rounding noise can leave a loop with no area; it is no part of the drawing. */
function withoutSlivers(loops: readonly Loop[]): Loop[] {
  const size = boxOfAll(loops);
  const whole = Math.max(size.maxX - size.minX, size.maxY - size.minY);
  return loops.filter((loop) => {
    const box = boundsOf(loop);
    return Math.min(box.maxX - box.minX, box.maxY - box.minY) > 1e-6 * whole;
  });
}

function regionOf(fill: { id: string; area: Area; paint: Paint | null }): SketchRegion {
  const seeds = (ids: readonly string[]) => ids.map((id) => ({ entityId: id as EntityId }));
  const [first, ...rest] = fill.area.map((clause) => ({
    inside: seeds(clause.inside),
    outside: seeds(clause.outside),
  }));
  return {
    id: fill.id as RegionId,
    area: { ...first!, ...(rest.length ? { alternatives: rest } : {}) },
    fill:
      fill.paint === null
        ? "currentColor"
        : typeof fill.paint === "string"
          ? fill.paint
          : { type: "linear", angle: fill.paint.angle, stops: fill.paint.stops },
    fillRule: "nonzero",
    outerSeedEntityId: first!.inside[0]!.entityId,
    holeSeedEntityIds: [],
  };
}

/** Loops as the engine's points and edges. The first edge of a loop carries the loop's id. */
function sketchOf(
  named: readonly NamedLoop[],
  used: ReadonlySet<string>,
  shapes: readonly Shape[],
): { points: SketchPointRecord[]; entities: SketchEntity[] } {
  const points: SketchPointRecord[] = [];
  const entities: SketchEntity[] = [];
  const point = (id: string, p: Point) => {
    const pointId = id as PointId;
    points.push({ id: pointId, x: p.x, y: p.y });
    return pointId;
  };
  const labels = new Map(
    shapes.flatMap((shape) =>
      shape.kind === "area"
        ? []
        : shape.loops.map(({ id }) => [id, shape.label ?? shape.name] as const),
    ),
  );
  for (const { id, loop } of named) {
    const label = labels.get(id);
    const base = {
      construction: !used.has(id),
      ...(used.has(id) ? { appearance: { stroke: "none" as const } } : {}),
      ...(label ? { label } : {}),
    };
    if (loop.kind === "circle")
      entities.push({
        ...base,
        id: id as EntityId,
        kind: "circle",
        centerPointId: point(`${id}:c`, loop.c),
        radius: loop.r,
      });
    else {
      // Neighbours share a point, so the loop is closed by identity, not by coordinate.
      const joints = loop.pieces.map((piece, i) => point(`${id}:p${i}`, start(piece)));
      loop.pieces.forEach((piece, i) => {
        const key = i === 0 ? id : `${id}:${i}`;
        const edge = {
          ...base,
          id: key as EntityId,
          startPointId: joints[i]!,
          endPointId: joints[(i + 1) % joints.length]!,
        };
        if (piece.kind === "line") entities.push({ ...edge, kind: "line" });
        else if (piece.kind === "arc")
          entities.push({
            ...edge,
            kind: "arc",
            centerPointId: point(`${id}:c${i}`, piece.c),
            sweepDirection: piece.to > piece.from ? "positive" : "negative",
          });
        else
          entities.push({
            ...edge,
            kind: "bezier",
            control1PointId: point(`${id}:a${i}`, piece.c1),
            control2PointId: point(`${id}:b${i}`, piece.c2),
          });
      });
    }
  }
  for (const shape of shapes) {
    if (!shape.axis) continue;
    const { p, direction } = shape.axis;
    entities.push({
      id: shape.name as EntityId,
      kind: "line",
      infinite: true,
      construction: true,
      label: shape.label ?? shape.name,
      startPointId: point(`${shape.name}:a`, p),
      endPointId: point(`${shape.name}:b`, onCircle(p, 1, direction)),
    });
  }
  return { points, entities };
}

// ---- rounding the corners of a fill -----------------------------------------------------------

type Corner = { readonly p: Point; readonly before: Piece; readonly after: Piece };

function cornersOf(outline: readonly Loop[]): Corner[] {
  return outline.flatMap((loop) =>
    loop.kind !== "pieces"
      ? []
      : loop.pieces.flatMap((after, i) => {
          const before = loop.pieces.at(i - 1)!;
          const turn = Math.abs(cross(tangent(before, 1), tangent(after, 0)));
          const back =
            tangent(before, 1).x * tangent(after, 0).x + tangent(before, 1).y * tangent(after, 0).y;
          return turn < 0.03 && back > 0 ? [] : [{ p: start(after), before, after }];
        }),
  );
}

function roundRequests(
  fill: FillInput,
  outline: readonly Loop[],
  shapes: { number: (i: unknown, w: string) => number; point: (i: unknown, w: string) => Point },
  where: string,
): { corner: Corner; r: number }[] {
  const corners = cornersOf(outline);
  if (!corners.length) throw new LogoError(`${where}: the outline has no corner`);
  if (!Array.isArray(fill.round)) {
    const r = shapes.number(fill.round as NumberInput, where);
    return corners.map((corner) => ({ corner, r }));
  }
  return fill.round.map((entry: { at: unknown; r: unknown }, i) => {
    const p = shapes.point(entry.at, `${where} ${i}`);
    const corner = [...corners].sort((a, b) => distance(a.p, p) - distance(b.p, p))[0]!;
    return { corner, r: shapes.number(entry.r, `${where} ${i} r`) };
  });
}

/** An error that names the way out saves the next guess. */
function largestRadius(attempt: (radius: number) => unknown, r: number) {
  let low = 0;
  let high = r;
  for (let i = 0; i < 16; i += 1) {
    const middle = (low + high) / 2;
    try {
      attempt(middle);
      low = middle;
    } catch {
      high = middle;
    }
  }
  const most = Math.floor(low * 100) / 100;
  return most > 0 ? `. The largest here is ${most}` : "";
}

/**
 * A corner of the finished outline, rounded by a circle that touches both edges. The change is a
 * small loop that is added in a notch or cut from a point, so the fill stays a live area.
 */
function roundCorner(corner: Corner, r: number, outline: readonly Loop[], where: string) {
  const { p, before, after } = corner;
  const at = `${where} at [${fixed(p.x)}, ${fixed(p.y)}]`;
  if (before.kind === "cubic" || after.kind === "cubic")
    throw new LogoError(`${at}: can round corners between lines and arcs, not free curves`);
  const side = Math.sign(cross(tangent(before, 1), tangent(after, 0))) || 1;
  const parallel = (piece: Exclude<Piece, { kind: "cubic" }>): Piece => {
    const t = tangent(piece, 0);
    if (piece.kind === "line") {
      const step = { x: -t.y * side * r, y: t.x * side * r };
      return { kind: "line", a: add(piece.a, step), b: add(piece.b, step) };
    }
    const radius = piece.r - Math.sign(piece.to - piece.from) * side * r;
    if (radius <= 1e-9) throw new LogoError(`${at}: radius ${fixed(r)} is too large`);
    return { ...piece, r: radius };
  };
  const c = crossings(parallel(before), parallel(after)).sort(
    (a, b) => distance(a, p) - distance(b, p),
  )[0];
  if (!c) throw new LogoError(`${at}: no circle of radius ${fixed(r)} touches both edges`);
  const foot = (piece: Exclude<Piece, { kind: "cubic" }>): Point => {
    if (piece.kind === "arc") return add(piece.c, times(unit(sub(c, piece.c)), piece.r));
    const u = unit(sub(piece.b, piece.a));
    return add(piece.a, times(u, (c.x - piece.a.x) * u.x + (c.y - piece.a.y) * u.y));
  };
  const a = foot(before);
  const b = foot(after);
  if (!onPiece(before, a) || !onPiece(after, b))
    throw new LogoError(
      `${at}: radius ${fixed(r)} reaches past the next corner; use a smaller one`,
    );
  const from = Math.atan2(a.y - c.y, a.x - c.x);
  let sweep = Math.atan2(b.y - c.y, b.x - c.x) - from;
  if (sweep > Math.PI) sweep -= tau;
  if (sweep < -Math.PI) sweep += tau;
  const arc: Arc = { kind: "arc", c, r, from, to: from + sweep };
  // Is the tight side of the corner paper (add a web there) or ink (cut the tip)?
  const probe = add(p, times(unit(sub(c, p)), Math.min(distance(a, p), distance(b, p)) * 0.05));
  const ink =
    outline.reduce((sum, loop) => sum + (contains(sample(loop, 96), probe) ? 1 : 0), 0) % 2;
  // A point on the far side of the corner, clear of both edges.
  const away = unit(sub(p, c));
  const clear = (q: Point) =>
    [
      { t: tangent(before, 1), foot: a, piece: before },
      { t: tangent(after, 0), foot: b, piece: after },
    ].every(({ foot: touch, piece }) => {
      const n = unit(sub(touch, c));
      return piece.kind === "line"
        ? (q.x - touch.x) * n.x + (q.y - touch.y) * n.y > 0
        : distance(q, piece.c) < piece.r === distance(c, piece.c) > piece.r ||
            (q.x - touch.x) * n.x + (q.y - touch.y) * n.y > 0;
    });
  const reach = Math.max(distance(a, p), distance(b, p));
  const far =
    [0.1, 0.25, 0.5, 1, 2].map((k) => add(p, times(away, reach * k))).find(clear) ??
    add(p, times(away, reach));
  const loop: Loop = {
    kind: "pieces",
    pieces: [arc, { kind: "line", a: b, b: far }, { kind: "line", a: far, b: a }],
  };
  return {
    loop,
    arc,
    adds: ink === 0,
    takes: [
      { edge: before, length: distance(a, p) },
      { edge: after, length: distance(b, p) },
    ],
  };
}

function onPiece(piece: Piece, p: Point) {
  if (piece.kind === "cubic") return false;
  if (piece.kind === "line") {
    const along = sub(piece.b, piece.a);
    const t =
      ((p.x - piece.a.x) * along.x + (p.y - piece.a.y) * along.y) / (along.x ** 2 + along.y ** 2);
    return t > -1e-6 && t < 1 + 1e-6;
  }
  const angle = Math.atan2(p.y - piece.c.y, p.x - piece.c.x);
  const middle = (piece.from + piece.to) / 2;
  const near = angle + tau * Math.round((middle - angle) / tau);
  return Math.abs(near - middle) <= Math.abs(piece.to - piece.from) / 2 + 1e-6;
}

// ---- paint and words --------------------------------------------------------------------------

const hex = /^#[0-9a-f]{6}$/i;

export function readColor(value: string, spec: LogoSpec, where: string): string {
  const color = spec.colors?.[value] ?? value;
  const full = fullHex(color);
  if (!hex.test(full))
    throw new LogoError(
      `${where}: "${value}" is no colour; use "#rrggbb" or a name from "colors".${nearest(value, Object.keys(spec.colors ?? {}))}`,
    );
  return full;
}

/** `#FA0` and `#ffaa00` are one colour. */
export const fullHex = (color: string) =>
  (/^#[0-9a-f]{3}$/i.test(color)
    ? `#${color.slice(1).replace(/./g, "$&$&")}`
    : color
  ).toLowerCase();

function readPaint(input: FillInput["fill"], spec: LogoSpec, where: string): Paint | null {
  if (input === undefined || input === "none") return null;
  if (input === "ink") {
    const own = spec.colors?.ink;
    return own ? readColor(own, spec, where) : null;
  }
  if (typeof input === "string") return readColor(input, spec, where);
  if (!Array.isArray(input.stops) || input.stops.length < 2)
    throw new LogoError(`${where}: a gradient needs "stops" with two or more colours`);
  return {
    angle: input.angle ?? 180,
    stops: input.stops.map((stop, i) => ({
      offset: i / (input.stops.length - 1),
      color: readColor(stop, spec, where),
    })),
  };
}

async function setWord(
  spec: LogoSpec,
  mark: Box,
  number: (input: unknown, where: string) => number,
  notes: string[],
): Promise<Word> {
  const input = spec.word!;
  const markHeight = mark.maxY - mark.minY;
  const place = input.place ?? "right";
  const own = (value: NumberInput | undefined, fallback: number, where: string) =>
    value === undefined
      ? fallback
      : typeof value === "string"
        ? evaluate(
            value,
            (name) =>
              ({ "mark.h": markHeight, "mark.w": mark.maxX - mark.minX, cap })[name] ??
              number(name, where),
            where,
            ["mark.h", "mark.w", "cap", ...Object.keys(spec.let ?? {})],
          )
        : value;
  let cap = 0;
  cap = own(input.height, markHeight * (place === "right" ? 0.42 : 0.24), '"word" height');
  const gap = own(input.gap, markHeight * (place === "right" ? 0.3 : 0.17), '"word" gap');
  const font = await loadFont(
    input.font ?? "Inter",
    input.weight ?? 600,
    input.italic ?? false,
    '"word"',
  );
  if (!font.open) notes.push(licenceNote(font.family));
  const probe = setText(font, input.text, 100, input.tracking ?? 0);
  const set = setText(font, input.text, (100 * cap) / probe.capHeight, input.tracking ?? 0);
  const raw = set.glyphs.flatMap((glyph) => glyph.loops.map(({ loop }) => loop));
  let count = 0;
  const area = set.glyphs.flatMap((glyph) => {
    const first = count;
    count += glyph.loops.length;
    const id = (i: number) => `${wordId}.${first + i}`;
    return glyph.loops.flatMap(({ inside }, i) =>
      inside === null
        ? [
            {
              inside: [id(i)],
              outside: glyph.loops.flatMap((other, j) => (other.inside === i ? [id(j)] : [])),
            },
          ]
        : [],
    );
  });
  const ink = joinBounds(raw.map(boundsOf));
  if (!ink) throw new LogoError('"word" draws nothing');
  const align = input.align ?? "center";
  const move =
    place === "right"
      ? shift(
          mark.maxX + gap - ink.minX,
          align === "base"
            ? mark.maxY
            : align === "top"
              ? mark.minY + cap
              : (mark.minY + mark.maxY) / 2 + cap / 2,
        )
      : shift((mark.minX + mark.maxX) / 2 - (ink.minX + ink.maxX) / 2, mark.maxY + gap + cap);
  const loops = raw.map((loop) => moveLoop(loop, move));
  return {
    loops: loops.map((loop, i) => ({ id: `${wordId}.${i}`, loop })),
    area,
    capHeight: cap,
    gap,
    baseline: move.y,
    d: writePath(loops),
    box: joinBounds(loops.map(boundsOf))!,
    paint: readPaint(input.fill, spec, '"word"'),
    family: font.family,
    openLicence: font.open,
    place,
  };
}
