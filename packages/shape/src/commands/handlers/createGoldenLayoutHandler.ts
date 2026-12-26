import { distance } from "../../geometry/vector";
import { goldenLayout } from "../../geometry/goldenLayout";
import type { LineEntity } from "../../model/entity";
import type { SketchPoint, SketchPointRecord } from "../../model/point";
import type { ShapeDocument } from "../../model/shapeDocument";
import { unsafeBrandDimensionalConstraintId } from "../../model/ids";
import { validateSketchStructure } from "../../constraints/validate";
import { applyPatchSet } from "../../transactions/patchApplier";
import type { DomainPatch } from "../../transactions/domainPatch";
import type { CommandHandlerOutcome, CommandPayload } from "../commandHandler";
import type { IdSequencer } from "../idSequencer";

export type CreateGoldenLayoutPayload = CommandPayload<"createGoldenLayout">;

/** Shared square corners and the arc's equal-radius invariant tie each successive cut. */
export function applyCreateGoldenLayout(
  document: ShapeDocument,
  payload: CreateGoldenLayoutPayload,
  sequencer: IdSequencer,
): CommandHandlerOutcome {
  const name = payload.name ?? "golden";
  const layout = goldenLayout(payload.corner, payload.width, payload.toward, payload.levels);
  const patches: DomainPatch[] = [];
  const points = new Map<string, SketchPointRecord>();
  const pointAt = (point: SketchPoint): SketchPointRecord => {
    const key = `${point.x},${point.y}`;
    const existing = points.get(key);
    if (existing) return existing;
    const created = { id: sequencer.nextPointId(), ...point };
    points.set(key, created);
    patches.push({ kind: "pointAdd", point: created });
    return created;
  };
  const lines: LineEntity[] = layout.lines.map(([start, end]) => {
    const line: LineEntity = {
      id: sequencer.nextEntityId(),
      kind: "line",
      construction: true,
      startPointId: pointAt(start).id,
      endPointId: pointAt(end).id,
    };
    patches.push({ kind: "entityAdd", entity: line });
    patches.push({
      kind: "constraintAdd",
      constraint: {
        id: sequencer.nextConstraintId(),
        type: start.y === end.y ? "horizontal" : "vertical",
        targets: [{ kind: "entity", entityId: line.id }],
      },
    });
    return line;
  });

  const [top, right, bottom, left] = lines;
  if (!top || !right || !bottom || !left) {
    return { ok: false, patches: [], diagnostics: [], message: "Golden rectangle is missing" };
  }
  const dimension = (
    first: SketchPointRecord,
    second: SketchPointRecord,
    value: number,
    parameter: { readonly name: string } | { readonly expression: string },
  ) => {
    const id = sequencer.nextConstraintId();
    patches.push({
      kind: "constraintAdd",
      constraint: {
        id,
        mode: "driving",
        type: "distance",
        targets: [
          { kind: "point", pointId: first.id },
          { kind: "point", pointId: second.id },
        ],
        value,
      },
    });
    patches.push({
      kind: "dimensionAdd",
      dimension: {
        id: sequencer.nextDimensionId(),
        constraintId: unsafeBrandDimensionalConstraintId(id),
        ...parameter,
      },
    });
  };
  const [topStart, topEnd] = layout.lines[0]!;
  const bottomStart = layout.lines[3]![0];
  dimension(pointAt(topStart), pointAt(topEnd), payload.width, { name });
  dimension(pointAt(topStart), pointAt(bottomStart), distance(topStart, bottomStart), {
    expression: `${name} / phi`,
  });

  // The remaining rectangle's corners, in the layout's local (unflipped) frame.
  let rest = {
    topLeft: top.startPointId,
    topRight: top.endPointId,
    bottomRight: bottom.startPointId,
    bottomLeft: bottom.endPointId,
  };
  for (const [level, arc] of layout.arcs.entries()) {
    const cut = lines[level + 4]!;
    const side = level % 4;
    const vertical = side % 2 === 0;
    const first = side < 2 ? rest.topLeft : side === 2 ? rest.topRight : rest.bottomLeft;
    const second = side === 0 ? rest.bottomLeft : side === 1 ? rest.topRight : rest.bottomRight;
    for (const [pointId, sidePointId] of [
      [cut.startPointId, first],
      [cut.endPointId, second],
    ] as const) {
      patches.push({
        kind: "constraintAdd",
        constraint: {
          id: sequencer.nextConstraintId(),
          type: vertical ? "alignHorizontal" : "alignVertical",
          targets: [
            { kind: "point", pointId },
            { kind: "point", pointId: sidePointId },
          ],
        },
      });
    }
    const entity = {
      id: sequencer.nextEntityId(),
      kind: "arc" as const,
      construction: true,
      centerPointId: pointAt(arc.center).id,
      startPointId: pointAt(arc.start).id,
      endPointId: pointAt(arc.end).id,
      sweepDirection: arc.sweep,
    };
    patches.push({ kind: "entityAdd", entity });
    if (side === 0) rest = { ...rest, topLeft: cut.startPointId, bottomLeft: cut.endPointId };
    else if (side === 1) rest = { ...rest, topLeft: cut.startPointId, topRight: cut.endPointId };
    else if (side === 2)
      rest = { ...rest, topRight: cut.startPointId, bottomRight: cut.endPointId };
    else rest = { ...rest, bottomLeft: cut.startPointId, bottomRight: cut.endPointId };
  }

  const sketch = applyPatchSet(document.sketch, patches);
  const diagnostics = validateSketchStructure(sketch);
  const error = diagnostics.find((diagnostic) => diagnostic.severity === "error");
  if (error) return { ok: false, patches: [], diagnostics, message: error.message };
  return {
    ok: true,
    patches,
    nextDocument: { ...document, sketch },
    diagnostics: [],
    message: "Golden construction created",
  };
}
