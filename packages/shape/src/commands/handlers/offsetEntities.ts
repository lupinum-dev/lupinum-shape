import type { OffsetPlan } from "../../geometry/offsetPlanner";
import type { SketchEntity } from "../../model/entity";
import type { EntityId } from "../../model/ids";
import type { SketchPoint, SketchPointRecord } from "../../model/point";
import type { IdSequencer } from "../idSequencer";

type EntityStyle = Pick<SketchEntity, "appearance" | "construction" | "exportRole">;

/** The points and entities that draw an offset plan; `styleOf` dresses each like its source. */
export function offsetEntities(
  plan: OffsetPlan,
  sequencer: IdSequencer,
  styleOf: (sourceEntityId: EntityId) => EntityStyle,
): { readonly entities: readonly SketchEntity[]; readonly points: readonly SketchPointRecord[] } {
  const points: SketchPointRecord[] = [];
  const place = ({ x, y }: SketchPoint) => {
    const point = { id: sequencer.nextPointId(), x, y };
    points.push(point);
    return point.id;
  };
  if (plan.kind === "circle") {
    const centerPointId = place(plan.center);
    const id = sequencer.nextEntityId();
    return {
      entities: [
        { ...styleOf(plan.source.id), centerPointId, id, kind: "circle", radius: plan.radius },
      ],
      points,
    };
  }
  if (plan.kind === "arc") {
    const centerPointId = place(plan.center);
    const ends = { startPointId: place(plan.start), endPointId: place(plan.end) };
    const { id: sourceId, sweepDirection } = plan.source;
    const id = sequencer.nextEntityId();
    return {
      entities: [{ ...styleOf(sourceId), ...ends, centerPointId, id, kind: "arc", sweepDirection }],
      points,
    };
  }
  const vertices = plan.pieces.map((piece) => place(piece.start));
  vertices.push(plan.topology === "closed" ? vertices[0]! : place(plan.pieces.at(-1)!.end));
  const entities = plan.pieces.map((piece, index): SketchEntity => {
    const edge = {
      ...styleOf(piece.sourceEntityId),
      startPointId: vertices[index]!,
      endPointId: vertices[index + 1]!,
    };
    if (piece.kind === "line") return { ...edge, id: sequencer.nextEntityId(), kind: "line" };
    return {
      ...edge,
      centerPointId: place(piece.center),
      id: sequencer.nextEntityId(),
      kind: "arc",
      sweepDirection: piece.sweepDirection,
    };
  });
  return { entities, points };
}
