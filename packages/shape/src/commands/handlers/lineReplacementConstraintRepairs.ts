import {
  constraintTargets,
  type EntityConstraintTarget,
  type NodeConstraintTarget,
  type SketchConstraint,
} from "../../model/constraint";
import type { LineEntity } from "../../model/entity";
import type { ShapeDocument } from "../../model/shapeDocument";
import { getEntity } from "../../model/sketch";
import type { DomainPatch } from "../../transactions/domainPatch";
import type { IdSequencer } from "../idSequencer";

export type LineReplacementSurvivor = {
  readonly entity: LineEntity;
  readonly retainsEnd: boolean;
  readonly retainsStart: boolean;
};

export type LineReplacementSurvivorIntent = Pick<
  LineReplacementSurvivor,
  "retainsEnd" | "retainsStart"
>;

export type PreparedLineReplacementRepair =
  | { readonly message: string; readonly ok: false }
  | {
      readonly materialize: (
        survivors: readonly LineReplacementSurvivor[],
        sequencer: IdSequencer,
      ) => readonly DomainPatch[];
      readonly ok: true;
    };

/**
 * Owns constraint repair for commands that replace one Line with zero or more
 * ordered Line survivors. Unsupported or lossy intent rejects before patches
 * or IDs are materialized.
 */
export function prepareLineReplacementConstraintRepairs(
  document: ShapeDocument,
  source: LineEntity,
  survivorIntents: readonly LineReplacementSurvivorIntent[],
): PreparedLineReplacementRepair {
  const analysis = analyzeConstraints(document, source, survivorIntents);
  if (!analysis.ok) return analysis;
  return {
    ok: true,
    materialize: (survivors, sequencer) => {
      if (survivors.length !== survivorIntents.length) {
        throw new Error("Line replacement survivor count changed after repair analysis");
      }
      return materializeConstraintRepairs(analysis.repairs, survivors, sequencer);
    },
  };
}

type ConstraintRepairAnalysis =
  | { readonly message: string; readonly ok: false }
  | { readonly ok: true; readonly repairs: readonly ConstraintRepair[] };

type ConstraintRepair =
  | {
      readonly constraint: Extract<SketchConstraint, { readonly type: "horizontal" | "vertical" }>;
      readonly kind: "axis";
    }
  | {
      readonly constraint: Extract<
        SketchConstraint,
        { readonly type: "parallel" | "perpendicular" }
      >;
      readonly kind: "lineRelation";
      readonly otherTarget: EntityConstraintTarget;
      readonly sourceIsFirst: boolean;
    }
  | {
      readonly constraint: Extract<SketchConstraint, { readonly type: "tangent" }>;
      readonly endpoint: "end" | "start";
      readonly kind: "tangent";
      readonly otherTarget: NodeConstraintTarget;
      readonly sourceIsFirst: boolean;
    };

function analyzeConstraints(
  document: ShapeDocument,
  source: LineEntity,
  survivors: readonly LineReplacementSurvivorIntent[],
): ConstraintRepairAnalysis {
  const repairs: ConstraintRepair[] = [];

  for (const constraint of document.sketch.constraints) {
    const targets = constraintTargets(constraint);
    const sourceTargetIndexes = targets.flatMap((target, index) =>
      target.kind !== "point" && target.entityId === source.id ? [index] : [],
    );
    if (sourceTargetIndexes.length === 0) continue;
    if (sourceTargetIndexes.length !== 1) {
      return rejectedRepair(constraint, "contains multiple source incidences");
    }
    if (survivors.length === 0) {
      return rejectedRepair(constraint, "has no surviving Line target");
    }

    const sourceTargetIndex = sourceTargetIndexes[0]!;
    const sourceTarget = targets[sourceTargetIndex]!;
    if ("value" in constraint) {
      return rejectedRepair(constraint, "is an entity-targeted dimension");
    }

    if (constraint.type === "horizontal" || constraint.type === "vertical") {
      if (
        constraint.targets.length !== 1 ||
        sourceTarget.kind !== "entity" ||
        sourceTarget.entityId !== source.id
      ) {
        return rejectedRepair(constraint, "has malformed axis targets");
      }
      repairs.push({ constraint, kind: "axis" });
      continue;
    }

    if (constraint.type === "parallel" || constraint.type === "perpendicular") {
      const otherTarget = constraint.targets[sourceTargetIndex === 0 ? 1 : 0];
      const otherEntity =
        otherTarget?.kind === "entity"
          ? getEntity(document.sketch, otherTarget.entityId)
          : undefined;
      if (
        constraint.targets.length !== 2 ||
        sourceTarget.kind !== "entity" ||
        !otherTarget ||
        otherTarget.kind !== "entity" ||
        !otherEntity ||
        otherEntity.kind !== "line"
      ) {
        return rejectedRepair(constraint, "has malformed line-relation targets");
      }
      repairs.push({
        constraint,
        kind: "lineRelation",
        otherTarget,
        sourceIsFirst: sourceTargetIndex === 0,
      });
      continue;
    }

    if (constraint.type === "tangent") {
      const otherTarget = constraint.targets[sourceTargetIndex === 0 ? 1 : 0];
      const otherEntity =
        otherTarget?.kind === "node" ? getEntity(document.sketch, otherTarget.entityId) : undefined;
      if (
        constraint.targets.length !== 2 ||
        sourceTarget.kind !== "node" ||
        (sourceTarget.node !== "start" && sourceTarget.node !== "end") ||
        !otherTarget ||
        otherTarget.kind !== "node" ||
        (otherTarget.node !== "start" && otherTarget.node !== "end") ||
        !otherEntity ||
        (otherEntity.kind !== "line" && otherEntity.kind !== "bezier")
      ) {
        return rejectedRepair(constraint, "has malformed tangent endpoint targets");
      }
      if (
        !survivors.some((survivor) =>
          sourceTarget.node === "start" ? survivor.retainsStart : survivor.retainsEnd,
        )
      ) {
        return rejectedRepair(constraint, `loses its ${sourceTarget.node} endpoint`);
      }
      repairs.push({
        constraint,
        endpoint: sourceTarget.node,
        kind: "tangent",
        otherTarget,
        sourceIsFirst: sourceTargetIndex === 0,
      });
      continue;
    }

    return rejectedRepair(constraint, `has unsupported ${constraint.type} replacement semantics`);
  }

  return { ok: true, repairs };
}

function materializeConstraintRepairs(
  repairs: readonly ConstraintRepair[],
  survivors: readonly LineReplacementSurvivor[],
  sequencer: IdSequencer,
): readonly DomainPatch[] {
  return repairs.flatMap((repair): readonly DomainPatch[] => {
    if (repair.kind === "axis" || repair.kind === "lineRelation") {
      return survivors.map(({ entity }, index): DomainPatch => {
        const repaired = replaceEntityTarget(repair, entity.id);
        if (index === 0) return constraintReplacePatch(repair.constraint, repaired);
        return {
          constraint: { ...repaired, id: sequencer.nextConstraintId() },
          kind: "constraintAdd",
        };
      });
    }

    const survivor = survivors.find((candidate) =>
      repair.endpoint === "start" ? candidate.retainsStart : candidate.retainsEnd,
    );
    if (!survivor) return [];
    const replacementTarget = {
      entityId: survivor.entity.id,
      kind: "node" as const,
      node: repair.endpoint,
    };
    const repaired: SketchConstraint = {
      ...repair.constraint,
      targets: repair.sourceIsFirst
        ? [replacementTarget, repair.otherTarget]
        : [repair.otherTarget, replacementTarget],
    };
    return [constraintReplacePatch(repair.constraint, repaired)];
  });
}

function replaceEntityTarget(
  repair: Extract<ConstraintRepair, { readonly kind: "axis" | "lineRelation" }>,
  entityId: LineEntity["id"],
): SketchConstraint {
  const constraint = repair.constraint;
  if (repair.kind === "axis") {
    return constraint.type === "horizontal"
      ? { id: constraint.id, targets: [{ entityId, kind: "entity" }], type: "horizontal" }
      : { id: constraint.id, targets: [{ entityId, kind: "entity" }], type: "vertical" };
  }
  const targets: [EntityConstraintTarget, EntityConstraintTarget] = repair.sourceIsFirst
    ? [{ entityId, kind: "entity" }, repair.otherTarget]
    : [repair.otherTarget, { entityId, kind: "entity" }];
  return constraint.type === "parallel"
    ? { id: constraint.id, targets, type: "parallel" }
    : { id: constraint.id, targets, type: "perpendicular" };
}

function constraintReplacePatch(before: SketchConstraint, after: SketchConstraint): DomainPatch {
  return { after, before, constraintId: before.id, kind: "constraintReplace" };
}

function rejectedRepair(constraint: SketchConstraint, reason: string): ConstraintRepairAnalysis {
  return { message: `Constraint ${constraint.id} ${reason}`, ok: false };
}
