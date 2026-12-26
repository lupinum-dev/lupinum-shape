import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { PatchApplyError, applyPatchSet, invertPatchSet } from "./patchApplier";
import type { DomainPatch } from "./domainPatch";
import type { SketchConstraint } from "../model/constraint";
import type { SketchDimension } from "../model/dimension";
import type { SketchState } from "../model/sketch";
import {
  unsafeBrandConstraintId,
  unsafeBrandDimensionId,
  unsafeBrandDimensionalConstraintId,
  unsafeBrandEntityId,
  unsafeBrandPointId,
} from "../model/ids";
import type { SketchEntity } from "../model/entity";

function emptySketch(): SketchState {
  return { entities: [], constraints: [], dimensions: [], points: [], regions: [] };
}

function lineEntity(id: string) {
  return {
    id: unsafeBrandEntityId(id),
    kind: "line" as const,
    startPointId: unsafeBrandPointId(`${id}:start`),
    endPointId: unsafeBrandPointId(`${id}:end`),
    construction: false,
  };
}

function sketchState(
  entities: SketchEntity[],
  constraints: SketchConstraint[] = [],
  dimensions: SketchDimension[] = [],
): SketchState {
  const pointIds = new Set(
    entities.flatMap((entity) => {
      if (entity.kind !== "line") return [];
      return [entity.startPointId, entity.endPointId];
    }),
  );
  return {
    constraints,
    dimensions,
    entities,
    points: [...pointIds].map((id, index) => ({ id, x: index * 10, y: 0 })),
    regions: [],
  };
}

function horizontalConstraint(
  id: string,
): Extract<SketchConstraint, { readonly type: "horizontal" }> {
  return {
    id: unsafeBrandConstraintId(id),
    targets: [{ kind: "entity", entityId: unsafeBrandEntityId("e1") }],
    type: "horizontal",
  };
}

function sketchDimension(id: string, constraintId = "c1"): SketchDimension {
  return {
    constraintId: unsafeBrandDimensionalConstraintId(constraintId),
    id: unsafeBrandDimensionId(id),
  };
}

const GeneratedEntityPatchSetSchema = Schema.Struct({
  addedEndX: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(1000),
  ),
  replacementEndX: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(1000),
  ),
});

describe("patch apply / invert", () => {
  it("entityAdd then entityRemove round-trips back to the original state", () => {
    const before = emptySketch();
    const patches: DomainPatch[] = [{ kind: "entityAdd", entity: lineEntity("e1") }];

    const after = applyPatchSet(before, patches);
    expect(after.entities.length).toBe(1);

    const inverse = invertPatchSet(before, patches);
    const back = applyPatchSet(after, inverse);
    expect(back.entities).toEqual([]);
  });

  it("entityReplace inversion swaps before/after", () => {
    const original = lineEntity("e1");
    const modified = { ...original, hidden: true };
    const before = sketchState([original]);

    const patches: DomainPatch[] = [
      {
        kind: "entityReplace",
        entityId: original.id,
        before: original,
        after: modified,
      },
    ];

    const after = applyPatchSet(before, patches);
    const afterEntity = after.entities[0];
    if (afterEntity.kind !== "line") throw new Error("Expected line entity");
    expect(afterEntity.hidden).toBe(true);

    const inverse = invertPatchSet(before, patches);
    const back = applyPatchSet(after, inverse);
    const backEntity = back.entities[0];
    if (backEntity.kind !== "line") throw new Error("Expected line entity");
    expect(backEntity.hidden).toBeUndefined();
  });

  it("entityRemove inversion restores the entity at its original position", () => {
    const a = lineEntity("e1");
    const b = lineEntity("e2");
    const c = lineEntity("e3");
    const before = sketchState([a, b, c]);

    const patches: DomainPatch[] = [{ kind: "entityRemove", entityId: b.id, before: b }];

    const after = applyPatchSet(before, patches);
    expect(after.entities.map((entity) => entity.id)).toEqual([a.id, c.id]);

    const inverse = invertPatchSet(before, patches);
    const back = applyPatchSet(after, inverse);
    expect(back.entities.map((entity) => entity.id)).toEqual([a.id, b.id, c.id]);
  });

  it("throws a typed PatchApplyError when a patch target is missing", () => {
    expect(() =>
      applyPatchSet(emptySketch(), [
        { kind: "entityRemove", entityId: unsafeBrandEntityId("e99"), before: lineEntity("e99") },
      ]),
    ).toThrow(PatchApplyError);
  });

  it("rejects duplicate entity adds", () => {
    const entity = lineEntity("e1");
    const before = sketchState([entity]);

    expect(() => applyPatchSet(before, [{ kind: "entityAdd", entity }])).toThrow(PatchApplyError);
  });

  it("rejects duplicate constraint adds", () => {
    const constraint = horizontalConstraint("c1");
    const before = sketchState([], [constraint]);

    expect(() => applyPatchSet(before, [{ kind: "constraintAdd", constraint }])).toThrow(
      PatchApplyError,
    );
  });

  it("rejects duplicate dimension adds", () => {
    const dimension = sketchDimension("d1");
    const before = sketchState([], [], [dimension]);

    expect(() => applyPatchSet(before, [{ kind: "dimensionAdd", dimension }])).toThrow(
      PatchApplyError,
    );
  });

  it("rejects invalid insertion positions instead of normalizing order", () => {
    const invalidPositions = [-1, 0.5, Number.NaN, 2];

    for (const position of invalidPositions) {
      expect(() =>
        applyPatchSet(emptySketch(), [
          { kind: "entityAdd", entity: lineEntity(`e-${String(position)}`), position },
        ]),
      ).toThrow(PatchApplyError);
    }
  });

  it("rejects entity replacements whose before value is stale", () => {
    const original = lineEntity("e1");
    const staleCurrent = { ...original, hidden: true };
    const modified = { ...original, label: "updated" };
    const before = sketchState([staleCurrent]);

    expect(() =>
      applyPatchSet(before, [
        {
          kind: "entityReplace",
          entityId: original.id,
          before: original,
          after: modified,
        },
      ]),
    ).toThrow(PatchApplyError);
  });

  it("rejects entity removals whose before value is stale", () => {
    const original = lineEntity("e1");
    const staleCurrent = { ...original, hidden: true };
    const before = sketchState([staleCurrent]);

    expect(() =>
      applyPatchSet(before, [
        {
          kind: "entityRemove",
          entityId: original.id,
          before: original,
        },
      ]),
    ).toThrow(PatchApplyError);
  });

  it("rejects replace patches that change identity", () => {
    const original = lineEntity("e1");
    const modified = { ...lineEntity("e2"), hidden: true };
    const before = sketchState([original]);

    expect(() =>
      applyPatchSet(before, [
        {
          kind: "entityReplace",
          entityId: original.id,
          before: original,
          after: modified,
        },
      ]),
    ).toThrow(PatchApplyError);
  });

  it("rejects constraint replacements whose before value is stale", () => {
    const original = horizontalConstraint("c1");
    const staleCurrent: SketchConstraint = { ...original, type: "vertical" };
    const modified: SketchConstraint = {
      ...original,
      targets: [{ kind: "entity", entityId: unsafeBrandEntityId("e2") }],
    };
    const before = sketchState([], [staleCurrent]);

    expect(() =>
      applyPatchSet(before, [
        {
          kind: "constraintReplace",
          constraintId: original.id,
          before: original,
          after: modified,
        },
      ]),
    ).toThrow(PatchApplyError);
  });

  it("rejects dimension replacements whose before value is stale", () => {
    const original = sketchDimension("d1", "c1");
    const staleCurrent = sketchDimension("d1", "c2");
    const modified = sketchDimension("d1", "c3");
    const before = sketchState([], [], [staleCurrent]);

    expect(() =>
      applyPatchSet(before, [
        {
          kind: "dimensionReplace",
          dimensionId: original.id,
          before: original,
          after: modified,
        },
      ]),
    ).toThrow(PatchApplyError);
  });

  it("apply + invert + apply on the inverse equals the original (round-trip)", () => {
    const before = sketchState([lineEntity("e1"), lineEntity("e2")]);
    const patches: DomainPatch[] = [
      { kind: "entityAdd", entity: lineEntity("e3") },
      {
        kind: "entityReplace",
        entityId: unsafeBrandEntityId("e1"),
        before: lineEntity("e1"),
        after: { ...lineEntity("e1"), hidden: true },
      },
    ];

    const after = applyPatchSet(before, patches);
    const inverse = invertPatchSet(before, patches);
    const back = applyPatchSet(after, inverse);

    expect(back).toEqual(before);
  });

  it.effect.prop(
    "generated valid entity patch sets round-trip through inversion",
    [GeneratedEntityPatchSetSchema],
    ([input]) =>
      Effect.sync(() => {
        const original = lineEntity("e1");
        const before = sketchState([original]);
        const patches: DomainPatch[] = [
          {
            after: { ...original, label: String(input.replacementEndX) },
            before: original,
            entityId: original.id,
            kind: "entityReplace",
          },
          { entity: { ...lineEntity("e2"), label: String(input.addedEndX) }, kind: "entityAdd" },
        ];

        const after = applyPatchSet(before, patches);
        const inverse = invertPatchSet(before, patches);
        const back = applyPatchSet(after, inverse);

        expect(back).toEqual(before);
      }),
    { arbitrary: { runs: 25 } },
  );
});
