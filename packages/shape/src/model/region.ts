import type { LoopSeed, SketchRegionSchema } from "../schema/shapeDocument";

export type SketchRegion = SketchRegionSchema;

export type { LoopSeed, RegionArea } from "../schema/shapeDocument";

export function regionAreaSeeds(area: NonNullable<SketchRegion["area"]>) {
  return [area, ...(area.alternatives ?? [])].flatMap((clause) => [
    ...clause.inside,
    ...clause.outside,
  ]);
}

/** Canonical dependencies, excluding ignored compatibility fields for area intent. */
export function regionSeedEntityIds(
  region: Pick<SketchRegion, "area" | "outerSeedEntityId" | "holeSeedEntityIds">,
) {
  return region.area
    ? regionAreaSeeds(region.area).map((seed) => seed.entityId)
    : [region.outerSeedEntityId, ...region.holeSeedEntityIds];
}

export function mapRegionArea(area: SketchRegion["area"], mapSeed: (seed: LoopSeed) => LoopSeed) {
  return area === undefined
    ? {}
    : {
        area: {
          inside: area.inside.map(mapSeed),
          outside: area.outside.map(mapSeed),
          ...(area.alternatives === undefined
            ? {}
            : {
                alternatives: area.alternatives.map((clause) => ({
                  inside: clause.inside.map(mapSeed),
                  outside: clause.outside.map(mapSeed),
                })),
              }),
        },
      };
}
