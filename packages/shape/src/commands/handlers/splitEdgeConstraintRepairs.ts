import {
  constraintTargets,
  type SketchConstraint,
  type NodeConstraintTarget,
} from "../../model/constraint";
import type { ArcEntity, BezierEntity, CircleEntity } from "../../model/entity";
import type { EntityId } from "../../model/ids";
import type { ShapeDocument } from "../../model/shapeDocument";
import type { DomainPatch } from "../../transactions/domainPatch";
import type { DomainDiagnostic } from "../domainDiagnostic";
import type { IdSequencer } from "../idSequencer";

/** Preserve endpoint incidence and radius intent; omit relations whose meaning changes. */
export function repairCurveSplitConstraints(
  document: ShapeDocument,
  source: ArcEntity | BezierEntity | CircleEntity,
  prefixId: EntityId,
  suffixId: EntityId,
  sequencer: IdSequencer,
): { patches: DomainPatch[]; diagnostics: DomainDiagnostic[] } {
  const patches: DomainPatch[] = [];
  const diagnostics: DomainDiagnostic[] = [];
  let radiusRelation = false;
  const entityTarget = { kind: "entity" as const, entityId: prefixId };
  const endpoint = (target: NodeConstraintTarget): NodeConstraintTarget | undefined => {
    if (target.entityId !== source.id) return target;
    const start = source.kind === "arc" ? "arcStart" : "start";
    const end = source.kind === "arc" ? "arcEnd" : "end";
    if (target.node !== start && target.node !== end) return undefined;
    return { ...target, entityId: target.node === start ? prefixId : suffixId };
  };
  for (const constraint of document.sketch.constraints) {
    if (
      !constraintTargets(constraint).some(
        (target) => target.kind !== "point" && target.entityId === source.id,
      )
    )
      continue;
    let repaired: SketchConstraint | undefined;
    if (constraint.type === "tangent" || constraint.type === "smooth") {
      const first = endpoint(constraint.targets[0]);
      const second = endpoint(constraint.targets[1]);
      if (first && second) repaired = { ...constraint, targets: [first, second] };
    } else if (source.kind === "arc" || source.kind === "circle") {
      if (constraint.type === "radius" || constraint.type === "diameter") {
        repaired = { ...constraint, targets: [entityTarget] };
        radiusRelation = true;
      } else if (constraint.type === "equal") {
        const [first, second] = constraint.targets;
        repaired = {
          ...constraint,
          targets: [
            first.entityId === source.id ? entityTarget : first,
            second.entityId === source.id ? entityTarget : second,
          ],
        };
        radiusRelation = true;
      } else if (constraint.type === "concentric") {
        repaired = {
          ...constraint,
          targets: constraint.targets.map((target) =>
            target.entityId === source.id ? entityTarget : target,
          ),
        };
      }
    }
    if (repaired) {
      patches.push({
        kind: "constraintReplace",
        constraintId: constraint.id,
        before: constraint,
        after: repaired,
      });
    } else {
      patches.push({ kind: "constraintRemove", constraintId: constraint.id, before: constraint });
      for (const dimension of document.sketch.dimensions.filter(
        (dimension) => dimension.constraintId === constraint.id,
      )) {
        patches.push({ kind: "dimensionRemove", dimensionId: dimension.id, before: dimension });
      }
      diagnostics.push({
        code: "split.constraint-omitted",
        severity: "warning",
        commandType: "splitEdge",
        constraintId: constraint.id,
        entityId: source.id,
        message: `Constraint ${constraint.id} (${constraint.type}) was dropped because it cannot be carried safely across the split`,
      });
    }
  }
  if (radiusRelation || source.kind === "circle")
    patches.push({
      kind: "constraintAdd",
      constraint: {
        id: sequencer.nextConstraintId(),
        type: "equal",
        targets: [entityTarget, { kind: "entity", entityId: suffixId }],
      },
    });
  if (source.kind === "bezier")
    patches.push({
      kind: "constraintAdd",
      constraint: {
        id: sequencer.nextConstraintId(),
        type: "tangent",
        targets: [
          { kind: "node", entityId: prefixId, node: "end" },
          { kind: "node", entityId: suffixId, node: "start" },
        ],
      },
    });
  return { patches, diagnostics };
}
