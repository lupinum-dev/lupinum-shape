import type { DimensionId } from "./ids";
import type { SketchDimension } from "./dimension";

/**
 * Named parameters: a driving dimension may carry a `name` (for example `gap`)
 * and an `expression` over other dimensions (for example `gap * 2`). The
 * constraint value stays the solver's source of truth; an expression only
 * derives that value, and validation keeps both in agreement. The AST remains
 * JSON-serializable: constants have their own nodes (never parameter references),
 * and function calls store a name and argument nodes, not executable functions.
 */

export const parameterNamePattern = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function isParameterConstant(name: string): name is "phi" | "pi" {
  return name === "phi" || name === "pi";
}

export type ParameterExpression =
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "constant"; readonly name: "phi" | "pi" }
  | { readonly kind: "call"; readonly name: string; readonly args: readonly ParameterExpression[] }
  | { readonly kind: "reference"; readonly name: string }
  | { readonly kind: "negate"; readonly operand: ParameterExpression }
  | {
      readonly kind: "binary";
      readonly operator: "+" | "-" | "*" | "/" | "^";
      readonly left: ParameterExpression;
      readonly right: ParameterExpression;
    };

export type ParameterParseResult =
  | { readonly ok: true; readonly expression: ParameterExpression }
  | { readonly ok: false; readonly message: string };

const tokenPattern = /\s*(\d+(?:\.\d+)?(?:e[+-]?\d+)?|\.\d+|[A-Za-z_][A-Za-z0-9_]*|[-+*/^(),])/iy;

/** Parses arithmetic, right-associative powers, constants and function calls. */
export function parseParameterExpression(text: string): ParameterParseResult {
  const tokens: string[] = [];
  tokenPattern.lastIndex = 0;
  const source = text.trim();
  if (source === "") return { message: "Enter a value or a formula", ok: false };
  while (tokenPattern.lastIndex < source.length) {
    const start = tokenPattern.lastIndex;
    const match = tokenPattern.exec(source);
    if (!match || match.index !== start) {
      return { message: `Cannot read “${source.slice(start).trim()}”`, ok: false };
    }
    tokens.push(match[1]!);
  }

  let index = 0;
  const peek = () => tokens[index];
  const next = () => tokens[index++];

  function expression(): ParameterExpression | string {
    let left = term();
    while (typeof left !== "string" && (peek() === "+" || peek() === "-")) {
      const operator = next() as "+" | "-";
      const right = term();
      if (typeof right === "string") return right;
      left = { kind: "binary", left, operator, right };
    }
    return left;
  }

  function term(): ParameterExpression | string {
    let left = factor();
    while (typeof left !== "string" && (peek() === "*" || peek() === "/")) {
      const operator = next() as "*" | "/";
      const right = factor();
      if (typeof right === "string") return right;
      left = { kind: "binary", left, operator, right };
    }
    return left;
  }

  function factor(): ParameterExpression | string {
    if (peek() === "-") {
      next();
      const operand = factor();
      return typeof operand === "string" ? operand : { kind: "negate", operand };
    }
    if (peek() === "+") {
      next();
      return factor();
    }
    return power();
  }

  function power(): ParameterExpression | string {
    const left = primary();
    if (typeof left === "string" || peek() !== "^") return left;
    next();
    // The right operand accepts a sign and another power: 2^-2, 2^3^2.
    const right = factor();
    return typeof right === "string" ? right : { kind: "binary", left, operator: "^", right };
  }

  function primary(): ParameterExpression | string {
    const token = next();
    if (token === undefined) return "The formula ends too early";
    if (token === "(") {
      const inner = expression();
      if (typeof inner === "string") return inner;
      return next() === ")" ? inner : "A closing parenthesis is missing";
    }
    if (/^[\d.]/.test(token)) return { kind: "number", value: Number(token) };
    if (parameterNamePattern.test(token)) {
      if (peek() === "(") {
        if (!["sqrt", "min", "max", "round"].includes(token)) return `Unknown function “${token}”`;
        next();
        const args: ParameterExpression[] = [];
        if (peek() !== ")") {
          while (true) {
            const argument = expression();
            if (typeof argument === "string") return argument;
            args.push(argument);
            if (peek() !== ",") break;
            next();
          }
        }
        if (next() !== ")") return "A closing parenthesis is missing";
        if (token === "sqrt" || token === "round") {
          if (args.length !== 1) return `${token} needs exactly one argument`;
        } else if (args.length === 0) return `${token} needs at least one argument`;
        return { kind: "call", name: token, args };
      }
      return isParameterConstant(token)
        ? { kind: "constant", name: token }
        : { kind: "reference", name: token };
    }
    return `Unexpected “${token}”`;
  }

  const parsed = expression();
  if (typeof parsed === "string") return { message: parsed, ok: false };
  if (index !== tokens.length) return { message: `Unexpected “${tokens[index]}”`, ok: false };
  return { expression: parsed, ok: true };
}

export function expressionReferences(expression: ParameterExpression): string[] {
  switch (expression.kind) {
    case "number":
    case "constant":
      return [];
    case "call":
      return expression.args.flatMap(expressionReferences);
    case "reference":
      return [expression.name];
    case "negate":
      return expressionReferences(expression.operand);
    case "binary":
      return [...expressionReferences(expression.left), ...expressionReferences(expression.right)];
  }
}

/** True when the text is just a number, so it sets a value instead of a formula. */
export function isPlainNumberExpression(expression: ParameterExpression): boolean {
  return (
    expression.kind === "number" ||
    (expression.kind === "negate" && expression.operand.kind === "number")
  );
}

export function evaluateParameterExpression(
  expression: ParameterExpression,
  lookup: (name: string) => number | undefined,
):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly message: string } {
  const evaluateNode = (node: ParameterExpression): number | string => {
    switch (node.kind) {
      case "number":
        return node.value;
      case "constant":
        return node.name === "phi" ? (1 + Math.sqrt(5)) / 2 : Math.PI;
      case "call": {
        if (!["sqrt", "min", "max", "round"].includes(node.name))
          return `Unknown function “${node.name}”`;
        if (node.name === "sqrt" || node.name === "round") {
          if (node.args.length !== 1) return `${node.name} needs exactly one argument`;
        } else if (node.args.length === 0) return `${node.name} needs at least one argument`;
        const values: number[] = [];
        for (const argument of node.args) {
          const value = visit(argument);
          if (typeof value === "string") return value;
          values.push(value);
        }
        if (node.name === "sqrt")
          return values[0]! < 0 ? "sqrt cannot take a negative number" : Math.sqrt(values[0]!);
        if (node.name === "round") return Math.round(values[0]!);
        return values.reduce((result, value) =>
          node.name === "min" ? Math.min(result, value) : Math.max(result, value),
        );
      }
      case "reference": {
        const value = lookup(node.name);
        return value === undefined ? `There is no parameter named “${node.name}”` : value;
      }
      case "negate": {
        const value = visit(node.operand);
        return typeof value === "string" ? value : -value;
      }
      case "binary": {
        const left = visit(node.left);
        if (typeof left === "string") return left;
        const right = visit(node.right);
        if (typeof right === "string") return right;
        if (node.operator === "/" && right === 0) return "The formula divides by zero";
        return node.operator === "+"
          ? left + right
          : node.operator === "-"
            ? left - right
            : node.operator === "*"
              ? left * right
              : node.operator === "/"
                ? left / right
                : left ** right;
      }
    }
  };
  const visit = (node: ParameterExpression): number | string => {
    const value = evaluateNode(node);
    return typeof value === "number" && !Number.isFinite(value)
      ? "The formula has no finite value"
      : value;
  };
  const value = visit(expression);
  if (typeof value === "string") return { message: value, ok: false };
  return { ok: true, value };
}

/** The name a formula uses for a dimension: its given name, or its id. */
export function dimensionParameterName(dimension: SketchDimension): string {
  return dimension.name ?? dimension.id;
}

export type ParameterIssue = { readonly dimensionId: DimensionId; readonly message: string };

/**
 * Orders formula dimensions so each comes after the dimensions it reads.
 * Rejects unknown names, formulas that read themselves, and cycles.
 */
export function orderParameterExpressions(
  dimensions: readonly SketchDimension[],
  /** Names from the parameter table, which a dimension may read as they are. */
  tableNames: ReadonlySet<string> = new Set(),
):
  | { readonly ok: true; readonly order: readonly SketchDimension[] }
  | { readonly ok: false; readonly issue: ParameterIssue } {
  const byName = new Map<string, SketchDimension>();
  for (const dimension of dimensions) {
    if (dimension.name !== undefined && isParameterConstant(dimension.name))
      return {
        issue: { dimensionId: dimension.id, message: `${dimension.name} is a built-in constant` },
        ok: false,
      };
    byName.set(dimension.id, dimension);
    if (dimension.name) byName.set(dimension.name, dimension);
  }
  const dependencies = new Map<DimensionId, DimensionId[]>();
  for (const dimension of dimensions) {
    if (dimension.expression === undefined) continue;
    const parsed = parseParameterExpression(dimension.expression);
    if (!parsed.ok)
      return { issue: { dimensionId: dimension.id, message: parsed.message }, ok: false };
    const reads: DimensionId[] = [];
    for (const name of expressionReferences(parsed.expression)) {
      const target = byName.get(name);
      if (!target && tableNames.has(name)) continue;
      if (!target)
        return {
          issue: { dimensionId: dimension.id, message: `There is no parameter named “${name}”` },
          ok: false,
        };
      if (target.id === dimension.id)
        return {
          issue: {
            dimensionId: dimension.id,
            message: `${dimensionParameterName(dimension)} cannot use itself`,
          },
          ok: false,
        };
      reads.push(target.id);
    }
    dependencies.set(dimension.id, reads);
  }

  const order: SketchDimension[] = [];
  const state = new Map<DimensionId, "visiting" | "done">();
  const byId = new Map(dimensions.map((dimension) => [dimension.id, dimension]));
  const visit = (id: DimensionId, trail: readonly DimensionId[]): ParameterIssue | null => {
    if (state.get(id) === "done") return null;
    if (state.get(id) === "visiting") {
      const names = [...trail.slice(trail.indexOf(id)), id].map((entry) => {
        const dimension = byId.get(entry);
        return dimension ? dimensionParameterName(dimension) : entry;
      });
      return {
        dimensionId: id,
        message: `These formulas depend on each other: ${names.join(" → ")}`,
      };
    }
    state.set(id, "visiting");
    for (const dependency of dependencies.get(id) ?? []) {
      const issue = visit(dependency, [...trail, id]);
      if (issue) return issue;
    }
    state.set(id, "done");
    const dimension = byId.get(id);
    if (dimension?.expression !== undefined) order.push(dimension);
    return null;
  };
  for (const dimension of dimensions) {
    if (dimension.expression === undefined) continue;
    const issue = visit(dimension.id, []);
    if (issue) return { issue, ok: false };
  }
  return { ok: true, order };
}

export type SketchParameter = { readonly name: string; readonly expression: string };

export type ParameterTableResult =
  | { readonly ok: true; readonly values: ReadonlyMap<string, number> }
  | { readonly ok: false; readonly name: string; readonly message: string };

/**
 * Values of the parameter table (`corner = 8`, `band = corner * 20`). Table
 * parameters read only each other, so they are known before any dimension.
 */
export function evaluateParameterTable(
  parameters: readonly SketchParameter[] | undefined,
): ParameterTableResult {
  for (const parameter of parameters ?? []) {
    if (isParameterConstant(parameter.name))
      return {
        ok: false,
        name: parameter.name,
        message: `${parameter.name} is a built-in constant`,
      };
  }
  const byName = new Map((parameters ?? []).map((parameter) => [parameter.name, parameter]));
  const values = new Map<string, number>();
  const visiting = new Set<string>();
  const visit = (parameter: SketchParameter): { name: string; message: string } | null => {
    if (values.has(parameter.name)) return null;
    if (visiting.has(parameter.name))
      return { message: `${parameter.name} depends on itself`, name: parameter.name };
    visiting.add(parameter.name);
    const parsed = parseParameterExpression(parameter.expression);
    if (!parsed.ok) return { message: parsed.message, name: parameter.name };
    for (const reference of expressionReferences(parsed.expression)) {
      const target = byName.get(reference);
      if (!target)
        return {
          message: `${parameter.name} uses “${reference}”, which is not in the parameter table`,
          name: parameter.name,
        };
      const issue = visit(target);
      if (issue) return issue;
    }
    const evaluated = evaluateParameterExpression(parsed.expression, (name) => values.get(name));
    if (!evaluated.ok) return { message: evaluated.message, name: parameter.name };
    visiting.delete(parameter.name);
    values.set(parameter.name, evaluated.value);
    return null;
  };
  for (const parameter of parameters ?? []) {
    const issue = visit(parameter);
    if (issue) return { ...issue, ok: false };
  }
  return { ok: true, values };
}
