import { describe, expect, it } from "vitest";
import { createShapeDocument } from "../model/shapeDocument";
import { decodePointId } from "../schema";
import { productionSolverStressSketch } from "../test/solverExperimentSketch";
import type { CoreCommand } from "./commandHandler";
import { executeCommand, previewCoreCommand } from "./executeCommand";

describe("previewCoreCommand", () => {
  it("matches committed move geometry and transaction metadata without commit-only solver evidence", () => {
    const document = createShapeDocument(productionSolverStressSketch());
    const pointId = decodePointId("stress-point-250");
    const command: CoreCommand = {
      payload: {
        basePoint: { x: 125, y: 125 },
        selection: [{ kind: "point", pointId }],
        targetPoint: { x: 126, y: 125 },
      },
      type: "moveSelection",
    };
    const options = { commandId: "preview-parity", idSerialInitial: 1 };

    const preview = previewCoreCommand(document, command, options);
    const committed = executeCommand(document, command, options);

    expect(preview.status).toBe("committed");
    expect(committed.status).toBe("committed");
    if (preview.status !== "committed" || committed.status !== "committed") return;
    expect(preview.after).toEqual(committed.after);
    expect(preview.transaction).toEqual(committed.transaction);
    expect(preview.solverRecords).toBeUndefined();
    expect(committed.solverRecords).toHaveLength(1);
  });
});
