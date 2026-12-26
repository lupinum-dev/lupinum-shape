import { LogoError } from "./errors";
import { distance, end, start, tau, type Loop, type Piece, type Point } from "./outline";

/** Path data as closed loops of exact pieces. An open run is closed with a line. */
export function readPath(d: string, where: string): Loop[] {
  const pattern = /[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
  const tokens = d.match(pattern) ?? [];
  const strange = d.replace(pattern, "").replace(/[\s,]/g, "");
  if (strange) throw new LogoError(`${where}: the path cannot hold "${strange[0]}"`);
  const loops: Loop[] = [];
  let at = 0;
  let command = "";
  let here: Point = { x: 0, y: 0 };
  let first: Point = here;
  let last: { readonly kind: "C" | "Q"; readonly p: Point } | null = null;
  let pieces: Piece[] = [];
  const number = () => {
    const token = tokens[at];
    if (token === undefined || /^[a-zA-Z]/.test(token))
      throw new LogoError(`${where}: the path misses a number after "${command}"`);
    at += 1;
    return Number(token);
  };
  // Flags may be written without spaces: `a5 5 0 0110 10`.
  const flag = () => {
    const token = tokens[at];
    if (token === undefined || !/^[01]/.test(token))
      throw new LogoError(`${where}: the path has a wrong arc flag`);
    if (token.length === 1) at += 1;
    else tokens[at] = token.slice(1);
    return token[0] === "1";
  };
  const point = (relative: boolean): Point => {
    const x = number();
    const y = number();
    return relative ? { x: here.x + x, y: here.y + y } : { x, y };
  };
  const line = (to: Point) => {
    if (distance(here, to) > 1e-9) pieces.push({ kind: "line", a: here, b: to });
    here = to;
  };
  const close = () => {
    if (pieces.length) {
      const from = end(pieces.at(-1)!);
      if (distance(from, first) > 1e-6) pieces.push({ kind: "line", a: from, b: first });
      loops.push({ kind: "pieces", pieces: bend(pieces) });
    }
    pieces = [];
    here = first;
  };
  while (at < tokens.length) {
    if (/^[a-zA-Z]/.test(tokens[at]!)) {
      command = tokens[at]!;
      at += 1;
    } else if (command === "M") command = "L";
    else if (command === "m") command = "l";
    else if (command.toUpperCase() === "Z")
      throw new LogoError(`${where}: after "Z" the path needs a new command, not ${tokens[at]}`);
    const relative = command === command.toLowerCase();
    const kind = command.toUpperCase();
    const before = last;
    last = null;
    if (kind === "Z") close();
    else if (kind === "M") {
      const to = point(relative);
      close();
      here = to;
      first = to;
    } else if (kind === "L") line(point(relative));
    else if (kind === "H") line({ x: (relative ? here.x : 0) + number(), y: here.y });
    else if (kind === "V") line({ x: here.x, y: (relative ? here.y : 0) + number() });
    else if (kind === "C" || kind === "S") {
      const c1 =
        kind === "C"
          ? point(relative)
          : before?.kind === "C"
            ? { x: 2 * here.x - before.p.x, y: 2 * here.y - before.p.y }
            : here;
      const c2 = point(relative);
      const b = point(relative);
      pieces.push({ kind: "cubic", a: here, c1, c2, b });
      last = { kind: "C", p: c2 };
      here = b;
    } else if (kind === "Q" || kind === "T") {
      const c: Point =
        kind === "Q"
          ? point(relative)
          : before?.kind === "Q"
            ? { x: 2 * here.x - before.p.x, y: 2 * here.y - before.p.y }
            : here;
      const b = point(relative);
      pieces.push(quadratic(here, c, b));
      last = { kind: "Q", p: c };
      here = b;
    } else if (kind === "A") {
      const rx = Math.abs(number());
      const ry = Math.abs(number());
      number();
      const large = flag();
      const sweep = flag();
      const b = point(relative);
      if (Math.abs(rx - ry) > 1e-6 * Math.max(rx, ry))
        throw new LogoError(`${where}: elliptical arcs are not supported; use an ellipse shape`);
      if (distance(here, b) > 1e-9) pieces.push(arcThrough(here, b, rx, large, sweep));
      here = b;
    } else throw new LogoError(`${where}: the path has an unknown command "${command}"`);
  }
  close();
  if (!loops.length) throw new LogoError(`${where}: the path draws nothing`);
  return loops;
}

export function quadratic(a: Point, c: Point, b: Point): Piece {
  const mix = (p: Point) => ({ x: p.x + (2 / 3) * (c.x - p.x), y: p.y + (2 / 3) * (c.y - p.y) });
  return { kind: "cubic", a, c1: mix(a), c2: mix(b), b };
}

export function arcThrough(a: Point, b: Point, radius: number, large: boolean, sweep: boolean) {
  const half = distance(a, b) / 2;
  const r = Math.max(radius, half);
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const h = Math.sqrt(Math.max(0, r * r - half * half)) * (large === sweep ? -1 : 1);
  const u = { x: (b.x - a.x) / (2 * half), y: (b.y - a.y) / (2 * half) };
  const c = { x: mid.x - u.y * h, y: mid.y + u.x * h };
  const from = Math.atan2(a.y - c.y, a.x - c.x);
  let turn = Math.atan2(b.y - c.y, b.x - c.x) - from;
  if (sweep && turn < 0) turn += tau;
  if (!sweep && turn > 0) turn -= tau;
  return { kind: "arc", c, r, from, to: from + turn } as const;
}

/** Two halves of one circle, or neighbours on it, become one arc; full circles stay in halves. */
function bend(pieces: readonly Piece[]): Piece[] {
  const result: Piece[] = [];
  for (const piece of pieces) {
    const previous = result.at(-1);
    if (
      previous?.kind === "arc" &&
      piece.kind === "arc" &&
      Math.abs(previous.r - piece.r) < 1e-6 * piece.r &&
      distance(previous.c, piece.c) < 1e-6 * piece.r &&
      Math.sign(previous.to - previous.from) === Math.sign(piece.to - piece.from) &&
      Math.abs(previous.to - previous.from) + Math.abs(piece.to - piece.from) < tau - 0.01
    )
      result[result.length - 1] = {
        ...previous,
        to: previous.to + (piece.to - piece.from),
      };
    else result.push(piece);
  }
  return result;
}

export function writePath(loops: readonly Loop[], digits = 4): string {
  const n = (value: number) => {
    const text = value.toFixed(digits);
    return text.includes(".") ? text.replace(/\.?0+$/, "").replace(/^-0$/, "0") : text;
  };
  const p = (q: Point) => `${n(q.x)} ${n(q.y)}`;
  return loops
    .map((loop) => {
      if (loop.kind !== "pieces") {
        const { x, y } = loop.c;
        const arc = `A${n(loop.r)} ${n(loop.r)} 0 1 1`;
        return `M${n(x - loop.r)} ${n(y)}${arc} ${n(x + loop.r)} ${n(y)}${arc} ${n(x - loop.r)} ${n(y)}Z`;
      }
      const parts = loop.pieces.map((piece) => {
        if (piece.kind === "line") return `L${p(piece.b)}`;
        if (piece.kind === "cubic") return `C${p(piece.c1)} ${p(piece.c2)} ${p(piece.b)}`;
        const sweep = piece.to - piece.from;
        return `A${n(piece.r)} ${n(piece.r)} 0 ${Math.abs(sweep) > Math.PI ? 1 : 0} ${sweep > 0 ? 1 : 0} ${p(end(piece))}`;
      });
      return `M${p(start(loop.pieces[0]!))}${parts.join("")}Z`;
    })
    .join("");
}
