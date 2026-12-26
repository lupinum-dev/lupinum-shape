import { describe, expect, it } from "vitest";
import { operationForKey, operationForName, operations, shortcutLabel } from "./operations";

describe("operations", () => {
  // Catches two operations claiming one key, as Tangent and Trim both claimed T.
  it("gives every key to one operation", () => {
    const keys = operations.flatMap((operation) =>
      operation.key ? [shortcutLabel(operation.key)] : [],
    );
    expect(keys.filter((key, index) => keys.indexOf(key) !== index)).toEqual([]);
  });

  // Catches one typed name starting two different operations.
  it("gives every command line name to one operation", () => {
    const names = operations.flatMap((operation) => operation.aliases);
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  });

  // Catches a letter that does one thing as a key and another typed: E applied Equal
  // on the canvas but deleted the selection in the command line.
  it("means the same thing as a key and as a typed letter", () => {
    const clashes = operations.flatMap((operation) => {
      const key = operation.key;
      if (!key || key.mod || key.shift || key.key.length !== 1) return [];
      const typed = operationForName(key.key);
      return typed && typed !== operation ? [`${key.key}: ${operation.id} vs ${typed.id}`] : [];
    });
    expect(clashes).toEqual([]);
  });

  // Catches Shift being ignored, so ⇧T would trim instead of extend.
  it.each([
    ["t", false, "trim"],
    ["t", true, "extend"],
    ["b", false, "fill"],
    ["b", true, "stroke"],
  ])("key %s (shift %s) starts %s", (key, shift, id) => {
    expect(operationForKey(key, { mod: false, shift }, "build")?.id).toBe(id);
  });

  // Catches Build shortcuts firing in Sheet: typing a note's text lost "Sh" to Scale and
  // Horizontal before the field had focus.
  it.each([
    ["s", true],
    ["h", false],
    ["l", false],
  ])("key %s (shift %s) does nothing in Present", (key, shift) => {
    expect(operationForKey(key, { mod: false, shift }, "present")).toBeUndefined();
  });
});
