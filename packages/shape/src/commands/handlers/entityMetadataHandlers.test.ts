import { sketchFixture } from "../../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import {
  applySetEntityConstruction,
  applySetEntityLabel,
  applySetPointLocked,
} from "./entityMetadataHandlers";
import type { ShapeDocument } from "../../model/shapeDocument";
import { defaultExportSettings, shapeDocumentVersion } from "../../model/shapeDocument";
import type { FixtureResolvedLineEntity } from "../../test/sketchFixture";
import { unsafeBrandEntityId, unsafeBrandPointId } from "../../model/ids";
function documentWithLine(): ShapeDocument {
  const entity: FixtureResolvedLineEntity = {
    id: unsafeBrandEntityId("e1"),
    kind: "line",
    start: { x: 0, y: 0 },
    end: { x: 10, y: 0 },
    construction: false,
  };
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({ entities: [entity], constraints: [], dimensions: [] }),
    title: "Metadata test",
    version: shapeDocumentVersion,
  };
}

describe("entity metadata handlers (pure)", () => {
  it("setPointLocked rejects a missing canonical point", () => {
    const outcome = applySetPointLocked(documentWithLine(), {
      pointId: unsafeBrandPointId("missing"),
      locked: true,
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.patches).toHaveLength(0);
  });

  it("setPointLocked toggles lock metadata on the canonical point", () => {
    const document = documentWithLine();
    const entity = document.sketch.entities[0];
    if (!entity || entity.kind !== "line") throw new Error("Expected line fixture");
    const outcome = applySetPointLocked(document, {
      pointId: entity.endPointId,
      locked: true,
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.patches).toHaveLength(1);
    expect(outcome.patches[0]?.kind).toBe("pointReplace");
    if (!outcome.nextDocument) throw new Error("Expected changed document");
    expect(
      outcome.nextDocument.sketch.points.find((point) => point.id === entity.endPointId),
    ).toEqual(expect.objectContaining({ id: entity.endPointId, locked: true }));
  });

  it("setEntityLabel trims and applies", () => {
    const outcome = applySetEntityLabel(documentWithLine(), {
      entityId: unsafeBrandEntityId("e1"),
      label: "  hero edge  ",
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.patches).toHaveLength(1);
  });

  it("setEntityConstruction clears infinite when made solid, then toggles back to a segment", () => {
    const document = documentWithLine();
    const helper = {
      ...document,
      sketch: {
        ...document.sketch,
        entities: document.sketch.entities.map((entity) =>
          entity.kind === "line"
            ? { ...entity, construction: true, infinite: true as const }
            : entity,
        ),
      },
    };
    const solid = applySetEntityConstruction(helper, {
      entityId: unsafeBrandEntityId("e1"),
      construction: false,
    });
    expect(solid.ok).toBe(true);
    if (!solid.ok) throw new Error("Making helper solid failed");
    expect(solid.nextDocument.sketch.entities[0]).not.toHaveProperty("infinite");
    const segment = applySetEntityConstruction(solid.nextDocument, {
      entityId: unsafeBrandEntityId("e1"),
      construction: true,
    });
    if (!segment.ok) throw new Error("Making solid a segment failed");
    expect(segment.nextDocument.sketch.entities[0]).toHaveProperty("construction", true);
    expect(segment.nextDocument.sketch.entities[0]).not.toHaveProperty("infinite");
  });

  it("setEntityConstruction toggles", () => {
    const outcome = applySetEntityConstruction(documentWithLine(), {
      entityId: unsafeBrandEntityId("e1"),
      construction: true,
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.patches).toHaveLength(1);
  });
});
