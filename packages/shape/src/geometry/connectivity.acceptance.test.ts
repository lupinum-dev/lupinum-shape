import { describe, expect, it } from "vitest";
import { createShapeDocument } from "../model/shapeDocument";
import { resolveEntities } from "../model/resolveEntity";
import type { SketchState } from "../model/sketch";
import { executeCommand } from "../commands/executeCommand";
import { applyCoreTransaction } from "../transactions/transactionApplier";
import { importSupportedSvg } from "../export/svgImport";
import monogramSvg from "../test/fixtures/logos/lupinum-monogram.svg?raw";
import ribbonSvg from "../test/fixtures/logos/lupinum-ribbon.svg?raw";
import { rebuildClosedContours } from "./connectivity";
import { serializeContourPath } from "./contourPaths";

describe("M2 authored-contour acceptance", () => {
  it("rebuilds the authored Line monogram and mixed ribbon deterministically", () => {
    const cases = [
      { expectedKinds: ["line", "line", "line", "line", "line", "line"], svg: monogramSvg },
      { expectedKinds: ["line", "bezier", "arc", "bezier", "line"], svg: ribbonSvg },
    ] as const;

    for (const fixture of cases) {
      const sketch = loadSketch(fixture.svg);
      const first = contourEvidence(sketch);
      const second = contourEvidence(loadSketch(fixture.svg));
      expect(first).toEqual(second);
      expect(first.result.diagnostics).toEqual([]);
      expect(first.result.contours).toHaveLength(1);
      expect(first.result.contours[0]?.entityIds).toHaveLength(fixture.expectedKinds.length);
      expect(resolveEntities(sketch).map((entity) => entity.kind)).toEqual(fixture.expectedKinds);
      expect(first.path).toMatch(/^M .+ Z$/);
    }
  });

  it("keeps contour identity exact through split Undo and Redo while adding one member", () => {
    const before = createShapeDocument(loadSketch(monogramSvg));
    const source = before.sketch.entities[0];
    if (!source || source.kind !== "line") throw new Error("Expected authored Line edge");
    const beforeEvidence = contourEvidence(before.sketch);
    const split = executeCommand(
      before,
      { payload: { entityId: source.id, parameter: 0.5 }, type: "splitEdge" },
      { commandId: "gw13-split", idSerialInitial: 100 },
    );

    expect(split.status).toBe("committed");
    if (split.status !== "committed") return;
    const afterEvidence = contourEvidence(split.after.sketch);
    expect(beforeEvidence.result.contours[0]?.entityIds).toHaveLength(6);
    expect(afterEvidence.result.contours[0]?.entityIds).toHaveLength(7);
    expect(afterEvidence.result.diagnostics).toEqual([]);
    expect(afterEvidence.result.contours[0]?.entityIds).toEqual([
      "e101",
      "e102",
      "svg-e2",
      "svg-e3",
      "svg-e4",
      "svg-e5",
      "svg-e6",
    ]);

    const undone = applyCoreTransaction(split.after, split.transaction, "undo");
    expect(undone).toEqual(before);
    expect(contourEvidence(undone.sketch)).toEqual(beforeEvidence);
    const redone = applyCoreTransaction(undone, split.transaction, "redo");
    expect(redone).toEqual(split.after);
    expect(contourEvidence(redone.sketch)).toEqual(afterEvidence);
  });

  it("moves one welded corner canonically without changing connectivity", () => {
    const before = createShapeDocument(loadSketch(monogramSvg));
    const first = before.sketch.entities[0];
    const second = before.sketch.entities[1];
    if (!first || first.kind !== "line" || !second || second.kind !== "line") {
      throw new Error("Expected authored Line chain");
    }
    expect(first.endPointId).toBe(second.startPointId);
    const beforeEvidence = contourEvidence(before.sketch);
    const moved = executeCommand(
      before,
      {
        payload: {
          basePoint: { x: 0, y: 0 },
          selection: [{ kind: "point", pointId: first.endPointId }],
          targetPoint: { x: 3, y: -2 },
        },
        type: "moveSelection",
      },
      { commandId: "gw13-move-weld", idSerialInitial: 200 },
    );

    expect(moved.status, moved.diagnostics[0]?.message).toBe("committed");
    if (moved.status !== "committed") return;
    const afterEvidence = contourEvidence(moved.after.sketch);
    expect(afterEvidence.result).toEqual(beforeEvidence.result);
    expect(afterEvidence.path).not.toBe(beforeEvidence.path);
    expect(moved.transaction.changedPointIds).toEqual([first.endPointId]);
  });

  it("is deterministic under simultaneous point and entity array permutation", () => {
    const sketch = loadSketch(monogramSvg);
    const baseline = contourEvidence(sketch);
    const permuted: SketchState = {
      ...sketch,
      entities: [...sketch.entities].reverse(),
      points: [...sketch.points].reverse(),
    };
    expect(contourEvidence(permuted)).toEqual(baseline);
  });
});

function loadSketch(svg: string): SketchState {
  const result = importSupportedSvg(svg);
  if (!result.ok) throw new Error(`Authored fixture failed: ${JSON.stringify(result.losses)}`);
  return result.sketch;
}

function contourEvidence(sketch: SketchState) {
  const entities = resolveEntities(sketch);
  const result = rebuildClosedContours(entities);
  const contour = result.contours[0];
  return { path: contour ? serializeContourPath(contour, entities) : null, result };
}
