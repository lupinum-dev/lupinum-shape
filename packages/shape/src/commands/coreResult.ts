import type { ShapeDocument } from "../model/shapeDocument";
import type { SelectionRef } from "../model/selection";
import type { SolverEvidence } from "../constraints/solver/solverEvidence";
import type { CoreTransaction } from "../schema/transaction";
export type { CoreTransaction } from "../schema/transaction";
import type { CoreCommand } from "./commandHandler";
import type { DomainDiagnostic } from "./domainDiagnostic";

export type CommittedCoreResult = {
  readonly status: "committed";
  readonly ok: true;
  readonly command: CoreCommand;
  readonly before: ShapeDocument;
  readonly after: ShapeDocument;
  readonly transaction: CoreTransaction;
  readonly diagnostics: readonly DomainDiagnostic[];
  readonly solverRecords?: readonly SolverEvidence[];
  /**
   * Optional selection produced by the handler (e.g. `copyEntities`
   * returns the new entities as the next selection). The command workflow maps
   * this back to the Vue selection store.
   */
  readonly selection?: readonly SelectionRef[];
};

export type NoOpCoreResult = {
  readonly status: "no-op";
  readonly ok: true;
  readonly command: CoreCommand;
  readonly message: string;
  readonly before: ShapeDocument;
  readonly after: ShapeDocument;
  readonly transaction: null;
  readonly diagnostics: readonly DomainDiagnostic[];
  readonly solverRecords?: readonly SolverEvidence[];
};

export type RejectedCoreResult = {
  readonly status: "rejected";
  readonly ok: false;
  readonly command: CoreCommand;
  readonly message: string;
  readonly before: ShapeDocument;
  readonly after: ShapeDocument;
  readonly transaction: null;
  readonly diagnostics: readonly DomainDiagnostic[];
  readonly solverRecords?: readonly SolverEvidence[];
};

export type CoreResult = CommittedCoreResult | NoOpCoreResult | RejectedCoreResult;

export function coreResultMessage(result: CoreResult): string {
  if (result.status === "committed") {
    return result.transaction.label;
  }

  return result.message;
}
