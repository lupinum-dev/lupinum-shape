import { sketchFixture } from "../test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { createShapeDocument, defaultExportSettings } from "../model/shapeDocument";
import { PatchApplyError } from "./patchApplier";
import { applyDocumentPatchSet } from "./documentPatch";

function document(title = "Before") {
  return createShapeDocument(
    sketchFixture({ constraints: [], dimensions: [], entities: [] }),
    defaultExportSettings,
    title,
  );
}

describe("document patch apply", () => {
  it("rejects title patches whose before value is stale", () => {
    expect(() =>
      applyDocumentPatchSet(document("Current"), [
        { after: "After", before: "Before", kind: "documentTitleSet" },
      ]),
    ).toThrow(PatchApplyError);
  });

  it("rejects title patches whose after value is blank", () => {
    expect(() =>
      applyDocumentPatchSet(document("Current"), [
        { after: "  ", before: "Current", kind: "documentTitleSet" },
      ]),
    ).toThrow(PatchApplyError);
  });

  it("rejects export settings patches whose before value is stale", () => {
    expect(() =>
      applyDocumentPatchSet(document(), [
        {
          after: { ...defaultExportSettings, padding: 12 },
          before: { ...defaultExportSettings, padding: 4 },
          kind: "documentExportSettingsSet",
        },
      ]),
    ).toThrow(PatchApplyError);
  });

  it("rejects document replacement patches whose before document is stale", () => {
    expect(() =>
      applyDocumentPatchSet(document("Current"), [
        {
          after: document("After"),
          before: document("Before"),
          kind: "documentReplace",
        },
      ]),
    ).toThrow(PatchApplyError);
  });
});
