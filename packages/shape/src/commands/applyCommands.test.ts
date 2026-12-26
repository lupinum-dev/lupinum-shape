import { describe, expect, it } from "vitest";
import { createDocument, type ShapeDocument } from "../model/shapeDocument";
import type { PointId } from "../model/ids";
import { dimensionalConstraintId, dimensionId, pointId } from "../test/idHelpers";
import { applyCommands, type ApplyResult } from "./applyCommands";
import { emptyHistory, recordStep, redoStep, undoStep } from "./history";

const at = (x: number, y: number) => ({ kind: "new" as const, point: { x, y } });

function committed(result: ApplyResult) {
  if (result.status !== "committed") throw new Error(`Expected a commit, got ${result.status}`);
  return result;
}

function pointAt(document: ShapeDocument, x: number, y: number): PointId {
  const point = document.sketch.points.find((candidate) => candidate.x === x && candidate.y === y);
  if (!point) throw new Error(`No point at ${x}, ${y}`);
  return point.id;
}

describe("applyCommands", () => {
  it("changes nothing when one command of the batch is refused", () => {
    const document = createDocument();
    const result = applyCommands(document, [
      { type: "createLine", payload: { construction: false, start: at(0, 0), end: at(10, 0) } },
      { type: "setPointLocked", payload: { locked: true, pointIds: [pointId("missing-point")] } },
    ]);
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.index).toBe(1);
    expect(result.before).toBe(document);
  });

  it("joins a new end that lands on an edge, in the same step, for every client", () => {
    const base = committed(
      applyCommands(createDocument(), [
        { type: "createLine", payload: { construction: false, start: at(0, 0), end: at(20, 0) } },
      ]),
    ).after;
    const result = committed(
      applyCommands(base, [
        { type: "createLine", payload: { construction: false, start: at(10, 0), end: at(10, 10) } },
      ]),
    );
    expect(result.events).toEqual([{ kind: "joined" }]);
    expect(result.after.sketch.entities.filter((entity) => entity.kind === "line")).toHaveLength(3);
    expect(result.step.transactions).toHaveLength(2);
  });

  it("refuses a value that turns a line inside out, naming the line", () => {
    // A ── B ── C on one axis, A and C locked. Moving B past C reverses B→C.
    let document = committed(
      applyCommands(createDocument(), [
        { type: "createLine", payload: { construction: false, start: at(0, 0), end: at(10, 0) } },
      ]),
    ).after;
    const a = pointAt(document, 0, 0);
    const b = pointAt(document, 10, 0);
    document = committed(
      applyCommands(document, [
        {
          type: "createLine",
          payload: { construction: false, start: { kind: "existing", pointId: b }, end: at(20, 0) },
        },
      ]),
    ).after;
    const c = pointAt(document, 20, 0);
    const bc = document.sketch.entities.at(-1)!.id;
    document = committed(
      applyCommands(document, [
        { type: "setPointLocked", payload: { locked: true, pointIds: [a, c] } },
        {
          type: "addDimensions",
          payload: {
            additions: [
              {
                dimensionId: dimensionId("ab"),
                constraint: {
                  id: dimensionalConstraintId("ab-width"),
                  mode: "driving",
                  targets: [
                    { kind: "point", pointId: a },
                    { kind: "point", pointId: b },
                  ],
                  type: "horizontalDistance",
                  value: 10,
                },
              },
            ],
          },
        },
      ]),
    ).after;
    const result = applyCommands(document, [
      { type: "editDimension", payload: { dimensionId: dimensionId("ab"), value: 30 } },
    ]);
    expect(result).toMatchObject({ status: "rejected", flipped: bc });
    expect(
      applyCommands(document, [
        { type: "editDimension", payload: { dimensionId: dimensionId("ab"), value: 15 } },
      ]).status,
    ).toBe("committed");
  });

  it("undoes a whole step, follow-ups included, and redoes it exactly", () => {
    const base = committed(
      applyCommands(createDocument(), [
        { type: "createLine", payload: { construction: false, start: at(0, 0), end: at(20, 0) } },
      ]),
    ).after;
    const result = committed(
      applyCommands(base, [
        { type: "createLine", payload: { construction: false, start: at(10, 0), end: at(10, 10) } },
      ]),
    );
    const history = recordStep(emptyHistory, result.step);
    const undone = undoStep(result.after, history);
    expect(undone?.document).toEqual(base);
    const redone = redoStep(undone!.document, undone!.history);
    expect(redone?.document).toEqual(result.after);
    expect(redone?.history.undo).toHaveLength(1);
  });
});
