export type TopologyToleranceResultStatus = "classify" | "commit" | "deferred" | "reject";

export type TopologyToleranceMatrixEntry = {
  readonly caseId: string;
  readonly operation: string;
  readonly result: string;
  readonly status: TopologyToleranceResultStatus;
};

/**
 * Public capability truth for GW-16. It distinguishes pure classification from
 * durable command behavior so supported queries cannot be mistaken for shipped
 * modification tools.
 */
export const topologyToleranceMatrix: readonly TopologyToleranceMatrixEntry[] = [
  {
    caseId: "zero-length-line",
    operation: "createLine",
    result: "Reject atomically with Line length too small",
    status: "reject",
  },
  {
    caseId: "coordinate-coincident-distinct-points",
    operation: "createLine",
    result: "Commit distinct PointIds; no tolerance weld",
    status: "commit",
  },
  {
    caseId: "overlapping-line-segments",
    operation: "intersectLineSegments",
    result: "Classify overlap; no implicit split or repair",
    status: "classify",
  },
  {
    caseId: "self-intersecting-region",
    operation: "createRegion",
    result: "Reject atomically with invalid-region diagnostic",
    status: "reject",
  },
  {
    caseId: "line-split-endpoint-band",
    operation: "splitEdge",
    result: "Reject atomically before ID allocation",
    status: "reject",
  },
  {
    caseId: "line-split-supported-interior",
    operation: "splitEdge",
    result: "Commit deterministic point and segment identities",
    status: "commit",
  },
  {
    caseId: "near-tangent-supported-pairs",
    operation: "intersection query",
    result: "Classify using the package numeric band",
    status: "classify",
  },
  {
    caseId: "bezier-arc-and-bezier-bezier",
    operation: "intersection query and split",
    result: "No adopted general topology algorithm",
    status: "deferred",
  },
  {
    caseId: "excessive-fillet",
    operation: "fillet",
    result: "Reject atomically with the exact maximum feasible radius",
    status: "reject",
  },
  {
    caseId: "collapsing-offset",
    operation: "offset",
    result: "Reject collapse, containment inversion, and self-intersection atomically",
    status: "reject",
  },
];
