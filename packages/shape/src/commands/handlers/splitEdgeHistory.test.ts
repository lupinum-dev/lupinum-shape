import { describe, expect, it } from "vitest";
import type { CommittedCoreResult } from "../coreResult";
import { executeCommand } from "../executeCommand";
import { createShapeDocument, type ShapeDocument } from "../../model/shapeDocument";
import { sketchFixture } from "../../test/sketchFixture";
import { entityId } from "../../test/idHelpers";
import { applyCoreTransaction } from "../../transactions/transactionApplier";

const splitCount = 8;

describe("splitEdge generated history", () => {
  it("undoes and redoes a deterministic multi-split walk through every captured document", () => {
    const initial = splitDocument();
    const firstRun = executeWalk(initial);
    const secondRun = executeWalk(initial);

    expect(secondRun).toEqual(firstRun);
    expect(JSON.stringify(secondRun)).toBe(JSON.stringify(firstRun));

    let current = firstRun.finalDocument;
    for (let cycle = 0; cycle < 2; cycle += 1) {
      for (const step of firstRun.steps.toReversed()) {
        expect(current).toEqual(step.after);
        current = applyCoreTransaction(current, step.result.transaction, "undo");
        expect(current).toEqual(step.before);
      }
      expect(current).toEqual(initial);

      for (const step of firstRun.steps) {
        expect(current).toEqual(step.before);
        current = applyCoreTransaction(current, step.result.transaction, "redo");
        expect(current).toEqual(step.after);
      }
      expect(current).toEqual(firstRun.finalDocument);
    }
  });
});

function executeWalk(initial: ShapeDocument) {
  let current = initial;
  const steps: Array<{
    before: ShapeDocument;
    after: ShapeDocument;
    result: CommittedCoreResult;
  }> = [];

  for (let index = 0; index < splitCount; index += 1) {
    const before = current;
    const result = executeCommand(
      before,
      {
        type: "splitEdge",
        payload: {
          entityId: entityId(`line-${index}`),
          parameter: 0.15 + index * 0.1,
        },
      },
      { commandId: `generated-split-${index}`, idSerialInitial: 100 + index * 10 },
    );
    expect(result.status).toBe("committed");
    if (result.status !== "committed") throw new Error(result.message);
    expect(result.transaction.patches.map((patch) => patch.kind)).toEqual([
      "pointAdd",
      "entityRemove",
      "entityAdd",
      "entityAdd",
    ]);
    expect(result.transaction.changedPointIds).toHaveLength(1);
    expect(result.transaction.changedEntityIds).toHaveLength(3);
    current = result.after;
    steps.push({ after: current, before, result });
  }

  return { finalDocument: current, steps };
}

function splitDocument() {
  return createShapeDocument(
    sketchFixture({
      constraints: [],
      dimensions: [],
      entities: Array.from({ length: splitCount }, (_, index) => ({
        construction: false,
        end: { x: 10, y: index * 2 },
        id: entityId(`line-${index}`),
        kind: "line" as const,
        start: { x: 0, y: index * 2 },
      })),
    }),
  );
}
