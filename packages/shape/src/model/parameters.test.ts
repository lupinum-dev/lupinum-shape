import { describe, expect, it } from "vitest";
import {
  evaluateParameterExpression,
  evaluateParameterTable,
  expressionReferences,
  parseParameterExpression,
} from "./parameters";

describe("parameter formulas", () => {
  it.each([
    ["13 * phi", 21.0344418537],
    ["8 * phi ^ 2", 20.94427191],
    ["pi * 2", 6.2831853072],
    ["-2 ^ 2", -4],
    ["2 ^ 3 ^ 2", 512],
    ["2 ^ -2", 0.25],
    ["(-2) ^ 2", 4],
    ["2 * 3 ^ 2 + 1", 19],
    ["sqrt(2) * 10", 14.1421356237],
    ["min(3, gap)", 3],
    ["max(3, gap, 4)", 5],
    ["max(min(gap, 3), sqrt(4), 1)", 3],
    ["round(2.5)", 3],
  ])("evaluates %s", (text, expected) => {
    const parsed = parseParameterExpression(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error(parsed.message);
    const evaluated = evaluateParameterExpression(parsed.expression, (name) =>
      name === "gap" ? 5 : undefined,
    );
    expect(evaluated.ok).toBe(true);
    if (!evaluated.ok) throw new Error(evaluated.message);
    expect(evaluated.value).toBeCloseTo(expected, 8);
  });

  it.each([
    ["sqrt(-1)", "sqrt cannot take a negative number"],
    ["foo(2)", "Unknown function “foo”"],
    ["1 / 0", "The formula divides by zero"],
    ["2 ^ 1024", "The formula has no finite value"],
    ["min(2 ^ 1024, 3)", "The formula has no finite value"],
    ["sqrt()", "sqrt needs exactly one argument"],
    ["round(1, 2)", "round needs exactly one argument"],
    ["min()", "min needs at least one argument"],
    ["max(1,)", "Unexpected “)”"],
    ["sqrt(2", "A closing parenthesis is missing"],
  ])("fails clearly for %s", (text, message) => {
    const parsed = parseParameterExpression(text);
    const result = parsed.ok
      ? evaluateParameterExpression(parsed.expression, () => undefined)
      : parsed;
    expect(result).toEqual({ ok: false, message });
  });

  it.each([
    ["gap * phi", ["gap"]],
    ["min(gap, pi) + sqrt(unit * phi)", ["gap", "unit"]],
  ])("reports only parameter dependencies in %s", (text, references) => {
    const parsed = parseParameterExpression(text);
    if (!parsed.ok) throw new Error(parsed.message);
    expect(expressionReferences(parsed.expression)).toEqual(references);
  });

  it.each(["phi", "pi"])("rejects table entries named %s", (name) => {
    expect(evaluateParameterTable([{ name, expression: "3" }])).toEqual({
      ok: false,
      name,
      message: `${name} is a built-in constant`,
    });
  });

  it("orders table formulas by call arguments while ignoring constants", () => {
    const result = evaluateParameterTable([
      { name: "radius", expression: "max(unit * phi, sqrt(2))" },
      { name: "unit", expression: "10" },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.message);
    expect(result.values.get("radius")).toBeCloseTo(16.1803398875, 8);
  });
});
