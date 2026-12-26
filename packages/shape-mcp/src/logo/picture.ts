import { pictureOf } from "../raster/rasterize";
import type { Logo, Paint } from "./build";
import { joinBounds, type Box } from "./bounds";
import { rendererFonts } from "./fonts";
import { sample, onCircle, type Point } from "./outline";
import { contrast } from "./color";
import type { Shape } from "./shapes";
import { writePath } from "./svgPath";

export const escapeXml = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
export const num = (value: number) => String(Math.round(value * 1000) / 1000 || 0);

let fontFiles: Promise<string[]> | null = null;
export async function toPng(svg: string, width?: number): Promise<Buffer> {
  return (await render(svg, width)).asPng();
}

export async function render(svg: string, width?: number) {
  fontFiles ??= rendererFonts();
  // The renderer knows this family only by the names of its two weights.
  const named = svg.replace(/<text\b[^>]*>/g, (tag) =>
    tag.replace(
      /font-family="Barlow Condensed"/,
      `font-family="Barlow Condensed ${/font-weight="(6|7|8|9)00"/.test(tag) ? "SemiBold" : "Medium"}"`,
    ),
  );
  return pictureOf(named, {
    ...(width ? { fitTo: { mode: "width" as const, value: width } } : {}),
    font: { loadSystemFonts: false, fontFiles: await fontFiles, defaultFontFamily: "Inter" },
  }).render();
}

/** `mono` paints all in one ink; `ground` keeps the colours that read on it and turns the rest to ink. */
export type PaintOptions = {
  readonly mono?: string;
  readonly ground?: string;
  readonly word?: boolean;
  /** False: only the word. */
  readonly mark?: boolean;
};

let gradients = 0;
/** The fills of a logo as SVG elements, in the logo's own coordinates. */
const colorsOf = (paint: Paint) =>
  typeof paint === "string" ? [paint] : paint.stops.map((stop) => stop.color);
export const reads = (paint: Paint, ground: string) =>
  colorsOf(paint).every((hex) => contrast(hex, ground) >= 3);
/** On a coloured ground at most one colour may turn into the ink; else one ink is the honest form. */
export function readsInColour(logo: Logo, ground: string) {
  const paints = new Map(
    logo.fills.flatMap(({ paint }) => (paint ? [[JSON.stringify(paint), paint] as const] : [])),
  );
  const kept = [...paints.values()].filter((paint) => reads(paint, ground)).length;
  return kept > 0 && kept >= paints.size - 1;
}

/** The name keeps its colour only beside a mark that keeps its own, and where it reads as text. */
export const wordReads = (logo: Logo, ground: string) =>
  Boolean(logo.word?.paint) &&
  readsInColour(logo, ground) &&
  colorsOf(logo.word!.paint!).every((hex) => contrast(hex, ground) >= 4.5);

export function markSvg(logo: Logo, ink: string, options: PaintOptions = {}) {
  const defs: string[] = [];
  const paint = (value: Paint | null, box: Box) => {
    if (options.mono) return options.mono;
    if (value === null) return ink;
    if (options.ground && !reads(value, options.ground)) return ink;
    if (typeof value === "string") return value;
    const id = `logo-gradient-${(gradients += 1)}`;
    const angle = ((value.angle - 90) * Math.PI) / 180;
    const w = box.maxX - box.minX;
    const h = box.maxY - box.minY;
    const reach = (Math.abs(w * Math.cos(angle)) + Math.abs(h * Math.sin(angle))) / 2;
    const c = { x: box.minX + w / 2, y: box.minY + h / 2 };
    const a = onCircle(c, reach, angle + Math.PI);
    const b = onCircle(c, reach, angle);
    defs.push(
      `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${num(a.x)}" y1="${num(a.y)}" x2="${num(b.x)}" y2="${num(b.y)}">${value.stops.map((stop) => `<stop offset="${num(stop.offset)}" stop-color="${stop.color}"/>`).join("")}</linearGradient>`,
    );
    return `url(#${id})`;
  };
  const paths =
    options.mark === false
      ? []
      : options.mono || (options.ground && !readsInColour(logo, options.ground))
        ? [`<path d="${logo.silhouette}" fill="${options.mono ?? ink}"/>`]
        : logo.fills.map((fill) => `<path d="${fill.d}" fill="${paint(fill.paint, fill.box)}"/>`);
  if (options.word !== false && logo.word) {
    const own = !options.ground || wordReads(logo, options.ground);
    paths.push(
      `<path d="${logo.word.d}" fill="${paint(own ? logo.word.paint : null, logo.word.box)}"/>`,
    );
  }
  return `${defs.length ? `<defs>${defs.join("")}</defs>` : ""}${paths.join("")}`;
}

export const fullBox = (logo: Logo) => joinBounds([logo.box, logo.word?.box ?? null])!;

export type Frame = {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
};
/** Marks up to this size use the simpler drawing, where a logo has one. */
export const smallUpTo = 40;
/** Place model coordinates into a frame: returns the group's transform and its scale. */
export function fit(box: Box, frame: Frame) {
  const k = Math.min(frame.w / (box.maxX - box.minX), frame.h / (box.maxY - box.minY));
  const x = frame.x + (frame.w - (box.maxX - box.minX) * k) / 2 - box.minX * k;
  const y = frame.y + (frame.h - (box.maxY - box.minY) * k) / 2 - box.minY * k;
  return {
    k,
    transform: `translate(${num(x)} ${num(y)}) scale(${num(k * 1e3) === "0" ? k : Number(k.toPrecision(8))})`,
    place: (p: Point): Point => ({ x: x + p.x * k, y: y + p.y * k }),
  };
}
export function placed(full: Logo, frame: Frame, ink: string, options: PaintOptions = {}) {
  const small = options.word === false && Math.max(frame.w, frame.h) <= smallUpTo;
  const logo = (small && full.small) || full;
  const box = options.word === false ? logo.box : fullBox(logo);
  return `<g transform="${fit(box, frame).transform}">${markSvg(logo, ink, options)}</g>`;
}

const blue = "#2563eb";
const grey = "#6b7280";
const label = (p: Point, text: string, size: number, fill: string, anchor = "start") =>
  `<text x="${num(p.x)}" y="${num(p.y)}" font-family="Inter" font-size="${size}" font-weight="500" fill="${fill}" text-anchor="${anchor}" stroke="#fff" stroke-width="3" paint-order="stroke" stroke-linejoin="round">${escapeXml(text)}</text>`;

/** One picture to judge a logo by: the mark, how it is built, and how it holds at small sizes. */
export function workSvg(logo: Logo, zoom?: { at: Point; r: number }): string {
  const W = 1200;
  const H = 760;
  const parts = [`<rect width="${W}" height="${H}" fill="#fff"/>`];
  if (zoom) {
    const box = {
      minX: zoom.at.x - zoom.r,
      maxX: zoom.at.x + zoom.r,
      minY: zoom.at.y - zoom.r,
      maxY: zoom.at.y + zoom.r,
    };
    const view = { x: 220, y: 0, w: 760, h: 760 };
    parts.push(
      `<clipPath id="zoom"><rect x="220" y="0" width="760" height="760"/></clipPath><g clip-path="url(#zoom)">${construction(logo, box, view, 0.16)}</g>`,
    );
  } else {
    parts.push(`<rect x="600" width="600" height="600" fill="#f6f7f9"/>`);
    parts.push(
      placed(logo, { x: 60, y: 60, w: 480, h: 480 }, "#111111", {
        word: logo.fills.length === 0,
      }),
    );
    const reach = joinBounds([logo.box, ...logo.shapes.filter(isDrawn).map((shape) => shape.box)])!;
    const w = logo.box.maxX - logo.box.minX;
    const h = logo.box.maxY - logo.box.minY;
    // Very large circles would shrink the mark to a dot; they run out of the picture instead.
    const view = {
      minX: Math.max(reach.minX, logo.box.minX - w * 0.6),
      maxX: Math.min(reach.maxX, logo.box.maxX + w * 0.6),
      minY: Math.max(reach.minY, logo.box.minY - h * 0.6),
      maxY: Math.min(reach.maxY, logo.box.maxY + h * 0.6),
    };
    parts.push(
      `<clipPath id="build"><rect x="600" y="0" width="600" height="600"/></clipPath><g clip-path="url(#build)">${construction(logo, view, { x: 650, y: 50, w: 500, h: 500 }, 0.14)}</g>`,
    );
    let x = 60;
    for (const size of [96, 48, 32, 16]) {
      parts.push(
        placed(logo, { x, y: 680 - size / 2, w: size, h: size }, "#111111", { word: false }),
      );
      parts.push(label({ x: x + size / 2, y: 748 }, `${size}`, 12, grey, "middle"));
      x += size + 44;
    }
    parts.push(`<rect x="440" y="620" width="180" height="120" fill="#111"/>`);
    parts.push(
      placed(logo, { x: 460, y: 640, w: 140, h: 80 }, "#ffffff", {
        ground: "#111111",
        word: false,
      }),
    );
    parts.push(`<rect x="640" y="620" width="180" height="120" fill="#f1f1f1"/>`);
    parts.push(
      placed(logo, { x: 660, y: 640, w: 140, h: 80 }, "#111111", { mono: "#111111", word: false }),
    );
    if (logo.word) parts.push(placed(logo, { x: 850, y: 620, w: 310, h: 120 }, "#111111"));
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${parts.join("")}</svg>`;
}

const isDrawn = (shape: Shape) =>
  shape.kind !== "area" && shape.kind !== "text" && shape.kind !== "axis";

function construction(logo: Logo, box: Box, frame: Frame, tint: number) {
  const { k, transform, place } = fit(box, frame);
  const line = 1.4 / k;
  const parts = [`<g transform="${transform}">`];
  parts.push(`<g opacity="${tint}">${markSvg(logo, "#111111", { word: false })}</g>`);
  parts.push(
    ...logo.fills.map(
      (fill) => `<path d="${fill.d}" fill="none" stroke="#111" stroke-width="${num(line * 1.2)}"/>`,
    ),
  );
  const labels: string[] = [];
  const taken: { x: number; y: number; w: number }[] = [];
  const claim = (name: string, spots: readonly Point[]) => {
    const w = name.length * 7.4 + 4;
    const free = (p: Point) =>
      p.x > frame.x - 40 &&
      p.x + w < frame.x + frame.w + 46 &&
      p.y > frame.y - 30 &&
      p.y < frame.y + frame.h + 40 &&
      taken.every((t) => p.x + w < t.x || t.x + t.w < p.x || Math.abs(p.y - t.y) > 14);
    const spot = spots.find(free);
    if (!spot) return;
    taken.push({ ...spot, w });
    labels.push(label(spot, name, 13, blue));
  };
  for (const shape of logo.shapes) {
    if (shape.axis) {
      const far = 4 * Math.max(box.maxX - box.minX, box.maxY - box.minY);
      const a = onCircle(shape.axis.p, far, shape.axis.direction);
      const b = onCircle(shape.axis.p, -far, shape.axis.direction);
      parts.push(
        `<path d="M${num(a.x)} ${num(a.y)}L${num(b.x)} ${num(b.y)}" stroke="${grey}" stroke-width="${num(line)}" stroke-dasharray="${num(line * 6)} ${num(line * 4)}"/>`,
      );
      continue;
    }
    if (!isDrawn(shape)) continue;
    parts.push(
      `<path d="${writePath(shape.loops.map(({ loop }) => loop))}" fill="none" stroke="${blue}" stroke-width="${num(line * 0.8)}" opacity="0.75"/>`,
    );
    const circle =
      shape.loops.length === 1 && shape.loops[0]!.loop.kind === "circle" ? shape : null;
    if (circle?.center && circle.r)
      claim(
        shape.name,
        [-60, -120, 60, 120, -90, 90, 0, 180, -30, 150, 30, 210].map((angle) => {
          const p = place(onCircle(circle.center!, circle.r!, (angle * Math.PI) / 180));
          return { x: p.x + 5, y: p.y - 5 };
        }),
      );
    // Copies and offsets follow a shape that has its name already.
    else if (!shape.from && shape.kind !== "grow")
      claim(
        shape.name,
        shape.loops
          .flatMap(({ loop }) => sample(loop, 3))
          .map((q) => {
            const p = place(q);
            return { x: p.x + 5, y: p.y - 5 };
          }),
      );
  }
  parts.push("</g>");
  return parts.join("") + labels.join("");
}
