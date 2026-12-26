import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";
import { executeCommand } from "@lupinum/shape/commands";
import { createDocument, nextSketchSerial, type ShapeDocument } from "@lupinum/shape/model";
import { DiagnosticSchema, strictDecodeOptions } from "@lupinum/shape/schema";
import { AgentMutationDetailsSchema, agentMutationFeedback } from "./mutationFeedback";
import { PreviewCoreCommandSchema } from "../protocol";

describe("agent mutation feedback", () => {
  it("summarizes exact point and canonical scalar parameter changes", () => {
    const created = commit(createDocument(), {
      type: "createCircle",
      payload: {
        center: { kind: "new", point: { x: 0, y: 0 } },
        construction: false,
        radius: 5,
      },
    });
    const circle = created.sketch.entities[0];
    if (!circle || circle.kind !== "circle") return assert.fail("Expected Circle");

    const movedResult = executeCommand(
      created,
      {
        type: "moveSelection",
        payload: {
          basePoint: { x: 0, y: 0 },
          selection: [{ kind: "point", pointId: circle.centerPointId }],
          targetPoint: { x: 3, y: -2 },
        },
      },
      {
        commandId: "feedback-move",
        idSerialInitial: nextSketchSerial(created.sketch),
      },
    );
    if (movedResult.status !== "committed") return assert.fail("Expected move to commit");
    const moved = agentMutationFeedback(
      movedResult.before,
      movedResult.after,
      movedResult.diagnostics,
    );
    assert.deepStrictEqual(moved.movedPoints, [
      {
        after: { x: 3, y: -2 },
        before: { x: 0, y: 0 },
        delta: { x: 3, y: -2 },
        pointId: circle.centerPointId,
      },
    ]);
    assert.deepStrictEqual(moved.changedParameters, []);

    const scaledResult = executeCommand(
      movedResult.after,
      {
        type: "scaleEntities",
        payload: {
          basePoint: { x: 3, y: -2 },
          entityIds: [circle.id],
          factor: 2,
        },
      },
      {
        commandId: "feedback-scale",
        idSerialInitial: nextSketchSerial(movedResult.after.sketch),
      },
    );
    if (scaledResult.status !== "committed") return assert.fail("Expected scale to commit");
    const scaled = agentMutationFeedback(
      scaledResult.before,
      scaledResult.after,
      scaledResult.diagnostics,
    );
    assert.deepStrictEqual(scaled.movedPoints, []);
    assert.deepStrictEqual(scaled.changedParameters, [
      {
        after: 10,
        before: 5,
        delta: 5,
        entityId: circle.id,
        parameter: "radius",
        parameterId: `entity:${circle.id}:radius`,
      },
    ]);

    const { solver: _solver, ...details } = scaled;
    assert.deepStrictEqual(
      Schema.decodeUnknownSync(AgentMutationDetailsSchema)(details, strictDecodeOptions),
      details,
    );
  });

  it("offers only diagnostic-backed inspection and known repair guidance", () => {
    const diagnostic = Schema.decodeUnknownSync(DiagnosticSchema)(
      {
        code: "dimension-target-missing",
        dimensionId: "dimension-1",
        message: "Dimension target is missing",
        repair: {
          command: {
            kind: "deleteSelection",
            selection: [{ dimensionId: "dimension-1", kind: "dimension" }],
          },
          label: "Remove orphan dimension",
          tone: "danger",
        },
        severity: "error",
      },
      strictDecodeOptions,
    );
    if (!diagnostic.dimensionId || !diagnostic.repair) {
      return assert.fail("Expected diagnostic-backed repair evidence");
    }
    const document = createDocument();
    const feedback = agentMutationFeedback(document, document, [diagnostic]);
    assert.deepStrictEqual(feedback.recovery, [
      {
        action: "applyKnownRepair",
        diagnosticCode: "dimension-target-missing",
        repair: {
          command: {
            payload: {
              selection: diagnostic.repair.command.selection,
            },
            type: "deleteSelection",
          },
          label: "Remove orphan dimension",
          tone: "danger",
        },
      },
      {
        action: "inspect",
        diagnosticCode: "dimension-target-missing",
        target: { id: diagnostic.dimensionId, kind: "dimension" },
      },
    ]);
    const knownRepair = feedback.recovery[0];
    if (!knownRepair || knownRepair.action !== "applyKnownRepair") {
      return assert.fail("Expected executable known repair");
    }
    assert.deepStrictEqual(
      Schema.decodeUnknownSync(PreviewCoreCommandSchema)(
        knownRepair.repair.command,
        strictDecodeOptions,
      ),
      knownRepair.repair.command,
    );

    const opaqueRejection = Schema.decodeUnknownSync(DiagnosticSchema)(
      {
        code: "command.rejected",
        commandType: "offsetContour",
        message: "Offset rejected",
        severity: "warning",
      },
      strictDecodeOptions,
    );
    assert.deepStrictEqual(
      agentMutationFeedback(document, document, [opaqueRejection]).recovery,
      [],
    );
  });
});

function commit(document: ShapeDocument, command: Parameters<typeof executeCommand>[1]) {
  const result = executeCommand(document, command, {
    commandId: "feedback-create",
    idSerialInitial: nextSketchSerial(document.sketch),
  });
  if (result.status !== "committed") throw new Error(`Expected ${command.type} to commit`);
  return result.after;
}
