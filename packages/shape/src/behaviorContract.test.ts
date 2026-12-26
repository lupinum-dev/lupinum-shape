import { sketchFixture } from "./test/sketchFixture";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import type { CoreCommand } from "./commands/commandHandler";
import { executeCoreCommandEffect } from "./test/executeCommandEffect";
import { createShapeDocument, serializeShapeDocument } from "./model/shapeDocument";
import { exportSketchSvg } from "./export/svgExport";

const createRectangle = {
  type: "createRectangle",
  payload: {
    construction: false,
    first: { kind: "new", point: { x: 0, y: 0 } },
    second: { kind: "new", point: { x: 120, y: 80 } },
  },
} satisfies CoreCommand;

describe("behavior contract", () => {
  it.effect("locks representative command, transaction, project JSON, and SVG evidence", () =>
    Effect.gen(function* () {
      const before = createShapeDocument(
        sketchFixture({ constraints: [], dimensions: [], entities: [] }),
        { padding: 8, precision: 2 },
        "Contract",
      );
      const result = yield* executeCoreCommandEffect(before, createRectangle, {
        commandId: "contract-create-rectangle",
        idSerialInitial: 1,
      });

      expect(result.status).toBe("committed");
      if (result.status !== "committed") return;

      expect({
        after: result.after,
        diagnostics: result.diagnostics,
        projectJson: serializeShapeDocument(result.after),
        status: result.status,
        svg: exportSketchSvg(result.after.sketch, {
          clean: false,
          ...result.after.exportSettings,
          title: result.after.title,
        }).svg,
        transaction: result.transaction,
      }).toMatchSnapshot();
    }),
  );
});
