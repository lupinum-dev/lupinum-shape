export type PointAuthorityCoordinate = Readonly<{ x: number; y: number }>;

export type PointAuthorityEndpointRef = Readonly<{
  entityId: string;
  node: "end" | "start";
}>;

export type PointAuthorityLineSeed = Readonly<{
  end: PointAuthorityCoordinate;
  id: string;
  start: PointAuthorityCoordinate;
}>;

export type PointAuthorityWeldGroup = Readonly<{
  endpointRefs: readonly PointAuthorityEndpointRef[];
  id: string;
}>;

export type PointAuthorityContourFixture = Readonly<{
  lines: readonly PointAuthorityLineSeed[];
  weldGroups: readonly PointAuthorityWeldGroup[];
}>;

const rectangleLines = [
  line("top", 0, 0, 6, 0),
  line("right", 6, 0, 6, 4),
  line("bottom", 6, 4, 0, 4),
  line("left", 0, 4, 0, 0),
] as const;

export const weldedRectangleFixture: PointAuthorityContourFixture = {
  lines: rectangleLines,
  weldGroups: [
    weld("corner-0", endpoint("top", "start"), endpoint("left", "end")),
    weld("corner-1", endpoint("top", "end"), endpoint("right", "start")),
    weld("corner-2", endpoint("right", "end"), endpoint("bottom", "start")),
    weld("corner-3", endpoint("bottom", "end"), endpoint("left", "start")),
  ],
};

export const closedThreeLineChainFixture: PointAuthorityContourFixture = {
  lines: [
    line("chain-a", 0, 0, 5, 0),
    line("chain-b", 5, 0, 2.5, 4),
    line("chain-c", 2.5, 4, 0, 0),
  ],
  weldGroups: [
    weld("chain-corner-0", endpoint("chain-a", "start"), endpoint("chain-c", "end")),
    weld("chain-corner-1", endpoint("chain-a", "end"), endpoint("chain-b", "start")),
    weld("chain-corner-2", endpoint("chain-b", "end"), endpoint("chain-c", "start")),
  ],
};

export const splitEdgeFixture = {
  dimensionTargetAfterSplit: "split-edge-b",
  line: line("split-edge", 0, 0, 8, 0),
  splitAt: { x: 3, y: 0 },
} as const;

export const pointOnCircleFixture = {
  circle: { center: { x: 0, y: 0 }, id: "circle", radius: 5 },
  point: { id: "independent-point", position: { x: 5, y: 0 } },
  relation: { curveEntityId: "circle", pointId: "independent-point", type: "pointOnCurve" },
} as const;

export const generatedPointAuthorityHistoryFixture = {
  operations: Array.from({ length: 20 }, (_, index) => ({
    dx: index % 2 === 0 ? 1 : -0.5,
    dy: index % 3 === 0 ? 0.25 : -0.125,
    kind:
      index % 5 === 4 ? ("redo" as const) : index % 5 === 3 ? ("undo" as const) : ("move" as const),
  })),
  seed: 20_260_710,
} as const;

export const pointAuthorityFixtureSuite = {
  closedThreeLineChain: closedThreeLineChainFixture,
  duplicateWeldedContour: weldedRectangleFixture,
  generatedHistory: generatedPointAuthorityHistoryFixture,
  pointOnCircle: pointOnCircleFixture,
  projectRoundTrip: weldedRectangleFixture,
  solverMapping: weldedRectangleFixture,
  splitEdge: splitEdgeFixture,
  weldedRectangle: weldedRectangleFixture,
} as const;

function endpoint(entityId: string, node: "end" | "start"): PointAuthorityEndpointRef {
  return { entityId, node };
}

function line(
  id: string,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
): PointAuthorityLineSeed {
  return { end: { x: endX, y: endY }, id, start: { x: startX, y: startY } };
}

function weld(id: string, ...endpointRefs: PointAuthorityEndpointRef[]): PointAuthorityWeldGroup {
  return { endpointRefs, id };
}
