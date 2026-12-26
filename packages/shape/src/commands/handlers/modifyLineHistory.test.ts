import { describe, expect, it } from "vitest";
import type { CommittedCoreResult } from "../coreResult";
import { executeCommand } from "../executeCommand";
import { createShapeDocument, type ShapeDocument } from "../../model/shapeDocument";
import { sketchFixture } from "../../test/sketchFixture";
import { entityId } from "../../test/idHelpers";
import { applyCoreTransaction } from "../../transactions/transactionApplier";

const modificationCount = 8;

describe("modifyLine generated history", () => {
  it("repeats deterministically and traverses every exact Trim history state", () => {
    const initial = modificationDocument();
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
  const steps: Array<{ before: ShapeDocument; after: ShapeDocument; result: CommittedCoreResult }> =
    [];
  for (let index = 0; index < modificationCount; index += 1) {
    const before = current;
    const result = executeCommand(
      before,
      {
        payload: {
          operation: "trim",
          pickParameter: 0.2,
          targetEntityId: entityId(`target-${index}`),
        },
        type: "modifyLine",
      },
      { commandId: `generated-trim-${index}`, idSerialInitial: 200 + index * 10 },
    );
    expect(result.status).toBe("committed");
    if (result.status !== "committed") throw new Error(result.message);
    current = result.after;
    steps.push({ after: current, before, result });
  }
  return { finalDocument: current, steps };
}

function modificationDocument() {
  return createShapeDocument(
    sketchFixture({
      constraints: [],
      dimensions: [],
      entities: Array.from({ length: modificationCount }, (_, index) => {
        const y = index * 4;
        return [
          {
            construction: false,
            end: { x: 10, y },
            id: entityId(`target-${index}`),
            kind: "line" as const,
            start: { x: 0, y },
          },
          {
            construction: false,
            end: { x: 4, y: y + 1 },
            id: entityId(`boundary-${index}`),
            kind: "line" as const,
            start: { x: 4, y: y - 1 },
          },
        ];
      }).flat(),
    }),
  );
}
