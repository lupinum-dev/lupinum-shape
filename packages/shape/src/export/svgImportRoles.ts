import { rebuildClosedContours, type DerivedContour } from "../geometry/connectivity";
import {
  approximateClosedContour,
  type ClosedContourApproximation,
} from "../geometry/contourApproximation";
import { contourSelfIntersection, evaluateRegionIntent } from "../geometry/regions";
import type { EntityId } from "../model/ids";
import type { SketchRegion } from "../model/region";
import { resolveEntities } from "../model/resolveEntity";
import type { SketchState } from "../model/sketch";
import type { SupportedSvgLoss, SupportedSvgNotice } from "./svgImportTypes";

type BoundaryRoles = { outerSeedEntityId: EntityId; holeSeedEntityIds: EntityId[] };

/** Classify separated SVG subpaths before assigning explicit engine Region roles. */
export function svgImportRoles(
  state: SketchState,
  seeds: readonly EntityId[],
  fillRule: SketchRegion["fillRule"],
  losses: SupportedSvgLoss[],
  notices: SupportedSvgNotice[],
): BoundaryRoles[] {
  // Cross-path arrangement and final structural checks validate a single boundary.
  if (seeds.length === 1) return [{ outerSeedEntityId: seeds[0]!, holeSeedEntityIds: [] }];
  const resolved = resolveEntities(state);
  const entityById = new Map(resolved.map((entity) => [entity.id, entity]));
  const contours = rebuildClosedContours(resolved).contours;
  const nodes: {
    seed: EntityId;
    contour: DerivedContour;
    approximation: ClosedContourApproximation;
    orientation: number;
    parent: number;
  }[] = [];
  for (const seed of seeds) {
    const contour = contours.find((candidate) => candidate.entityIds.includes(seed));
    if (!contour) {
      losses.push({ code: "invalid-topology", detail: `Closed contour for ${seed} is missing` });
      return [];
    }
    const approximation = approximateClosedContour(contour, entityById);
    if (!approximation.ok) {
      losses.push({ code: "invalid-topology", detail: approximation.reason });
      return [];
    }
    const validation = evaluateRegionIntent(state, {
      outerSeedEntityId: seed,
      holeSeedEntityIds: [],
      fillRule,
    });
    if (!validation.valid) {
      losses.push(
        ...validation.diagnostics.map((diagnostic): SupportedSvgLoss => ({
          code: "invalid-topology",
          detail: svgImportFailureDetail(state, [seed], diagnostic.message),
        })),
      );
      return [];
    }
    // Connectivity chooses its own traversal. Restore the SVG traversal's sign.
    const direction = contour.edges.find((edge) => edge.entityId === seed)!.direction;
    nodes.push({
      seed,
      contour,
      approximation: approximation.value,
      orientation: Math.sign(approximation.value.signedArea) * (direction === "forward" ? 1 : -1),
      parent: -1,
    });
  }

  const setParent = (childIndex: number, parentIndex: number) => {
    const child = nodes[childIndex]!;
    if (
      child.parent === -1 ||
      Math.abs(nodes[parentIndex]!.approximation.signedArea) <
        Math.abs(nodes[child.parent]!.approximation.signedArea)
    )
      child.parent = parentIndex;
  };
  for (let first = 0; first < nodes.length; first++) {
    for (let second = first + 1; second < nodes.length; second++) {
      const a = nodes[first]!,
        b = nodes[second]!;
      // Reuse the engine's conservative contact checks, including approximation uncertainty.
      // Outside holes are expected here: their roles have not been assigned yet.
      const pairIds = new Set([...a.contour.entityIds, ...b.contour.entityIds]);
      const validation = evaluateRegionIntent(
        { ...state, entities: state.entities.filter((entity) => pairIds.has(entity.id)) },
        { outerSeedEntityId: a.seed, holeSeedEntityIds: [b.seed], fillRule },
      );
      const failures = validation.diagnostics.filter(
        (diagnostic) => diagnostic.code !== "region.hole-outside-outer",
      );
      if (failures.length) {
        losses.push(
          ...failures.map((diagnostic): SupportedSvgLoss => ({
            code: "invalid-topology",
            detail: diagnostic.message,
          })),
        );
        return [];
      }
      // A valid outer/one-hole intent certifies containment using the engine's
      // approximation and point-in-contour witness. Test the reverse if outside.
      if (validation.valid) setParent(second, first);
      else {
        const reverse = evaluateRegionIntent(
          { ...state, entities: state.entities.filter((entity) => pairIds.has(entity.id)) },
          { outerSeedEntityId: b.seed, holeSeedEntityIds: [a.seed], fillRule },
        );
        if (reverse.valid) setParent(first, second);
      }
    }
  }

  const roles: BoundaryRoles[] = [];
  const filled = (winding: number) =>
    fillRule === "evenodd" ? Math.abs(winding) % 2 === 1 : winding !== 0;
  const visit = (
    index: number,
    outsideWinding: number,
    enclosingOuter: BoundaryRoles | undefined,
  ) => {
    const node = nodes[index]!;
    const insideWinding = outsideWinding + (fillRule === "evenodd" ? 1 : node.orientation);
    const insideFilled = filled(insideWinding),
      outsideFilled = filled(outsideWinding);
    let outer = enclosingOuter;
    if (insideFilled && !outsideFilled) {
      outer = { outerSeedEntityId: node.seed, holeSeedEntityIds: [] };
      roles.push(outer);
    } else if (!insideFilled && outsideFilled && outer) {
      outer.holeSeedEntityIds.push(node.seed);
    } else {
      notices.push({
        code: "paint-normalized",
        detail: `Contour ${node.seed} has no Region role because its fill does not change across the boundary`,
      });
    }
    for (const [childIndex, child] of nodes.entries()) {
      if (child.parent === index) visit(childIndex, insideWinding, outer);
    }
  };
  for (const [index, node] of nodes.entries()) {
    if (node.parent === -1) visit(index, 0, undefined);
  }
  return roles;
}

/** Add an import-only split witness without changing engine diagnostic text. */
export function svgImportFailureDetail(
  state: SketchState,
  seeds: readonly EntityId[],
  message: string,
): string {
  if (message !== "Region contour self-intersects or touches") return message;
  const resolved = resolveEntities(state);
  const entityById = new Map(resolved.map((entity) => [entity.id, entity]));
  const contours = rebuildClosedContours(resolved).contours;
  for (const seed of seeds) {
    const contour = contours.find((candidate) => candidate.entityIds.includes(seed));
    if (!contour) continue;
    const approximation = approximateClosedContour(contour, entityById);
    if (!approximation.ok) continue;
    const contact = contourSelfIntersection(approximation.value)?.point;
    if (contact)
      return `${message} at (${contact.x}, ${contact.y}); cannot split cleanly into closed loops`;
  }
  return message;
}
