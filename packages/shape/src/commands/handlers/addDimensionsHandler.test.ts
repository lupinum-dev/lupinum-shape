import { sketchFixture } from "../../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { applyAddDimensions, type AddDimensionsPayload } from "./addDimensionsHandler";
import { executeCoreCommandEffect } from "../../test/executeCommandEffect";
import { applyPatchSet, invertPatchSet } from "../../transactions/patchApplier";
import type { ShapeDocument } from "../../model/shapeDocument";
import { defaultExportSettings, shapeDocumentVersion } from "../../model/shapeDocument";
import type { FixtureResolvedLineEntity } from "../../test/sketchFixture";
import type { DimensionalSketchConstraint } from "../../model/constraint";
import { parseShapeDocumentEffect } from "../../schema/parseShapeDocumentEffect";
import { createShapeDocument, serializeShapeDocument } from "../../model/shapeDocument";
import { validateSketchStructure } from "../../constraints/validate";
import { dimensionValue } from "../../model/sketch";
import { applyCommands } from "../applyCommands";
import { importSupportedSvg } from "../../export/svgImport";
import { resolveEntities } from "../../model/resolveEntity";
import type { CoreCommand } from "../commandHandler";
import {
  unsafeBrandConstraintId,
  unsafeBrandDimensionId,
  unsafeBrandEntityId,
  unsafeBrandPointId,
} from "../../model/ids";
function documentWithTwoLines(): ShapeDocument {
  const a: FixtureResolvedLineEntity = {
    id: unsafeBrandEntityId("e1"),
    kind: "line",
    start: { x: 0, y: 0 },
    end: { x: 10, y: 0 },
    construction: false,
  };
  const b: FixtureResolvedLineEntity = {
    id: unsafeBrandEntityId("e2"),
    kind: "line",
    start: { x: 0, y: 5 },
    end: { x: 10, y: 5 },
    construction: false,
  };
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({ entities: [a, b], constraints: [], dimensions: [] }),
    title: "Dim test",
    version: shapeDocumentVersion,
  };
}

function linearDimensionAddition(
  constraintId: string,
  dimensionId: string,
  value: number,
  firstEntityId: string,
  secondEntityId: string,
): AddDimensionsPayload["additions"][number] {
  const constraint: DimensionalSketchConstraint = {
    id: unsafeBrandConstraintId(constraintId),
    mode: "driving",
    type: "distance",
    targets: [
      {
        kind: "point",
        pointId: unsafeBrandPointId(`${firstEntityId}:${firstEntityId === "e1" ? 0 : 1}:start`),
      },
      {
        kind: "point",
        pointId: unsafeBrandPointId(`${secondEntityId}:${secondEntityId === "e1" ? 0 : 1}:start`),
      },
    ],
    value,
  };
  return { constraint, dimensionId: unsafeBrandDimensionId(dimensionId) };
}

describe("applyAddDimensions", () => {
  it("rejects an empty additions list", () => {
    const outcome = applyAddDimensions(documentWithTwoLines(), { additions: [] });
    expect(outcome.ok).toBe(false);
  });

  it("emits a constraintAdd + dimensionAdd pair for a valid addition", () => {
    const outcome = applyAddDimensions(documentWithTwoLines(), {
      additions: [linearDimensionAddition("c1", "d1", 5, "e1", "e2")],
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.patches).toHaveLength(2);
    expect(outcome.patches[0].kind).toBe("constraintAdd");
    expect(outcome.patches[1].kind).toBe("dimensionAdd");
  });

  it("stores reference intent without a duplicate value and derives the live measurement", () => {
    const document = documentWithTwoLines();
    const reference: DimensionalSketchConstraint = {
      id: unsafeBrandConstraintId("reference-distance"),
      mode: "reference",
      targets: [
        { kind: "point", pointId: unsafeBrandPointId("e1:0:start") },
        { kind: "point", pointId: unsafeBrandPointId("e2:1:start") },
      ],
      type: "distance",
    };
    const outcome = applyAddDimensions(document, {
      additions: [{ constraint: reference, dimensionId: unsafeBrandDimensionId("reference") }],
    });
    if (!outcome.ok) throw new Error(outcome.message);
    const dimension = outcome.nextDocument.sketch.dimensions[0];
    if (!dimension) throw new Error("Expected reference dimension");

    expect(outcome.nextDocument.sketch.constraints[0]).not.toHaveProperty("value");
    expect(dimensionValue(outcome.nextDocument.sketch, dimension)).toBe(5);

    const movedSketch = {
      ...outcome.nextDocument.sketch,
      points: outcome.nextDocument.sketch.points.map((point) =>
        point.id === "e2:1:start" ? { ...point, y: 12 } : point,
      ),
    };
    expect(dimensionValue(movedSketch, dimension)).toBe(12);
  });

  it("rejects an addition whose target entity doesn't exist", () => {
    const outcome = applyAddDimensions(documentWithTwoLines(), {
      additions: [linearDimensionAddition("c1", "d1", 5, "e1", "e404")],
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toBe("Dimension target is missing");
  });

  it("rejects duplicate dimensions in the same batch", () => {
    const outcome = applyAddDimensions(documentWithTwoLines(), {
      additions: [
        linearDimensionAddition("c1", "d1", 5, "e1", "e2"),
        linearDimensionAddition("c2", "d2", 7, "e1", "e2"),
      ],
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toBe("Dimension already shown");
  });

  it("accepts a structurally valid driving dimension for the central solver", () => {
    const outcome = applyAddDimensions(documentWithTwoLines(), {
      additions: [linearDimensionAddition("c1", "d1", 7, "e1", "e2")],
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.patches).toHaveLength(2);
  });

  it("patches round-trip cleanly", () => {
    const before = documentWithTwoLines();
    const outcome = applyAddDimensions(before, {
      additions: [linearDimensionAddition("c1", "d1", 5, "e1", "e2")],
    });
    if (!outcome.ok) throw new Error("Expected success");

    const afterSketch = applyPatchSet(before.sketch, outcome.patches);
    expect(afterSketch.constraints).toHaveLength(1);
    expect(afterSketch.dimensions).toHaveLength(1);

    const inverse = invertPatchSet(before.sketch, outcome.patches);
    const backSketch = applyPatchSet(afterSketch, inverse);
    expect(backSketch).toEqual(before.sketch);
  });
});

describe("addDimensions through executeCoreCommandEffect", () => {
  it("adds three parameter-bound dimensions with the same document as separate bindings", () => {
    const document: ShapeDocument = {
      ...documentWithTwoLines(),
      sketch: sketchFixture({
        entities: [0, 1, 2].map((index) => ({
          kind: "circle",
          id: unsafeBrandEntityId(`circle-${index}`),
          center: { x: index * 30, y: 0 },
          radius: 10,
          construction: false,
        })),
        constraints: [],
        dimensions: [],
      }),
    };
    const parameter = applyCommands(document, [
      { type: "setParameter", payload: { name: "gap", expression: "10" } },
    ]);
    if (parameter.status !== "committed") throw new Error("Expected gap parameter");
    const additions: AddDimensionsPayload["additions"] = [0, 1, 2].map((index) => ({
      dimensionId: unsafeBrandDimensionId(`radius-${index}`),
      constraint: {
        id: unsafeBrandConstraintId(`radius-rule-${index}`),
        type: "radius",
        mode: "driving",
        targets: [{ kind: "entity", entityId: unsafeBrandEntityId(`circle-${index}`) }],
        value: 10,
      },
    }));
    const batch = applyCommands(parameter.after, [
      {
        type: "addDimensions",
        payload: { additions: additions.map((addition) => ({ ...addition, expression: "gap" })) },
      },
    ]);
    const separate = applyCommands(parameter.after, [
      { type: "addDimensions", payload: { additions } },
      ...additions.map((addition): CoreCommand => ({
        type: "setDimensionParameter",
        payload: { dimensionId: addition.dimensionId, expression: "gap" },
      })),
    ]);
    if (batch.status !== "committed" || separate.status !== "committed")
      throw new Error("Expected dimensions to commit");
    expect(batch.after).toEqual(separate.after);
    expect(batch.step.transactions).toHaveLength(1);
    const restored = applyPatchSet(batch.after.sketch, batch.step.transactions[0]!.inversePatches);
    expect(restored).toEqual(parameter.after.sketch);
  });

  it("solves using the evaluated formula and stores its name and trimmed expression", () => {
    const document = documentWithTwoLines();
    const result = applyCommands(document, [
      { type: "setParameter", payload: { name: "gap", expression: "3" } },
      {
        type: "addDimensions",
        payload: {
          additions: [
            {
              ...linearDimensionAddition("c1", "d1", 5, "e1", "e2"),
              name: "spacing",
              expression: " gap * 2 ",
            },
          ],
        },
      },
    ]);
    if (result.status !== "committed") throw new Error(result.message);
    const dimension = result.after.sketch.dimensions[0]!;
    expect(dimension).toMatchObject({ name: "spacing", expression: "gap * 2" });
    expect(dimensionValue(result.after.sketch, dimension)).toBeCloseTo(6, 9);
  });

  it.each([
    { expression: "missing", message: "There is no parameter named “missing”" },
    { expression: "gap *", message: "The formula ends too early" },
    { expression: "d2", message: "d2 cannot use itself" },
    { expression: "1 / 0", message: "The formula divides by zero" },
  ])("rejects the whole batch for $expression", ({ expression, message }) => {
    const document = documentWithTwoLines();
    const before = structuredClone(document);
    const first = linearDimensionAddition("c1", "d1", 5, "e1", "e2");
    const second: AddDimensionsPayload["additions"][number] = {
      dimensionId: unsafeBrandDimensionId("d2"),
      constraint: {
        id: unsafeBrandConstraintId("c2"),
        mode: "driving",
        type: "distance",
        targets: [
          { kind: "point", pointId: unsafeBrandPointId("e1:0:end") },
          { kind: "point", pointId: unsafeBrandPointId("e2:1:end") },
        ],
        value: 5,
      },
      expression,
    };
    const outcome = applyAddDimensions(document, { additions: [first, second] });
    expect(outcome).toMatchObject({ ok: false, patches: [], message });
    const result = applyCommands(document, [
      { type: "addDimensions", payload: { additions: [first, second] } },
    ]);
    expect(result).toMatchObject({ status: "rejected", before, message });
    expect(document).toEqual(before);
  });

  describe("direct command execution", () => {
    it.effect("commits a real dimension addition with full transaction", () =>
      Effect.gen(function* () {
        const result = yield* executeCoreCommandEffect(
          documentWithTwoLines(),
          {
            type: "addDimensions",
            payload: {
              additions: [linearDimensionAddition("c1", "d1", 5, "e1", "e2")],
            },
          },
          { commandId: "dim-1", idSerialInitial: 3 },
        );
        expect(result.status).toBe("committed");
        if (result.status === "committed") {
          expect(result.transaction.patches).toHaveLength(2);
          expect(result.transaction.inversePatches).toHaveLength(2);
          expect(result.after.sketch.constraints).toHaveLength(1);
          expect(result.after.sketch.dimensions).toHaveLength(1);
        }
      }),
    );

    it.effect("solves an initially unsatisfied driving dimension", () =>
      Effect.gen(function* () {
        const result = yield* executeCoreCommandEffect(
          documentWithTwoLines(),
          {
            type: "addDimensions",
            payload: {
              additions: [linearDimensionAddition("c1", "d1", 7, "e1", "e2")],
            },
          },
          { commandId: "dim-driving-1", idSerialInitial: 3 },
        );
        expect(result.status).toBe("committed");
        if (result.status !== "committed") return;
        const dimension = result.after.sketch.dimensions[0];
        if (!dimension) throw new Error("Expected driving dimension");
        expect(dimensionValue(result.after.sketch, dimension)).toBeCloseTo(7, 9);
        expect(result.solverRecords?.[0]?.status).toBe("solved");
      }),
    );
  });
});

// A 30° axis and points on opposite sides catch unsigned-equation branch flips.
function slantedGaps(gap = 2, locked = true, length = 10): ShapeDocument {
  return createShapeDocument({
    points: [
      { id: unsafeBrandPointId("a"), x: 0, y: 0 },
      { id: unsafeBrandPointId("b"), x: length * Math.cos(Math.PI / 6), y: length / 2 },
      { id: unsafeBrandPointId("p"), x: -gap / 2, y: (gap * Math.sqrt(3)) / 2 },
      { id: unsafeBrandPointId("q"), x: gap / 2, y: (-gap * Math.sqrt(3)) / 2 },
    ],
    entities: [
      {
        id: unsafeBrandEntityId("axis"),
        kind: "line",
        construction: true,
        startPointId: unsafeBrandPointId("a"),
        endPointId: unsafeBrandPointId("b"),
        locked,
      },
    ],
    constraints: [],
    dimensions: [],
    regions: [],
  });
}
function pointLineAddition(point: string, value = 5): AddDimensionsPayload["additions"][number] {
  return {
    dimensionId: unsafeBrandDimensionId(`d-${point}`),
    name: `width_${point}`,
    constraint: {
      id: unsafeBrandConstraintId(`c-${point}`),
      type: "pointLineDistance",
      mode: "driving",
      targets: [
        { kind: "point", pointId: unsafeBrandPointId(point) },
        { kind: "entity", entityId: unsafeBrandEntityId("axis") },
      ],
      side: 1,
      value,
    },
  };
}

describe("point-line distance dimensions", () => {
  it.each([
    { degrees: 0, side: 1 },
    { degrees: 0, side: -1 },
    { degrees: 30, side: 1 },
    { degrees: 30, side: -1 },
  ] as const)("corrects an imported $degrees° gap on side $side by 0.004", ({ degrees, side }) => {
    const angle = (degrees * Math.PI) / 180;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const start = { x: 50 * dx - side * 5.004 * dy, y: 50 * dy + side * 5.004 * dx };
    const end = { x: start.x + 10 * dx, y: start.y + 10 * dy };
    const imported = importSupportedSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-20 -20 140 100"><path d="M0 0 L${100 * dx} ${100 * dy}" stroke="black" fill="none"/><path d="M${start.x} ${start.y} L${end.x} ${end.y}" stroke="black" fill="none"/></svg>`,
    );
    if (!imported.ok) throw new Error(imported.losses[0]?.detail);
    const document = createShapeDocument(imported.sketch, {}, "s");
    const [axis, measured] = resolveEntities(document.sketch);
    if (axis?.kind !== "line" || measured?.kind !== "line") throw new Error("Expected two lines");
    const result = applyCommands(document, [
      {
        type: "addDimensions",
        payload: {
          additions: [
            {
              dimensionId: unsafeBrandDimensionId("g1"),
              constraint: {
                id: unsafeBrandConstraintId("g1c"),
                mode: "driving",
                type: "pointLineDistance",
                targets: [
                  { kind: "point", pointId: measured.startPointId },
                  { kind: "entity", entityId: axis.id },
                ],
                side,
                value: 5,
              },
            },
          ],
        },
      },
    ]);
    expect(result.status).toBe("committed");
    if (result.status !== "committed") throw new Error(result.message);
    const [afterAxis, afterMeasured] = resolveEntities(result.after.sketch);
    if (afterAxis?.kind !== "line" || afterMeasured?.kind !== "line")
      throw new Error("Expected two lines");
    const afterDx = afterAxis.end.x - afterAxis.start.x;
    const afterDy = afterAxis.end.y - afterAxis.start.y;
    const signed =
      (afterDx * (afterMeasured.start.y - afterAxis.start.y) -
        afterDy * (afterMeasured.start.x - afterAxis.start.x)) /
      Math.hypot(afterDx, afterDy);
    expect(Math.abs(Math.abs(signed) - 5)).toBeLessThan(1e-9);
    expect(Math.sign(signed)).toBe(side);
    expect(result.after.sketch.constraints[0]).toMatchObject({ side, value: 5 });
  });

  it("corrects both 30° gaps by 0.004 in one parameter-bound addition", () => {
    const parameter = applyCommands(slantedGaps(5.004, false, 100), [
      { type: "setParameter", payload: { name: "gap", expression: "5" } },
    ]);
    if (parameter.status !== "committed") throw new Error(parameter.message);
    const result = applyCommands(parameter.after, [
      {
        type: "addDimensions",
        payload: {
          additions: ["p", "q"].map((point) => ({
            ...pointLineAddition(point),
            expression: "gap",
          })),
        },
      },
    ]);
    expect(result.status).toBe("committed");
    if (result.status !== "committed") throw new Error(result.message);
    expect(result.step.transactions).toHaveLength(1);
    const axis = resolveEntities(result.after.sketch)[0];
    if (axis?.kind !== "line") throw new Error("Expected slanted axis");
    const dx = axis.end.x - axis.start.x;
    const dy = axis.end.y - axis.start.y;
    for (const [index, pointName] of ["p", "q"].entries()) {
      const point = result.after.sketch.points.find((point) => point.id === pointName)!;
      const signed =
        (dx * (point.y - axis.start.y) - dy * (point.x - axis.start.x)) / Math.hypot(dx, dy);
      const side = index === 0 ? 1 : -1;
      expect(Math.abs(Math.abs(signed) - 5)).toBeLessThan(1e-9);
      expect(Math.sign(signed)).toBe(side);
      expect(result.after.sketch.constraints[index]).toMatchObject({ side, value: 5 });
      expect(result.after.sketch.dimensions[index]).toMatchObject({ expression: "gap" });
    }
  });

  it("solves 30° gaps to 5 on their creation sides, then moves both with gap", () => {
    const added = applyCommands(slantedGaps(), [
      { type: "setParameter", payload: { name: "gap", expression: "5" } },
      {
        type: "addDimensions",
        payload: {
          additions: ["p", "q"].map((point) => ({
            ...pointLineAddition(point),
            expression: "gap",
          })),
        },
      },
    ]);
    if (added.status !== "committed") throw new Error(added.message);
    const check = (document: ShapeDocument, value: number) => {
      for (const [index, pointName] of ["p", "q"].entries()) {
        const point = document.sketch.points.find((p) => p.id === pointName)!;
        const signed = Math.cos(Math.PI / 6) * point.y - 0.5 * point.x;
        expect(Math.abs(signed - (index === 0 ? value : -value))).toBeLessThan(1e-9);
        expect(document.sketch.constraints[index]).toMatchObject({
          side: index === 0 ? 1 : -1,
          value,
        });
        expect(dimensionValue(document.sketch, document.sketch.dimensions[index]!)).toBeCloseTo(
          value,
          9,
        );
      }
    };
    check(added.after, 5);
    const changed = applyCommands(added.after, [
      { type: "setParameter", payload: { name: "gap", expression: "4.3" } },
    ]);
    if (changed.status !== "committed") throw new Error(changed.message);
    check(changed.after, 4.3);
  });

  it("allows zero distance and preserves the branch when the gap grows again", () => {
    const added = applyCommands(slantedGaps(), [
      { type: "addDimensions", payload: { additions: [pointLineAddition("q")] } },
    ]);
    if (added.status !== "committed") throw new Error(added.message);
    const zero = applyCommands(added.after, [
      {
        type: "setDimensionParameter",
        payload: { dimensionId: unsafeBrandDimensionId("d-q"), expression: "0" },
      },
    ]);
    if (zero.status !== "committed") throw new Error(zero.message);
    expect(dimensionValue(zero.after.sketch, zero.after.sketch.dimensions[0]!)).toBeCloseTo(0, 9);
    const restored = applyCommands(zero.after, [
      {
        type: "setDimensionParameter",
        payload: { dimensionId: unsafeBrandDimensionId("d-q"), expression: "5" },
      },
    ]);
    if (restored.status !== "committed") throw new Error(restored.message);
    const point = restored.after.sketch.points.find((p) => p.id === "q")!;
    expect(Math.cos(Math.PI / 6) * point.y - 0.5 * point.x).toBeCloseTo(-5, 9);
  });

  it("rejects zero-length axes and negative values before solving", () => {
    const before = slantedGaps();
    const zero = {
      ...before,
      sketch: {
        ...before.sketch,
        points: before.sketch.points.map((p) => (p.id === "b" ? { ...p, x: 0, y: 0 } : p)),
      },
    };
    expect(applyAddDimensions(zero, { additions: [pointLineAddition("p")] })).toMatchObject({
      ok: false,
    });
    expect(applyAddDimensions(before, { additions: [pointLineAddition("p", -1)] })).toMatchObject({
      ok: false,
    });
    const invalid = pointLineAddition("p", -1).constraint;
    expect(
      validateSketchStructure({ ...before.sketch, constraints: [invalid] }).some(
        (d) => d.severity === "error",
      ),
    ).toBe(true);
  });

  it.effect("round-trips driving and reference distances with their persisted sides", () =>
    Effect.gen(function* () {
      const before = slantedGaps();
      const driving = pointLineAddition("p");
      const reference: AddDimensionsPayload["additions"][number] = {
        dimensionId: unsafeBrandDimensionId("ref"),
        name: "observed",
        constraint: {
          id: unsafeBrandConstraintId("ref-rule"),
          type: "pointLineDistance",
          mode: "reference",
          side: 1,
          targets: [
            { kind: "point", pointId: unsafeBrandPointId("q") },
            { kind: "entity", entityId: unsafeBrandEntityId("axis") },
          ],
        },
      };
      const added = applyCommands(before, [
        { type: "addDimensions", payload: { additions: [driving, reference] } },
      ]);
      if (added.status !== "committed") throw new Error(added.message);
      const parsed = yield* parseShapeDocumentEffect(serializeShapeDocument(added.after));
      expect(parsed).toEqual(added.after);
      expect(parsed.sketch.constraints[1]).toMatchObject({ mode: "reference", side: -1 });
      expect(parsed.sketch.constraints[1]).not.toHaveProperty("value");
      expect(dimensionValue(parsed.sketch, parsed.sketch.dimensions[1]!)).toBeCloseTo(2, 9);
    }),
  );
});
