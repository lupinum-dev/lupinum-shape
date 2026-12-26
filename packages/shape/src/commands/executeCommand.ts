import { Exit, Option, Schema } from "effect";
import { batchEntryMessage } from "./handlers/addGeometricConstraintsHandler";
import { constraintKey } from "../constraints/geometricConstraints";
import { constraintTargets } from "../model/constraint";
import { nextSketchSerial, type ShapeDocument } from "../model/shapeDocument";
import { applyCoreCommand, type CoreCommandApplier } from "./applyCoreCommand";
import type { CommandHandlerOutcome, CoreCommand } from "./commandHandler";
import type { CoreResult } from "./coreResult";
import { commandRejectedDiagnostic } from "./domainDiagnostic";
import { makeIdSequencer } from "./idSequencer";
import { strictDecodeOptions } from "../schema/decodeOptions";
import { CoreCommandSchema } from "../schema/coreCommand";
import { shapeDocumentValidationError } from "../schema/shapeDocumentValidation";
import type { CoreTransaction } from "../schema/transaction";
import type { DomainPatch } from "../transactions/domainPatch";
import { applyPatchSet, PatchApplyError } from "../transactions/patchApplier";
import { stableStructuralEqual } from "../transactions/stableStructuralEqual";
import { applyCoreTransaction } from "../transactions/transactionApplier";
import {
  buildCorePreviewTransaction,
  buildCoreTransaction,
} from "../transactions/transactionFactory";
import { rebuildRegions } from "../geometry/regions";
import { solveCommandCandidate } from "../constraints/solver/solveCommandCandidate";
import { solveTransientMoveCommandCandidate } from "../constraints/solver/solveCommandCandidate";
import type { ConstraintDiagnostic } from "../constraints/diagnostics";
import { solverEvidenceFromResult } from "../constraints/solver/solverEvidence";
import { isDrivingDimensionConstraint } from "../constraints/dimensions";
import type { SketchConstraint } from "../model/constraint";
import { compileSolverEquations } from "../constraints/solver/compileEquations";
import { getConstraint } from "../model/sketch";
import type { ProvenConflict } from "../constraints/solver/provenConflicts";
import { anchorPersistentMirrorGoals } from "./anchorPersistentMirrorGoals";
import { validateSketchState } from "../constraints/validate";
import { solveParameterContinuation } from "./solveParameterContinuation";

export type ExecuteCommandOptions = {
  /** Name of this run in the transaction; the command's type when left out. */
  readonly commandId?: string;
  /** First number for new ids; the next free one when left out. */
  readonly idSerialInitial?: number;
};

export function executeCommand(
  document: ShapeDocument,
  command: CoreCommand,
  options: ExecuteCommandOptions = {},
): CoreResult {
  return executeCommandWithMode(document, command, options, applyCoreCommand, "commit");
}

/**
 * Evaluates the canonical command path for a transient draft. Preview uses the
 * same handler, solver, validation, and transaction construction as commit,
 * but leaves redo/application verification to the eventual committed command.
 */
export function previewCoreCommand(
  document: ShapeDocument,
  command: CoreCommand,
  options: ExecuteCommandOptions = {},
): CoreResult {
  return executeCommandWithMode(document, command, options, applyCoreCommand, "preview");
}

export function executeCommandWithApplier(
  document: ShapeDocument,
  command: CoreCommand,
  options: ExecuteCommandOptions,
  applyCommand: CoreCommandApplier,
): CoreResult {
  return executeCommandWithMode(document, command, options, applyCommand, "commit");
}

function executeCommandWithMode(
  document: ShapeDocument,
  command: CoreCommand,
  options: ExecuteCommandOptions,
  applyCommand: CoreCommandApplier,
  mode: "commit" | "preview",
): CoreResult {
  const malformed = commandInputError(command);
  if (malformed)
    return rejectedResult(document, command, {
      diagnostics: [],
      message: malformed,
      ok: false,
      patches: [],
    });
  const sequencer = makeIdSequencer(options.idSerialInitial ?? nextSketchSerial(document.sketch));
  const initialOutcome = applyCommand(document, command, sequencer);

  if (!initialOutcome.ok) {
    return rejectedResult(document, command, initialOutcome);
  }
  const outcome = withoutEmptyPatches(
    solveSuccessfulOutcome(document, removeOrphanedAnnotations(initialOutcome), command, mode),
  );
  if (!outcome.ok) {
    if (command.type === "addGeometricConstraints") {
      const rejectedIds = new Set(
        outcome.diagnostics.flatMap((diagnostic) =>
          diagnostic.constraintId ? [diagnostic.constraintId] : [],
        ),
      );
      const entries = initialOutcome.patches.flatMap((patch) => {
        if (patch.kind !== "constraintAdd" || !rejectedIds.has(patch.constraint.id)) return [];
        const constraint = patch.constraint;
        const index = command.payload.additions.findIndex(
          (addition) =>
            addition.type === constraint.type &&
            constraintKey(addition.type, addition.targets) ===
              constraintKey(constraint.type, constraintTargets(constraint)),
        );
        const addition = command.payload.additions[index];
        return addition ? [batchEntryMessage(index, addition, outcome.message)] : [];
      });
      if (entries.length > 0)
        return rejectedResult(document, command, { ...outcome, message: entries.join("; ") });
    }
    return rejectedResult(document, command, outcome);
  }

  const regionDiagnostic = rebuildRegions(outcome.nextDocument.sketch).diagnostics[0];
  if (regionDiagnostic) {
    return rejectedResult(document, command, {
      diagnostics: [
        {
          code: "invalid-region",
          message: regionDiagnostic.message,
          regionId: regionDiagnostic.regionId,
          severity: "error",
        },
      ],
      message: regionDiagnostic.message,
      ok: false,
      patches: [],
    });
  }

  const documentPatches = outcome.documentPatches ?? [];
  if (outcome.patches.length === 0 && documentPatches.length === 0) {
    if (!stableStructuralEqual(outcome.nextDocument, document)) {
      throw transactionEvidenceError(
        "command handler changed document without transaction patches",
      );
    }
    return noOpResult(document, command, outcome);
  }

  const transactionInput = {
    commandId: options.commandId ?? command.type,
    commandType: command.type,
    label: outcome.message,
    beforeSketch: document.sketch,
    afterSketch: outcome.nextDocument.sketch,
    patches: outcome.patches,
    documentPatches,
  };
  const transaction =
    mode === "commit"
      ? buildCoreTransaction(transactionInput)
      : buildCorePreviewTransaction(transactionInput);
  if (mode === "preview")
    return committedResult(document, command, outcome, transaction, outcome.nextDocument);
  const appliedAfter = applyCoreTransaction(document, transaction, "redo");
  if (!stableStructuralEqual(appliedAfter, outcome.nextDocument)) {
    throw transactionEvidenceError("command handler output does not match transaction evidence");
  }
  validateCommittedDocument(appliedAfter);

  return committedResult(document, command, outcome, transaction, appliedAfter);
}

const commandSchemas = new Map(
  CoreCommandSchema.members.map((member) => [member.fields.type.literal as string, member]),
);

/** The value a command cannot take, in words; a preview and a commit refuse it alike. */
function commandInputError(command: CoreCommand): string | null {
  const schema = commandSchemas.get(command.type);
  if (!schema) return `Unknown command "${command.type}"`;
  // A replaced document is checked by its handler, which names what is wrong with it.
  if (command.type === "replaceDocument") return null;
  const decoded = Schema.decodeUnknownExit(schema as Schema.Codec<unknown>)(command, {
    ...strictDecodeOptions,
    // The caller sent this value, so the answer may repeat it.
    reportInput: true,
  });
  if (Exit.isSuccess(decoded)) return null;
  const error = Option.getOrNull(Exit.findErrorOption(decoded));
  // "Expected …, got …\n  at ["payload"]["width"]": the first complaint, with its place in front.
  const [problem = "the values do not fit", place = ""] = (error?.message ?? "").split("\n");
  const field = [...place.matchAll(/\["?([^"\]]+)"?\]/g)].map(([, key]) => key).slice(1);
  const said = problem.length > 160 ? `${problem.slice(0, 160)}…` : problem;
  return `${[command.type, ...field].join(".")}: ${said}`;
}

/** Asking for the value a record already has is no change, so it must not become an undo step. */
function withoutEmptyPatches(outcome: CommandHandlerOutcome): CommandHandlerOutcome {
  if (!outcome.ok) return outcome;
  const patches = outcome.patches.filter(
    (patch) => !("after" in patch) || !stableStructuralEqual(patch.before, patch.after),
  );
  return patches.length === outcome.patches.length ? outcome : { ...outcome, patches };
}

/** Every geometry command that removes a target records note cleanup in the same transaction. */
function removeOrphanedAnnotations(
  outcome: CommandHandlerOutcome & { readonly ok: true },
): CommandHandlerOutcome & { readonly ok: true } {
  const removed = new Set(
    outcome.patches.flatMap((patch) => (patch.kind === "pointRemove" ? [patch.pointId] : [])),
  );
  const sketch = outcome.nextDocument.sketch;
  const patches: DomainPatch[] = (sketch.annotations ?? [])
    .filter(
      (annotation) =>
        removed.has(annotation.target) &&
        !sketch.points.some((point) => point.id === annotation.target),
    )
    .map((before) => ({ kind: "annotationRemove", annotationId: before.id, before }));
  if (!patches.length) return outcome;
  return {
    ...outcome,
    patches: [...outcome.patches, ...patches],
    nextDocument: { ...outcome.nextDocument, sketch: applyPatchSet(sketch, patches) },
  };
}

function solveSuccessfulOutcome(
  before: ShapeDocument,
  outcome: CommandHandlerOutcome & { readonly ok: true },
  command: CoreCommand,
  mode: "commit" | "preview",
): CommandHandlerOutcome {
  if (!outcome.solverGoals && stableStructuralEqual(before.sketch, outcome.nextDocument.sketch))
    return outcome;
  const transientMovePreview = mode === "preview" && command.type === "moveSelection";
  const solveCandidate = transientMovePreview
    ? solveTransientMoveCommandCandidate
    : solveCommandCandidate;
  let solved = solveCandidate(outcome.nextDocument.sketch, {
    editGoals: anchorPersistentMirrorGoals(outcome.nextDocument.sketch, outcome.solverGoals ?? []),
  });
  if (solved.status !== "solved") {
    const diagnostics = solverRejectionDiagnostics(solved.result, outcome.nextDocument.sketch);
    const continuation =
      (solved.result.status === "failed" || solved.result.status === "indeterminate") &&
      diagnostics.length > 0 &&
      diagnostics.every((diagnostic) => diagnostic.code === "relation-not-solved")
        ? solveParameterContinuation(before, command, outcome.nextDocument.sketch)
        : null;
    if (!continuation)
      return {
        diagnostics,
        message: diagnostics[0]?.message ?? "Constraint solve rejected",
        ok: false,
        patches: [],
        solverRecords: [solverEvidenceFromResult(solved.result)],
      };
    solved = continuation;
  }
  const invalidSolvedCandidate = validateSketchState(solved.state, before.sketch).filter(
    (diagnostic) => diagnostic.severity === "error",
  );
  if (invalidSolvedCandidate.length > 0) {
    return {
      diagnostics: invalidSolvedCandidate,
      message: invalidSolvedCandidate[0]?.message ?? "Solved geometry is invalid",
      ok: false,
      patches: [],
      solverRecords: [solverEvidenceFromResult(solved.result)],
    };
  }
  const redundantDimensions = newlyAddedRedundantDrivingDimensions(outcome, solved.result);
  if (redundantDimensions.length > 0) {
    if (usesReferenceFallback(command)) {
      const redundantDimension = redundantDimensions[0];
      if (!redundantDimension) return outcome;
      return solveSuccessfulOutcome(
        before,
        convertRedundantDimensionsToReference(outcome, [redundantDimension]),
        command,
        mode,
      );
    }
    const diagnostics = redundantDimensions.map((constraintId): ConstraintDiagnostic => ({
      code: "dimension-redundant",
      constraintId,
      message: "Dimension is already controlled. Add it as a reference or cancel.",
      severity: "error",
    }));
    return {
      diagnostics,
      message: diagnostics[0]?.message ?? "Dimension is already controlled",
      ok: false,
      patches: [],
      solverRecords: [solverEvidenceFromResult(solved.result)],
    };
  }
  return {
    ...outcome,
    nextDocument: { ...outcome.nextDocument, sketch: solved.state },
    patches: [...outcome.patches, ...solved.patches],
    ...(transientMovePreview ? {} : { solverRecords: [solverEvidenceFromResult(solved.result)] }),
  };
}

function usesReferenceFallback(command: CoreCommand): boolean {
  return (
    (command.type === "addAngleDimension" ||
      command.type === "addLineDimensions" ||
      command.type === "addLinearDimension" ||
      command.type === "addRadialDimension") &&
    command.payload.role === "reference-if-redundant"
  );
}

function convertRedundantDimensionsToReference(
  outcome: CommandHandlerOutcome & { readonly ok: true },
  constraintIds: readonly string[],
): CommandHandlerOutcome & { readonly ok: true } {
  const ids = new Set(constraintIds);
  const referenceConstraint = (constraint: SketchConstraint): SketchConstraint => {
    if (!ids.has(constraint.id) || !isDrivingDimensionConstraint(constraint)) return constraint;
    const { value: _value, ...withoutValue } = constraint;
    return { ...withoutValue, mode: "reference" };
  };
  return {
    ...outcome,
    nextDocument: {
      ...outcome.nextDocument,
      sketch: {
        ...outcome.nextDocument.sketch,
        constraints: outcome.nextDocument.sketch.constraints.map(referenceConstraint),
      },
    },
    patches: outcome.patches.map((patch) =>
      patch.kind === "constraintAdd" && ids.has(patch.constraint.id)
        ? { ...patch, constraint: referenceConstraint(patch.constraint) }
        : patch,
    ),
  };
}

function newlyAddedRedundantDrivingDimensions(
  outcome: CommandHandlerOutcome & { readonly ok: true },
  solved: Extract<
    ReturnType<typeof solveCommandCandidate>["result"],
    { readonly status: "solved" }
  >,
) {
  const addedDrivingIds = new Set(
    outcome.patches.flatMap((patch) =>
      patch.kind === "constraintAdd" && isDrivingDimensionConstraint(patch.constraint)
        ? [patch.constraint.id]
        : [],
    ),
  );
  if (addedDrivingIds.size === 0) return [];
  const redundantIds = new Set([
    ...solved.preflight.redundancies.flatMap((redundancy) => redundancy.constraintIds),
    ...solved.components.flatMap((component) => component.locallyRedundantConstraintIds),
  ]);
  return [...addedDrivingIds]
    .filter((constraintId) => redundantIds.has(constraintId))
    .sort((first, second) => first.localeCompare(second));
}

function solverRejectionDiagnostics(
  result: Exclude<
    ReturnType<typeof solveCommandCandidate>["result"],
    { readonly status: "solved" }
  >,
  candidate: ShapeDocument["sketch"],
): readonly ConstraintDiagnostic[] {
  if (result.status === "blocked")
    return result.compilation.diagnostics.map((diagnostic) => ({
      code: "relation-not-solved",
      ...(diagnostic.source.kind === "constraint"
        ? { constraintId: diagnostic.source.constraintId }
        : { entityId: diagnostic.source.entityId }),
      message: diagnostic.message,
      severity: "error",
    }));
  if (result.status === "proven-inconsistent") {
    const proven = result.preflight.conflicts.flatMap((conflict) =>
      conflict.constraintIds.map((constraintId): ConstraintDiagnostic => ({
        code: "constraint-conflict",
        constraintId,
        message: provenConflictMessage(conflict.reason),
        severity: "error",
      })),
    );
    if (proven.length > 0) return proven;
    const certified = certifiedConflictDiagnostics(result);
    return certified.length > 0 ? certified : violatedResidualDiagnostics(result, candidate);
  }
  if (result.diagnostics && result.diagnostics.length > 0) return result.diagnostics;
  const violatedConstraints = violatedResidualDiagnostics(result, candidate);
  if (violatedConstraints.length > 0) return violatedConstraints;
  return [
    {
      code: result.status === "indeterminate" ? "relation-not-solved" : "edit-blocked",
      message:
        result.status === "indeterminate"
          ? `Constraint solve was indeterminate${result.result ? `: ${result.result.reason}${"editObjective" in result.result ? ` (equation=${result.result.equationObjective}, edit=${result.result.editObjective})` : ""}` : ""}`
          : "Constraint solve failed",
      severity: "error",
    },
  ];
}

function certifiedConflictDiagnostics(
  result: Extract<
    ReturnType<typeof solveCommandCandidate>["result"],
    { readonly status: "proven-inconsistent" }
  >,
): readonly ConstraintDiagnostic[] {
  if (result.conflictAnalysis?.status !== "certified") return [];
  return result.conflictAnalysis.sources.map((source): ConstraintDiagnostic => {
    switch (source.kind) {
      case "constraint":
        return {
          code: "constraint-conflict",
          constraintId: source.constraintId,
          message:
            "Constraint conflicts with another fixed or constrained requirement. Remove one participant and retry.",
          severity: "error",
        };
      case "entityLock":
        return {
          code: "constraint-conflict",
          entityId: source.entityId,
          message:
            "Locked geometry prevents this constraint. Unlock the entity or remove the conflicting relation.",
          severity: "error",
        };
      case "pointLock":
        return {
          code: "constraint-conflict",
          message:
            "A locked point prevents this constraint. Unlock the point or remove the conflicting relation.",
          pointId: source.pointId,
          severity: "error",
        };
    }
  });
}

function provenConflictMessage(reason: ProvenConflict["reason"]): string {
  switch (reason) {
    case "nondegenerate-line-cannot-be-horizontal-and-vertical":
      return "Horizontal and Vertical cannot both constrain a non-zero line. Remove one relation and retry.";
    case "incompatible-driving-measurements":
      return "Two driving dimensions require different values for the same measurement. Remove one dimension or convert it to reference.";
    case "equal-lines-cannot-have-different-driving-lengths":
      return "Equal lines cannot have different driving lengths. Edit one value, remove Equal, or convert one dimension to reference.";
    case "nondegenerate-lines-cannot-be-parallel-and-perpendicular":
      return "Parallel and Perpendicular cannot both constrain the same non-zero line pair. Remove one relation and retry.";
    case "aligned-points-cannot-have-nonzero-driving-axis-distance":
      return "Aligned points cannot have a non-zero driving distance on the aligned axis. Remove the alignment, enter zero, or convert the dimension to reference.";
    case "coincident-points-cannot-have-nonzero-driving-distance":
      return "Coincident points cannot have a non-zero driving distance. Remove Coincident, enter zero, or convert the dimension to reference.";
    case "equal-radii-cannot-have-different-driving-radii":
      return "Equal circles or arcs cannot have different driving radii. Edit one value, remove Equal, or convert one dimension to reference.";
  }
}

function violatedResidualDiagnostics(
  result: Exclude<
    ReturnType<typeof solveCommandCandidate>["result"],
    { readonly status: "solved" }
  >,
  candidate: ShapeDocument["sketch"],
): readonly ConstraintDiagnostic[] {
  const numerical = "result" in result ? result.result : undefined;
  if (!numerical || !("violatedEquationIds" in numerical)) return [];
  const violatedEquationIds = new Set(numerical.violatedEquationIds);
  const compilation = compileSolverEquations(candidate);
  const constraintIds = [
    ...new Set(
      compilation.equations.flatMap((equation) =>
        violatedEquationIds.has(equation.id) && equation.source.kind === "constraint"
          ? [equation.source.constraintId]
          : [],
      ),
    ),
  ].sort((first, second) => first.localeCompare(second));
  return constraintIds.map((constraintId) => {
    const constraint = getConstraint(candidate, constraintId);
    return {
      code: "relation-not-solved",
      constraintId,
      message: constraint
        ? `${constraint.type} ${"mode" in constraint ? "dimension" : "constraint"} has residual in the rejected solve`
        : "Constraint has residual in the rejected solve",
      severity: "error",
    };
  });
}

function rejectedResult(
  before: ShapeDocument,
  command: CoreCommand,
  outcome: CommandHandlerOutcome,
): CoreResult {
  return {
    status: "rejected",
    ok: false,
    command,
    message: outcome.message,
    before,
    after: before,
    transaction: null,
    diagnostics:
      outcome.diagnostics.length > 0
        ? outcome.diagnostics
        : [commandRejectedDiagnostic({ commandType: command.type, message: outcome.message })],
    ...(outcome.solverRecords ? { solverRecords: outcome.solverRecords } : {}),
  };
}

function noOpResult(
  before: ShapeDocument,
  command: CoreCommand,
  outcome: CommandHandlerOutcome & { readonly ok: true },
): CoreResult {
  return {
    status: "no-op",
    ok: true,
    command,
    message: outcome.message,
    before,
    after: before,
    transaction: null,
    diagnostics: outcome.diagnostics,
    ...(outcome.solverRecords ? { solverRecords: outcome.solverRecords } : {}),
  };
}

function committedResult(
  before: ShapeDocument,
  command: CoreCommand,
  outcome: CommandHandlerOutcome & { readonly ok: true },
  transaction: CoreTransaction,
  after: ShapeDocument,
): CoreResult {
  return {
    status: "committed",
    ok: true,
    command,
    before,
    after,
    transaction,
    diagnostics: outcome.diagnostics,
    ...(outcome.solverRecords ? { solverRecords: outcome.solverRecords } : {}),
    ...(outcome.selection ? { selection: [...outcome.selection] } : {}),
  };
}

function validateCommittedDocument(document: ShapeDocument): void {
  const validationError = shapeDocumentValidationError(document);
  if (validationError) {
    throw transactionEvidenceError(`committed document is invalid: ${validationError}`);
  }
}

function transactionEvidenceError(reason: string) {
  return new PatchApplyError({
    patchKind: "transaction",
    targetId: "command-result",
    reason,
  });
}
