import { Effect } from "effect";
import type { ShapeDocument } from "../model/shapeDocument";
import type { CoreCommandApplier } from "../commands/applyCoreCommand";
import type { CoreCommand } from "../commands/commandHandler";
import {
  executeCommand,
  executeCommandWithApplier,
  type ExecuteCommandOptions,
} from "../commands/executeCommand";

export type ExecuteCoreCommandOptions = ExecuteCommandOptions;

export const executeCoreCommandEffect = Effect.fn("Test.executeCoreCommand")(
  (document: ShapeDocument, command: CoreCommand, options: ExecuteCoreCommandOptions) =>
    Effect.sync(() => executeCommand(document, command, options)),
);

export const executeCoreCommandWithHandlerEffect = Effect.fn("Test.executeCoreCommandWithHandler")(
  (
    document: ShapeDocument,
    command: CoreCommand,
    options: ExecuteCoreCommandOptions,
    applyCommand: CoreCommandApplier,
  ) => Effect.sync(() => executeCommandWithApplier(document, command, options, applyCommand)),
);
