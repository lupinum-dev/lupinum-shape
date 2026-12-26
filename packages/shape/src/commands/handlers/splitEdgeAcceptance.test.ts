import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { exportSketchSvg } from "../../export/svgExport";
import { createShapeDocument } from "../../model/shapeDocument";
import { parseShapeDocumentEffect } from "../../schema/parseShapeDocumentEffect";
import { sketchFixture } from "../../test/sketchFixture";
import { entityId } from "../../test/idHelpers";
import { executeCommand } from "../executeCommand";

describe("splitEdge durable acceptance", () => {
  it.effect("preserves replacement IDs/order through project JSON and deterministic SVG", () =>
    Effect.gen(function* () {
      const before = createShapeDocument(
        sketchFixture({
          constraints: [],
          dimensions: [],
          entities: [
            {
              construction: false,
              end: { x: 8, y: 0 },
              id: entityId("source"),
              kind: "line",
              label: "Split mark",
              start: { x: 0, y: 0 },
            },
          ],
        }),
        { padding: 0, precision: 3 },
        "Split roundtrip",
      );
      const result = executeCommand(
        before,
        { payload: { entityId: entityId("source"), parameter: 0.375 }, type: "splitEdge" },
        { commandId: "split-roundtrip", idSerialInitial: 40 },
      );
      expect(result.status).toBe("committed");
      if (result.status !== "committed") return;

      expect(result.after.sketch.entities.map((entity) => entity.id)).toEqual([
        entityId("e41"),
        entityId("e42"),
      ]);
      const decoded = yield* parseShapeDocumentEffect(JSON.stringify(result.after));
      expect(decoded.sketch.entities.map((entity) => entity.id)).toEqual([
        entityId("e41"),
        entityId("e42"),
      ]);
      expect(decoded.sketch.entities[0]).toMatchObject({
        endPointId: "p40",
        id: "e41",
        label: "Split mark",
      });
      expect(decoded.sketch.entities[1]).toMatchObject({
        id: "e42",
        startPointId: "p40",
      });
      expect(decoded.sketch.entities[1]).not.toHaveProperty("label");

      const firstExport = exportSketchSvg(decoded.sketch, {
        clean: false,
        padding: 0,
        precision: 3,
        title: decoded.title,
      });
      const secondExport = exportSketchSvg(decoded.sketch, {
        clean: false,
        padding: 0,
        precision: 3,
        title: decoded.title,
      });
      expect(secondExport.svg).toBe(firstExport.svg);
      expect(firstExport.svg.match(/<line /g)).toHaveLength(2);
      expect(firstExport.svg.indexOf('x1="0" y1="0" x2="3" y2="0"')).toBeLessThan(
        firstExport.svg.indexOf('x1="3" y1="0" x2="8" y2="0"'),
      );
      expect(firstExport.svg).toContain('id="split-mark"');
    }),
  );
});
