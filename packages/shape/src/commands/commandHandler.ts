import type { ShapeDocument } from "../model/shapeDocument";
import type { SelectionRef } from "../model/selection";
import type { SolverEvidence } from "../constraints/solver/solverEvidence";
import type { DomainPatchSet } from "../transactions/domainPatch";
import type { DocumentPatchSet } from "../transactions/documentPatch";
import type { CoreCommandSchema } from "../schema/coreCommand";
import type { DomainDiagnostic } from "./domainDiagnostic";
import type { SolverEditGoal } from "../constraints/solver/numericalKernel";

/**
 * Core command envelope after schema decode. Runtime/app boundaries may accept
 * unknown command input, but core execution and handlers only receive values
 * proven by `CoreCommandSchema`.
 */
export type CoreCommand = CoreCommandSchema;

export type CommandOf<Type extends CoreCommand["type"]> = Extract<
  CoreCommand,
  { readonly type: Type }
>;

export type CommandPayload<Type extends CoreCommand["type"]> = CommandOf<Type>["payload"];

/**
 * What the handler returns: the patches it emitted, the applied document, and
 * diagnostics. Patch-emitting handlers must populate `patches`; the executor
 * passes them to `buildCoreTransaction` so undo/redo and changed refs come
 * from one patch-backed source of truth.
 *
 * Every production handler emits domain/document patches for committed
 * changes. Empty patch lists are reserved for rejected/no-op results.
 */
export type CommandHandlerCommittedOutcome = {
  readonly patches: DomainPatchSet;
  /**
   * Document-level patches (title / exportSettings). Empty for sketch-only
   * commands. Inverted independently of `patches` by `buildCoreTransaction`.
   */
  readonly documentPatches?: DocumentPatchSet;
  readonly nextDocument: ShapeDocument;
  readonly diagnostics: readonly DomainDiagnostic[];
  readonly solverRecords?: readonly SolverEvidence[];
  readonly selection?: readonly SelectionRef[];
  readonly solverGoals?: readonly SolverEditGoal[];
  readonly ok: true;
  readonly message: string;
};

export type CommandHandlerRejectedOutcome = {
  readonly patches: [];
  readonly documentPatches?: [];
  readonly nextDocument?: undefined;
  readonly diagnostics: readonly DomainDiagnostic[];
  readonly solverRecords?: readonly SolverEvidence[];
  readonly selection?: undefined;
  readonly solverGoals?: undefined;
  readonly ok: false;
  readonly message: string;
};

export type CommandHandlerOutcome = CommandHandlerCommittedOutcome | CommandHandlerRejectedOutcome;

export function rejectedCommandOutcome(message: string): CommandHandlerRejectedOutcome {
  return {
    patches: [],
    diagnostics: [],
    ok: false,
    message,
  };
}
