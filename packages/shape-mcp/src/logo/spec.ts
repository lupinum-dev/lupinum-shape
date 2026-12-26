import { LogoError, nearest } from "./errors";
import type { NumberInput } from "./expression";

/**
 * A logo as a short description: named shapes, and fills that combine them. It is the source of a
 * logo an agent draws; the Studio project, the SVG files and every slide are built from it.
 */
export type PointInput = readonly [NumberInput, NumberInput];
export type CornerInput = PointInput | readonly [NumberInput, NumberInput, NumberInput] | string;
export type ShapeInput = Readonly<Record<string, unknown>>;

export type FillInput = {
  readonly id?: string;
  readonly area: string;
  readonly fill?: string | GradientInput;
  readonly round?:
    | NumberInput
    | readonly { readonly at: PointInput | string; readonly r: NumberInput }[];
};
export type GradientInput = { readonly angle?: number; readonly stops: readonly string[] };

export type WordInput = {
  readonly text: string;
  readonly font?: string;
  readonly weight?: number;
  readonly italic?: boolean;
  readonly tracking?: number;
  readonly height?: NumberInput;
  readonly gap?: NumberInput;
  readonly place?: "right" | "below";
  readonly align?: "center" | "base" | "top";
  readonly fill?: string;
};

export type LogoSpec = {
  readonly title: string;
  readonly idea?: string;
  readonly unit?: NumberInput;
  readonly let?: Readonly<Record<string, NumberInput>>;
  readonly colors?: Readonly<Record<string, string>>;
  readonly shapes: Readonly<Record<string, ShapeInput>>;
  readonly mark: readonly FillInput[];
  readonly word?: WordInput;
  /** Name of the logo that stands in below 40 px. */
  readonly small?: string;
};

/** The keys a shape is recognised by, and what else it takes. */
export const shapeKeys = {
  circle: ["r"],
  tangent: ["r", "near"],
  ellipse: ["rx", "ry"],
  rect: ["round"],
  poly: ["round"],
  ngon: ["r", "n", "turn", "round"],
  star: ["r", "inner", "n", "turn", "round"],
  band: ["r", "width", "from", "to", "cap"],
  line: ["width", "bend", "cap", "join", "closed"],
  path: ["at", "scale"],
  text: ["font", "weight", "italic", "size", "tracking", "at", "align"],
  outline: [],
  axis: [],
  area: [],
  grow: ["by", "join"],
  copy: ["move", "turn", "about", "scale", "flip"],
  mirror: ["across"],
  repeat: ["n", "about", "turn", "step"],
} as const satisfies Record<string, readonly string[]>;
export type ShapeKind = keyof typeof shapeKeys;
const kinds = Object.keys(shapeKeys) as ShapeKind[];

const topKeys = ["title", "idea", "unit", "let", "colors", "shapes", "mark", "word", "small"];
const fillKeys = ["id", "area", "fill", "round"];
const wordKeys = [
  "text",
  "font",
  "weight",
  "italic",
  "tracking",
  "height",
  "gap",
  "place",
  "align",
  "fill",
];
const wordPlaces = ["right", "below"];
const wordAligns = ["center", "base", "top"];
const namePattern = /^[A-Za-z_]\w*$/;

export function shapeKind(name: string, input: ShapeInput): ShapeKind {
  const found = kinds.filter((kind) => kind in input);
  if (found.length !== 1)
    throw new LogoError(
      `Shape "${name}" needs exactly one of ${kinds.join(", ")}${found.length ? `; it has ${found.join(" and ")}` : ""}`,
    );
  const kind = found[0]!;
  const allowed: readonly string[] = [kind, "label", ...shapeKeys[kind]];
  checkKeys(input, allowed, `Shape "${name}" (${kind})`);
  return kind;
}

export function readSpec(input: unknown): LogoSpec {
  const spec = record(input, "The logo");
  checkKeys(spec, topKeys, "The logo");
  if (typeof spec.title !== "string" || !spec.title.trim())
    throw new LogoError('The logo needs a "title"');
  const shapes = record(spec.shapes ?? {}, '"shapes"');
  for (const [name, shape] of Object.entries(shapes)) {
    if (!namePattern.test(name))
      throw new LogoError(`"${name}" is no shape name; use letters, digits and "_"`);
    shapeKind(name, record(shape, `Shape "${name}"`));
  }
  for (const name of Object.keys(record(spec.let ?? {}, '"let"')))
    if (!namePattern.test(name))
      throw new LogoError(`"${name}" in "let" is no name; use letters, digits and "_"`);
  if (!Array.isArray(spec.mark) || !spec.mark.length)
    throw new LogoError('"mark" needs at least one fill, such as [{ "area": "a + b - c" }]');
  spec.mark.forEach((fill: unknown, index: number) => {
    const entry = record(fill, `Fill ${index}`);
    checkKeys(entry, fillKeys, `Fill ${index}`);
    if (typeof entry.area !== "string") throw new LogoError(`Fill ${index} needs an "area"`);
  });
  if (spec.small !== undefined && typeof spec.small !== "string")
    throw new LogoError('"small" is the name of another logo');
  if (spec.word !== undefined) {
    const word = record(spec.word, '"word"');
    checkKeys(word, wordKeys, '"word"');
    if (typeof word.text !== "string" || !word.text) throw new LogoError('"word" needs a "text"');
    checkChoice(word.place, wordPlaces, '"word" place');
    checkChoice(word.align, wordAligns, '"word" align');
  }
  return spec as unknown as LogoSpec;
}

function checkChoice(value: unknown, known: readonly string[], where: string) {
  if (value !== undefined && !known.includes(value as string))
    throw new LogoError(`${where} is one of ${known.join(", ")}, not ${JSON.stringify(value)}`);
}

/** Merge a change into a spec: objects merge by key, `null` deletes, anything else replaces. */
export function mergeChange(base: unknown, change: unknown): unknown {
  if (!isRecord(change)) return change;
  const result: Record<string, unknown> = isRecord(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(change)) {
    if (value === null) delete result[key];
    else result[key] = mergeChange(result[key], value);
  }
  return result;
}

/** A change to a logo. A shape that gets another kind starts anew and keeps only its label. */
export function changeSpec(base: unknown, change: unknown): unknown {
  if (!isRecord(base) || !isRecord(change) || !isRecord(base.shapes) || !isRecord(change.shapes))
    return mergeChange(base, change);
  const shapes = { ...base.shapes };
  for (const [name, next] of Object.entries(change.shapes)) {
    const old = shapes[name];
    if (!isRecord(old) || !isRecord(next)) continue;
    const kind = kinds.find((key) => next[key] !== undefined && next[key] !== null);
    if (kind && !(kind in old)) shapes[name] = old.label === undefined ? {} : { label: old.label };
  }
  return mergeChange({ ...base, shapes }, change);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(value: unknown, where: string): Record<string, unknown> {
  if (!isRecord(value)) throw new LogoError(`${where} must be an object`);
  return value;
}

export function checkKeys(value: object, allowed: readonly string[], where: string) {
  for (const key of Object.keys(value))
    if (!allowed.includes(key))
      throw new LogoError(
        `${where} has no "${key}"; it takes ${allowed.join(", ")}.${nearest(key, allowed)}`,
      );
}
