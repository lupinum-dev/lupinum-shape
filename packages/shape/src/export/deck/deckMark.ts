import { paddedBounds, type Bounds } from "../../geometry/bounds";
import { entityAppearance } from "../../model/entity";
import type { DeckElement, DeckPaint } from "../../schema/deckSchema";
import type { ExportScene } from "../exportScene";
import { entityToPathData } from "../svgExport";
import { pathBounds } from "../../geometry/pathLoops";
import { anchorPoint, unionBounds, type MarkModel, type Point } from "./deckGeometry";
import {
  documentPaint,
  exact,
  opacityAttribute,
  paint,
  round,
  strokeAttributes,
  type SlideSink,
} from "./deckSvg";

export type MarkTool = Extract<DeckElement, { tool: "mark" }>;

/** One painted piece of the mark, by the id of the fill, stroke or entity that paints it. */
export type MarkPart = {
  readonly id: string;
  readonly d: string;
  /** Its own paint (a colour, a gradient, or `currentColor` for the deck's ink); null paints no fill. */
  readonly fill: DeckPaint | null;
  readonly stroke: {
    readonly paint: DeckPaint;
    readonly width: number;
    readonly cap: "butt" | "round" | "square";
    readonly join: "bevel" | "miter" | "round";
  } | null;
  readonly fillRule: "evenodd" | "nonzero";
  /** What it covers, stroke width included. */
  readonly bounds: Bounds | null;
  /** The box a gradient of the document spans; without one, the piece's own box. */
  readonly paintBounds?: Bounds;
};

/** The pieces as the export paints them. */
export function markParts(scene: ExportScene): MarkPart[] {
  return scene.objects.flatMap((object, index): MarkPart[] => {
    if (object.kind === "path") {
      const { cap = "round", fill, join = "round", stroke, strokeWidth } = object.appearance;
      const stroked = stroke !== "none" && strokeWidth > 0;
      const centerline = pathBounds(object.d);
      return [
        {
          id: String(object.regionId ?? object.strokeId ?? object.exportId ?? `path-${index}`),
          d: object.d,
          fill: fill === "none" ? null : fill,
          stroke: stroked ? { paint: stroke, width: strokeWidth, cap, join } : null,
          fillRule: object.fillRule ?? "nonzero",
          bounds: centerline && stroked ? paddedBounds(centerline, strokeWidth / 2) : centerline,
          ...(object.paintBounds ? { paintBounds: object.paintBounds } : {}),
        },
      ];
    }
    const appearance = entityAppearance(object.entity);
    if (appearance.stroke === "none" || object.entity.construction) return [];
    const d = object.d ?? entityToPathData(object.entity, (value) => scene.format(value));
    return [
      {
        id: String(object.entity.id),
        d,
        fill: null,
        stroke: {
          paint: appearance.stroke,
          width: appearance.strokeWidth,
          cap: "round",
          join: "round",
        },
        fillRule: "nonzero",
        bounds: pathBounds(d),
      },
    ];
  });
}

/** Where a mark sits on the slide: model point to slide pixels, and back. */
export type Placement = {
  readonly id: string;
  readonly frame: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
  };
  /** Slide pixels per model unit. */
  readonly scale: number;
  /** The shown pieces' box, in model units. */
  readonly bounds: Bounds;
  readonly toSlide: (point: Point) => Point;
  readonly toModel: (point: Point) => Point;
  /** SVG transform from model units to the slide. */
  readonly transform: string;
  readonly clipId: string;
  readonly radius: number;
};

export function shownParts(tool: MarkTool, parts: readonly MarkPart[]) {
  return parts.filter(
    (part) => (!tool.only || tool.only.includes(part.id)) && !tool.parts?.[part.id]?.hide,
  );
}

function movedBounds(tool: MarkTool, part: MarkPart): Bounds | null {
  const move = tool.parts?.[part.id]?.move;
  if (!part.bounds || !move) return part.bounds;
  return {
    minX: part.bounds.minX + move.x,
    minY: part.bounds.minY + move.y,
    maxX: part.bounds.maxX + move.x,
    maxY: part.bounds.maxY + move.y,
  };
}

export function placeMark(
  tool: MarkTool,
  parts: readonly MarkPart[],
  model: MarkModel,
  sink: SlideSink,
): Placement {
  const shown = shownParts(tool, parts);
  for (const id of [...(tool.only ?? []), ...Object.keys(tool.parts ?? {})])
    if (!parts.some((part) => part.id === id)) sink.issue("missing-ref", `No part "${id}"`);
  // A frame that shows no part (a stage for construction alone) still frames the whole mark.
  const painted = unionBounds(shown.map((part) => movedBounds(tool, part))) ??
    unionBounds(parts.map((part) => part.bounds)) ?? { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  const view = viewBounds(tool, model, sink) ?? painted;
  const { frame } = tool;
  const pad = tool.pad ?? 0;
  const width = Math.max(view.maxX - view.minX, 1e-9);
  const height = Math.max(view.maxY - view.minY, 1e-9);
  const scale = tool.scale ?? Math.min((frame.w - 2 * pad) / width, (frame.h - 2 * pad) / height);
  const cx = frame.x + frame.w / 2;
  const cy = frame.y + frame.h / 2;
  const tx = cx - (view.minX + width / 2) * scale;
  const ty = cy - (view.minY + height / 2) * scale;
  const turn = ((tool.turn ?? 0) * Math.PI) / 180;
  const sx = tool.stretch?.x ?? 1;
  const sy = tool.stretch?.y ?? 1;
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  // Fit, then stretch and turn about the frame centre (SVG turns clockwise for positive angles).
  const toSlide = (point: Point): Point => {
    const x = (point.x * scale + tx - cx) * sx;
    const y = (point.y * scale + ty - cy) * sy;
    return { x: cx + x * cos - y * sin, y: cy + x * sin + y * cos };
  };
  const toModel = (point: Point): Point => {
    const x = point.x - cx;
    const y = point.y - cy;
    const ux = (x * cos + y * sin) / sx;
    const uy = (-x * sin + y * cos) / sy;
    return { x: (ux + cx - tx) / scale, y: (uy + cy - ty) / scale };
  };
  const outer =
    turn || sx !== 1 || sy !== 1
      ? `translate(${round(cx)} ${round(cy)}) rotate(${round(tool.turn ?? 0)}) scale(${round(sx)} ${round(sy)}) translate(${round(-cx)} ${round(-cy)}) `
      : "";
  return {
    id: tool.id,
    frame,
    scale,
    bounds: painted,
    toSlide,
    toModel,
    transform: `${outer}matrix(${exact(scale)} 0 0 ${exact(scale)} ${round(tx)} ${round(ty)})`,
    clipId: sink.id("frame"),
    radius: tool.radius ?? 0,
  };
}

function viewBounds(tool: MarkTool, model: MarkModel, sink: SlideSink): Bounds | null {
  const view = tool.view;
  if (!view) return null;
  if ("at" in view) {
    const center = anchorPoint(model, view.at, sink);
    if (!center) return null;
    return {
      minX: center.x - view.radius,
      minY: center.y - view.radius,
      maxX: center.x + view.radius,
      maxY: center.y + view.radius,
    };
  }
  return { minX: view.x, minY: view.y, maxX: view.x + view.w, maxY: view.y + view.h };
}

/** The frame's clip path: tools on this mark that clip use it too. */
export function frameClip(placement: Placement) {
  const { frame } = placement;
  const corner = placement.radius ? ` rx="${round(placement.radius)}"` : "";
  return `<clipPath id="${placement.clipId}"><rect x="${round(frame.x)}" y="${round(frame.y)}" width="${round(frame.w)}" height="${round(frame.h)}"${corner} /></clipPath>`;
}

export function renderMark(
  tool: MarkTool,
  parts: readonly MarkPart[],
  placement: Placement,
  sink: SlideSink,
  ink: string,
): string {
  sink.defs.push(frameClip(placement));
  const shown = shownParts(tool, parts);
  // A gradient the slide sets runs across everything shown; the mark's own ones stay as exported.
  const span = unionBounds(shown.map((part) => part.bounds)) ?? undefined;
  const filled = tool.fill !== false;
  // The mark's paint is one definition across the whole mark; a part's own paint covers its box.
  const whole = tool.paint === undefined ? undefined : paint(sink, tool.paint, span);
  const outline =
    tool.outline === undefined
      ? undefined
      : strokeAttributes(sink, tool.outline, { paint: ink, width: 1 }, placement.scale, span);
  const pieces = shown
    .map((part) => {
      const own = tool.parts?.[part.id]?.paint;
      const painted = (fallback: DeckPaint) =>
        own !== undefined
          ? paint(sink, own)
          : (whole ?? documentPaint(sink, resolveOwn(fallback, ink), part.paintBounds));
      const fill = filled && part.fill ? painted(part.fill) : "none";
      const stroke =
        outline ??
        (part.stroke
          ? `stroke="${painted(part.stroke.paint)}" stroke-width="${exact(part.stroke.width)}" stroke-linecap="${part.stroke.cap}" stroke-linejoin="${part.stroke.join}"`
          : "");
      const body = `<path d="${part.d}" fill-rule="${part.fillRule}" fill="${fill}" ${stroke} />`;
      const move = tool.parts?.[part.id]?.move;
      return move
        ? `<g transform="translate(${round(move.x)} ${round(move.y)})">${body}</g>`
        : body;
    })
    .join("");
  const shadow = tool.shadow ? shadowFilter(tool.shadow, sink) : "";
  const clip = tool.clip === false ? "" : ` clip-path="url(#${placement.clipId})"`;
  return `<g${clip}${opacityAttribute(tool.opacity)}><g${shadow}><g transform="${placement.transform}">${pieces}</g></g></g>`;
}

/** `currentColor` in the document means the deck's ink. */
function resolveOwn(value: DeckPaint, ink: string): DeckPaint {
  return value === "currentColor" ? ink : value;
}

export function shadowFilter(shadow: NonNullable<MarkTool["shadow"]>, sink: SlideSink) {
  const id = sink.id("shadow");
  const tint = shadow.color === undefined ? "#000000" : paint(sink, shadow.color);
  sink.defs.push(
    `<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur in="SourceAlpha" stdDeviation="${round(shadow.blur / 2)}" /><feOffset dx="${round(shadow.x ?? 0)}" dy="${round(shadow.y ?? 0)}" result="soft" /><feFlood flood-color="${tint}" flood-opacity="${round(shadow.opacity ?? 0.35)}" /><feComposite in2="soft" operator="in" /><feMerge><feMergeNode /><feMergeNode in="SourceGraphic" /></feMerge></filter>`,
  );
  return ` filter="url(#${id})"`;
}
