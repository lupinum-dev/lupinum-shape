import type { ConstraintId, DimensionId, EntityId, RegionId } from "../model/ids";
import type { DiagnosticSchema } from "../schema/diagnostic";

export type CommandRejectionDiagnostic = {
  readonly code: "command.rejected";
  readonly commandType: string;
  readonly constraintId?: ConstraintId;
  readonly dimensionId?: DimensionId;
  readonly entityId?: EntityId;
  readonly regionId?: RegionId;
  readonly message: string;
  readonly severity: "warning";
};

export type DomainDiagnostic = DiagnosticSchema;

export function commandRejectedDiagnostic(input: {
  readonly commandType: string;
  readonly message: string;
}): CommandRejectionDiagnostic {
  return {
    code: "command.rejected",
    commandType: input.commandType,
    message: input.message,
    severity: "warning",
  };
}
