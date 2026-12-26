import { describe, expect, it } from "vitest";
import { executeCommand, type CoreCommand } from "@lupinum/shape";
import { nextSketchSerial, type ShapeDocument } from "@lupinum/shape/model";
import mark from "../../../../examples/studio/lupinum-mark.lshape.json?raw";
import { decodeProjectJson } from "../state/projectFile";
import { layoutCommand, planLayoutLock, suggestRules } from "./layout";
import { buildScene } from "./scene";

function run(document: ShapeDocument, command: CoreCommand) {
  const result = executeCommand(document, command, {
    commandId: "test",
    idSerialInitial: nextSketchSerial(document.sketch),
  });
  if (result.status === "rejected") throw new Error(result.message);
  return result.after;
}

/** The example mark without its layout rules: sizes set, edges not tied. */
function unlockedMark() {
  const decoded = decodeProjectJson(mark);
  if (!decoded.ok) throw new Error(decoded.reason);
  let document = decoded.document;
  // Corners that read the gap (corner + gap) keep their size as a number, so the gap can go.
  for (const point of document.sketch.points)
    if (/gap|module/.test(point.corner?.expression ?? ""))
      document = run(document, {
        payload: { expression: String(point.corner!.radius), pointIds: [point.id] },
        type: "setCorners",
      });
  return run(document, {
    payload: {
      selection: document.sketch.dimensions.map((dimension) => ({
        dimensionId: dimension.id,
        kind: "dimension" as const,
      })),
    },
    type: "deleteSelection",
  });
}

describe("layout lock on the Lupinum mark", () => {
  // About 30 full constraint solves on the real mark: slow under a parallel suite.
  it("keeps every gap equal and the pieces on one baseline when the gap changes", () => {
    let document = unlockedMark();
    const links = planLayoutLock(buildScene(document));
    for (const link of links) document = run(document, layoutCommand(link));
    const locked = buildScene(document);
    // Every straight edge is tied: a second lock has nothing left to add.
    expect(planLayoutLock(locked)).toHaveLength(0);

    const gaps = suggestRules(locked).find((rule) => rule.type === "link" && rule.kind === "gap");
    // Four gap sizes; the fifth channel (foot to leg) follows from the equal tabs.
    expect(gaps?.dimensionIds).toHaveLength(4);
    const [first, ...rest] = gaps!.dimensionIds;
    document = run(document, {
      payload: { dimensionId: first!, name: "gap" },
      type: "setDimensionParameter",
    });
    for (const dimensionId of rest)
      document = run(document, {
        payload: { dimensionId, expression: "gap" },
        type: "setDimensionParameter",
      });
    document = run(document, {
      payload: { dimensionId: first!, expression: "13" },
      type: "setDimensionParameter",
    });

    const after = buildScene(document);
    for (const dimensionId of gaps!.dimensionIds)
      expect(after.dimensionById.get(dimensionId)?.value).toBeCloseTo(13, 6);
    // Dot, foot and leg keep sitting on one baseline.
    const bottoms = after.regions.map((region) =>
      Math.max(
        ...region.entityIds.flatMap((id) => {
          const entity = after.entityById.get(id);
          return entity?.kind === "line" ? [entity.start.y, entity.end.y] : [];
        }),
      ),
    );
    expect(Math.max(...bottoms) - Math.min(...bottoms)).toBeLessThan(1e-6);
    // Every channel between two shapes is 13 wide, including the one no size names.
    const verticals = after.entities.flatMap((entity) =>
      entity.kind === "line" && Math.abs(entity.start.x - entity.end.x) < 1e-9
        ? [{ entity, region: after.regionByEntity.get(entity.id)?.id }]
        : [],
    );
    const channels = verticals.flatMap((a) =>
      verticals.flatMap((b) => {
        const width = b.entity.start.x - a.entity.start.x;
        const overlap =
          Math.min(
            Math.max(a.entity.start.y, a.entity.end.y),
            Math.max(b.entity.start.y, b.entity.end.y),
          ) -
          Math.max(
            Math.min(a.entity.start.y, a.entity.end.y),
            Math.min(b.entity.start.y, b.entity.end.y),
          );
        return a.region !== b.region && width > 0 && width < 20 && overlap > 0 ? [width] : [];
      }),
    );
    expect(channels.map((width) => Number(width.toFixed(6)))).toEqual([13, 13, 13]);
  }, 20_000);
});
