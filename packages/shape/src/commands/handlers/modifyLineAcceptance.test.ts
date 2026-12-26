import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { exportSketchSvg } from "../../export/svgExport";
import { createShapeDocument } from "../../model/shapeDocument";
import { resolveEntities } from "../../model/resolveEntity";
import { parseShapeDocumentEffect } from "../../schema/parseShapeDocumentEffect";
import { sketchFixture } from "../../test/sketchFixture";
import { entityId } from "../../test/idHelpers";
import { executeCommand } from "../executeCommand";

describe("modifyLine durable acceptance", () => {
  it.effect("preserves Trim then curved Extend topology through JSON and deterministic SVG", () =>
    Effect.gen(function* () {
      const initial = createShapeDocument(
        sketchFixture({
          constraints: [],
          dimensions: [],
          entities: [
            {
              construction: false,
              end: { x: 10, y: 0 },
              id: entityId("target"),
              kind: "line",
              label: "Modified mark",
              start: { x: 0, y: 0 },
            },
            {
              construction: false,
              end: { x: 2, y: 2 },
              id: entityId("cut"),
              kind: "line",
              start: { x: 2, y: -2 },
            },
            {
              center: { x: 12, y: 0 },
              construction: false,
              id: entityId("circle-boundary"),
              kind: "circle",
              radius: 1,
            },
          ],
        }),
        { padding: 0, precision: 3 },
        "Modify roundtrip",
      );
      const trimmed = executeCommand(
        initial,
        {
          payload: { operation: "trim", pickParameter: 0.1, targetEntityId: entityId("target") },
          type: "modifyLine",
        },
        { commandId: "durable-trim", idSerialInitial: 40 },
      );
      expect(trimmed.status).toBe("committed");
      if (trimmed.status !== "committed") return;
      const trimmedLine = trimmed.after.sketch.entities.find((entity) => entity.id === "e40");
      expect(trimmedLine).toMatchObject({ id: "e40", kind: "line", label: "Modified mark" });

      const extended = executeCommand(
        trimmed.after,
        {
          payload: { operation: "extend", pickParameter: 0.9, targetEntityId: entityId("e40") },
          type: "modifyLine",
        },
        { commandId: "durable-extend", idSerialInitial: 50 },
      );
      expect(extended.status).toBe("committed");
      if (extended.status !== "committed") return;
      const decoded = yield* parseShapeDocumentEffect(JSON.stringify(extended.after));
      const modified = resolveEntities(decoded.sketch).find((entity) => entity.id === "e51");
      expect(modified).toMatchObject({
        end: { x: 11, y: 0 },
        id: "e51",
        kind: "line",
        label: "Modified mark",
        start: { x: 2, y: 0 },
      });

      const first = exportSketchSvg(decoded.sketch, {
        clean: false,
        padding: 0,
        precision: 3,
        title: decoded.title,
      });
      const second = exportSketchSvg(decoded.sketch, {
        clean: false,
        padding: 0,
        precision: 3,
        title: decoded.title,
      });
      expect(second.svg).toBe(first.svg);
      expect(first.svg).toContain('id="modified-mark"');
      expect(first.svg).toContain('x1="2" y1="0" x2="11" y2="0"');
    }),
  );
});
