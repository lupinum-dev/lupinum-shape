import { loopArea, parseArea, subtract, unite, type Area } from "./area";
import { LogoError, nearest } from "./errors";
import { evaluate, radians, reservedNames, type NumberInput } from "./expression";
import { loadFont, setText } from "./fonts";
import {
  apply,
  chain,
  contains,
  grow,
  mirrorAcross,
  moveLoop,
  ellipsePieces,
  onCircle,
  polygon,
  sample,
  scaleAbout,
  shift,
  still,
  stroke,
  follow,
  turnAbout,
  type Cap,
  type Join,
  type Loop,
  type Motion,
  type Point,
} from "./outline";
import { untangle } from "./untangle";
import { followContour, type Guide, type Stop } from "./contour";
import { boundsOf, joinBounds, type Box } from "./bounds";
import { touchingCircle, type Touch } from "./solve";
import { shapeKind, type LogoSpec, type ShapeInput, type ShapeKind } from "./spec";
import { readPath } from "./svgPath";

export type NamedLoop = { readonly id: string; readonly loop: Loop };
export type Shape = {
  readonly name: string;
  readonly kind: ShapeKind;
  readonly label?: string;
  readonly loops: readonly NamedLoop[];
  readonly area: Area;
  /** An endless guide line instead of loops. */
  readonly axis?: { readonly p: Point; readonly direction: number };
  readonly box: Box | null;
  /** What a circle, ring or polygon is measured from. */
  readonly center?: Point;
  readonly r?: number;
  /** Pen width of a line or band. */
  readonly width?: number;
  readonly by?: number;
  readonly from?: string;
  /** Shapes whose edges this one runs along. */
  readonly along?: readonly string[];
};

export type Shapes = {
  readonly get: (name: string, where: string) => Shape;
  readonly all: () => readonly Shape[];
  readonly number: (input: unknown, where: string) => number;
  readonly point: (input: unknown, where: string) => Point;
  readonly area: (text: string, where: string) => Area;
  readonly numbers: ReadonlyMap<string, number>;
};

/** The finished outline of an area made from several shapes. */
export type OutlineOf = (name: string, shape: Shape) => readonly Loop[];

export async function drawShapes(spec: LogoSpec, outlineOf: OutlineOf): Promise<Shapes> {
  const inputs = spec.shapes;
  const names = Object.keys(inputs);
  const done = new Map<string, Shape>();
  const open = new Set<string>();
  const numbers = new Map<string, number>();
  const openNumbers = new Set<string>();
  const lets = spec.let ?? {};
  const known = () => [...Object.keys(lets), ...names, "phi"];

  // Fonts load asynchronously; every other step is synchronous and may look ahead by name.
  const fonts = new Map<string, Awaited<ReturnType<typeof loadFont>>>();
  for (const [name, input] of Object.entries(inputs))
    if ("text" in input) fonts.set(name, await shapeFont(input, `Shape "${name}"`));

  for (const name of [...Object.keys(lets), ...names])
    if (reservedNames.has(name)) throw new LogoError(`"${name}" is a built-in name; pick another`);

  const lookup = (name: string): number | undefined => {
    if (name in lets) {
      const ready = numbers.get(name);
      if (ready !== undefined) return ready;
      if (openNumbers.has(name)) throw new LogoError(`"${name}" in "let" depends on itself`);
      openNumbers.add(name);
      const value = evaluate(lets[name]!, lookup, `"${name}" in "let"`, known());
      openNumbers.delete(name);
      numbers.set(name, value);
      return value;
    }
    const dot = name.indexOf(".");
    if (dot < 0 || !(name.slice(0, dot) in inputs)) return undefined;
    return measure(get(name.slice(0, dot), name), name.slice(dot + 1));
  };
  const number = (input: unknown, where: string) => {
    if (typeof input !== "number" && typeof input !== "string")
      throw new LogoError(`${where}: needs a number or a formula`);
    return evaluate(input, lookup, where, known());
  };
  const point = (input: unknown, where: string): Point => {
    if (typeof input === "string") {
      const shape = get(input, where);
      return shape.center ?? centerOf(shape, where);
    }
    if (!Array.isArray(input) || input.length < 2)
      throw new LogoError(`${where}: needs a point [x, y] or the name of a shape`);
    return { x: number(input[0], `${where} x`), y: number(input[1], `${where} y`) };
  };
  const area = (text: string, where: string) =>
    parseArea(text, (name) => (name in inputs ? get(name, where).area : undefined), where, names);

  function get(name: string, where: string): Shape {
    const ready = done.get(name);
    if (ready) return ready;
    const input = inputs[name];
    if (!input) throw new LogoError(`${where}: no shape "${name}".${nearest(name, names)}`);
    if (open.has(name)) throw new LogoError(`Shape "${name}" depends on itself`);
    open.add(name);
    const shape = draw(name, input);
    open.delete(name);
    done.set(name, shape);
    return shape;
  }

  function draw(name: string, input: ShapeInput): Shape {
    const kind = shapeKind(name, input);
    const where = `Shape "${name}"`;
    const num = (key: string, fallback?: NumberInput) =>
      number(input[key] ?? fallback ?? missing(key), `${where} ${key}`);
    const missing = (key: string): never => {
      throw new LogoError(`${where} (${kind}) needs "${key}"`);
    };
    const label = typeof input.label === "string" ? { label: input.label } : {};
    const base = { name, kind, ...label };
    const simple = (loops: readonly Loop[], more: Partial<Shape> = {}): Shape => {
      const named = loops.map((loop, i) => ({
        id: loops.length === 1 ? name : `${name}.${i}`,
        loop,
      }));
      return {
        ...base,
        loops: named,
        area: named.map(({ id }) => ({ inside: [id], outside: [] })),
        box: joinBounds(loops.map(boundsOf)),
        ...more,
      };
    };
    const corners = (value: unknown, round: number) => {
      if (!Array.isArray(value)) throw new LogoError(`${where}: needs a list of points`);
      return value.map((corner: unknown, i) => ({
        p: point(corner, `${where} point ${i}`),
        r:
          Array.isArray(corner) && corner.length > 2
            ? number(corner[2], `${where} point ${i} r`)
            : round,
      }));
    };
    const cap = oneOf(input.cap ?? "butt", ["butt", "round", "square"], `${where} cap`) as Cap;
    const join = oneOf(input.join ?? "miter", ["miter", "round"], `${where} join`) as Join;

    switch (kind) {
      case "circle": {
        const center = point(input.circle, where);
        const r = positive(num("r"), `${where} r`);
        return simple([{ kind: "circle", c: center, r }], { center, r });
      }
      case "tangent": {
        if (!Array.isArray(input.tangent)) throw new LogoError(`${where}: "tangent" needs a list`);
        const touches = input.tangent.map((entry: unknown) => touch(entry, where));
        const near =
          input.near === undefined ? meanOf(touches) : point(input.near, `${where} near`);
        const { c, r } = touchingCircle(
          touches,
          input.r === undefined ? undefined : positive(num("r"), `${where} r`),
          near,
          where,
        );
        return simple([{ kind: "circle", c, r }], { center: c, r });
      }
      case "ellipse": {
        const center = point(input.ellipse, where);
        const rx = positive(num("rx"), `${where} rx`);
        const ry = positive(num("ry"), `${where} ry`);
        return simple([{ kind: "pieces", pieces: ellipsePieces(center, rx, ry) }], { center });
      }
      case "rect": {
        const value = input.rect;
        if (!Array.isArray(value) || value.length !== 4)
          throw new LogoError(`${where}: "rect" is [x, y, width, height]`);
        const [x, y, w, h] = value.map((v: unknown, i) => number(v, `${where} rect ${i}`));
        positive(w!, `${where} width`);
        positive(h!, `${where} height`);
        const round = Array.isArray(input.round) ? input.round : Array(4).fill(input.round ?? 0);
        if (round.length !== 4)
          throw new LogoError(`${where}: "round" is one radius or four, clockwise from top left`);
        const r = round.map((v: unknown, i: number) => number(v, `${where} round ${i}`));
        const at = [
          { x: x!, y: y! },
          { x: x! + w!, y: y! },
          { x: x! + w!, y: y! + h! },
          { x: x!, y: y! + h! },
        ];
        return simple(
          [
            polygon(
              at.map((p, i) => ({ p, r: r[i]! })),
              where,
            ),
          ],
          {
            center: { x: x! + w! / 2, y: y! + h! / 2 },
          },
        );
      }
      case "poly":
        return simple([polygon(corners(input.poly, num("round", 0)), where)]);
      case "ngon":
      case "star": {
        const center = point(input[kind], where);
        const n = count(num("n"), 3, `${where} n`);
        const r = positive(num("r"), `${where} r`);
        const turn = num("turn", 0) - 90;
        const round = num("round", 0);
        const inner = kind === "star" ? positive(num("inner"), `${where} inner`) : 0;
        const total = kind === "star" ? 2 * n : n;
        const at = Array.from({ length: total }, (_, i) => ({
          p: onCircle(
            center,
            kind === "star" && i % 2 ? inner : r,
            radians(turn + (i * 360) / total),
          ),
          r: round,
        }));
        return simple([polygon(at, where)], { center, r });
      }
      case "band": {
        const center = point(input.band, where);
        const r = positive(num("r"), `${where} r`);
        const width = positive(num("width"), `${where} width`);
        const from = num("from", 0);
        const to = num("to", 360);
        if (Math.abs(to - from) >= 360 - 1e-9) {
          const outer: Loop = { kind: "circle", c: center, r: r + width / 2 };
          const inner: Loop = {
            kind: "circle",
            c: center,
            r: positive(r - width / 2, `${where} inner radius`),
          };
          return {
            ...simple([outer, inner], { center, r, width }),
            area: subtract(loopArea(`${name}.0`), loopArea(`${name}.1`)),
          };
        }
        const spine = [
          { kind: "arc" as const, c: center, r, from: radians(from), to: radians(to) },
        ];
        return simple([stroke(spine, width, cap, "miter", where)], { center, r, width });
      }
      case "line": {
        const width = positive(num("width"), `${where} width`);
        const at = corners(input.line, num("bend", 0));
        if (input.closed === true) {
          const spine: Loop = { kind: "pieces", pieces: chain(at, true, where) };
          return {
            ...simple([grow(spine, width / 2, join, where), grow(spine, -width / 2, join, where)], {
              width,
            }),
            area: subtract(loopArea(`${name}.0`), loopArea(`${name}.1`)),
          };
        }
        // A line may end on itself, as in a P from one bent pipe.
        const loops = untangle(
          [stroke(chain(at, false, where), width, cap, join, where)],
          width / 100,
        );
        return loops.length === 1 ? simple(loops, { width }) : evenOdd(simple(loops, { width }));
      }
      case "path": {
        if (typeof input.path !== "string") throw new LogoError(`${where}: "path" is path data`);
        const loops = readPath(input.path, where);
        const move = follow(
          scaleAbout({ x: 0, y: 0 }, num("scale", 1)),
          input.at === undefined ? still : vector(point(input.at, `${where} at`)),
        );
        return evenOdd(simple(loops.map((loop) => moveLoop(loop, move))));
      }
      case "text":
        return words(name, input, base, num, where);
      case "outline": {
        if (!Array.isArray(input.outline)) throw new LogoError(`${where}: "outline" needs a list`);
        const stops: { guide: Guide; hint?: Point }[] = [];
        for (const entry of input.outline as unknown[]) {
          if (Array.isArray(entry)) {
            const last = stops.at(-1);
            if (!last) throw new LogoError(`${where}: begin with a circle or line, not a point`);
            last.hint = point(entry, where);
          } else stops.push({ guide: guide(String(entry), where) });
        }
        return simple([followContour(stops satisfies Stop[], where)], {
          along: [...new Set(stops.map((stop) => stop.guide.name))].filter((n) => n in inputs),
        });
      }
      case "axis": {
        const line = straight(input.axis, where);
        return { ...base, loops: [], area: [], box: null, axis: line };
      }
      case "area": {
        const own = area(String(input.area), where);
        const used = new Set(own.flatMap((clause) => [...clause.inside, ...clause.outside]));
        const loops = [...done.values()]
          .flatMap((shape) => shape.loops)
          .filter(({ id }, i, all) => used.has(id) && all.findIndex((l) => l.id === id) === i);
        // The box of what is drawn at most: the loops that are inside something.
        const inside = new Set(own.flatMap((clause) => clause.inside));
        return {
          ...base,
          loops,
          area: own,
          box: joinBounds(
            loops.filter(({ id }) => inside.has(id)).map(({ loop }) => boundsOf(loop)),
          ),
        };
      }
      case "grow": {
        const source = get(String(input.grow), where);
        const by = num("by");
        const cut = source.loops.length > 1 ? outlineOf(source.name, source) : [];
        if (cut.length && !sameLoops(cut, source.loops)) return grown(base, source, cut, by, join);
        const outside = new Set(source.area.flatMap((clause) => clause.outside));
        const loops = source.loops.map(({ id, loop }) => ({
          id: own(name, source, id),
          loop: grow(loop, outside.has(id) ? -by : by, join, where),
        }));
        return {
          ...base,
          loops,
          area: renamed(source.area, (id) => own(name, source, id)),
          box: joinBounds(loops.map(({ loop }) => boundsOf(loop))),
          ...(source.center ? { center: source.center } : {}),
          ...(source.r ? { r: source.r + by } : {}),
          by,
          from: source.name,
        };
      }
      case "copy": {
        const source = get(String(input.copy), where);
        const about = input.about === undefined ? undefined : point(input.about, `${where} about`);
        const pivot = about ?? source.center ?? centerOf(source, where);
        let motion: Motion = still;
        if (input.flip !== undefined)
          motion = follow(
            motion,
            mirrorAcross(
              pivot,
              oneOf(input.flip, ["x", "y"], `${where} flip`) === "x" ? Math.PI / 2 : 0,
            ),
          );
        if (input.scale !== undefined) motion = follow(motion, scaleAbout(pivot, num("scale")));
        if (input.turn !== undefined)
          motion = follow(motion, turnAbout(pivot, radians(num("turn"))));
        if (input.move !== undefined)
          motion = follow(motion, vector(point(input.move, `${where} move`)));
        return moved(base, source, motion);
      }
      case "mirror": {
        const source = get(String(input.mirror), where);
        const line = straight(input.across ?? "x=0", `${where} across`);
        return moved(base, source, mirrorAcross(line.p, line.direction));
      }
      case "repeat": {
        const source = get(String(input.repeat), where);
        const n = count(num("n"), 1, `${where} n`);
        const step = input.step === undefined ? null : point(input.step, `${where} step`);
        const about =
          input.about === undefined ? { x: 0, y: 0 } : point(input.about, `${where} about`);
        const turn = input.turn === undefined ? (step ? 0 : 360 / n) : num("turn");
        const copies = Array.from({ length: n }, (_, i) =>
          moved(
            { ...base, name: `${name}.${i}` },
            source,
            follow(
              turnAbout(about, radians(turn * i)),
              step ? shift(step.x * i, step.y * i) : still,
            ),
          ),
        );
        return {
          ...base,
          loops: copies.flatMap((copy) => copy.loops),
          area: copies.map((copy) => copy.area).reduce(unite),
          box: joinBounds(copies.map((copy) => copy.box)),
          center: about,
          ...(source.r ? { r: source.r } : {}),
          from: source.name,
        };
      }
    }
  }

  function guide(entry: string, where: string): Guide {
    const back = entry.startsWith("-");
    const name = back ? entry.slice(1).trim() : entry.trim();
    if (/^[xy]\s*=/.test(name)) return { kind: "line", name, ...straight(name, where) };
    const shape = get(name, where);
    if (shape.axis) return { kind: "line", name, ...shape.axis };
    const loop = shape.loops[0]?.loop;
    if (shape.loops.length !== 1 || loop?.kind !== "circle")
      throw new LogoError(`${where}: runs along circles and axes, not "${name}" (${shape.kind})`);
    return { kind: "circle", name, c: loop.c, r: loop.r, back };
  }

  function touch(entry: unknown, where: string): Touch {
    if (Array.isArray(entry)) return { kind: "point", p: point(entry, where) };
    const match = /^(?:(in|out)\s+)?(\S+)$/.exec(String(entry).trim());
    if (!match) throw new LogoError(`${where}: cannot read the touch "${String(entry)}"`);
    if (/^[xy]=/.test(match[2]!)) return lineTouch(straight(match[2], where));
    const shape = get(match[2]!, where);
    if (shape.axis) return lineTouch(shape.axis);
    const loop = shape.loops[0]?.loop;
    if (shape.loops.length !== 1 || loop?.kind !== "circle")
      throw new LogoError(`${where}: can touch circles, axes and points, not "${shape.name}"`);
    return { kind: "circle", c: loop.c, r: loop.r, inside: match[1] === "in" };
  }

  function straight(input: unknown, where: string): { p: Point; direction: number } {
    if (typeof input === "string") {
      const match = /^\s*([xy])\s*=(.+)$/.exec(input);
      if (match) {
        const value = number(match[2]!.trim(), where);
        return match[1] === "x"
          ? { p: { x: value, y: 0 }, direction: Math.PI / 2 }
          : { p: { x: 0, y: value }, direction: 0 };
      }
      const shape = get(input, where);
      if (shape.axis) return shape.axis;
      throw new LogoError(`${where}: "${input}" is no axis`);
    }
    if (Array.isArray(input) && input.length === 2) {
      const a = point(input[0], where);
      const b = point(input[1], where);
      return { p: a, direction: Math.atan2(b.y - a.y, b.x - a.x) };
    }
    throw new LogoError(`${where}: a line is "x=0", "y=4" or [[x, y], [x, y]]`);
  }

  function words(
    name: string,
    input: ShapeInput,
    base: { name: string; kind: ShapeKind; label?: string },
    num: (key: string, fallback?: NumberInput) => number,
    where: string,
  ): Shape {
    const set = setText(
      fonts.get(name)!,
      String(input.text),
      positive(num("size"), `${where} size`),
      num("tracking", 0),
    );
    const at = input.at === undefined ? { x: 0, y: 0 } : point(input.at, `${where} at`);
    const align = oneOf(input.align ?? "start", ["start", "middle", "end"], `${where} align`);
    const move = shift(at.x - set.width * { start: 0, middle: 0.5, end: 1 }[align]!, at.y);
    const loops: NamedLoop[] = [];
    let total: Area = [];
    set.glyphs.forEach((glyph, g) => {
      const id = (i: number) => `${name}.${g}.${i}`;
      glyph.loops.forEach(({ loop, inside }, i) => {
        loops.push({ id: id(i), loop: moveLoop(loop, move) });
        if (inside !== null) return;
        const holes = glyph.loops.flatMap((other, j) => (other.inside === i ? [id(j)] : []));
        total = unite(total, [{ inside: [id(i)], outside: holes }]);
      });
    });
    return {
      ...base,
      loops,
      area: total,
      box: joinBounds(loops.map(({ loop }) => boundsOf(loop))),
    };
  }

  for (const name of names) get(name, `Shape "${name}"`);
  for (const name of Object.keys(lets)) lookup(name);
  return { get, all: () => names.map((name) => done.get(name)!), number, point, area, numbers };
}

/** The font a `text` shape asks for. */
export function shapeFont(input: ShapeInput, where: string) {
  const { font = "Inter", weight = 600, italic = false } = input;
  if (typeof font !== "string" || typeof weight !== "number")
    throw new LogoError(`${where}: "font" is a name and "weight" a number`);
  return loadFont(font, weight, italic === true, where);
}

/** Sizes a formula may read from a shape: `ear.r`, `body.left`. */
function measure(shape: Shape, key: string): number | undefined {
  const box = shape.box;
  const values: Record<string, number | undefined> = {
    x: shape.center?.x ?? (box ? (box.minX + box.maxX) / 2 : undefined),
    y: shape.center?.y ?? (box ? (box.minY + box.maxY) / 2 : undefined),
    r: shape.r,
    width: shape.width ?? (box ? box.maxX - box.minX : undefined),
    w: box ? box.maxX - box.minX : undefined,
    h: box ? box.maxY - box.minY : undefined,
    left: box?.minX,
    right: box?.maxX,
    top: box?.minY,
    bottom: box?.maxY,
  };
  return values[key];
}

/** Whether a combination leaves its shapes whole: a ring, or shapes that stand apart. */
function sameLoops(outline: readonly Loop[], loops: readonly NamedLoop[]) {
  const boxes = loops.map(({ loop }) => boundsOf(loop));
  return (
    outline.length === loops.length &&
    outline.every((loop) => {
      const a = boundsOf(loop);
      const near = 1e-4 * Math.max(a.maxX - a.minX, a.maxY - a.minY);
      return boxes.some((b) =>
        (["minX", "maxX", "minY", "maxY"] as const).every(
          (key) => Math.abs(a[key] - b[key]) < near,
        ),
      );
    })
  );
}

/** Offsets the finished outline: paint grows outwards, holes get smaller by the same amount. */
function grown(
  base: { name: string; kind: ShapeKind },
  source: Shape,
  outline: readonly Loop[],
  by: number,
  join: Join,
): Shape {
  const points = outline.map((loop) => sample(loop));
  const depth = points.map(
    (own, i) =>
      points.filter(
        // Loops may touch in a point, so one point alone cannot tell.
        (other, j) => j !== i && own.filter((p) => contains(other, p)).length > own.length / 2,
      ).length,
  );
  const loops = outline.map((loop, i) => ({
    id: outline.length === 1 ? base.name : `${base.name}.${i}`,
    loop: grow(
      wholeCircle(loop),
      depth[i]! % 2 ? -by : by,
      join,
      `Shape "${base.name}" around the outline of "${source.name}"`,
    ),
  }));
  let area: Area = [];
  for (const i of depth.map((_, i) => i).sort((a, b) => depth[a]! - depth[b]!))
    area = (depth[i]! % 2 ? subtract : unite)(area, loopArea(loops[i]!.id));
  return {
    ...base,
    loops,
    area,
    box: joinBounds(loops.map(({ loop }) => boundsOf(loop))),
    by,
    from: source.name,
  };
}

/** The engine writes a full circle as arcs. */
function wholeCircle(loop: Loop): Loop {
  if (loop.kind !== "pieces") return loop;
  const [first] = loop.pieces;
  if (first?.kind !== "arc") return loop;
  let sweep = 0;
  for (const piece of loop.pieces) {
    if (piece.kind !== "arc" || Math.abs(piece.r - first.r) > 1e-6 * first.r) return loop;
    if (Math.hypot(piece.c.x - first.c.x, piece.c.y - first.c.y) > 1e-6 * first.r) return loop;
    sweep += piece.to - piece.from;
  }
  return Math.abs(Math.abs(sweep) - 2 * Math.PI) < 1e-6
    ? { kind: "circle", c: first.c, r: first.r }
    : loop;
}

function moved(base: { name: string; kind: ShapeKind }, source: Shape, motion: Motion): Shape {
  const loops = source.loops.map(({ id, loop }) => ({
    id: own(base.name, source, id),
    loop: moveLoop(loop, motion),
  }));
  const scale = Math.hypot(motion.a, motion.b);
  return {
    ...base,
    loops,
    area: renamed(source.area, (id) => own(base.name, source, id)),
    box: joinBounds(loops.map(({ loop }) => boundsOf(loop))),
    ...(source.center ? { center: apply(motion, source.center) } : {}),
    ...(source.r ? { r: source.r * scale } : {}),
    ...(source.width ? { width: source.width * scale } : {}),
    ...(source.label && !("label" in base) ? { label: source.label } : {}),
    from: source.name,
  };
}

/** The id a loop takes in a copy: `ear` for one loop, `ear.2` for the third of several. */
function own(name: string, source: Shape, id: string) {
  if (source.loops.length === 1) return name;
  return `${name}.${source.loops.findIndex((loop) => loop.id === id)}`;
}
function renamed(area: Area, rename: (id: string) => string): Area {
  return area.map((clause) => ({
    inside: clause.inside.map(rename),
    outside: clause.outside.map(rename),
  }));
}

/** Loops of one path fill by even-odd: a loop inside another cuts a hole. */
function evenOdd(shape: Shape): Shape {
  if (shape.loops.length < 2) return shape;
  const boxes = shape.loops.map(({ loop }) => boundsOf(loop));
  let area: Area = [];
  for (const [i, { id }] of shape.loops.entries()) {
    const box = boxes[i]!;
    // Only loops that can overlap matter; the exclusive or of all loops grows too fast.
    const touches = area.some((clause) =>
      clause.inside.some((other) => {
        const b = boxes[shape.loops.findIndex((loop) => loop.id === other)]!;
        return b.minX < box.maxX && b.maxX > box.minX && b.minY < box.maxY && b.maxY > box.minY;
      }),
    );
    const next = loopArea(id);
    area = touches ? unite(subtract(area, next), subtract(next, area)) : unite(area, next);
  }
  return { ...shape, area };
}

function centerOf(shape: Shape, where: string): Point {
  if (!shape.box) throw new LogoError(`${where}: "${shape.name}" has no centre`);
  return { x: (shape.box.minX + shape.box.maxX) / 2, y: (shape.box.minY + shape.box.maxY) / 2 };
}
const vector = (p: Point) => shift(p.x, p.y);
function lineTouch({ p, direction }: { p: Point; direction: number }): Touch {
  return { kind: "line", p, n: { x: -Math.sin(direction), y: Math.cos(direction) } };
}
function meanOf(touches: readonly Touch[]): Point {
  const at = touches.map((touch) => (touch.kind === "circle" ? touch.c : touch.p));
  return {
    x: at.reduce((sum, p) => sum + p.x, 0) / at.length,
    y: at.reduce((sum, p) => sum + p.y, 0) / at.length,
  };
}
function positive(value: number, where: string) {
  if (!(value > 0)) throw new LogoError(`${where}: must be above 0, not ${value}`);
  return value;
}
function count(value: number, least: number, where: string) {
  if (!Number.isInteger(value) || value < least || value > 360)
    throw new LogoError(`${where}: must be a whole number from ${least} to 360`);
  return value;
}
function oneOf(value: unknown, options: readonly string[], where: string): string {
  if (typeof value !== "string" || !options.includes(value))
    throw new LogoError(`${where}: must be ${options.join(", ")}`);
  return value;
}
