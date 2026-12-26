export type RegionContourFixture = {
  readonly closed: boolean;
  readonly entityIds: readonly string[];
  readonly id: string;
  readonly pathData: string;
  readonly signedArea: number;
  readonly valid: boolean;
};

export type RegionIntentFixture = {
  readonly contours: readonly RegionContourFixture[];
  readonly expectedRegionCount: number;
  readonly id: string;
  readonly intent: readonly {
    readonly fillRule: "evenodd" | "nonzero";
    readonly holeContourIds: readonly string[];
    readonly outerContourId: string;
  }[];
};

const outer = contour(
  "outer",
  ["outer-a", "outer-b", "outer-c", "outer-d"],
  "M 0 0 L 10 0 L 10 10 L 0 10 Z",
  100,
);
const hole = contour(
  "hole",
  ["hole-a", "hole-b", "hole-c", "hole-d"],
  "M 2 2 L 2 8 L 8 8 L 8 2 Z",
  -36,
);
const island = contour(
  "island",
  ["island-a", "island-b", "island-c", "island-d"],
  "M 4 4 L 6 4 L 6 6 L 4 6 Z",
  4,
);
const disjoint = contour(
  "disjoint",
  ["disjoint-a", "disjoint-b", "disjoint-c"],
  "M 20 0 L 24 0 L 22 4 Z",
  8,
);
const mixed = contour(
  "mixed",
  ["mixed-line", "mixed-arc", "mixed-bezier"],
  "M 0 0 L 4 0 A 2 2 0 0 1 4 4 C 3 5 1 5 0 0 Z",
  16,
);

export const regionIntentFixtures: readonly RegionIntentFixture[] = [
  {
    contours: [outer],
    expectedRegionCount: 1,
    id: "single-outer",
    intent: [{ fillRule: "nonzero", holeContourIds: [], outerContourId: outer.id }],
  },
  {
    contours: [outer, hole],
    expectedRegionCount: 1,
    id: "outer-with-hole-evenodd",
    intent: [{ fillRule: "evenodd", holeContourIds: [hole.id], outerContourId: outer.id }],
  },
  {
    contours: [outer, hole],
    expectedRegionCount: 1,
    id: "outer-with-hole-nonzero",
    intent: [{ fillRule: "nonzero", holeContourIds: [hole.id], outerContourId: outer.id }],
  },
  {
    contours: [outer, disjoint],
    expectedRegionCount: 2,
    id: "two-disjoint-regions",
    intent: [
      { fillRule: "nonzero", holeContourIds: [], outerContourId: outer.id },
      { fillRule: "nonzero", holeContourIds: [], outerContourId: disjoint.id },
    ],
  },
  {
    contours: [outer, hole, island],
    expectedRegionCount: 2,
    id: "nested-island",
    intent: [
      { fillRule: "evenodd", holeContourIds: [hole.id], outerContourId: outer.id },
      { fillRule: "evenodd", holeContourIds: [], outerContourId: island.id },
    ],
  },
  {
    contours: [mixed],
    expectedRegionCount: 1,
    id: "mixed-line-arc-bezier",
    intent: [{ fillRule: "nonzero", holeContourIds: [], outerContourId: mixed.id }],
  },
];

export const rejectedRegionContours: readonly RegionContourFixture[] = [
  { ...outer, closed: false, id: "open", pathData: "M 0 0 L 10 0" },
  { ...outer, id: "zero-area", signedArea: 0 },
  { ...outer, id: "self-intersecting", valid: false },
  {
    ...outer,
    entityIds: ["shared-a", "shared-edge", "shared-b"],
    id: "shared-edge",
    valid: false,
  },
];

export const regionRepairFixture = {
  deletedEntityId: "outer-a",
  replacementEntityIds: ["outer-a-split-1", "outer-a-split-2"] as const,
  retainedSeedEntityId: "outer-b",
};

function contour(
  id: string,
  entityIds: readonly string[],
  pathData: string,
  signedArea: number,
): RegionContourFixture {
  return { closed: true, entityIds, id, pathData, signedArea, valid: true };
}
