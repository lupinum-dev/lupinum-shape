import {
  analyzeConstruction,
  edgeLength,
  sourceKey,
  type CircleClass,
  type ConstructionAnalysis,
  type Provenance,
  type Relation,
  type Tier,
} from "./analyzeConstruction";
import { curveCraft, type CurveCraft } from "./curveCraft";
import type { ShapeDocument } from "../model/shapeDocument";
import { negativeSpaces } from "./negativeSpace";

/**
 * Everything true about a mark, each with where it happens and plain words for it. A designer or
 * an agent chooses from these what to say, so a presentation never claims what the mark does not
 * hold.
 */
export type Fact = {
  /** Stable across analyses of the same model: kind and a hash of the model parts it is about. */
  readonly id: string;
  readonly kind: Relation["kind"] | "proportion" | "taper" | "contrast" | "joins" | "space";
  readonly provenance: Provenance;
  readonly tier: Tier;
  /** Largest measured departure from the ideal, in model units (radians for angles). */
  readonly deviation: number;
  /** The share of the outline it explains, 0 to 1. */
  readonly support: number;
  /** Where it happens, in model units: the place a Detail looks and a highlight marks. */
  readonly focus: { readonly x: number; readonly y: number; readonly radius: number };
  /** The numbers a caption may cite, by name. */
  readonly values: Readonly<Record<string, number>>;
  readonly sentence: string;
};

const format = (value: number) => String(Math.round(value * 100) / 100 || 0);

export function documentFacts(
  document: ShapeDocument,
  analysis = analyzeConstruction(document),
): Fact[] {
  const { frame } = analysis;
  const whole = { x: frame.center.x, y: frame.center.y, radius: frame.size / 2 };
  const circleKeys = (indexes: readonly number[]) =>
    indexes.flatMap((index) => analysis.circles[index]?.sources.map(sourceKey) ?? []);
  const facts = analysis.relations.flatMap((relation): Fact[] => {
    const common = {
      kind: relation.kind,
      provenance: relation.provenance,
      tier: relation.tier,
      deviation: relation.deviation,
      support: relation.support,
    };
    switch (relation.kind) {
      case "mirror": {
        const degrees = (relation.axis.angle * 180) / Math.PI;
        return [
          {
            ...common,
            id: factId("mirror", [degrees.toFixed(1)]),
            focus: whole,
            values: { angle: degreesUp(relation.axis.angle) },
            sentence: `Mirror symmetric about ${axisWord(relation.axis.angle)}`,
          },
        ];
      }
      case "rotation":
        return [
          {
            ...common,
            id: factId("rotation", [String(relation.order)]),
            focus: { ...relation.center, radius: frame.size / 2 },
            values: { order: relation.order, angle: 360 / relation.order },
            sentence: `${relation.order}-fold rotation: every ${format(360 / relation.order)}°`,
          },
        ];
      case "angles": {
        const step = (relation.step * 180) / Math.PI;
        return [
          {
            ...common,
            id: factId("angles", [step.toFixed(2)]),
            focus: whole,
            values: { step },
            sentence: `Every edge on a ${format(step)}° system`,
          },
        ];
      }
      case "centre": {
        const radii = [...new Set(relation.circles.map((index) => circleOf(index).radius))].sort(
          (a, b) => a - b,
        );
        return [
          {
            ...common,
            id: factId("centre", circleKeys(relation.circles)),
            focus: { ...relation.center, radius: Math.max(...radii) * 1.15 },
            values: Object.fromEntries(radii.map((radius, index) => [`r${index + 1}`, radius])),
            sentence: `${countWord(relation.circles.length, "circle")} share one centre`,
          },
        ];
      }
      case "radius": {
        const circles = relation.circles.map(circleOf);
        return [
          {
            ...common,
            id: factId("radius", circleKeys(relation.circles)),
            focus: around(
              circles.map((circle) => circle.center),
              relation.radius * 1.6,
            ),
            values: { radius: relation.radius, count: relation.circles.length },
            sentence: `${countWord(relation.circles.length, "arc")} share one radius: r ${format(relation.radius)}`,
          },
        ];
      }
      case "series":
        return [
          {
            ...common,
            id: factId("series", [relation.ratioName, ...relation.radii.map((r) => r.toFixed(3))]),
            focus: whole,
            values: { ratio: relation.ratio },
            sentence: `Radii grow by ${ratioWord(relation.ratioName)}: ${relation.radii.map((r) => `r ${format(r)}`).join(" · ")}`,
          },
        ];
      case "gap":
      case "weight": {
        const band = [...relation.bands].sort((a, b) => a.at.y - b.at.y || a.at.x - b.at.x)[0];
        const word = relation.kind === "gap" ? "gap" : "stroke";
        return [
          {
            ...common,
            id: factId(
              relation.kind,
              relation.bands.flatMap((entry) => [sourceKey(entry.a), sourceKey(entry.b)]),
            ),
            focus: band
              ? { ...band.at, radius: Math.max(relation.width * 2.5, frame.size * 0.06) }
              : whole,
            values: { width: relation.width, count: relation.bands.length },
            sentence: `${countWord(relation.bands.length, word)} of one width: ${format(relation.width)}`,
          },
        ];
      }
      case "tangent": {
        const other =
          relation.other.kind === "line"
            ? [sourceKey(relation.other.source)]
            : circleKeys([relation.other.circle]);
        return [
          {
            ...common,
            id: factId("tangent", [...circleKeys([relation.circle]), ...other]),
            focus: { ...relation.point, radius: frame.size * 0.1 },
            values: { radius: circleOf(relation.circle).radius },
            sentence: relation.join
              ? relation.other.kind === "line"
                ? "Arc and line meet without a corner"
                : "Two arcs meet without a corner"
              : relation.other.kind === "line"
                ? "A line touches the circle"
                : "Two circles touch",
          },
        ];
      }
      case "align": {
        const share =
          (relation.at - (relation.axis === "y" ? frame.bounds.minY : frame.bounds.minX)) /
          frame.size;
        return [
          {
            ...common,
            id: factId("align", [relation.axis, share.toFixed(3)]),
            focus:
              relation.axis === "y"
                ? { x: frame.center.x, y: relation.at, radius: frame.size / 2 }
                : { x: relation.at, y: frame.center.y, radius: frame.size / 2 },
            values: { at: relation.at, count: relation.pieces.length },
            sentence: `${countWord(relation.pieces.length, "piece")} share one ${relation.axis === "y" ? "horizontal" : "vertical"} line`,
          },
        ];
      }
    }
  });
  const proportions = analysis.relations.flatMap((relation) =>
    relation.kind === "centre" ? ringProportion(relation) : [],
  );
  return unique([
    ...facts,
    ...proportions,
    ...craftFacts(analysis, curveCraft(analysis.outline, document)),
    ...spaceFacts(analysis),
  ]);

  function circleOf(index: number): CircleClass {
    const circle = analysis.circles[index];
    if (!circle) throw new Error(`The analysis has no circle ${index}`);
    return circle;
  }

  /**
   * Circles on one centre as a bullseye: the centre's radius and each ring's width, as ratios
   * of the first. The words state measured widths, never why they differ.
   */
  function ringProportion(relation: Extract<Relation, { kind: "centre" }>): Fact[] {
    const radii = [...new Set(relation.circles.map((index) => circleOf(index).radius))].sort(
      (a, b) => a - b,
    );
    if (radii.length < 3) return [];
    const widths = radii.map((radius, index) => radius - (radii[index - 1] ?? 0));
    const unit = widths[0]!;
    const ratios = widths.map((width) => width / unit);
    // Within the tight tolerance a width is the first width: say 1, not 0.99.
    const shown = widths.map((width, index) =>
      Math.abs(width - unit) <= frame.tight ? "1" : ratios[index]!.toFixed(2),
    );
    const equal = shown.every((ratio) => ratio === "1");
    return [
      {
        id: factId("proportion", circleKeys(relation.circles)),
        kind: "proportion",
        provenance: relation.provenance,
        tier: relation.tier,
        deviation: Math.max(...widths.map((width) => Math.abs(width - unit))),
        support: relation.support,
        focus: { ...relation.center, radius: radii[radii.length - 1]! * 1.15 },
        values: Object.fromEntries([
          ...widths.map((width, index) => [`w${index + 1}`, width]),
          ...ratios.map((ratio, index) => [`ratio${index + 1}`, ratio]),
        ]),
        sentence: equal
          ? `The centre's radius and ${countWord(widths.length - 1, "ring")} are one width: ${format(unit)}`
          : `Centre radius to ring widths: ${shown.join(" : ")}`,
      },
    ];
  }
}

/** Ids a person can read in a script: the kind, then a short hash of what the fact is about. */
function factId(kind: string, keys: readonly string[]) {
  let hash = 0x811c9dc5;
  for (const char of [...keys].sort().join("|")) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${kind}-${hash.toString(16).padStart(8, "0").slice(0, 6)}`;
}

/** Two facts about the same parts keep their order and get a suffix, so every id is unique. */
function unique(facts: readonly Fact[]): Fact[] {
  const seen = new Map<string, number>();
  return facts.map((fact) => {
    const count = seen.get(fact.id) ?? 0;
    seen.set(fact.id, count + 1);
    return count ? { ...fact, id: `${fact.id}-${count + 1}` } : fact;
  });
}

function around(points: readonly { x: number; y: number }[], radius: number) {
  const [first] = [...points].sort((a, b) => a.y - b.y || a.x - b.x);
  return { x: first?.x ?? 0, y: first?.y ?? 0, radius };
}

function ratioWord(name: Extract<Relation, { kind: "series" }>["ratioName"]) {
  return {
    golden: "the golden ratio",
    "root-two": "√2",
    double: "doubling",
    whole: "whole steps",
  }[name];
}

/**
 * How the outline is drawn: a taper to a point, thick and thin strokes, smooth joins. Measured
 * from the outline, so they are true of this drawing; the words say what, never why. A mark has
 * at most one of each, so each keeps one id however its numbers change.
 */
function craftFacts(analysis: ConstructionAnalysis, craft: CurveCraft): Fact[] {
  const { frame, outline } = analysis;
  const widths = craft.samples.map((sample) => sample.width).sort((a, b) => a - b);
  if (widths.length < 12) return [];
  // The middle of the thinnest and of the thickest fifth: one pinched or bulging sample is
  // not the stroke, and a median of many samples is steadier than any one of them.
  const fifth = Math.max(1, Math.floor(widths.length / 5));
  // Widths are measured on samples: a whole number within half the tight tolerance is the
  // width the designer drew, and the rest is the measure's own grain.
  const clean = (value: number) =>
    Math.abs(value - Math.round(value)) <= frame.tight / 2 ? Math.round(value) : value;
  const thin = clean(widths[Math.floor(fifth / 2)]!);
  const thick = clean(widths[widths.length - 1 - Math.floor(fifth / 2)]!);
  const perimeter = outline.edges.reduce((sum, edge) => sum + edgeLength(edge), 0) || 1;
  const curved =
    outline.edges
      .filter((edge) => edge.kind !== "line")
      .reduce((sum, edge) => sum + edgeLength(edge), 0) / perimeter;
  const measured: Pick<Fact, "provenance" | "tier" | "deviation"> = {
    provenance: "observed",
    tier: "exact",
    deviation: 0,
  };
  const facts: Fact[] = [];
  // A taper: the mark thickens away from its sharp points.
  const tip = craft.tips[0];
  if (
    tip &&
    rankCorrelation(craft.samples.map((sample) => [nearestTip(sample.point), sample.width])) >= 0.5
  )
    facts.push({
      ...measured,
      id: factId("taper", ["mark"]),
      kind: "taper",
      support: curved,
      focus: { ...tip.point, radius: Math.max(thick, frame.size * 0.1) },
      values: { thick, angle: tip.angle, tips: craft.tips.length },
      sentence:
        craft.tips.length === 1
          ? `Tapers from ${format(thick)} to a sharp point`
          : `Tapers from ${format(thick)} to ${craft.tips.length} sharp points`,
    });
  // Thick and thin: only on a mark of strokes, where the width is the stroke's, not a blob's.
  else if (thick <= frame.size * 0.25 && thick >= thin * 1.3) {
    const near = (width: number) =>
      craft.samples.reduce((best, sample) =>
        Math.abs(sample.width - width) < Math.abs(best.width - width) ? sample : best,
      );
    const thinnest = near(thin);
    facts.push({
      ...measured,
      id: factId("contrast", ["mark"]),
      kind: "contrast",
      support: curved,
      focus: { ...thinnest.point, radius: Math.max(thick * 1.5, frame.size * 0.08) },
      values: { thin, thick, ratio: thick / thin },
      sentence: `Strokes run from ${format(thin)} to ${format(thick)} wide`,
    });
  }
  const { smooth, curvature, corners } = craft.joins;
  if (smooth >= 3)
    facts.push({
      ...measured,
      id: factId("joins", ["mark"]),
      kind: "joins",
      support: curved,
      focus: { x: frame.center.x, y: frame.center.y, radius: frame.size / 2 },
      values: { smooth, curvature, corners },
      sentence:
        curvature === smooth
          ? `${countWord(smooth, "join")} without a corner, each keeping its curvature`
          : `${countWord(smooth, "join")} without a corner, ${curvature} keeping their curvature`,
    });
  return facts;

  function nearestTip(point: { x: number; y: number }) {
    return Math.min(
      ...craft.tips.map((entry) => Math.hypot(entry.point.x - point.x, entry.point.y - point.y)),
    );
  }
}

/** Spearman's rank correlation of pairs: 1 when the second grows whenever the first does. */
function rankCorrelation(pairs: readonly (readonly [number, number])[]) {
  const ranks = (values: readonly number[]) => {
    const order = values
      .map((value, index): [number, number] => [value, index])
      .sort((a, b) => a[0] - b[0]);
    const rank: number[] = [];
    order.forEach(([, index], position) => (rank[index] = position));
    return rank;
  };
  const a = ranks(pairs.map((pair) => pair[0]));
  const b = ranks(pairs.map((pair) => pair[1]));
  const n = pairs.length;
  const squared = a.reduce((sum, rank, index) => sum + (rank - b[index]!) ** 2, 0);
  return n > 1 ? 1 - (6 * squared) / (n * (n * n - 1)) : 0;
}

/**
 * Shapes the pieces draw together in the white space between them. The engine finds and
 * measures the shape; naming it (an arrow, a bird) is the director's.
 */
function spaceFacts(analysis: ConstructionAnalysis): Fact[] {
  const { frame } = analysis;
  const box =
    (frame.bounds.maxX - frame.bounds.minX) * (frame.bounds.maxY - frame.bounds.minY) || 1;
  return negativeSpaces(analysis.outline).map((space) => {
    const width = space.bounds.maxX - space.bounds.minX;
    const height = space.bounds.maxY - space.bounds.minY;
    const at = (value: number, from: number) => ((value - from) / frame.size).toFixed(2);
    return {
      id: factId("space", [
        at(space.center.x, frame.bounds.minX),
        at(space.center.y, frame.bounds.minY),
      ]),
      kind: "space",
      provenance: "observed",
      tier: "exact",
      deviation: 0,
      support: space.area / box,
      focus: { ...space.center, radius: Math.max(width, height) * 0.75 },
      values: { area: space.area, width, height, share: (space.area / box) * 100 },
      sentence: `A closed shape in the white space between ${countWord(space.pieces.length, "piece")}`,
    };
  });
}

/** "12 arcs", "1 arc". */
function countWord(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** Directions are measured with y down; designers read angles counter-clockwise from the right. */
function degreesUp(direction: number) {
  const degrees = (180 - (direction * 180) / Math.PI) % 180;
  return Math.abs(degrees) < 1e-9 ? 0 : degrees;
}

function axisWord(angle: number) {
  const degrees = ((angle * 180) / Math.PI) % 180;
  if (Math.abs(degrees - 90) < 0.5) return "the vertical axis";
  if (degrees < 0.5 || degrees > 179.5) return "the horizontal axis";
  return `a ${Math.round(degreesUp(angle))}° axis`;
}
