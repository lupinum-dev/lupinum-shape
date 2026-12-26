/// <reference types="vite/client" />

import { describe, expect, it } from "vitest";

const sourceModules = import.meta.glob("./**/*.ts", {
  eager: true,
  import: "default",
  query: "?raw",
}) as Record<string, string>;

describe("shape package boundaries", () => {
  it("organizes source by domain instead of retired architectural layers", () => {
    expect(
      Object.keys(sourceModules).filter((path) => /^\.\/(?:core|kernel)\//.test(path)),
    ).toEqual([]);
  });

  it("has no studio, Vue, DOM, or browser dependency", () => {
    const violations = productionEntries().flatMap(([path, source]) => {
      const imports = importSpecifiers(source).filter(
        (specifier) =>
          specifier === "vue" ||
          specifier.startsWith("@vue/") ||
          specifier.startsWith("@vueuse/") ||
          specifier.includes("apps/studio"),
      );
      const browserGlobals = matchingLines(
        path,
        source,
        /\b(?:window|navigator|localStorage|sessionStorage|HTMLElement|SVGElement|MouseEvent|PointerEvent)\b/,
      );
      return [...imports.map((specifier) => `${path}: imports ${specifier}`), ...browserGlobals];
    });

    expect(violations).toEqual([]);
  });

  it("does not execute Effect runtimes inside the deterministic package", () => {
    const violations = productionEntries().flatMap(([path, source]) =>
      matchingLines(path, source, /\bEffect\.run(?:Promise|PromiseExit|Sync|SyncExit)\b/),
    );

    expect(violations).toEqual([]);
  });
});

function productionEntries() {
  return Object.entries(sourceModules)
    .map(([path, source]) => [path.replace(/^\.\//, ""), source] as const)
    .filter(([path]) => !path.endsWith(".test.ts") && !path.includes("/test/"));
}

function importSpecifiers(source: string) {
  return [...source.matchAll(/\bimport\b[^"']*["']([^"']+)["']/g)].flatMap((match) =>
    match[1] ? [match[1]] : [],
  );
}

function matchingLines(path: string, source: string, pattern: RegExp) {
  return source
    .split("\n")
    .flatMap((line, index) => (pattern.test(line) ? [`${path}:${index + 1}: ${line.trim()}`] : []));
}
