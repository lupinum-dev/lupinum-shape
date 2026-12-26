import type { RenderedImage } from "@resvg/resvg-js";
import {
  goldenRatio,
  goldenRun,
  manySizes,
  fontCatalog,
  applyLook,
  embedSlideFonts,
  looks,
  renderDeck,
} from "@lupinum/shape/export";
import type { DeckElement, DeckSlide, DeckTextStyle, Look } from "@lupinum/shape/export";
import type { Logo } from "./build";
import type { Shape } from "./shapes";
import { fullHex, readColor } from "./build";
import { joinBounds, type Box } from "./bounds";
import { contrast, luminance, mixed, rgb } from "./color";
import { LogoError, nearest } from "./errors";
import {
  fibonacciSizes,
  goldenAngle,
  goldenSpiral,
  isTrue,
  inkOf,
  radiusFamilies,
  spacings,
  clearFrom,
  usedCircles,
  usedLoops,
  wholePair,
  type UsedCircle,
} from "./facts";
import { loadFont, setText } from "./fonts";
import { cross, distance, onCircle, sample, tangent, type Line, type Point } from "./outline";
import {
  fullBox,
  placed,
  reads,
  readsInColour,
  smallUpTo,
  wordReads,
  render,
  toPng,
} from "./picture";
import { writePdf } from "./pdf";
import type { Workspace } from "./workspace";

export const slideNames = [
  "cover",
  "mark",
  "construction",
  "sizes",
  "ratio",
  "grid",
  "spacing",
  "lockup",
  "clearspace",
  "colour",
  "small",
  "reversed",
] as const;
type SlideName = (typeof slideNames)[number];
type Words = { title?: string; text?: string; label?: string; names?: readonly string[] };
/** What each slide has room for; the rest take a label, a title and a text. */
const wordKeys: Partial<Record<SlideName, readonly string[]>> = {
  cover: ["title", "text"],
  mark: ["title", "text"],
  spacing: ["label", "title", "text", "names"],
  reversed: [],
};

/** Refuse words that no slide would show, so that nobody believes they are there. */
export function checkWords(words: Record<string, unknown> | undefined) {
  for (const [id, own] of Object.entries(words ?? {})) {
    if (!(slideNames as readonly string[]).includes(id))
      throw new LogoError(
        `"words" has no slide "${id}"; there are ${slideNames.join(", ")}.${nearest(id, slideNames)}`,
      );
    if (own === null) continue;
    const known = wordKeys[id as SlideName] ?? ["label", "title", "text"];
    if (!known.length) throw new LogoError(`The slide "${id}" shows no words`);
    if (typeof own === "string") continue;
    if (typeof own !== "object")
      throw new LogoError(`"words" for ${id} must be an object with title and text`);
    for (const key of Object.keys(own))
      if (!known.includes(key))
        throw new LogoError(`"words" for ${id} takes ${known.join(", ")}, not "${key}"`);
  }
}

type Options = {
  readonly look: string | undefined;
  readonly slides: readonly string[] | undefined;
  readonly client: string | undefined;
  readonly language: string | undefined;
  readonly accent: string | undefined;
  readonly words: Record<string, unknown> | undefined;
  readonly show: string | undefined;
  readonly font: string | undefined;
};

const W = 1920;
const H = 1080;
const margin = 120;
/** The right-hand stage that shows the drawing on most slides. */
const stage = { x: 760, y: 90, w: 1040, h: 900 };

export async function present(workspace: Workspace, name: string, logo: Logo, options: Options) {
  const look = looks.find((entry) => entry.id === (options.look ?? "gallery"))!;
  if (!look)
    throw new LogoError(
      `No look "${options.look}"; there are ${looks.map((l) => l.id).join(", ")}`,
    );
  const accent = options.accent ? readColor(options.accent, logo.spec, '"accent"') : null;
  const family = options.font && fontCatalog.find((face) => face.family === options.font)?.family;
  if (options.font && !family)
    throw new LogoError(
      `Slides can use ${[...new Set(fontCatalog.map((face) => face.family))].join(", ")}, not "${options.font}"`,
    );
  const heading = family ? { family, weight: 600 } : null;
  const dressed: Look = {
    ...look,
    palette: {
      ...look.palette,
      ...(accent ? { accent } : {}),
      muted: readable(look.palette.muted, look.palette),
    },
    // Read across a table, not at a desk: the small styles grow.
    styles: {
      ...look.styles,
      title: { ...larger(look.styles.title, 1.12), ...heading },
      body: larger(look.styles.body, 1.35),
      lead: { ...look.styles.lead, ...(heading ? { ...heading, italic: false } : {}) },
      label: larger(look.styles.label, 1.35),
      caption: larger(look.styles.caption, 1.45),
      measure: {
        ...larger(look.styles.measure, 1.5),
        family: look.styles.body.family ?? "Inter",
        tracking: 0,
      },
    },
  };
  const german = options.language === "de";
  const said: string[] = [];
  /** Drawings of another logo, which the slides of this one cannot hold as live marks. */
  const over = new Map<string, string>();
  const make = await slideMaker(logo, dressed, german, options, said, over);
  const left: string[] = [];
  const slides: DeckSlide[] = [];
  for (const id of slideNames) {
    if (options.show ? id !== options.show : options.slides?.length && !options.slides.includes(id))
      continue;
    const elements = await make(id);
    if (typeof elements === "string") left.push(`${id}: ${elements}`);
    else slides.push(elements);
  }
  if (!slides.length)
    throw new LogoError(`There is nothing to show${left.map((line) => `; ${line}`).join("")}`);
  const deck = applyLook(
    {
      id: "presentation",
      name: `${logo.spec.title} · ${look.name}`,
      unit: { value: baseUnit(logo), symbol: logo.unit ? unitSymbol(logo) : "u" },
      slides,
    },
    dressed,
  );
  const rendered = renderDeck(logo.document, deck);
  if (rendered.issues.length)
    throw new Error(
      `Slides point at nothing: ${rendered.issues.map((issue) => `${issue.slide}: ${issue.detail}`).join("; ")}`,
    );
  const finished = rendered.slides.map((slide) => ({
    ...slide,
    svg: slide.svg.replace(/<\/svg>\s*$/, `${over.get(slide.id) ?? ""}</svg>`),
  }));
  if (options.show)
    return {
      png: await toPng(finished[0]!.svg, 1280),
      lines: [`Slide ${options.show}, only as this picture; no file was written`, ...said],
    };
  await workspace.clear(name, "slides", /^\d\d-[a-z]+\.(svg|png)$/);
  const pages: RenderedImage[] = [];
  for (const [i, slide] of finished.entries()) {
    const file = `slides/${String(i + 1).padStart(2, "0")}-${slide.id}`;
    const { svg } = await embedSlideFonts(slide);
    await workspace.write(name, `${file}.svg`, svg);
    const page = await render(slide.svg, W);
    pages.push(page);
    await workspace.write(name, `${file}.png`, page.asPng());
  }
  await workspace.write(name, `${name}-presentation.pdf`, writePdf(pages, W, H));
  await workspace.writeProject(name, logo.document, deck);
  return {
    png: await overview(finished.map((slide) => slide.svg)),
    lines: [
      `${slides.length} slides: ${slides.map((slide) => slide.id).join(", ")}`,
      ...left.map((line) => `Left out ${line}`),
      ...said,
      `Folder ${name}/slides, PDF ${name}/${name}-presentation.pdf, Studio project ${name}/${name}.lshape.json`,
    ],
  };
}

/** Pages (SVG) as small pictures side by side. */
export async function overview(pages: readonly string[], columns = 3, ratio = H / W) {
  const across = Math.min(columns, pages.length);
  const w = Math.round(1560 / across);
  const h = Math.round(w * ratio);
  const gap = 12;
  const rows = Math.ceil(pages.length / across);
  const cells = await Promise.all(
    pages.map(async (page, i) => {
      const x = gap + (i % across) * (w + gap);
      const y = gap + Math.floor(i / across) * (h + gap);
      return `<image x="${x}" y="${y}" width="${w}" height="${h}" href="data:image/png;base64,${(await toPng(page, w)).toString("base64")}"/>`;
    }),
  );
  return toPng(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${gap + across * (w + gap)}" height="${gap + rows * (h + gap)}"><rect width="100%" height="100%" fill="#70757d"/>${cells.join("")}</svg>`,
  );
}

/** Small grey text must still read on paper and on a projector. */
const readable = (muted: string, { ink, paper }: { ink: string; paper: string }) => {
  let share = 0;
  while (share < 1 && contrast(mixed(muted, ink, share), paper) < 4.8) share += 0.05;
  return mixed(muted, ink, share);
};

const larger = (style: DeckTextStyle, k: number): DeckTextStyle => ({
  ...style,
  size: Math.round((style.size ?? 20) * k),
});

const unitSymbol = (logo: Logo) =>
  typeof logo.spec.unit === "string" && /^[a-zA-Z]\w{0,3}$/.test(logo.spec.unit)
    ? logo.spec.unit
    : "u";
/** What the numbers on the slides count: the logo's own unit, else its smallest circle. */
function baseUnit(logo: Logo) {
  const smallest = radiusFamilies(logo)[0]?.r;
  return (
    logo.unit ??
    smallest ??
    Math.max(logo.box.maxX - logo.box.minX, logo.box.maxY - logo.box.minY) / 10
  );
}

const viewOf = (box: Box, by = 0) => ({
  x: box.minX - by,
  y: box.minY - by,
  w: box.maxX - box.minX + 2 * by,
  h: box.maxY - box.minY + 2 * by,
});

async function slideMaker(
  logo: Logo,
  look: Look,
  german: boolean,
  options: Options,
  said: string[],
  over: Map<string, string>,
) {
  const t = (de: string, en: string) => (german ? de : en);
  const number = (value: number, digits = 2) => {
    const text = String(Number(value.toFixed(digits)));
    return german ? text.replace(".", ",") : text;
  };
  const { spec, box } = logo;
  const only = logo.fills.map((fill) => fill.id);
  const circles = usedCircles(logo);
  const base = baseUnit(logo);
  const symbol = logo.unit ? unitSymbol(logo) : "u";
  const width = box.maxX - box.minX;
  const height = box.maxY - box.minY;
  const size = Math.max(width, height);
  // A small corner radius is a finish, not a size of the construction.
  const families = radiusFamilies(logo).filter(
    ({ r, names }) => r > 0.05 * size || names.some((name) => name !== "corner"),
  );
  const words = (id: SlideName): Words => {
    const own = options.words?.[id];
    return typeof own === "string" ? { text: own } : ((own ?? {}) as Words);
  };

  const wrap = async (text: string, style: DeckTextStyle, limit: number) => {
    const font = await loadFont(
      style.family ?? "Inter",
      style.weight ?? 400,
      style.italic ?? false,
      "Slide text",
    );
    const cased = (line: string) => (style.upper ? line.toUpperCase() : line);
    const wide = (line: string) =>
      setText(font, cased(line), style.size ?? 20, style.tracking ?? 0).width;
    const lines = text.split("\n").flatMap((paragraph) => {
      const result: string[] = [];
      let line = "";
      for (const word of paragraph.split(" ")) {
        const next = line ? `${line} ${word}` : word;
        if (line && wide(next) > limit) {
          result.push(line);
          line = word;
        } else line = next;
      }
      return [...result, line];
    });
    return { text: lines.join("\n"), lines: lines.length, width: Math.max(...lines.map(wide)) };
  };
  /** Braces are the deck's tokens; words from the agent carry none. */
  const plain = (text: string) => text.replace(/[{}]/g, "");

  const strokeToGap = (ratio: number) => {
    if (Math.abs(ratio - 1) < 0.002)
      return t("Strich und Lücke sind gleich breit.", "Stroke and gap are equally wide.");
    const value = Math.max(ratio, 1 / ratio);
    const golden = isTrue(value, goldenRatio);
    const [from, to] =
      ratio > 1
        ? [t("Strich", "Stroke"), t("Lücke", "gap")]
        : [t("Lücke", "Gap"), t("Strich", "stroke")];
    return `${from} ${t("zu", "to")} ${to}: ${number(value, golden ? 3 : 2)} : 1.${golden ? t(" Das ist der goldene Schnitt.", " This is the golden ratio.") : ""}`;
  };

  /** Label, title and text at the left; returns the y below them. */
  const column = async (id: SlideName, label: string, title: string, text: string, limit = 560) => {
    const own = words(id);
    const styled = look.styles.title;
    const line = await wrap(plain(own.title ?? title), styled, Infinity);
    // A short title that just misses one line gets a little smaller instead of breaking.
    const reach = Math.max(limit, 620);
    const shrink = line.lines === 1 && line.width > reach ? reach / line.width : 1;
    const titleStyle =
      shrink < 1 && shrink >= 0.78
        ? { ...styled, size: Math.floor((styled.size ?? 60) * shrink) }
        : styled;
    const bodyStyle = look.styles.body;
    const heading = await wrap(plain(own.title ?? title), titleStyle, reach);
    const body = await wrap(
      plain(own.text ?? text),
      bodyStyle,
      limit > 1000 ? 860 : Math.min(limit, 500),
    );
    const titleLine = (titleStyle.size ?? 60) * (titleStyle.leading ?? 1.1);
    const bodyLine = (bodyStyle.size ?? 20) * (bodyStyle.leading ?? 1.5);
    const top = 200 + (titleStyle.size ?? 60) * 0.35;
    const bodyTop = top + (heading.lines - 1) * titleLine + 76;
    const elements: DeckElement[] = [
      {
        tool: "text",
        x: margin,
        y: 132,
        text: plain(own.label ?? label),
        font: { style: "label" },
      },
      {
        tool: "text",
        x: margin,
        y: top,
        text: heading.text,
        font: { style: "title", size: titleStyle.size ?? 60 },
      },
      ...(body.text
        ? [
            {
              tool: "text" as const,
              x: margin,
              y: bodyTop,
              text: body.text,
              font: { style: "body" },
            },
          ]
        : []),
    ];
    const below = bodyTop + (body.text ? body.lines * bodyLine : 0) + 40;
    const most = {
      sizes: 520,
      ratio: 520,
      spacing: 620,
      colour: 440,
      small: Math.max(400, 780 - (400 * height) / size),
      lockup: 460,
    };
    const room = (most as Partial<Record<SlideName, number>>)[id] ?? 1000;
    if (below > room)
      said.push(
        `Check: the words on "${id}" come ${Math.ceil(below - room)} px too close to the picture; shorten them`,
      );
    return { elements, below };
  };

  // The view that holds the mark and its circles; very large circles run out of the frame.
  const reach = joinBounds([
    box,
    ...circles.map(({ c, r }) => ({ minX: c.x - r, minY: c.y - r, maxX: c.x + r, maxY: c.y + r })),
  ])!;
  const reachSize = Math.max(reach.maxX - reach.minX, reach.maxY - reach.minY);
  // Very large circles run off the slide and fade out before the text.
  const whole = reachSize <= size * 2.4;
  const room = whole ? reachSize : size * 0.12;
  const buildBox: Box = {
    minX: Math.max(reach.minX, box.minX - room),
    minY: Math.max(reach.minY, box.minY - room),
    maxX: Math.min(reach.maxX, box.maxX + room),
    maxY: Math.min(reach.maxY, box.maxY + room),
  };
  const free = whole ? {} : { clip: false as const };
  const fade: DeckElement[] = whole
    ? []
    : [
        {
          tool: "box",
          x: 0,
          y: 0,
          w: stage.x + 60,
          h: H,
          paint: {
            type: "linear",
            angle: 90,
            stops: [
              { offset: 0, color: "paper", opacity: 1 },
              { offset: 0.8, color: "paper", opacity: 1 },
              { offset: 1, color: "paper", opacity: 0 },
            ],
          },
        },
      ];
  const tones = ["accent", "ink", mixed(look.palette.accent, look.palette.paper, 0.45), "muted"];
  const tone = (family: number) => tones[(families.length - 1 - family) % tones.length]!;
  const familyOf = (circle: UsedCircle) =>
    families.findIndex((family) => Math.abs(family.r / circle.r - 1) < 0.001);

  const drawnLines = logo.fills.flatMap((fill) =>
    fill.outline.flatMap((loop) =>
      loop.kind === "pieces" ? loop.pieces.filter((piece) => piece.kind === "line") : [],
    ),
  );
  // Straight edges of the used shapes, as far as the outline runs on them.
  const loopsUsed = usedLoops(logo);
  const straight = logo.shapes
    .filter((shape) => !["outline", "text", "area", "path", "grow"].includes(shape.kind))
    .flatMap((shape) => shape.loops)
    .filter(({ id, loop }) => loop.kind !== "circle" && loopsUsed.has(id))
    .flatMap(({ id, loop }) =>
      loop.kind === "pieces"
        ? loop.pieces.flatMap((piece, i) =>
            piece.kind === "line" && drawnLines.some((line) => along(piece, line, size * 1e-3))
              ? [i === 0 ? id : `${id}:${i}`]
              : [],
          )
        : [],
    );
  const axes = logo.shapes.filter((shape) => shape.axis).map((shape) => shape.name);

  const circleRows = (from: number): DeckElement[] =>
    [...families]
      .reverse()
      .slice(0, 6)
      .flatMap((family, i): DeckElement[] => {
        const y = from + i * 74;
        const count = family.names.length;
        const labels = [
          ...new Set(
            family.names.flatMap((name) =>
              name === "corner"
                ? [t("Eckradius", "corner")]
                : (circles.find((c) => c.name === name)?.label ?? []),
            ),
          ),
        ];
        return [
          {
            tool: "rule",
            x1: margin,
            y1: y - 38,
            x2: margin + 44,
            y2: y - 38,
            line: { paint: tone(families.length - 1 - i), width: 3 },
          },
          {
            tool: "text",
            x: margin,
            y,
            text: number(family.r / base),
            font: { style: "lead", italic: false, paint: "ink" },
          },
          {
            tool: "text",
            x: margin + 130,
            y,
            text: plain(
              labels.length === 1
                ? `${count > 1 ? `${count} × ` : ""}${labels[0]}`
                : labels.length && labels.length === count && count < 3
                  ? labels.join(" · ")
                  : count > 1
                    ? `${count} ${t("Kreise", "circles")}`
                    : "",
            ),
            font: { style: "body", paint: "muted" },
          },
        ];
      });
  const familyCircles = (on: string, width = 1.6): DeckElement[] =>
    families.flatMap((_, family): DeckElement[] => {
      const ids = circles
        .filter((circle) => familyOf(circle) === family)
        .map((circle) => circle.id);
      return ids.length
        ? [{ tool: "shapes", on, ids, line: { paint: tone(family), width }, ...free }]
        : [];
    });

  // Colours that read on the ground stay; the others turn to its ink.
  const kept = (ground: string) => {
    const colour = readsInColour(logo, ground);
    const parts = [
      ...(colour ? logo.fills : []),
      ...(logo.word && wordReads(logo, ground) ? [{ id: "word", paint: logo.word.paint }] : []),
    ];
    return Object.fromEntries(
      parts.flatMap(({ id: part, paint }) =>
        typeof paint === "string" && reads(paint, ground) ? [[part, { paint }]] : [],
      ),
    );
  };

  /** On a dark look the logo is shown as it is used on dark grounds, or it would sink into them. */
  const dark = luminance(look.palette.paper) < 0.2;
  const lit = (element: DeckElement): DeckElement =>
    element.tool === "mark" && element.paint === undefined
      ? { ...element, paint: "ink", parts: kept(look.palette.paper) }
      : element;

  /** A measured stroke or gap, drawn in the mark where it is, with its size beside it. */
  const across = ({ a, b, value }: { a: Point; b: Point; value: number }): DeckElement[] => {
    const k = Math.min((stage.w - 220) / width, (stage.h - 220) / height);
    const at = (p: Point) => ({
      x: stage.x + stage.w / 2 + (p.x - (box.minX + box.maxX) / 2) * k,
      y: stage.y + stage.h / 2 + (p.y - (box.minY + box.maxY) / 2) * k,
    });
    const [from, to] = [at(a), at(b)];
    const long = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    const u = { x: (to.x - from.x) / long, y: (to.y - from.y) / long };
    const tick = (p: Point): DeckElement => ({
      tool: "rule",
      x1: p.x - u.y * 13,
      y1: p.y + u.x * 13,
      x2: p.x + u.y * 13,
      y2: p.y - u.x * 13,
      line: { paint: "accent", width: 3 },
    });
    const text = `${number(value / base)} ${symbol}`;
    const w = text.length * 14;
    // Beside the line, on the side away from its direction.
    const side = Math.abs(u.x) > Math.abs(u.y) ? { x: 0, y: -40 } : { x: w / 2 + 28, y: 0 };
    const c = { x: (from.x + to.x) / 2 + side.x, y: (from.y + to.y) / 2 + side.y };
    return [
      {
        tool: "rule",
        x1: from.x,
        y1: from.y,
        x2: to.x,
        y2: to.y,
        line: { paint: "accent", width: 3 },
      },
      tick(from),
      tick(to),
      {
        tool: "text",
        x: c.x,
        y: c.y + 9,
        text,
        font: { style: "measure", align: "middle", paint: "accent" },
      },
    ];
  };

  /** Names beside the shapes, where neither lines nor other names come close. */
  const shapeNames = (): DeckElement[] => {
    if (!whole) return [];
    const view = viewOf(buildBox, size * 0.02);
    const k = Math.min(stage.w / view.w, stage.h / view.h);
    const at = (p: Point) => ({
      x: stage.x + stage.w / 2 + (p.x - view.x - view.w / 2) * k,
      y: stage.y + stage.h / 2 + (p.y - view.y - view.h / 2) * k,
    });
    const lines = [
      ...logo.fills.flatMap((fill) => fill.outline),
      ...circles.map(({ c, r }) => ({ kind: "circle" as const, c, r })),
    ].flatMap((loop) => {
      const points = sample(loop, 24).map(at);
      // Straight edges need points along them.
      return points.flatMap((p, i) => {
        const q = points[(i + 1) % points.length]!;
        const n = Math.max(1, Math.ceil(distance(p, q) / 12));
        return Array.from({ length: n }, (_, j) => ({
          x: p.x + ((q.x - p.x) * j) / n,
          y: p.y + ((q.y - p.y) * j) / n,
        }));
      });
    });
    type Spot = { edge: Point; out: Point };
    const round = (circle: UsedCircle): Spot[] =>
      Array.from({ length: 48 }, (_, i) => {
        const out = { x: Math.cos((i * Math.PI) / 24), y: Math.sin((i * Math.PI) / 24) };
        const c = at(circle.c);
        return {
          edge: { x: c.x + out.x * circle.r * k, y: c.y + out.y * circle.r * k },
          out,
        };
      });
    // Straight shapes are named beside the edges the mark keeps of them.
    const straightSpots = (shape: Shape): Spot[] =>
      shape.loops.flatMap(({ loop }) =>
        loop.kind !== "pieces"
          ? []
          : loop.pieces.flatMap((piece) =>
              piece.kind !== "line"
                ? []
                : drawnLines
                    .filter((line) => along(piece, line, size * 1e-3))
                    .flatMap((line) => {
                      const [a, b] = [at(line.a), at(line.b)];
                      const long = distance(a, b) || 1;
                      const n = { x: (b.y - a.y) / long, y: (a.x - b.x) / long };
                      return [0.25, 0.5, 0.75].flatMap((t) =>
                        [1, -1].map((side) => ({
                          edge: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t },
                          out: { x: n.x * side, y: n.y * side },
                        })),
                      );
                    }),
            ),
      );
    // An area is named at the paint it became, not at the shapes it was made from.
    const areaSpots = (shape: Shape): Spot[] => {
      const i = spec.mark.findIndex((fill) => fill.area.trim() === shape.name);
      return (logo.fills[i]?.outline ?? []).flatMap((loop) => {
        const points = sample(loop, 12);
        return points.flatMap((p, j) => {
          const [a, b] = [at(p), at(points[(j + 1) % points.length]!)];
          const long = distance(a, b);
          if (long < 1) return [];
          const n = { x: (b.y - a.y) / long, y: (a.x - b.x) / long };
          return [1, -1].map((side) => ({
            edge: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
            out: { x: n.x * side, y: n.y * side },
          }));
        });
      });
    };
    const wanted = new Map<string, Spot[]>();
    for (const circle of circles)
      if (circle.label)
        wanted.set(circle.label, [...(wanted.get(circle.label) ?? []), ...round(circle)]);
    for (const shape of logo.shapes)
      if (shape.label && !wanted.has(shape.label)) {
        const spots = shape.kind === "area" ? areaSpots(shape) : straightSpots(shape);
        if (spots.length) wanted.set(shape.label, spots);
      }
    const taken: { x: number; y: number; half: number }[] = [];
    return [...wanted].slice(0, 7).flatMap(([name, spots]): DeckElement[] => {
      const half = Math.max(20, name.length * 5.6);
      const places = spots.flatMap(({ edge, out }) =>
        [26, 52].map((far) => {
          const p = {
            x: edge.x + out.x * (far + half * Math.abs(out.x)),
            y: edge.y + out.y * (far + 10 * Math.abs(out.y)),
          };
          const inside =
            p.x - half > stage.x - 60 && p.x + half < W - 40 && p.y > 50 && p.y < H - 40;
          const near = (q: Point) =>
            Math.hypot(
              Math.max(0, Math.abs(q.x - p.x) - half),
              Math.max(0, Math.abs(q.y - p.y) - 11),
            );
          const clear = Math.min(
            24,
            ...lines.map(near),
            ...taken.map((other) => near(other) - (Math.abs(other.y - p.y) < 26 ? other.half : 0)),
          );
          return { p, edge, out, far, room: inside ? clear - far / 20 : -99 };
        }),
      );
      const best = places.reduce((a, b) => (b.room > a.room + 0.5 ? b : a), places[0]!);
      if (best.room < 5) return [];
      taken.push({ ...best.p, half });
      const { edge, out, far, p } = best;
      return [
        {
          tool: "rule",
          x1: edge.x,
          y1: edge.y,
          x2: edge.x + out.x * (far - 8),
          y2: edge.y + out.y * (far - 8),
          line: { paint: "accent", width: 1.3 },
        },
        {
          tool: "text",
          x: p.x,
          y: p.y + 7,
          text: plain(name),
          font: { style: "body", size: 20, align: "middle", paint: "accent" },
        },
      ];
    });
  };
  /** What dots and rings on the outline mean, as far as this mark has them. */
  const jointKey = (y: number): DeckElement[] => {
    if (edgeCount(logo) > 60) return [];
    const turns = logo.fills.flatMap((fill) =>
      fill.outline.flatMap((loop) =>
        loop.kind === "pieces" && loop.pieces.length > 1
          ? loop.pieces.flatMap((piece, i) => {
              const before = loop.pieces.at(i - 1)!;
              const turn = Math.abs(cross(tangent(before, 1), tangent(piece, 0)));
              return piece.kind === "line" && before.kind === "line" && turn < 1e-4 ? [] : [turn];
            })
          : [],
      ),
    );
    return [
      {
        has: turns.some((turn) => turn < 0.02),
        text: t("weicher Übergang", "smooth joint"),
        paint: "ink",
      },
      { has: turns.some((turn) => turn >= 0.02), text: t("Ecke", "corner"), paint: undefined },
    ]
      .filter(({ has }) => has)
      .flatMap(({ text, paint }, i): DeckElement[] => [
        {
          tool: "box",
          x: margin,
          y: y + i * 38 - 12,
          w: 13,
          h: 13,
          radius: 6.5,
          ...(paint ? { paint } : {}),
          line: { paint: "ink", width: 1.25 },
        },
        { tool: "text", x: margin + 32, y: y + i * 38, text, font: { style: "caption" } },
      ]);
  };

  const slide = async (id: SlideName): Promise<DeckSlide | string> => {
    switch (id) {
      case "cover": {
        const own = words(id);
        const lockup = logo.word !== null;
        const title = await wrap(plain(own.title ?? spec.title), look.styles.title, 1100);
        return {
          id,
          name: t("Titel", "Cover"),
          elements: [
            {
              tool: "mark",
              id: "m",
              frame: { x: 460, y: 230, w: 1000, h: 480 },
              ...(lockup ? {} : { only }),
            },
            {
              tool: "rule",
              x1: margin,
              y1: 900,
              x2: W - margin,
              y2: 900,
              line: { paint: "line", width: 1 },
            },
            {
              tool: "text",
              x: margin,
              y: 962,
              text: title.text.split("\n")[0]!,
              font: { style: "lead" },
            },
            {
              tool: "text",
              x: W - margin,
              y: 962,
              text: plain(
                [
                  options.client !== spec.title ? options.client : undefined,
                  own.text ?? t("Logo-Präsentation", "Logo presentation"),
                ]
                  .filter(Boolean)
                  .join(" · "),
              ),
              font: { style: "body", paint: "muted", align: "end" },
            },
          ],
        };
      }
      case "mark": {
        const own = words(id);
        const text = own.title ?? own.text ?? spec.idea;
        const more =
          own.title && own.text ? await wrap(plain(own.text), look.styles.body, 900) : null;
        const lead = text ? await wrap(plain(text), look.styles.lead, 1100) : null;
        const line = (look.styles.lead.size ?? 30) * (look.styles.lead.leading ?? 1.3);
        return {
          id,
          name: t("Zeichen", "Mark"),
          elements: [
            { tool: "mark", id: "m", frame: { x: 560, y: 150, w: 800, h: lead ? 600 : 780 }, only },
            ...(lead
              ? [
                  {
                    tool: "text" as const,
                    x: W / 2,
                    y: (more ? 850 : 900) - ((lead.lines - 1) * line) / 2,
                    text: lead.text,
                    font: {
                      style: "lead",
                      ...(more ? { size: 40 } : {}),
                      align: "middle" as const,
                    },
                  },
                ]
              : []),
            ...(more
              ? [
                  {
                    tool: "text" as const,
                    x: W / 2,
                    y: 912 + ((lead!.lines - 1) * line) / 2,
                    text: more.text,
                    font: { style: "body", align: "middle" as const },
                  },
                ]
              : []),
          ],
        };
      }
      case "construction": {
        if (!circles.length && !straight.length) return "the mark has no construction to show";
        const n = circles.length;
        const { elements } = await column(
          id,
          t("Konstruktion", "Construction"),
          n
            ? t(
                `${n === 1 ? "Ein Kreis" : `${n} Kreise`}`,
                `${n === 1 ? "One circle" : `${n} circles`}`,
              )
            : t("Gerade Linien", "Straight lines"),
          n
            ? straight.length
              ? t(
                  "Alle Rundungen laufen auf diesen Kreisen.",
                  "Every curve runs on one of these circles.",
                )
              : t("Die Kontur läuft auf diesen Kreisen.", "The outline runs on these circles.")
            : t("Alle Kanten folgen exakten Formen.", "Every edge follows an exact shape."),
        );
        return {
          id,
          name: t("Konstruktion", "Construction"),
          elements: [
            {
              tool: "mark",
              id: "m",
              frame: stage,
              view: viewOf(buildBox, size * 0.02),
              only,
              opacity: 0.13,
              paint: "ink",
            },
            ...(axes.length
              ? [
                  {
                    tool: "shapes" as const,
                    on: "m",
                    ids: axes,
                    line: { paint: "muted", width: 1, dash: "dashdot" as const },
                  },
                ]
              : []),
            ...(straight.length
              ? [
                  {
                    tool: "shapes" as const,
                    on: "m",
                    ids: straight,
                    line: { paint: tones[2]!, width: 1.2 },
                  },
                ]
              : []),
            ...(n
              ? [
                  {
                    tool: "shapes" as const,
                    on: "m",
                    ids: circles.map((circle) => circle.id),
                    line: { paint: "accent", width: 1.3 },
                    centers: { size: 3, paint: "accent" },
                    ...free,
                  },
                ]
              : []),
            ...fade,
            {
              tool: "edges",
              on: "m",
              parts: only,
              line: { paint: "ink", width: 2.6 },
              ...(edgeCount(logo) <= 60 ? { joins: { size: 5, paint: "ink" } } : {}),
            },
            ...shapeNames(),
            ...jointKey(900),
            ...elements,
          ],
        };
      }
      case "sizes": {
        if (!circles.length) return "the mark has no circles";
        if (families.length < 2) return "all circles have one size";
        if (families.length > manySizes)
          return `${families.length} sizes are a gradation, not a set to compare`;
        const k = families.length;
        const total = circles.length;
        const { elements, below } = await column(
          id,
          t("Größen", "Sizes"),
          t(`${total} Kreise, ${k} Größen`, `${total} circles, ${k} sizes`),
          logo.unit
            ? t(
                `Radien in ${symbol}. Ein ${symbol} ist die Einheit des Zeichens.`,
                `Radii in ${symbol}, the unit of the mark.`,
              )
            : t(
                "Radien als Vielfaches des kleinsten Kreises.",
                "Radii as multiples of the smallest circle.",
              ),
        );
        return {
          id,
          name: t("Größen", "Sizes"),
          elements: [
            {
              tool: "mark",
              id: "m",
              frame: stage,
              view: viewOf(buildBox, size * 0.02),
              only,
              opacity: 0.1,
              paint: "ink",
            },
            { tool: "edges", on: "m", parts: only, line: { paint: "muted", width: 1.2 } },
            ...familyCircles("m", 2.6),
            ...fade,
            ...elements,
            ...circleRows(Math.max(below + 50, 460)),
          ],
        };
      }
      case "ratio":
        return ratioSlide();
      case "grid": {
        if (!logo.unit) return 'set "unit" in the description, so that the grid counts something';
        const w = width / base;
        const h = height / base;
        if ([w, h].some((n) => Math.abs(n * 2 - Math.round(n * 2)) > 0.02))
          return `the mark is ${number(w)} x ${number(h)} units, so it does not sit on a grid of them`;
        const step = niceStep(Math.max(w, h));
        const { elements } = await column(
          id,
          t("Raster", "Grid"),
          `${number(w)} × ${number(h)} ${symbol}`,
          t(
            `Ein Feld ist ${step === 1 ? `ein ${symbol}` : `${number(step)} ${symbol}`} breit.`,
            `One cell is ${number(step)} ${symbol} wide.`,
          ),
        );
        return {
          id,
          name: t("Raster", "Grid"),
          elements: [
            { tool: "mark", id: "m", frame: stage, pad: 130, only, opacity: 0.16, paint: "ink" },
            {
              tool: "grid",
              on: "m",
              step,
              origin: {
                x: gridStart(logo, "x"),
                y: gridStart(logo, "y"),
              },
              line: { paint: mixed(look.palette.ink, look.palette.paper, 0.7), width: 1 },
            },
            { tool: "edges", on: "m", parts: only, line: { paint: "ink", width: 2.4 } },
            ...dimensions("m", (value) => `${number(value / base)} ${symbol}`),
            ...elements,
          ],
        };
      }
      case "spacing": {
        const found = spacings(logo);
        if (!found.length)
          return "no stroke or gap comes back in the outline (no gap has the same width in two places)";
        const { elements, below } = await column(
          id,
          t("Abstände", "Spacing"),
          found.every((entry) => entry.gap)
            ? t("Die Lücke", "The gap")
            : found.every((entry) => !entry.gap)
              ? t("Die Strichstärke", "The weight")
              : t("Stärke und Lücke", "Weight and gap"),
          found.length === 2 && found[0]!.gap !== found[1]!.gap
            ? strokeToGap(found[0]!.value / found[1]!.value)
            : found.length === 1
              ? t(
                  `${found[0]!.gap ? "Die Lücke" : "Der Strich"} ist ${number(found[0]!.value / base)} ${symbol} breit.`,
                  `The ${found[0]!.gap ? "gap" : "stroke"} is ${number(found[0]!.value / base)} ${symbol} wide.`,
                )
              : t("Diese Maße sind im Zeichen gesetzt.", "These measures are set in the mark."),
        );
        return {
          id,
          name: t("Abstände", "Spacing"),
          elements: [
            { tool: "mark", id: "m", frame: stage, pad: 110, only, opacity: 0.22 },
            ...found.slice(0, 5).flatMap(across),
            ...elements,
            ...found.slice(0, 5).flatMap((entry, i): DeckElement[] => {
              const name = words(id).names?.[i];
              const y = Math.max(below + 50, 460) + i * 74;
              return [
                {
                  tool: "text",
                  x: margin,
                  y,
                  text: `${number(entry.value / base)} ${symbol}`,
                  font: { style: "lead", italic: false, paint: "ink" },
                },
                {
                  tool: "text",
                  x: margin + 170,
                  y,
                  text: plain(
                    typeof name === "string"
                      ? name
                      : [
                          entry.gap ? t("Lücke", "gap") : t("Stärke", "weight"),
                          ...entry.names.slice(0, 2),
                        ].join(" · "),
                  ),
                  font: { style: "body", paint: "muted" },
                },
              ];
            }),
          ],
        };
      }
      case "lockup": {
        const { word } = logo;
        if (!word) return "there is no wordmark";
        const full = fullBox(logo);
        const { elements, below } = await column(
          id,
          t("Logo", "Lockup"),
          t("Zeichen und Name", "Mark and name"),
          t(
            `Ein Großbuchstabe ist ${number(word.capHeight / base)} ${symbol} hoch, das Zeichen ${number(height / base)} ${symbol}.`,
            `A capital is ${number(word.capHeight / base)} ${symbol} high, the mark ${number(height / base)} ${symbol}.`,
          ),
          1200,
        );
        const mark = (n: number) => number(n / base);
        const right = word.place === "right";
        return {
          id,
          name: t("Wortmarke", "Wordmark"),
          elements: [
            {
              tool: "mark",
              id: "m",
              frame: { x: 260, y: Math.max(400, below), w: 1400, h: 960 - Math.max(400, below) },
              pad: 60,
            },
            ...(right
              ? ([
                  measure(
                    "m",
                    { x: box.maxX, y: full.maxY },
                    { x: word.box.minX, y: full.maxY },
                    "x",
                    -46,
                    `${mark(word.box.minX - box.maxX)} ${symbol}`,
                  ),
                  measure(
                    "m",
                    { x: full.maxX, y: word.baseline - word.capHeight },
                    { x: full.maxX, y: word.baseline },
                    "y",
                    46,
                    `${mark(word.capHeight)} ${symbol}`,
                  ),
                  measure(
                    "m",
                    { x: full.minX, y: box.minY },
                    { x: full.minX, y: box.maxY },
                    "y",
                    -46,
                    `${mark(height)} ${symbol}`,
                  ),
                ] satisfies DeckElement[])
              : ([
                  measure(
                    "m",
                    { x: full.maxX, y: box.maxY },
                    { x: full.maxX, y: word.baseline - word.capHeight },
                    "y",
                    46,
                    `${mark(word.gap)} ${symbol}`,
                  ),
                  measure(
                    "m",
                    { x: full.minX, y: word.baseline - word.capHeight },
                    { x: full.minX, y: word.baseline },
                    "y",
                    -46,
                    `${mark(word.capHeight)} ${symbol}`,
                  ),
                ] satisfies DeckElement[])),
            ...elements,
          ],
        };
      }
      case "clearspace": {
        const full = fullBox(logo);
        const by = logo.word
          ? logo.word.capHeight
          : Math.max(0.5, Math.round((size / 4 / base) * 2) / 2) * base;
        const units = by / base;
        const { elements } = await column(
          id,
          t("Schutzraum", "Clear space"),
          t("Rundum frei", "Room on every side"),
          logo.word
            ? t(
                `Auf jeder Seite bleibt die Höhe eines Großbuchstabens frei: ${number(units)} ${symbol}.`,
                `Keep the height of a capital letter free on every side: ${number(units)} ${symbol}.`,
              )
            : t(
                `Auf jeder Seite bleibt rund ein Viertel der Größe frei: ${number(units)} ${symbol}.`,
                `Keep about a quarter of the size free on every side: ${number(units)} ${symbol}.`,
              ),
        );
        return {
          id,
          name: t("Schutzraum", "Clear space"),
          elements: [
            { tool: "mark", id: "m", frame: stage, view: viewOf(full, by * 1.12) },
            {
              tool: "zone",
              on: "m",
              by: units,
              hatch: true,
              line: { paint: "accent", width: 1.2 },
              opacity: 0.6,
            },
            measure(
              "m",
              { x: full.maxX, y: full.maxY + by },
              { x: full.maxX + by, y: full.maxY + by },
              "x",
              -34,
              `${number(units)} ${symbol}`,
            ),
            ...elements,
          ],
        };
      }
      case "colour": {
        const own = paintsOf(logo);
        const colours = own.length
          ? [...own]
          : [
              { hex: "#111111", name: t("Schwarz", "Black") },
              { hex: "#ffffff", name: t("Weiß", "White") },
            ];
        if (own.length === 1) colours.push({ hex: "#ffffff", name: t("Weiß", "White") });
        const main = mainColour(logo);
        colours.sort((a, b) => Number(b.hex === main) - Number(a.hex === main));
        const { elements, below } = await column(
          id,
          t("Farbe", "Colour"),
          !own.length || (own.length === 1 && contrast(own[0]!.hex, "#111111") < 1.5)
            ? t("Schwarz und Weiß", "Black and white")
            : own.length > 1
              ? t(`${own.length} Farben`, `${own.length} colours`)
              : t("Eine Farbe", "One colour"),
          "",
          1400,
        );
        const gap = 24;
        // The main colour leads; the others stand beside it as the smaller part they are.
        const free = W - 2 * margin - gap * (colours.length - 1);
        const lead =
          colours.length > 1 && colours.length < 5 ? free * 0.618 : free / colours.length;
        const rest = colours.length > 1 ? (free - lead) / (colours.length - 1) : 0;
        const y = Math.max(330, below);
        const h = 890 - y;
        return {
          id,
          name: t("Farbe", "Colour"),
          elements: [
            ...elements,
            ...colours.flatMap((colour, i): DeckElement[] => {
              const wide = i ? rest : lead;
              const x = margin + (i ? lead + gap + (i - 1) * (rest + gap) : 0);
              const field = Math.min(280, wide - 80, h - 200);
              const ink = luminance(colour.hex) > 0.4 ? "#111111" : "#ffffff";
              return [
                {
                  tool: "box",
                  x,
                  y,
                  w: wide,
                  h,
                  paint: colour.hex,
                  line: { paint: "line", width: 1 },
                },
                {
                  tool: "mark",
                  id: `c${i}`,
                  // As wide as the mark, so that its edge stands over the edge of the text.
                  frame: {
                    x: x + 40,
                    y: y + 48,
                    w: (field * width) / size,
                    h: (field * height) / size,
                  },
                  only,
                  paint: ink,
                  parts: kept(colour.hex),
                },
                {
                  tool: "text",
                  x: x + 40,
                  y: 820,
                  text: colour.hex.toUpperCase(),
                  font: { style: "body", size: 32, weight: 600, paint: ink },
                },
                {
                  tool: "text",
                  x: x + 40,
                  y: 854,
                  text: `RGB ${rgb(colour.hex).join(" ")}${wide > 400 && colour.hex !== "#ffffff" ? ` · ${t("Kontrast auf Weiß", "contrast on white")} ${number(contrast(colour.hex, "#ffffff"), 1)} : 1` : ""}`,
                  font: { style: "caption", paint: ink },
                },
                ...(colour.name
                  ? [
                      {
                        tool: "text" as const,
                        x,
                        y: 930,
                        text: plain(colour.name.charAt(0).toUpperCase() + colour.name.slice(1)),
                        font: { style: "caption" },
                      },
                    ]
                  : []),
              ];
            }),
          ],
        };
      }
      case "small": {
        const least = clearFrom(logo);
        const { elements } = await column(
          id,
          t("Kleine Größen", "Small sizes"),
          t("Vom Schild bis zum Tab", "From sign to browser tab"),
          logo.small
            ? t(
                `Unter ${smallUpTo} px steht eine eigene Zeichnung, die klein klarer bleibt.`,
                `Below ${smallUpTo} px a drawing of its own stands in that stays clear when small.`,
              )
            : least && least > 16
              ? t(
                  `Ab ${least} px ist jede Linie und Lücke mindestens 1 Pixel breit.`,
                  `From ${least} px up, every line and gap is at least one pixel wide.`,
                )
              : least
                ? t(
                    "Auch bei 16 px ist jede Linie und Lücke mindestens 1 Pixel breit.",
                    "Even at 16 px every line and gap is at least one pixel wide.",
                  )
                : "",
          1400,
        );
        const sizes = [400, 220, 128, 64, 32, 16];
        const share = width / size;
        const space =
          (W - 2 * margin - sizes.reduce((sum, px) => sum + px * share, 0)) / (sizes.length - 1);
        let x = margin;
        const row = sizes.flatMap((px): DeckElement[] => {
          const at = x;
          x += px * share + space;
          const stand = logo.small && px <= smallUpTo;
          if (stand)
            over.set(
              id,
              `${over.get(id) ?? ""}${placed(logo, { x: at, y: 800 - px, w: (px * width) / size, h: px }, look.palette.ink, { word: false, ...(dark ? { ground: look.palette.paper } : {}) })}`,
            );
          return [
            ...(stand
              ? []
              : ([
                  {
                    tool: "mark",
                    id: `s${px}`,
                    frame: { x: at, y: 800 - px, w: (px * width) / size, h: px },
                    only,
                  },
                ] satisfies DeckElement[])),
            {
              tool: "text",
              x: Math.min(at + (px * width) / size / 2, W - margin - 36),
              y: 866,
              text: `${px} px`,
              font: { style: "caption", align: "middle" },
            },
          ];
        });
        return { id, name: t("Kleine Größen", "Small sizes"), elements: [...elements, ...row] };
      }
      case "reversed": {
        const half = W / 2;
        const black = "#111111";
        const main = mainColour(logo) ?? "#ffffff";
        // A black logo shows on black and on white; its own colour would be the same field twice.
        const colour = contrast(main, black) < 1.5 ? "#ffffff" : main;
        const on = luminance(colour) > 0.4 ? black : "#ffffff";
        const all = logo.word ? {} : { only };
        return {
          id,
          name: t("Auf Flächen", "On surfaces"),
          elements: [
            { tool: "box", x: 0, y: 0, w: half, h: H, paint: black },
            { tool: "box", x: half, y: 0, w: half, h: H, paint: colour },
            {
              tool: "mark",
              id: "a",
              frame: { x: 170, y: 290, w: half - 340, h: 500 },
              paint: "#ffffff",
              parts: kept(black),
              ...all,
            },
            {
              tool: "mark",
              id: "b",
              frame: { x: half + 170, y: 290, w: half - 340, h: 500 },
              paint: on,
              parts: kept(colour),
              ...all,
            },
          ],
        };
      }
    }
  };
  return async (id: SlideName) => {
    const made = await slide(id);
    return typeof made === "string" || !dark ? made : { ...made, elements: made.elements.map(lit) };
  };

  function measure(
    on: string,
    from: { x: number; y: number },
    to: { x: number; y: number },
    axis: "x" | "y",
    offset: number,
    text: string,
  ): DeckElement {
    return {
      tool: "measure",
      on,
      kind: "distance",
      from,
      to,
      axis,
      offset,
      text,
      ends: "tick",
      at: "middle",
      line: { paint: "accent", width: 1.3 },
      font: { style: "measure" },
    };
  }
  function dimensions(on: string, text: (value: number) => string): DeckElement[] {
    return [
      measure(
        on,
        { x: box.minX, y: box.maxY },
        { x: box.maxX, y: box.maxY },
        "x",
        -60,
        text(width),
      ),
      measure(
        on,
        { x: box.maxX, y: box.minY },
        { x: box.maxX, y: box.maxY },
        "y",
        60,
        text(height),
      ),
    ];
  }

  /** The golden angle, on the last circles of the mark and as a divided circle. */
  async function angleSlide(spiral: readonly UsedCircle[]): Promise<DeckSlide> {
    const degrees = (value: number) => `${number(value, 1)}°`;
    const rest = 360 - goldenAngle;
    const { elements, below } = await column(
      "ratio",
      t("Goldener Winkel", "Golden angle"),
      degrees(goldenAngle),
      t(
        `Jeder Kreis sitzt ${degrees(goldenAngle)} weiter als der vorige. Dieser Winkel teilt den Vollkreis im goldenen Schnitt.`,
        `Each circle sits ${degrees(goldenAngle)} after the last. This angle divides the full circle by the golden ratio.`,
      ),
      520,
    );
    const k = Math.min((stage.w - 220) / width, (stage.h - 220) / height);
    const at = (p: Point) => ({
      x: stage.x + stage.w / 2 + (p.x - (box.minX + box.maxX) / 2) * k,
      y: stage.y + stage.h / 2 + (p.y - (box.minY + box.maxY) / 2) * k,
    });
    const rule = (a: Point, b: Point, paint: string, wide = 3): DeckElement => ({
      tool: "rule",
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y,
      line: { paint, width: wide },
    });
    const arc = (c: Point, r: number, from: number, by: number, paint: string) =>
      Array.from({ length: 60 }, (_, i) =>
        rule(
          onCircle(c, r, from + (by * i) / 60),
          onCircle(c, r, from + (by * (i + 1.15)) / 60),
          paint,
        ),
      );
    const text = (p: Point, words: string, paint: string): DeckElement => ({
      tool: "text",
      x: p.x,
      y: p.y + 9,
      text: words,
      font: { style: "lead", align: "middle", paint },
    });
    const [first, second] = spiral.slice(-2) as [UsedCircle, UsedCircle];
    const angle = (p: Point) => Math.atan2(p.y, p.x);
    const way = Math.sign(Math.sin(angle(second.c) - angle(first.c)));
    const turn = (way * goldenAngle * Math.PI) / 180;
    const zero = at({ x: 0, y: 0 });
    const start = angle(first.c);
    const r = 150;
    const c = { x: margin + r, y: Math.max(below + 60 + r, 640) };
    return {
      id: "ratio",
      name: t("Goldener Winkel", "Golden angle"),
      elements: [
        { tool: "mark", id: "m", frame: stage, pad: 110, only, opacity: 0.22 },
        rule(zero, at(first.c), "accent"),
        rule(zero, at(second.c), "accent"),
        ...arc(zero, 0.3 * size * k, start, turn, "accent"),
        ...arc(c, r, start, turn, "accent"),
        ...arc(c, r, start + turn, way * 2 * Math.PI - turn, "ink"),
        rule(c, onCircle(c, r, start), "ink", 2),
        rule(c, onCircle(c, r, start + turn), "ink", 2),
        text(onCircle(c, r * 0.55, start + turn / 2), degrees(goldenAngle), "accent"),
        text(onCircle(c, r * 0.5, start + turn / 2 + Math.PI), degrees(rest), "ink"),
        {
          tool: "text",
          x: margin,
          y: c.y + r + 60,
          text: `${number(rest, 1)} : ${number(goldenAngle, 1)} = ${number(rest / goldenAngle, 3)}`,
          font: { style: "caption" },
        },
        ...elements,
      ],
    };
  }

  async function ratioSlide(): Promise<DeckSlide | string> {
    const spiral = goldenSpiral(logo);
    if (spiral.length) return angleSlide(spiral);
    // The largest sizes of the run; a third one shows more of the system.
    const [large, small, third = null] = goldenRun(families.map(({ r }) => r))
      .map((r) => families.find((family) => family.r === r)!)
      .reverse();
    const golden =
      large && small
        ? { small, large, value: large.r / small.r, off: large.r / small.r / goldenRatio - 1 }
        : undefined;
    const row = fibonacciSizes(families);
    const whole = wholeSizes(families, base);
    // Small numbers read as a series; from large ones a clear pair says more.
    const clear = row !== null || (whole !== null && whole.at(-1)! <= 13);
    const pairs = golden ?? (clear ? undefined : (wholePair(logo) ?? undefined));
    if (pairs) {
      const { small, large, value, off } = pairs;
      const pick = (r: number) =>
        circles.filter((circle) => Math.abs(circle.r / r - 1) < 0.001).map((c) => c.id);
      const labelOf = (names: readonly string[]) =>
        circles.find((c) => names.includes(c.name) && c.label)?.label ?? null;
      const [from, to] = [labelOf(large.names), labelOf(small.names)];
      const last = third && labelOf(third.names);
      const pair =
        from && to && last
          ? t(`${from} zu ${to} wie ${to} zu ${last}.`, `${from} to ${to} as ${to} to ${last}.`)
          : from && to
            ? t(`${from} zu ${to}.`, `${from} to ${to}.`)
            : t("Großer zu kleinem Kreis.", "Large to small circle.");
      const exact = Math.abs(off) < 0.0005;
      const { elements, below } = await column(
        "ratio",
        golden ? t("Goldener Schnitt", "Golden ratio") : t("Verhältnis", "Ratio"),
        `1 : ${number(value, 3)}`,
        !golden
          ? `${pair} ${t(`Der große Radius ist genau das ${value}-Fache des kleinen.`, `The large radius is exactly ${value} times the small one.`)}`
          : t(
              `${pair} ${exact ? "Das ist der goldene Schnitt." : `Der goldene Schnitt ist 1 : 1,618. Abweichung ${number(Math.abs(off) * 100, 2)} %.`}`,
              `${pair} ${exact ? "This is the golden ratio." : `The golden ratio is 1 : 1.618. Off by ${number(Math.abs(off) * 100, 2)} %.`}`,
            ),
        520,
      );
      // Both circles on one line above the segment a + b, which the larger divides in the same way.
      const ground = 780;
      const k = Math.min(
        560 / (2 * (large.r + small.r + (third?.r ?? 0))),
        (ground - below) / (2 * large.r),
      );
      const a = 2 * large.r * k;
      const b = 2 * small.r * k;
      const c = third ? 2 * third.r * k : 0;
      const x = margin;
      const named = Boolean(from && to && (!third || last));
      // Names that are too long for their circle stand in the list below instead.
      const key = (letter: string, name: string | null) =>
        named ? `${letter} = ${plain(name!)}` : "";
      return {
        id: "ratio",
        name: golden ? t("Goldener Schnitt", "Golden ratio") : t("Verhältnis", "Ratio"),
        elements: [
          {
            tool: "mark",
            id: "m",
            frame: { x: 860, y: 120, w: 940, h: 840 },
            view: viewOf(buildBox, size * 0.02),
            only,
            opacity: 0.12,
            paint: "ink",
          },
          { tool: "edges", on: "m", parts: only, line: { paint: "ink", width: 1.4 } },
          ...(pick(large.r).length
            ? [
                {
                  tool: "shapes" as const,
                  on: "m",
                  ids: pick(large.r),
                  line: { paint: "accent", width: 2.6 },
                  ...free,
                },
              ]
            : []),
          ...(pick(small.r).length
            ? [
                {
                  tool: "shapes" as const,
                  on: "m",
                  ids: pick(small.r),
                  line: { paint: "ink", width: 2.6 },
                  ...free,
                },
              ]
            : []),
          ...(third && pick(third.r).length
            ? [
                {
                  tool: "shapes" as const,
                  on: "m",
                  ids: pick(third.r),
                  line: { paint: "muted", width: 2.6 },
                  ...free,
                },
              ]
            : []),
          ...fade,
          ...elements,
          {
            tool: "box",
            x,
            y: ground - a,
            w: a,
            h: a,
            radius: a / 2,
            line: { paint: "accent", width: 2.6 },
            paint: {
              type: "linear",
              angle: 0,
              stops: [
                { offset: 0, color: "accent", opacity: 0.1 },
                { offset: 1, color: "accent", opacity: 0.1 },
              ],
            },
          },
          {
            tool: "box",
            x: x + a,
            y: ground - b,
            w: b,
            h: b,
            radius: b / 2,
            line: { paint: "ink", width: 2.6 },
            paint: {
              type: "linear",
              angle: 0,
              stops: [
                { offset: 0, color: "ink", opacity: 0.06 },
                { offset: 1, color: "ink", opacity: 0.06 },
              ],
            },
          },
          {
            tool: "text",
            x: x + a / 2,
            y: ground - a / 2 + 8,
            text: number(value, 3),
            font: { style: "lead", align: "middle", paint: "accent" },
          },
          {
            tool: "text",
            x: x + a + b / 2,
            y: ground - b / 2 + 8,
            text: "1",
            font: { style: "lead", align: "middle", paint: "ink" },
          },
          {
            tool: "rule",
            x1: x,
            y1: ground + 34,
            x2: x + a - 3,
            y2: ground + 34,
            line: { paint: "accent", width: 5 },
          },
          {
            tool: "rule",
            x1: x + a + 3,
            y1: ground + 34,
            x2: x + a + b - (third ? 3 : 0),
            y2: ground + 34,
            line: { paint: "ink", width: 5 },
          },
          {
            tool: "rule",
            x1: x,
            y1: ground + 62,
            x2: x + a + b + c,
            y2: ground + 62,
            line: { paint: "muted", width: 1 },
          },
          {
            tool: "text",
            x: x + a / 2,
            y: ground + 100,
            text: "a",
            font: { style: "body", align: "middle", paint: "accent" },
          },
          {
            tool: "text",
            x: x + a + b / 2,
            y: ground + 100,
            text: "b",
            font: { style: "body", align: "middle" },
          },
          ...(third
            ? ([
                {
                  tool: "box",
                  x: x + a + b,
                  y: ground - c,
                  w: c,
                  h: c,
                  radius: c / 2,
                  line: { paint: "muted", width: 2.6 },
                },
                {
                  tool: "rule",
                  x1: x + a + b + 3,
                  y1: ground + 34,
                  x2: x + a + b + c,
                  y2: ground + 34,
                  line: { paint: "muted", width: 5 },
                },
                {
                  tool: "text",
                  x: x + a + b + c / 2,
                  y: ground + 100,
                  text: "c",
                  font: { style: "body", align: "middle", paint: "muted" },
                },
              ] satisfies DeckElement[])
            : []),
          {
            tool: "text",
            x,
            y: ground + 156,
            text: [key("a", from), key("b", to), third ? key("c", last) : ""]
              .filter(Boolean)
              .join(" · "),
            font: { style: "caption" },
          },
          {
            tool: "text",
            x,
            y: ground + 190,
            text: third
              ? `a : b = b : c = ${number(value, 3)} · a = b + c`
              : golden
                ? `a : b = (a + b) : a = ${number(value, 3)}`
                : `a : b = ${number(value, 3)}`,
            font: { style: "caption" },
          },
        ],
      };
    }
    const series = row?.numbers ?? whole;
    if (!series) return "the radii have neither the golden ratio nor a clear number series";
    const { elements, below } = await column(
      "ratio",
      t("Verhältnis", "Ratio"),
      series.join(" : "),
      row
        ? t(
            "Die Radien stehen in Zahlen der Fibonacci-Reihe 1, 2, 3, 5, 8, 13. Benachbarte Zahlen der Reihe nähern sich dem goldenen Schnitt.",
            "The radii are numbers of the Fibonacci series 1, 2, 3, 5, 8, 13. Neighbours in the series approach the golden ratio.",
          )
        : t(
            "Jeder Radius ist ein ganzes Vielfaches der Einheit.",
            "Every radius is a whole multiple of the unit.",
          ),
    );
    // One circle of each size, all standing on one point: the steps show at a glance.
    const top = series.at(-1)!;
    const full = 760;
    const ground = 940;
    const cx = 1280;
    return {
      id: "ratio",
      name: t("Verhältnis", "Ratio"),
      elements: [
        ...elements,
        {
          tool: "mark",
          id: "m",
          frame: {
            x: margin,
            y: Math.max(620, below),
            w: (320 * width) / size,
            h: 940 - Math.max(620, below),
          },
          pad: 0,
          only,
        },
        {
          tool: "rule",
          x1: 820,
          y1: ground,
          x2: 1740,
          y2: ground,
          line: { paint: "line", width: 1 },
        },
        ...[...series].reverse().flatMap((n, i): DeckElement[] => {
          const d = (full * n) / top;
          const next = series.at(-2 - i);
          const inner = next === undefined ? 0 : (full * next) / top;
          const font = Math.max(16, Math.min(44, (d - inner) * 0.5));
          return [
            {
              tool: "box",
              x: cx - d / 2,
              y: ground - d,
              w: d,
              h: d,
              radius: d / 2,
              line: { paint: tone(series.length - 1 - i), width: 2 },
            },
            {
              tool: "text",
              x: cx,
              y: ground - (d + inner) / 2 + font * 0.35,
              text: String(n),
              font: {
                style: "lead",
                italic: false,
                size: font,
                align: "middle",
                paint: tone(series.length - 1 - i),
              },
            },
          ];
        }),
      ],
    };
  }
}

function edgeCount(logo: Logo) {
  return logo.fills.reduce(
    (sum, fill) =>
      sum +
      fill.outline.reduce((n, loop) => n + (loop.kind === "pieces" ? loop.pieces.length : 1), 0),
    0,
  );
}
/** The radii as small whole numbers of the unit, or null. */
function wholeSizes(families: readonly { r: number }[], base: number): number[] | null {
  if (families.length < 2 || families.length > 6) return null;
  const numbers = families.map((family) => family.r / base);
  return numbers.every((n) => n >= 0.99 && n < 41 && isTrue(n, Math.round(n)))
    ? numbers.map(Math.round)
    : null;
}
/** A grid step that gives 8 to 25 cells. */
function niceStep(cells: number) {
  // Whole units first: a mark built on them needs no finer grid.
  if (cells >= 8 && cells <= 25) return 1;
  for (const step of [0.25, 0.5, 1, 2, 5, 10, 20, 50]) if (cells / step <= 25) return step;
  return 100;
}
/** Grid lines through the origin of the drawing when it lies in the mark, else from its edge. */
function gridStart(logo: Logo, axis: "x" | "y") {
  const low = axis === "x" ? logo.box.minX : logo.box.minY;
  const high = axis === "x" ? logo.box.maxX : logo.box.maxY;
  return low <= 0 && high >= 0 ? 0 : low;
}
/** The colour that carries an area: much of the logo, dark or strong, never near white. */
export function mainColour(logo: Logo): string | null {
  const weight = new Map<string, number>();
  const total = logo.fills.reduce((sum, fill) => sum + inkOf(fill.outline), 0);
  for (const { paint, outline } of logo.fills) {
    const hex = typeof paint === "string" ? paint : paint?.stops[0]?.color;
    if (hex) weight.set(hex, (weight.get(hex) ?? 0) + inkOf(outline) / total);
  }
  for (const { hex } of paintsOf(logo)) if (!weight.has(hex)) weight.set(hex, 0.1);
  const strength = (hex: string) => {
    const [r, g, b] = rgb(hex);
    return (Math.max(r!, g!, b!) - Math.min(r!, g!, b!)) / 255 + (1 - luminance(hex)) * 0.6;
  };
  return (
    [...weight]
      .filter(([hex]) => luminance(hex) < 0.8)
      .sort((a, b) => b[1] * strength(b[0]) - a[1] * strength(a[0]))[0]?.[0] ?? null
  );
}
/** Every colour the logo paints, with its name from the description. */
export function paintsOf(logo: Logo): { hex: string; name: string }[] {
  const seen = new Map<string, string>();
  const names = Object.entries(logo.spec.colors ?? {});
  const add = (hex: string) => {
    if (!seen.has(hex)) seen.set(hex, names.find(([, value]) => fullHex(value) === hex)?.[0] ?? "");
  };
  for (const { paint } of [...logo.fills, ...(logo.word ? [logo.word] : [])]) {
    if (typeof paint === "string") add(paint);
    else paint?.stops.forEach((stop) => add(stop.color));
  }
  return [...seen].map(([hex, name]) => ({ hex, name })).slice(0, 6);
}

/** Whether an outline edge lies on a construction line. */
function along(line: Line, edge: Line, tolerance: number) {
  const length = distance(line.a, line.b);
  if (length < tolerance) return false;
  const u = { x: (line.b.x - line.a.x) / length, y: (line.b.y - line.a.y) / length };
  return [edge.a, edge.b].every((p) => {
    const v = { x: p.x - line.a.x, y: p.y - line.a.y };
    const t = v.x * u.x + v.y * u.y;
    return Math.abs(v.x * u.y - v.y * u.x) < tolerance && t > -tolerance && t < length + tolerance;
  });
}
