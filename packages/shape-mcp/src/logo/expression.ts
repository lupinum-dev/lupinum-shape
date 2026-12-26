import { goldenRatio } from "@lupinum/shape/export";
import { LogoError, nearest } from "./errors";

/**
 * Numbers in a logo description: `12`, `"gap * 2"`, `"5u"`, `"ear.r / phi"`. Angles are degrees.
 * A small parser instead of `eval`: a description never runs code.
 */
export type NumberInput = number | string;
export type Lookup = (name: string) => number | undefined;

const functions: Readonly<Record<string, (...values: number[]) => number>> = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  min: Math.min,
  max: Math.max,
  round: Math.round,
  floor: Math.floor,
  hypot: Math.hypot,
  sin: (value) => Math.sin(radians(value)),
  cos: (value) => Math.cos(radians(value)),
  tan: (value) => Math.tan(radians(value)),
  asin: (value) => degrees(Math.asin(value)),
  acos: (value) => degrees(Math.acos(value)),
  atan2: (y, x) => degrees(Math.atan2(y!, x!)),
};

const constants: Readonly<Record<string, number>> = {
  pi: Math.PI,
  phi: goldenRatio,
};

export const reservedNames: ReadonlySet<string> = new Set([
  ...Object.keys(functions),
  ...Object.keys(constants),
]);

export function radians(value: number) {
  return (value * Math.PI) / 180;
}
export function degrees(value: number) {
  return (value * 180) / Math.PI;
}

type Token = { readonly kind: "number" | "name" | "sign"; readonly text: string };

export function evaluate(
  input: NumberInput,
  lookup: Lookup,
  where: string,
  names: Iterable<string>,
) {
  if (typeof input === "number") {
    if (!Number.isFinite(input)) throw new LogoError(`${where}: not a finite number`);
    return input;
  }
  const tokens = tokenize(input, where);
  let at = 0;
  const peek = () => tokens[at];
  const take = (text: string) => {
    if (peek()?.kind === "sign" && peek()?.text === text) {
      at += 1;
      return true;
    }
    return false;
  };
  const fail = (detail: string): never => {
    throw new LogoError(`${where}: "${input}" ${detail}`);
  };

  const sum = (): number => {
    let value = product();
    for (;;) {
      if (take("+")) value += product();
      else if (take("-")) value -= product();
      else return value;
    }
  };
  const product = (): number => {
    let value = sign();
    for (;;) {
      if (take("*")) value *= sign();
      else if (take("/")) value /= sign();
      // `5u` and `2(a + b)` multiply.
      else if (peek()?.kind === "name" || (peek()?.kind === "sign" && peek()?.text === "("))
        value *= power();
      else return value;
    }
  };
  const sign = (): number => (take("-") ? -sign() : take("+") ? sign() : power());
  const power = (): number => {
    const base = atom();
    return take("^") ? base ** sign() : base;
  };
  const atom = (): number => {
    const token = peek();
    if (!token) return fail("ends too early");
    at += 1;
    if (token.kind === "number") return Number(token.text);
    if (token.kind === "name") {
      const call = functions[token.text];
      if (call && take("(")) {
        const values = [sum()];
        while (take(",")) values.push(sum());
        if (!take(")")) fail('misses ")"');
        return call(...values);
      }
      const value = constants[token.text] ?? lookup(token.text);
      return (
        value ??
        fail(`names "${token.text}", which is not known here.${nearest(token.text, names)}`)
      );
    }
    if (token.text === "(") {
      const value = sum();
      if (!take(")")) fail('misses ")"');
      return value;
    }
    return fail(`has an unexpected "${token.text}"`);
  };

  const value = sum();
  if (at < tokens.length) fail(`has an unexpected "${tokens[at]!.text}"`);
  if (!Number.isFinite(value)) fail("is not a finite number");
  return value;
}

function tokenize(input: string, where: string): Token[] {
  const tokens: Token[] = [];
  const pattern = /\s*(?:(\d+(?:\.\d+)?|\.\d+)|([A-Za-z_]\w*(?:\.\w+)*)|([-+*/^(),]))/y;
  let at = 0;
  const text = input.trimEnd();
  while (at < text.length) {
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (!match) throw new LogoError(`${where}: cannot read "${text.slice(at)}" in "${input}"`);
    at = pattern.lastIndex;
    if (match[1] !== undefined) tokens.push({ kind: "number", text: match[1] });
    else if (match[2] !== undefined) tokens.push({ kind: "name", text: match[2] });
    else tokens.push({ kind: "sign", text: match[3]! });
  }
  if (!tokens.length) throw new LogoError(`${where}: is empty`);
  return tokens;
}
