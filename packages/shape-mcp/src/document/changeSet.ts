import type { ShapeDocument } from "@lupinum/shape/model";
import { stableStructuralEqual } from "@lupinum/shape/transactions";

export type AgentChangeSet = {
  readonly constraints: CollectionChangeSet;
  readonly dimensions: CollectionChangeSet;
  readonly documentChanged: boolean;
  readonly entities: CollectionChangeSet;
  readonly points: CollectionChangeSet;
  readonly regions: CollectionChangeSet;
};

export type CollectionChangeSet = {
  readonly changed: readonly string[];
  readonly created: readonly string[];
  readonly deleted: readonly string[];
};

export function deriveAgentChangeSet(before: ShapeDocument, after: ShapeDocument): AgentChangeSet {
  return {
    constraints: collectionChangeSet(before.sketch.constraints, after.sketch.constraints),
    dimensions: collectionChangeSet(before.sketch.dimensions, after.sketch.dimensions),
    documentChanged:
      before.title !== after.title ||
      !stableStructuralEqual(before.exportSettings, after.exportSettings),
    entities: collectionChangeSet(before.sketch.entities, after.sketch.entities),
    points: collectionChangeSet(before.sketch.points, after.sketch.points),
    regions: collectionChangeSet(before.sketch.regions, after.sketch.regions),
  };
}

function collectionChangeSet<Item extends { readonly id: string }>(
  before: readonly Item[],
  after: readonly Item[],
): CollectionChangeSet {
  const beforeById = new Map(before.map((item) => [item.id, item]));
  const afterById = new Map(after.map((item) => [item.id, item]));
  const created: string[] = [];
  const changed: string[] = [];
  const deleted: string[] = [];

  for (const item of after) {
    const previous = beforeById.get(item.id);
    if (!previous) {
      created.push(item.id);
    } else if (!stableStructuralEqual(previous, item)) {
      changed.push(item.id);
    }
  }

  for (const item of before) {
    if (!afterById.has(item.id)) deleted.push(item.id);
  }

  return {
    changed: changed.sort(),
    created: created.sort(),
    deleted: deleted.sort(),
  };
}
