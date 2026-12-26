import { sketchFixture } from "../test/sketchFixture";
import { entityId } from "../test/idHelpers";
import { describe, expect, it } from "vitest";
import { defaultExportSettings } from "../model/shapeDocument";
import type { EntityId } from "../model/ids";
import type { SketchState } from "../model/sketch";
import { projectJson, type ProjectExportInput } from "./projectExport";

function input(state: SketchState, selectedEntityIds: EntityId[] = []): ProjectExportInput {
  return {
    exportSettings: { ...defaultExportSettings, precision: 1 },
    selectedEntityIds,
    state,
    title: "Demo Mark",
  };
}

function sketch(): SketchState {
  return sketchFixture({
    constraints: [],
    dimensions: [],
    entities: [
      {
        construction: false,
        end: { x: 10, y: 0 },
        id: entityId("line-1"),
        kind: "line",
        start: { x: 0, y: 0 },
      },
      {
        construction: true,
        end: { x: 0, y: 10 },
        id: entityId("construction-1"),
        kind: "line",
        start: { x: 0, y: 0 },
      },
    ],
  });
}

describe("project export", () => {
  it("serializes project JSON with the canonical document shape", () => {
    const serialized = JSON.parse(projectJson(input(sketch()))) as {
      title: string;
      variables?: unknown;
      variants?: unknown;
    };

    expect(serialized.title).toBe("Demo Mark");
    expect(serialized.variables).toBeUndefined();
    expect(serialized.variants).toBeUndefined();
  });
});
