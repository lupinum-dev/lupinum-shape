import { circleOf, formatUnits, type MarkModel } from "./deckGeometry";
import type { SlideSink } from "./deckSvg";

const numberWords = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
  "twenty",
];

/** Shown for a token whose geometry is gone; the issue names what is missing. */
const missing = "—";

/**
 * Words with every `{token}` filled from the mark as it is now. `local` holds the tool's own
 * tokens (`{value}` of a measure, `{r}` of a circle label). A `|word` or `|Word` suffix writes a
 * whole number as a word; `|upper` capitalises.
 */
export function fillTemplate(
  text: string,
  model: MarkModel,
  sink: SlideSink,
  local: Readonly<Record<string, string>> = {},
): string {
  return text.replace(/\{([^{}]+)\}/g, (token, body: string) => {
    const [name = "", filter] = body.split("|");
    const value = local[name] ?? markToken(name, model, sink);
    if (value === null) {
      sink.issue("unknown-token", `${token} names nothing on this mark`);
      return token;
    }
    return filtered(value, filter);
  });
}

function markToken(name: string, model: MarkModel, sink: SlideSink): string | null {
  const [kind, ...rest] = name.split(":");
  const id = rest.join(":");
  if (name === "unit") return model.unit.symbol;
  if (name === "title") return model.document.title;
  if (name === "width") return formatUnits(model, model.painted.maxX - model.painted.minX);
  if (name === "height") return formatUnits(model, model.painted.maxY - model.painted.minY);
  if (kind === "r" || kind === "d") {
    const entity = model.entities.get(id);
    const circle = entity ? circleOf(entity) : null;
    if (!circle) {
      sink.issue("missing-ref", `{${name}}: no circle or arc "${id}"`);
      return missing;
    }
    return formatUnits(model, kind === "r" ? circle.radius : circle.radius * 2);
  }
  if (kind === "name") {
    const entity = model.entities.get(id);
    if (entity) return entity.label ?? id;
    sink.issue("missing-ref", `{${name}}: no entity "${id}"`);
    return missing;
  }
  if (kind === "count") {
    const { sketch } = model.document;
    if (id === "circles")
      return String(
        [...model.entities.values()].filter((entity) => entity.kind === "circle").length,
      );
    if (id === "fills") return String(sketch.regions.length);
    if (id.startsWith("clauses:")) {
      const region = sketch.regions.find((entry) => String(entry.id) === id.slice(8));
      if (!region) {
        sink.issue("missing-ref", `{${name}}: no fill "${id.slice(8)}"`);
        return missing;
      }
      return String(region.area ? 1 + (region.area.alternatives?.length ?? 0) : 1);
    }
    return null;
  }
  if (kind === "hex" || kind === "rgb") {
    const region = model.document.sketch.regions.find((entry) => String(entry.id) === id);
    if (!region) {
      sink.issue("missing-ref", `{${name}}: no fill "${id}"`);
      return missing;
    }
    if (typeof region.fill !== "string" || !region.fill.startsWith("#")) return missing;
    return kind === "hex" ? region.fill.toUpperCase() : rgbOf(region.fill);
  }
  return null;
}

export function rgbOf(hex: string) {
  return [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(" ");
}

function filtered(value: string, filter: string | undefined) {
  if (filter === "upper") return value.toUpperCase();
  if (filter === "word" || filter === "Word") {
    const number = Number(value);
    const word = Number.isInteger(number) ? numberWords[number] : undefined;
    if (!word) return value;
    return filter === "Word" ? word[0]!.toUpperCase() + word.slice(1) : word;
  }
  return value;
}
