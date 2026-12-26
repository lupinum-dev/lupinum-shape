import { pictureOf } from "../raster/rasterize";
import type { Logo } from "./build";
import { boundsOf, joinBounds, type Box } from "./bounds";
import { show } from "./facts";
import { moveLoop, type Point } from "./outline";
import { num } from "./picture";
import { writePath } from "./svgPath";
import { placeReference } from "./tune";
import type { Trace } from "./trace";

export type Comparison = {
  /** Shared ink as a share of all ink. */
  readonly overlap: number;
  readonly svg: string;
  /** Where most of the difference lies, largest first. */
  readonly places: readonly {
    readonly at: Point;
    readonly share: number;
    readonly missing: boolean;
  }[];
};

/** Lay a logo over its reference: shared ink grey, missing ink magenta, extra ink blue. */
export function compareWithTrace(logo: Logo, trace: Trace): Comparison {
  const motion = placeReference(logo, trace);
  const theirs = trace.loops.map((part) => part.loops.map((loop) => moveLoop(loop, motion)));
  const box = joinBounds([logo.box, ...theirs.flat().map(boundsOf)])!;
  const size = Math.max(box.maxX - box.minX, box.maxY - box.minY);
  const view: Box = {
    minX: box.minX - size * 0.03,
    minY: box.minY - size * 0.03,
    maxX: box.maxX + size * 0.03,
    maxY: box.maxY + size * 0.03,
  };
  const w = view.maxX - view.minX;
  const h = view.maxY - view.minY;
  const draw = (content: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${num(view.minX)} ${num(view.minY)} ${num(w)} ${num(h)}" width="1000" height="${num((1000 * h) / w)}">${content}</svg>`;
  const mine = logo.fills.map((fill) => `<path d="${fill.d}"/>`).join("");
  const other = theirs.map((loops) => `<path d="${writePath(loops)}"/>`).join("");
  const alpha = (content: string) =>
    pictureOf(draw(content), { fitTo: { mode: "width", value: 1000 } }).render();
  const a = alpha(mine);
  const b = alpha(other);
  const pa = a.pixels;
  const pb = b.pixels;
  const cells = 8;
  const wrong = Array.from({ length: cells * cells }, () => ({
    missing: 0,
    extra: 0,
    x: 0,
    y: 0,
    n: 0,
  }));
  let both = 0;
  let either = 0;
  for (let y = 0; y < a.height; y += 1)
    for (let x = 0; x < a.width; x += 1) {
      const i = (y * a.width + x) * 4 + 3;
      const p = pa[i]! / 255;
      const q = pb[i]! / 255;
      if (!p && !q) continue;
      both += Math.min(p, q);
      either += Math.max(p, q);
      const d = Math.abs(p - q);
      if (d < 0.5) continue;
      const cell =
        wrong[Math.floor((y / a.height) * cells) * cells + Math.floor((x / a.width) * cells)]!;
      if (p > q) cell.extra += 1;
      else cell.missing += 1;
      cell.x += x;
      cell.y += y;
      cell.n += 1;
    }
  return {
    overlap: both / either,
    svg: draw(
      `<rect x="${num(view.minX)}" y="${num(view.minY)}" width="${num(w)}" height="${num(h)}" fill="#fff"/><g fill="#d4145a">${other}</g><g fill="#2563eb" style="mix-blend-mode:normal" fill-opacity="0.55">${mine}</g>`,
    ),
    places: wrong
      .filter((cell) => cell.n / either > 0.0005)
      .sort((m, n) => n.n - m.n)
      .slice(0, 5)
      .map((cell) => ({
        at: {
          x: view.minX + (cell.x / cell.n / a.width) * w,
          y: view.minY + (cell.y / cell.n / a.height) * h,
        },
        share: cell.n / either,
        missing: cell.missing > cell.extra,
      })),
  };
}

export function describeComparison({ overlap, places }: Comparison): string {
  return [
    `Overlap ${(overlap * 100).toFixed(2)} % (magenta: only in the reference, light blue: only in the logo, violet: both)`,
    ...places.map(
      ({ at, share, missing }) =>
        `${missing ? "Missing" : "Too much"} near [${show(at.x)}, ${show(at.y)}], ${(share * 100).toFixed(2)} %`,
    ),
  ].join("\n");
}
