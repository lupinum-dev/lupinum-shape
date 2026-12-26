import { Schema } from "effect";
import { HexColorSchema } from "./colorSchema";

/**
 * A deck: slides composed by hand from tools placed on the mark. Tools point at the mark's own
 * geometry by id (a circle, a point, a fill), the way a CAD dimension points at an edge: when the
 * mark changes, every measure, label and highlight follows, and a reference that breaks is
 * reported instead of drawn wrong. Slide positions are in slide pixels; geometry is in model units.
 */

const IdSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80));
/** A palette colour or a text style, by name. */
const NameSchema = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,31}$/));
const ShareSchema = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));
const PositiveSchema = Schema.Finite.check(Schema.isGreaterThan(0));
const NonNegativeSchema = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
/** Words with `{tokens}` that the deck fills from the mark, such as `{r:lobe}` or `{value}`. */
const TemplateSchema = Schema.String.check(Schema.isMaxLength(2000));

export const DeckColorSchema = Schema.Union([HexColorSchema, NameSchema]);

const StopSchema = Schema.Struct({
  offset: ShareSchema,
  color: DeckColorSchema,
  opacity: Schema.optionalKey(ShareSchema),
});
const StopsSchema = Schema.Array(StopSchema).check(Schema.isMinLength(2));

export const DeckPaintSchema = Schema.Union([
  DeckColorSchema,
  Schema.Struct({
    type: Schema.Literal("linear"),
    /** Direction in degrees, as in CSS: 180 runs top to bottom. */
    angle: Schema.Finite,
    stops: StopsSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("radial"),
    /** Centre as a share of the painted box; 0.5, 0.5 by default. */
    x: Schema.optionalKey(ShareSchema),
    y: Schema.optionalKey(ShareSchema),
    /** Radius as a share of the box's larger side; 0.5 by default. */
    r: Schema.optionalKey(PositiveSchema),
    stops: StopsSchema,
  }),
]);

export const DeckLineSchema = Schema.Struct({
  paint: Schema.optionalKey(DeckPaintSchema),
  /** Slide pixels. */
  width: Schema.optionalKey(PositiveSchema),
  dash: Schema.optionalKey(Schema.Literals(["solid", "dashed", "dotted", "dashdot"])),
});

export const DeckTextStyleSchema = Schema.Struct({
  /** A deck style to start from. */
  style: Schema.optionalKey(NameSchema),
  family: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(160))),
  size: Schema.optionalKey(PositiveSchema),
  weight: Schema.optionalKey(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 100, maximum: 1000 })),
  ),
  italic: Schema.optionalKey(Schema.Boolean),
  /** Letter spacing in thousandths of an em. */
  tracking: Schema.optionalKey(Schema.Finite),
  /** Line height as a multiple of the size. */
  leading: Schema.optionalKey(PositiveSchema),
  paint: Schema.optionalKey(DeckPaintSchema),
  align: Schema.optionalKey(Schema.Literals(["start", "middle", "end"])),
  upper: Schema.optionalKey(Schema.Boolean),
  /** An outline in the background colour behind the words, to read them over lines. */
  halo: Schema.optionalKey(Schema.Struct({ paint: DeckColorSchema, width: PositiveSchema })),
});

/** Model units to move an anchor by, so it still follows the geometry it starts from. */
const shift = {
  dx: Schema.optionalKey(Schema.Finite),
  dy: Schema.optionalKey(Schema.Finite),
};

/**
 * A place on the mark. All but a fixed `x, y` follow the geometry: a sketch point, the centre of
 * a circle or arc, a point on a circle at an angle (degrees, counterclockwise from the right) or
 * facing another circle, the point where two circles touch, or one where they cross. Measure
 * between anchors that mean something: an angle is only a place to put words.
 */
export const DeckAnchorSchema = Schema.Union([
  Schema.Struct({ point: IdSchema, ...shift }),
  Schema.Struct({ center: IdSchema, ...shift }),
  Schema.Struct({ around: IdSchema, angle: Schema.Finite, ...shift }),
  /** The point of circle `around` that faces the centre of circle `facing`. */
  Schema.Struct({ around: IdSchema, facing: IdSchema, ...shift }),
  Schema.Struct({ touch: IdSchema, with: IdSchema, ...shift }),
  /** Where two circles cross: 0 is the upper of the two points (the left one when level). */
  Schema.Struct({
    cross: IdSchema,
    with: IdSchema,
    index: Schema.optionalKey(Schema.Literals([0, 1])),
    ...shift,
  }),
  Schema.Struct({ x: Schema.Finite, y: Schema.Finite }),
]);

const BoxFields = {
  x: Schema.Finite,
  y: Schema.Finite,
  w: PositiveSchema,
  h: PositiveSchema,
};
const OffsetSchema = Schema.Struct({ x: Schema.Finite, y: Schema.Finite });
/** A soft shadow under the shape, slide pixels. */
const shadow = Schema.optionalKey(
  Schema.Struct({
    color: Schema.optionalKey(DeckColorSchema),
    blur: NonNegativeSchema,
    x: Schema.optionalKey(Schema.Finite),
    y: Schema.optionalKey(Schema.Finite),
    opacity: Schema.optionalKey(ShareSchema),
  }),
);
const opacity = Schema.optionalKey(ShareSchema);
const clip = Schema.optionalKey(Schema.Boolean);
const font = Schema.optionalKey(DeckTextStyleSchema);
const line = Schema.optionalKey(DeckLineSchema);

/** The mark itself, fitted into a frame. Other tools draw on it by its id. */
const MarkToolSchema = Schema.Struct({
  tool: Schema.Literal("mark"),
  id: IdSchema,
  frame: Schema.Struct(BoxFields),
  /** What the frame shows, in model units: a box, or a circle around a place. The whole mark by default. */
  view: Schema.optionalKey(
    Schema.Union([
      Schema.Struct(BoxFields),
      Schema.Struct({ at: DeckAnchorSchema, radius: PositiveSchema }),
    ]),
  ),
  /** Slide pixels per model unit, instead of fitting the view into the frame. */
  scale: Schema.optionalKey(PositiveSchema),
  pad: Schema.optionalKey(NonNegativeSchema),
  /** One paint for the whole mark; a gradient runs across the whole mark, not each piece. */
  paint: Schema.optionalKey(DeckPaintSchema),
  /** By fill, stroke or entity id: its own paint, hidden, or moved apart (model units). */
  parts: Schema.optionalKey(
    Schema.Record(
      IdSchema,
      Schema.Struct({
        paint: Schema.optionalKey(DeckPaintSchema),
        hide: Schema.optionalKey(Schema.Boolean),
        move: Schema.optionalKey(OffsetSchema),
      }),
    ),
  ),
  /** Show only these parts. */
  only: Schema.optionalKey(Schema.Array(IdSchema)),
  /** Fill the pieces; false leaves only the outline. */
  fill: Schema.optionalKey(Schema.Boolean),
  outline: line,
  shadow,
  /** Degrees, about the frame centre. */
  turn: Schema.optionalKey(Schema.Finite),
  stretch: Schema.optionalKey(Schema.Struct({ x: PositiveSchema, y: PositiveSchema })),
  clip,
  /** Corner radius of the frame's clip, slide pixels: a mark inside a rounded card. */
  radius: Schema.optionalKey(NonNegativeSchema),
  opacity,
});

/** The geometry behind the fills: circles, arcs and guide lines that paint nothing. */
const ShapesToolSchema = Schema.Struct({
  tool: Schema.Literal("shapes"),
  on: IdSchema,
  /** Entity ids; every drawn entity that paints nothing by default. */
  ids: Schema.optionalKey(Schema.Array(IdSchema)),
  /** Draw an arc as its whole circle. */
  whole: Schema.optionalKey(Schema.Boolean),
  line,
  /** Fill the circles: a disc, as a part. */
  paint: Schema.optionalKey(DeckPaintSchema),
  /** Model units to draw them away from their place, as a part on its way. */
  move: Schema.optionalKey(OffsetSchema),
  centers: Schema.optionalKey(
    Schema.Struct({ size: PositiveSchema, paint: Schema.optionalKey(DeckPaintSchema) }),
  ),
  labels: Schema.optionalKey(
    Schema.Struct({
      /** `{r}`, `{d}` and `{name}` of each circle. */
      text: TemplateSchema,
      /** Where on each circle, degrees. */
      angle: Schema.optionalKey(Schema.Finite),
      /** Slide pixels outside the circle; negative inside. */
      offset: Schema.optionalKey(Schema.Finite),
      font,
    }),
  ),
  clip,
  opacity,
});

/**
 * The finished outline, edge by edge, each edge known by the circle or line it is cut from:
 * paint an edge by its source, label it, and dot the joins.
 */
const EdgesToolSchema = Schema.Struct({
  tool: Schema.Literal("edges"),
  on: IdSchema,
  /** Painted parts whose outline to draw; all by default. */
  parts: Schema.optionalKey(Schema.Array(IdSchema)),
  line,
  /** A paint per source entity id. */
  paints: Schema.optionalKey(Schema.Record(IdSchema, DeckPaintSchema)),
  /** Draw only the edges cut from these entities. */
  sources: Schema.optionalKey(Schema.Array(IdSchema)),
  labels: Schema.optionalKey(
    Schema.Struct({
      /** `{r}`, `{d}` and `{name}` of the edge's circle. */
      text: TemplateSchema,
      /** Slide pixels outside the edge; negative inside. */
      offset: Schema.optionalKey(Schema.Finite),
      font,
    }),
  ),
  /** Dots where edges meet: filled where the outline runs on smoothly, a ring at a corner. */
  joins: Schema.optionalKey(
    Schema.Struct({
      size: PositiveSchema,
      paint: Schema.optionalKey(DeckPaintSchema),
      /** Draw only the smooth joins, or only the corners. */
      show: Schema.optionalKey(Schema.Literals(["all", "smooth", "corners"])),
    }),
  ),
  clip,
  opacity,
});

/** Part of a fill: some of its clauses (the areas the fill joins). */
const AreaToolSchema = Schema.Struct({
  tool: Schema.Literal("area"),
  on: IdSchema,
  region: IdSchema,
  /** 0 is the fill's first area, 1 its first alternative, and so on; all by default. */
  clauses: Schema.optionalKey(
    Schema.Array(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))),
  ),
  /** Loops to leave out of the clauses: the area as it was before that cut. */
  skip: Schema.optionalKey(Schema.Array(IdSchema)),
  paint: Schema.optionalKey(DeckPaintSchema),
  line,
  move: Schema.optionalKey(OffsetSchema),
  clip,
  opacity,
});

const MeasureToolSchema = Schema.Struct({
  tool: Schema.Literal("measure"),
  on: IdSchema,
  kind: Schema.Literals(["radius", "diameter", "distance", "angle"]),
  /** Radius and diameter: the circle or arc. */
  of: Schema.optionalKey(IdSchema),
  /** Distance: from, to. Angle: the arms from and to, about the vertex. */
  from: Schema.optionalKey(DeckAnchorSchema),
  to: Schema.optionalKey(DeckAnchorSchema),
  vertex: Schema.optionalKey(DeckAnchorSchema),
  /** Radius and diameter: direction of the line, degrees. */
  angle: Schema.optionalKey(Schema.Finite),
  /** Distance: slide pixels off the measured line. Angle: radius of the arc. */
  offset: Schema.optionalKey(Schema.Finite),
  /** Distance: measure only across (x) or only up and down (y), as a drawing does. */
  axis: Schema.optionalKey(Schema.Literals(["x", "y"])),
  /** `{value}` is the measure in deck units, `{unit}` their symbol. */
  text: Schema.optionalKey(TemplateSchema),
  at: Schema.optionalKey(Schema.Literals(["end", "middle"])),
  ends: Schema.optionalKey(Schema.Literals(["arrow", "tick", "dot", "none"])),
  line,
  font,
  opacity,
});

/** A line through two places on the mark, such as a centre line or an axis. */
const LinkToolSchema = Schema.Struct({
  tool: Schema.Literal("link"),
  on: IdSchema,
  from: DeckAnchorSchema,
  to: DeckAnchorSchema,
  /** Slide pixels past both ends; negative stops short. */
  extend: Schema.optionalKey(Schema.Finite),
  line,
  start: Schema.optionalKey(Schema.Literals(["arrow", "dot", "none"])),
  end: Schema.optionalKey(Schema.Literals(["arrow", "dot", "none"])),
  clip,
  opacity,
});

const LabelToolSchema = Schema.Struct({
  tool: Schema.Literal("label"),
  on: IdSchema,
  at: DeckAnchorSchema,
  /** A ring around the anchor, slide pixels: a detail callout. The leader starts at the ring. */
  ring: Schema.optionalKey(Schema.Struct({ radius: PositiveSchema, line })),
  text: TemplateSchema,
  /** Slide pixels from the anchor to the words. */
  dx: Schema.Finite,
  dy: Schema.Finite,
  leader: Schema.optionalKey(Schema.Literals(["line", "elbow", "none"])),
  /** Radius of the dot on the anchor, slide pixels. */
  dot: Schema.optionalKey(NonNegativeSchema),
  line,
  font,
  opacity,
});

const TextToolSchema = Schema.Struct({
  tool: Schema.Literal("text"),
  x: Schema.Finite,
  y: Schema.Finite,
  /** Lines break at `\n`. */
  text: TemplateSchema,
  font,
  opacity,
});

const SwatchToolSchema = Schema.Struct({
  tool: Schema.Literal("swatch"),
  ...BoxFields,
  /** A paint, or the colour of one of the mark's fills. */
  paint: Schema.Union([DeckPaintSchema, Schema.Struct({ region: IdSchema })]),
  radius: Schema.optionalKey(NonNegativeSchema),
  /** Words under the chip: `{hex}`, `{rgb}`, `{name}`. */
  text: Schema.optionalKey(TemplateSchema),
  gap: Schema.optionalKey(Schema.Finite),
  font,
  line,
  opacity,
});

/** A module grid over the mark, in deck units. */
const GridToolSchema = Schema.Struct({
  tool: Schema.Literal("grid"),
  on: IdSchema,
  step: Schema.Union([PositiveSchema, Schema.Struct({ x: PositiveSchema, y: PositiveSchema })]),
  cell: Schema.optionalKey(
    Schema.Union([
      NonNegativeSchema,
      Schema.Struct({ x: NonNegativeSchema, y: NonNegativeSchema }),
    ]),
  ),
  bands: Schema.optionalKey(DeckPaintSchema),
  kind: Schema.optionalKey(Schema.Literals(["lines", "dots"])),
  origin: Schema.optionalKey(DeckAnchorSchema),
  line,
  major: Schema.optionalKey(
    Schema.Struct({
      every: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(2)),
      line,
    }),
  ),
  dot: Schema.optionalKey(PositiveSchema),
  clip,
  opacity,
});

const BoxToolSchema = Schema.Struct({
  tool: Schema.Literal("box"),
  ...BoxFields,
  paint: Schema.optionalKey(DeckPaintSchema),
  line,
  radius: Schema.optionalKey(NonNegativeSchema),
  shadow,
  opacity,
});

const RuleToolSchema = Schema.Struct({
  tool: Schema.Literal("rule"),
  x1: Schema.Finite,
  y1: Schema.Finite,
  x2: Schema.Finite,
  y2: Schema.Finite,
  line,
  start: Schema.optionalKey(Schema.Literals(["arrow", "dot", "none"])),
  end: Schema.optionalKey(Schema.Literals(["arrow", "dot", "none"])),
  opacity,
});

/** Clear space: the mark's box grown by `by` deck units. */
const ZoneToolSchema = Schema.Struct({
  tool: Schema.Literal("zone"),
  on: IdSchema,
  by: PositiveSchema,
  paint: Schema.optionalKey(DeckPaintSchema),
  hatch: Schema.optionalKey(Schema.Boolean),
  line,
  opacity,
});

export const DeckElementSchema = Schema.Union([
  MarkToolSchema,
  ShapesToolSchema,
  EdgesToolSchema,
  AreaToolSchema,
  MeasureToolSchema,
  LinkToolSchema,
  LabelToolSchema,
  TextToolSchema,
  SwatchToolSchema,
  GridToolSchema,
  BoxToolSchema,
  RuleToolSchema,
  ZoneToolSchema,
]);

export const DeckSlideSchema = Schema.Struct({
  id: IdSchema,
  name: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120))),
  background: Schema.optionalKey(DeckPaintSchema),
  elements: Schema.Array(DeckElementSchema),
});

export const DeckSchema = Schema.Struct({
  id: IdSchema,
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  /** Slide size in pixels; 1920 × 1080 by default. */
  size: Schema.optionalKey(Schema.Struct({ w: PositiveSchema, h: PositiveSchema })),
  /** What one deck unit is: a circle's radius or diameter, or a length in model units. */
  unit: Schema.optionalKey(
    Schema.Union([
      Schema.Struct({
        of: IdSchema,
        measure: Schema.Literals(["radius", "diameter"]),
        symbol: Schema.String.check(Schema.isMaxLength(4)),
      }),
      Schema.Struct({ value: PositiveSchema, symbol: Schema.String.check(Schema.isMaxLength(4)) }),
    ]),
  ),
  palette: Schema.optionalKey(Schema.Record(NameSchema, HexColorSchema)),
  styles: Schema.optionalKey(Schema.Record(NameSchema, DeckTextStyleSchema)),
  background: Schema.optionalKey(DeckPaintSchema),
  slides: Schema.Array(DeckSlideSchema),
});

export type Deck = Schema.Schema.Type<typeof DeckSchema>;
export type DeckSlide = Schema.Schema.Type<typeof DeckSlideSchema>;
export type DeckElement = Schema.Schema.Type<typeof DeckElementSchema>;
export type DeckPaint = Schema.Schema.Type<typeof DeckPaintSchema>;
export type DeckLine = Schema.Schema.Type<typeof DeckLineSchema>;
export type DeckTextStyle = Schema.Schema.Type<typeof DeckTextStyleSchema>;
export type DeckAnchor = Schema.Schema.Type<typeof DeckAnchorSchema>;
