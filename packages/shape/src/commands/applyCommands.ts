import { resolveEntities } from "../model/resolveEntity";
import type { ShapeDocument } from "../model/shapeDocument";
import type { EntityId } from "../model/ids";
import type { SelectionRef } from "../model/selection";
import type { CoreTransaction } from "../schema/transaction";
import type { CoreCommand } from "./commandHandler";
import type { CommittedCoreResult, RejectedCoreResult } from "./coreResult";
import { executeCommand } from "./executeCommand";
import { followUpCommands } from "./followUps";

/** Who made a change; the history shows agent steps as "Agent: …". */
export type StepAuthor = "designer" | "agent";

/** One undo step: everything a single action changed, in order. */
export type Step = {
  readonly label: string;
  readonly author: StepAuthor;
  readonly transactions: readonly CoreTransaction[];
};

/** What the engine did on its own after the commands, so a client can say it in words. */
export type StepEvent = { readonly kind: "joined" } | { readonly kind: "hole" };

/** A command, or a function that builds the next command from the document so far. */
export type CommandSource = CoreCommand | ((document: ShapeDocument) => CoreCommand | null);

export type ApplyOptions = {
  readonly label?: string;
  readonly author?: StepAuthor;
  /** Prefix for command ids in transactions, such as "studio" or "agent". */
  readonly commandIdPrefix?: string;
  /**
   * Commands a client derives from the result before the engine's follow-ups run, such as the
   * mirror image of new edges while drawing half a symmetric mark. They run before joins, so a
   * mirrored end on the axis merges with its original. One that is refused is left out.
   */
  readonly expand?: (before: ShapeDocument, after: ShapeDocument) => readonly CoreCommand[];
};

export type ApplyResult =
  | {
      readonly status: "committed";
      readonly before: ShapeDocument;
      readonly after: ShapeDocument;
      readonly step: Step;
      readonly results: readonly CommittedCoreResult[];
      readonly events: readonly StepEvent[];
      /** The selection the last command that produced one asked for. */
      readonly selection?: readonly SelectionRef[];
    }
  | {
      readonly status: "rejected";
      readonly before: ShapeDocument;
      readonly message: string;
      /** The command that was refused, by position in the list. */
      readonly index: number;
      readonly result?: RejectedCoreResult;
      /** A value change that would turn this line inside out (it is too short to absorb it). */
      readonly flipped?: EntityId;
    }
  | { readonly status: "no-op"; readonly before: ShapeDocument; readonly message: string };

/** Commands that change a value and leave the geometry to follow it. */
const valueCommands = new Set<CoreCommand["type"]>([
  "setDimensionParameter",
  "editDimension",
  "setParameter",
]);

/**
 * Apply commands as one step, the way every client must: each command in order (a function
 * sees the document so far), then the client's `expand`, then the engine's follow-ups
 * (a new point that lands on an edge joins it; a new outline inside a fill becomes its hole).
 * All or nothing: when one command is refused, the document stays as it was.
 */
export function applyCommands(
  document: ShapeDocument,
  commands: readonly CommandSource[],
  options: ApplyOptions = {},
): ApplyResult {
  const prefix = options.commandIdPrefix ?? "command";
  // Ids count within this step, so the same commands give the same transactions everywhere.
  let commandSerial = 0;
  const execute = (current: ShapeDocument, command: CoreCommand) =>
    executeCommand(current, command, {
      commandId: `${prefix}-${++commandSerial}`,
    });

  let current = document;
  const transactions: CoreTransaction[] = [];
  const results: CommittedCoreResult[] = [];
  let selection: readonly SelectionRef[] | undefined;
  let lastMessage = "Nothing to change";
  for (const [index, source] of commands.entries()) {
    const command = typeof source === "function" ? source(current) : source;
    if (!command) continue;
    const result = execute(current, command);
    if (result.status === "rejected")
      return { status: "rejected", before: document, message: result.message, index, result };
    if (result.status === "no-op") {
      lastMessage = result.message;
      continue;
    }
    transactions.push(result.transaction);
    results.push(result);
    if (result.selection) selection = result.selection;
    current = result.after;
  }
  if (results.length === 0) return { status: "no-op", before: document, message: lastMessage };

  if (results.some((result) => valueCommands.has(result.command.type))) {
    const flipped = flippedLine(document, current);
    if (flipped)
      return {
        status: "rejected",
        before: document,
        message: "That value would turn a line inside out: it is too short to absorb the change",
        index: commands.length - 1,
        flipped,
      };
  }

  for (const command of options.expand?.(document, current) ?? []) {
    const result = execute(current, command);
    if (result.status !== "committed") continue;
    transactions.push(result.transaction);
    current = result.after;
  }

  const events: StepEvent[] = [];
  for (
    let command = followUpCommands(document, current);
    command;
    command = followUpCommands(document, current)
  ) {
    const result = execute(current, command);
    if (result.status !== "committed") break;
    transactions.push(result.transaction);
    current = result.after;
    events.push({ kind: command.type === "setRegionIntent" ? "hole" : "joined" });
  }

  return {
    status: "committed",
    before: document,
    after: current,
    step: {
      label: options.label ?? results.at(-1)?.transaction.label ?? "Change",
      author: options.author ?? "designer",
      transactions,
    },
    results,
    events,
    ...(selection ? { selection } : {}),
  };
}

/**
 * A drawn line whose direction reverses. The solver still converges when a value is too large
 * for a short edge to absorb, so the reversal is caught here.
 */
export function flippedLine(before: ShapeDocument, after: ShapeDocument): EntityId | null {
  const old = new Map(resolveEntities(before.sketch).map((entity) => [entity.id, entity]));
  for (const entity of resolveEntities(after.sketch)) {
    if (entity.kind !== "line" || entity.construction) continue;
    const previous = old.get(entity.id);
    if (previous?.kind !== "line") continue;
    const dot =
      (previous.end.x - previous.start.x) * (entity.end.x - entity.start.x) +
      (previous.end.y - previous.start.y) * (entity.end.y - entity.start.y);
    if (dot < -1e-9) return entity.id;
  }
  return null;
}
