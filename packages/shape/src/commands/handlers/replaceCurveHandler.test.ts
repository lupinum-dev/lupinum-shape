import { describe, expect, it } from "vitest";
import { exportSketchSvg } from "../../export/svgExport";
import { rebuildRegions } from "../../geometry/regions";
import { createShapeDocument } from "../../model/shapeDocument";
import { unsafeBrandStrokeId } from "../../model/ids";
import { applyCoreTransaction } from "../../transactions/transactionApplier";
import { sketchFixture, pointIdForFixtureNode } from "../../test/sketchFixture";
import {
  constraintId,
  dimensionalConstraintId,
  dimensionId,
  entityId,
  pointId,
  regionId,
} from "../../test/idHelpers";
import { executeCommand } from "../executeCommand";

const options = { commandId: "replace-curve", idSerialInitial: 100 };

describe("replaceCurve", () => {
  it("preserves filled Region and Stroke seeds, exports an exact arc, and undoes the entire document", () => {
    const before = curveDocument();
    const curve = before.sketch.entities[0];
    if (curve.kind !== "bezier") throw new Error("Expected curve fixture");
    const result = executeCommand(
      before,
      {
        type: "replaceCurve",
        payload: {
          entityId: entityId("curve"),
          with: { kind: "arc", center: { x: 0, y: 0 }, sweepDirection: "positive" },
        },
      },
      options,
    );
    expect(result.status).toBe("committed");
    if (result.status !== "committed") throw new Error(result.message);
    expect(result.after.sketch.entities[0]).toEqual({
      id: entityId("curve"),
      kind: "arc",
      centerPointId: pointId("p100"),
      startPointId: curve.startPointId,
      endPointId: curve.endPointId,
      construction: false,
      label: "Imported quarter",
      appearance: { stroke: "currentColor", strokeWidth: 2 },
      hidden: false,
      locked: true,
      exportRole: "final",
      sweepDirection: "positive",
    });
    expect(result.after.sketch.points.find((point) => point.id === pointId("p100"))).toEqual({
      id: pointId("p100"),
      x: 0,
      y: 0,
    });
    expect(result.after.sketch.regions).toEqual(before.sketch.regions);
    expect(result.after.sketch.strokes).toEqual(before.sketch.strokes);
    expect(rebuildRegions(result.after.sketch).regions).toHaveLength(1);
    expect(exportSketchSvg(result.after.sketch, { clean: false }).svg).toMatch(/\bA\s/);
    expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
  });

  it("replaces a nearly straight curve with a line, removes unused controls, and retains its Region", () => {
    const before = curveDocument(true);
    const result = executeCommand(
      before,
      { type: "replaceCurve", payload: { entityId: entityId("curve"), with: { kind: "line" } } },
      options,
    );
    expect(result.status).toBe("committed");
    if (result.status !== "committed") throw new Error(result.message);
    expect(result.after.sketch.entities[0].kind).toBe("line");
    expect(result.after.sketch.points.map((point) => point.id)).not.toContain(
      pointIdForFixtureNode(before.sketch, entityId("curve"), "control1"),
    );
    expect(result.after.sketch.points.map((point) => point.id)).not.toContain(
      pointIdForFixtureNode(before.sketch, entityId("curve"), "control2"),
    );
    expect(result.after.sketch.regions).toEqual(before.sketch.regions);
    expect(rebuildRegions(result.after.sketch).regions).toHaveLength(1);
    expect(applyCoreTransaction(result.after, result.transaction, "undo")).toEqual(before);
  });

  it("retains a control point shared with another entity", () => {
    const before = curveDocument();
    const shared = pointIdForFixtureNode(before.sketch, entityId("curve"), "control1");
    const document = {
      ...before,
      sketch: {
        ...before.sketch,
        entities: [
          ...before.sketch.entities,
          {
            id: entityId("shared"),
            kind: "line",
            startPointId: shared,
            endPointId: pointIdForFixtureNode(before.sketch, entityId("curve"), "control2"),
            construction: true,
          },
        ],
      },
    } satisfies typeof before;
    const result = executeCommand(
      document,
      { type: "replaceCurve", payload: { entityId: entityId("curve"), with: { kind: "line" } } },
      options,
    );
    expect(result.status).toBe("committed");
    expect(result.after.sketch.points).toEqual(before.sketch.points);
  });

  it("rejects a non-curve without changing the document", () => {
    const before = curveDocument();
    const result = executeCommand(
      before,
      { type: "replaceCurve", payload: { entityId: entityId("return"), with: { kind: "line" } } },
      options,
    );
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") throw new Error("Expected rejection");
    expect(result.message).toBe("Only a curve can be replaced");
    expect(result.after).toEqual(before);
  });

  it("rejects unequal radii with both measured distances", () => {
    const before = curveDocument();
    const result = executeCommand(
      before,
      {
        type: "replaceCurve",
        payload: {
          entityId: entityId("curve"),
          with: { kind: "arc", center: { x: 10, y: 0 }, sweepDirection: "negative" },
        },
      },
      options,
    );
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") throw new Error("Expected rejection");
    expect(result.message).toBe(
      `Arc endpoints must share one radius: start distance 0, end distance ${Math.sqrt(200)}`,
    );
    expect(result.after).toEqual(before);
  });

  it.each(["point", "controlNode", "tangent", "dimension"])(
    "names and rejects a %s dependency",
    (dependency) => {
      const before = curveDocument();
      const control = pointIdForFixtureNode(before.sketch, entityId("curve"), "control1");
      const document: typeof before = {
        ...before,
        sketch: {
          ...before.sketch,
          constraints:
            dependency === "point"
              ? [
                  {
                    id: constraintId("control-rule"),
                    type: "alignHorizontal",
                    targets: [
                      { kind: "point", pointId: control },
                      {
                        kind: "point",
                        pointId: pointIdForFixtureNode(before.sketch, entityId("curve"), "start"),
                      },
                    ],
                  },
                ]
              : dependency === "dimension"
                ? [
                    {
                      id: dimensionalConstraintId("control-measure"),
                      type: "distance",
                      mode: "reference",
                      targets: [
                        { kind: "point", pointId: control },
                        {
                          kind: "point",
                          pointId: pointIdForFixtureNode(before.sketch, entityId("curve"), "start"),
                        },
                      ],
                    },
                  ]
                : [
                    {
                      id: constraintId("control-rule"),
                      type: "tangent",
                      targets: [
                        {
                          kind: "node",
                          entityId: entityId("curve"),
                          node: dependency === "controlNode" ? "control1" : "end",
                        },
                        { kind: "node", entityId: entityId("return"), node: "start" },
                      ],
                    },
                  ],
          dimensions:
            dependency === "dimension"
              ? [
                  {
                    id: dimensionId("control-dimension"),
                    constraintId: dimensionalConstraintId("control-measure"),
                  },
                ]
              : [],
        },
      };
      const result = executeCommand(
        document,
        { type: "replaceCurve", payload: { entityId: entityId("curve"), with: { kind: "line" } } },
        options,
      );
      expect(result.status).toBe("rejected");
      if (result.status !== "rejected") throw new Error("Expected rejection");
      expect(result.message).toBe(
        dependency === "dimension"
          ? "Remove dimension control-dimension (control-dimension) on this curve first"
          : `Remove the ${dependency === "point" ? "alignHorizontal" : "tangent"} rule (control-rule) on this curve first`,
      );
      expect(result.after).toEqual(document);
    },
  );
});

function curveDocument(straight = false) {
  const state = sketchFixture({
    constraints: [],
    dimensions: [],
    weldByCoordinate: true,
    entities: [
      {
        id: entityId("curve"),
        kind: "bezier",
        start: { x: 10, y: 0 },
        end: { x: 0, y: 10 },
        control1: straight ? { x: 7, y: 3.000001 } : { x: 10, y: 5.522847498 },
        control2: straight ? { x: 3, y: 7.000001 } : { x: 5.522847498, y: 10 },
        construction: false,
        label: "Imported quarter",
        appearance: { stroke: "currentColor", strokeWidth: 2 },
        hidden: false,
        locked: true,
        exportRole: "final",
      },
      {
        id: entityId("return"),
        kind: "line",
        start: { x: 0, y: 10 },
        end: { x: 0, y: 0 },
        construction: false,
      },
      {
        id: entityId("close"),
        kind: "line",
        start: { x: 0, y: 0 },
        end: { x: 10, y: 0 },
        construction: false,
      },
    ],
    regions: [
      {
        id: regionId("filled"),
        outerSeedEntityId: entityId("curve"),
        holeSeedEntityIds: [],
        fillRule: "nonzero",
        fill: "#123456",
      },
    ],
  });
  return createShapeDocument({
    ...state,
    strokes: [
      {
        id: unsafeBrandStrokeId("outline"),
        seedEntityId: entityId("curve"),
        width: 1,
        cap: "round",
        join: "round",
        paint: "currentColor",
      },
    ],
  });
}
