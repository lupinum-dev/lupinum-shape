import { describe, expect, it } from "vitest";
import { Effect, Schema } from "effect";
import { executeCommand } from "../executeCommand";
import type { CoreCommand } from "../commandHandler";
import {
  createShapeDocument,
  cloneShapeDocument,
  serializeShapeDocument,
  nextSketchSerial,
  type ShapeDocument,
} from "../../model/shapeDocument";
import { applyCoreTransaction } from "../../transactions/transactionApplier";
import { CoreTransactionSchema } from "../../schema/transaction";
import { CoreCommandSchema } from "../../schema/coreCommand";
import { parseShapeDocumentEffect } from "../../schema/parseShapeDocumentEffect";
import {
  unsafeBrandEntityId as eid,
  unsafeBrandPointId as pid,
  unsafeBrandAnnotationId as aid,
  unsafeBrandDimensionId as did,
  unsafeBrandDimensionalConstraintId as cid,
} from "../../model/ids";
import { exportPresentationSvg } from "../../export/presentationExport";
import { exportSketchSvg } from "../../export/svgExport";

function document(): ShapeDocument {
  return createShapeDocument({
    constraints: [],
    dimensions: [],
    regions: [],
    points: [
      { id: pid("p1"), x: 0, y: 0 },
      { id: pid("p2"), x: 10, y: 0 },
      { id: pid("p3"), x: 0, y: 0 },
    ],
    entities: [
      {
        id: eid("e1"),
        kind: "line",
        construction: true,
        startPointId: pid("p1"),
        endPointId: pid("p2"),
      },
      { id: eid("e2"), kind: "circle", construction: true, centerPointId: pid("p3"), radius: 100 },
    ],
  });
}
function commit(before: ShapeDocument, command: CoreCommand, serial = 100) {
  const result = executeCommand(before, command, {
    commandId: command.type,
    idSerialInitial: serial,
  });
  expect(result.status, "message" in result ? result.message : command.type).toBe("committed");
  if (result.status !== "committed") throw new Error("Command did not commit");
  const transaction = Schema.decodeUnknownSync(CoreTransactionSchema)(result.transaction);
  expect(applyCoreTransaction(result.after, transaction, "undo")).toEqual(before);
  expect(applyCoreTransaction(before, transaction, "redo")).toEqual(result.after);
  return result;
}
function withNote(before = document(), target = pid("p2")) {
  return commit(before, {
    type: "createAnnotation",
    payload: { target, text: "Callout <&>\nSecond line", at: { x: 2000, y: -1500 } },
  }).after;
}

describe("sheet callouts", () => {
  it.each([false, true])("creates, sets and deletes with exact undo (empty array=%s)", (empty) => {
    const original = document();
    const before = empty
      ? { ...original, sketch: { ...original.sketch, annotations: [] } }
      : original;
    const created = withNote(before);
    expect(created.sketch.annotations).toEqual([
      { id: "a100", target: "p2", text: "Callout <&>\nSecond line", at: { x: 2000, y: -1500 } },
    ]);
    const textOnly = commit(created, {
      type: "setAnnotation",
      payload: { annotationId: aid("a100"), text: "Updated" },
    }).after;
    expect(textOnly.sketch.annotations?.[0]?.at).toEqual({ x: 2000, y: -1500 });
    const moved = commit(textOnly, {
      type: "setAnnotation",
      payload: { annotationId: aid("a100"), at: { x: -50, y: 25 } },
    }).after;
    expect(moved.sketch.annotations?.[0]).toEqual({
      id: "a100",
      target: "p2",
      text: "Updated",
      at: { x: -50, y: 25 },
    });
    expect(
      commit(moved, { type: "deleteAnnotation", payload: { annotationId: aid("a100") } }).after
        .sketch.annotations,
    ).toEqual([]);
    const second = commit(
      created,
      {
        type: "createAnnotation",
        payload: { target: pid("p1"), text: "Second", at: { x: 0, y: 0 } },
      },
      200,
    ).after;
    expect(
      commit(second, {
        type: "deleteAnnotation",
        payload: { annotationId: aid("a100") },
      }).after.sketch.annotations?.map((note) => note.id),
    ).toEqual(["a200"]);
  });

  it("preserves notes through save/load and clone, and allocates fresh IDs", () => {
    const before = withNote();
    expect(Effect.runSync(parseShapeDocumentEffect(serializeShapeDocument(before)))).toEqual(
      before,
    );
    const cloned = cloneShapeDocument(before);
    expect(cloned).toEqual(before);
    expect(cloned.sketch.annotations?.[0]?.at).not.toBe(before.sketch.annotations?.[0]?.at);
    expect(nextSketchSerial(before.sketch)).toBe(101);
  });

  it("follows a target moved by a dimension solve while retaining sheet offsets", () => {
    const original = document();
    const before = withNote({
      ...original,
      sketch: {
        ...original.sketch,
        constraints: [
          {
            id: cid("c1"),
            mode: "driving",
            type: "horizontalDistance",
            value: 10,
            targets: [
              { kind: "point", pointId: pid("p1") },
              { kind: "point", pointId: pid("p2") },
            ],
          },
        ],
        dimensions: [{ id: did("d1"), constraintId: cid("c1") }],
      },
    });
    const after = commit(before, {
      type: "editDimension",
      payload: { dimensionId: did("d1"), value: 25 },
    }).after;
    const point = after.sketch.points.find((p) => p.id === "p2");
    if (!point) throw new Error("Target missing");
    expect(point.x).not.toBe(10);
    expect(after.sketch.annotations).toEqual(before.sketch.annotations);
    const svg = exportPresentationSvg(after).svg;
    expect(svg).toContain(
      `class="annotation-leader" x1="${point.x * 5}" y1="${point.y * 5}" x2="${point.x * 5 + 2000}" y2="${point.y * 5 - 1500}"`,
    );
  });

  it("deletes notes on removed points, retains notes on surviving points, and undoes the cascade", () => {
    const before = withNote();
    const after = commit(before, {
      type: "deleteSelection",
      payload: { selection: [{ kind: "entity", entityId: eid("e1") }] },
    }).after;
    expect(after.sketch.annotations).toEqual([]);
    expect(after.sketch.points.some((point) => point.id === "p2")).toBe(false);
    const retained = withNote(document(), pid("p3"));
    expect(
      commit(retained, {
        type: "deleteSelection",
        payload: { selection: [{ kind: "entity", entityId: eid("e1") }] },
      }).after.sketch.annotations,
    ).toEqual(retained.sketch.annotations);
  });

  it("retargets annotations on merge and restores their target on undo", () => {
    const before = withNote(document(), pid("p1"));
    const after = commit(before, {
      type: "mergePoints",
      payload: { keep: pid("p3"), remove: pid("p1") },
    }).after;
    expect(after.sketch.annotations?.[0]).toEqual({
      ...before.sketch.annotations?.[0],
      target: "p3",
    });
  });

  it("draws a styled leader, target dot and escaped multiline knockout text, expands bounds, and excludes notes from mark SVG", () => {
    const before = withNote();
    const svg = exportPresentationSvg(before).svg;
    expect(svg).toContain(
      '<g class="labels"><g class="annotation" data-annotation-id="a100" stroke="#d7262e" stroke-width="1" fill="none">',
    );
    expect(svg).toContain('class="annotation-leader" x1="50" y1="0" x2="2050" y2="-1500"');
    expect(svg).toContain(
      'class="annotation-target" cx="50" cy="0" r="4" fill="#d7262e" stroke="none"',
    );
    expect(svg).toContain(
      'text-anchor="start" dominant-baseline="central" paint-order="stroke" stroke="#f3f0ec" stroke-width="8"',
    );
    expect(svg).toContain(
      '<tspan x="2058" y="-1509.6">Callout &lt;&amp;&gt;</tspan><tspan x="2058" y="-1490.4">Second line</tspan>',
    );
    const viewBox = svg
      .match(/viewBox="([^"]+)"/)?.[1]
      ?.split(" ")
      .map(Number);
    if (!viewBox || viewBox.length !== 4) throw new Error("Missing viewBox");
    const [x, y, width, height] = viewBox;
    expect(x).toBeLessThan(-500);
    expect(y).toBeLessThan(-1521);
    expect(x! + width!).toBeGreaterThan(2180);
    expect(y! + height!).toBeGreaterThan(500);
    const left = commit(before, {
      type: "setAnnotation",
      payload: { annotationId: aid("a100"), at: { x: -2000, y: 0 } },
    }).after;
    const leftSvg = exportPresentationSvg(left).svg;
    expect(leftSvg).toContain('text-anchor="end"');
    expect(leftSvg).toContain('<tspan x="-1958"');
    expect(
      exportSketchSvg(before.sketch, { includeConstruction: true, includeSource: true }).svg,
    ).toEqual(
      exportSketchSvg(document().sketch, { includeConstruction: true, includeSource: true }).svg,
    );
    expect(exportSketchSvg(before.sketch).svg).not.toContain("Callout");
  });

  it.each(["", "x".repeat(121)])("rejects invalid text at the command boundary", (text) => {
    expect(
      Schema.decodeUnknownOption(CoreCommandSchema)({
        type: "createAnnotation",
        payload: { target: "p1", text, at: { x: 0, y: 0 } },
      })._tag,
    ).toBe("None");
  });
  it("rejects missing targets and nonfinite offsets", () => {
    const result = executeCommand(
      document(),
      {
        type: "createAnnotation",
        payload: { target: pid("missing"), text: "Note", at: { x: 0, y: 0 } },
      },
      { commandId: "missing", idSerialInitial: 100 },
    );
    expect(result.status).toBe("rejected");
    expect(
      Schema.decodeUnknownOption(CoreCommandSchema)({
        type: "createAnnotation",
        payload: { target: "p1", text: "Note", at: { x: Infinity, y: 0 } },
      })._tag,
    ).toBe("None");
  });
});
