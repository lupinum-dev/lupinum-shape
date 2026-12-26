import { describe, expect, it } from "vitest";

const sourceModules = import.meta.glob("./**/*.{ts,vue}", {
  eager: true,
  import: "default",
  query: "?raw",
}) as Record<string, string>;

type SourceEntry = readonly [path: string, source: string];

describe("architecture boundaries", () => {
  it("consumes shape only through declared package entry points", () => {
    const allowed = new Set([
      "@lupinum/shape",
      "@lupinum/shape/commands",
      "@lupinum/shape/constraints",
      "@lupinum/shape/export",
      "@lupinum/shape/geometry",
      "@lupinum/shape/model",
      "@lupinum/shape/schema",
      "@lupinum/shape/transactions",
    ]);
    const violations = productionEntries().flatMap(([path, source]) =>
      importSpecifiers(source).flatMap((specifier) => {
        if (specifier === "@lupinum/shape" || specifier.startsWith("@lupinum/shape/")) {
          return allowed.has(specifier) ? [] : [`${path}: imports undeclared ${specifier}`];
        }
        return specifier.includes("packages/shape")
          ? [`${path}: reaches into shape source through ${specifier}`]
          : [];
      }),
    );

    expect(violations).toEqual([]);
  });

  it("never mutates the sketch in place; only commands change it", () => {
    const violations = productionEntries().flatMap(([path, source]) => {
      return matchingLines(
        path,
        source,
        /\b(?:state|sketch|document\.sketch)\.(?:entities|constraints|dimensions)\.(?:push|splice|pop|shift|unshift|sort|reverse)\s*\(/,
      );
    });

    expect(violations).toEqual([]);
  });

  it("keeps direct sketch entity id lookup centralized", () => {
    const violations = productionEntries().flatMap(([path, source]) => {
      return matchingLines(
        path,
        source,
        /\b(?:state|sketch|document\.sketch)\.entities\.find\s*\(/,
      );
    });

    expect(violations).toEqual([]);
  });

  it("keeps direct sketch constraint and dimension id lookup centralized", () => {
    const violations = productionEntries().flatMap(([path, source]) => {
      return matchingLines(
        path,
        source,
        /\.(?:constraints|dimensions)\.find\s*\(\s*\([^)]*\)\s*=>\s*[^)]*\.id\s*===/,
      );
    });

    expect(violations).toEqual([]);
  });

  it("keeps unsafe ID branding confined to generation and validated construction paths", () => {
    const violations = productionEntries().flatMap(([path, source]) => {
      return matchingLines(
        path,
        source,
        /\bunsafeBrand(?:Entity|Constraint|Dimension|DimensionalConstraint|Variable|Variant)Id\b/,
      );
    });

    expect(violations).toEqual([]);
  });

  it("keeps production code off generic deep-clone shortcuts", () => {
    const violations = productionEntries().flatMap(([path, source]) => {
      return [
        ...matchingLines(path, source, /\bstructuredClone\s*\(/),
        ...matchingLines(path, source, /JSON\.parse\s*\(\s*JSON\.stringify\s*\(/),
      ];
    });

    expect(violations).toEqual([]);
  });

  it("keeps Effect runtime execution at the host boundary", () => {
    const allowedPrefixes = [
      "state/agentBridge.ts",
      // The Studio's single project-file decode boundary.
      "state/projectFile.ts",
    ];
    const violations = productionEntries().flatMap(([path, source]) => {
      if (allowedPrefixes.some((prefix) => path.startsWith(prefix))) return [];
      return matchingLines(
        path,
        source,
        /\bEffect\.run\w*\b|\.\s*run(?:Promise|PromiseExit|Sync|SyncExit)\(/,
      );
    });

    expect(violations).toEqual([]);
  });
});

function productionEntries(): SourceEntry[] {
  return Object.entries(sourceModules)
    .map(([path, source]) => [cleanPath(path), source] as const)
    .filter(([path]) => !isTestPath(path));
}

function importSpecifiers(source: string) {
  const imports: string[] = [];
  for (const match of source.matchAll(/\bimport\b[^"']*["']([^"']+)["']/g)) {
    const specifier = match[1];
    if (specifier) imports.push(specifier);
  }
  return imports;
}

function matchingLines(path: string, source: string, pattern: RegExp) {
  return source
    .split("\n")
    .flatMap((line, index) => (pattern.test(line) ? [`${path}:${index + 1}: ${line.trim()}`] : []));
}

function isTestPath(path: string) {
  return path.endsWith(".test.ts");
}

function cleanPath(path: string) {
  return path.replace(/^\.\//, "");
}
