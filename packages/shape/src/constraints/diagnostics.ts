import type { SelectionRef } from "../model/selection";
import type {
  ConstraintId,
  DimensionId,
  EntityId,
  PointId,
  RegionId,
  StrokeId,
} from "../model/ids";

/**
 * A kernel-side, layer-clean repair hint. Diagnostics can suggest concrete
 * repairs without depending on the app/interaction command vocabulary; the UI
 * is responsible for translating these into full mutation commands.
 */
export type KernelRepairCommand = {
  kind: "deleteSelection";
  selection: SelectionRef[];
};

export type RepairCommand = {
  command: KernelRepairCommand;
  label: string;
  tone?: "danger" | "primary";
};

export type ConstraintDiagnostic = {
  severity: "error" | "warning";
  code:
    | "constraint-conflict"
    | "duplicate-constraint-id"
    | "duplicate-dimension-id"
    | "dimension-target-missing"
    | "dimension-redundant"
    | "duplicate-entity-id"
    | "duplicate-point-id"
    | "duplicate-region-id"
    | "duplicate-stroke-id"
    | "duplicate-dimension-annotation"
    | "edit-blocked"
    | "fixed-geometry"
    | "invalid-constraint-target"
    | "invalid-dimension-constraint"
    | "invalid-dimension-value"
    | "invalid-geometry"
    | "invalid-parameter"
    | "invalid-region"
    | "invalid-stroke"
    | "invalid-annotation"
    | "duplicate-annotation-id"
    | "missing-constraint-target"
    | "relation-not-solved";
  message: string;
  constraintId?: ConstraintId;
  dimensionId?: DimensionId;
  entityId?: EntityId;
  pointId?: PointId;
  regionId?: RegionId;
  strokeId?: StrokeId;
  repair?: RepairCommand;
};
