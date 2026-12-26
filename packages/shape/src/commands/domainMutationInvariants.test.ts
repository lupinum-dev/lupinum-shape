import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { validateSketchState } from "../constraints/validate";
import { strictDecodeOptions } from "../schema/decodeOptions";
import { CoreCommandSchema } from "../schema/coreCommand";
import { ShapeDocumentSchema } from "../schema/shapeDocument";
import { CoreTransactionSchema } from "../schema/transaction";
import { blankDocument, coreCommandScenarios } from "../test/coreCommandScenarios";
import { executeCoreCommandEffect } from "../test/executeCommandEffect";
import { unsafeBrandEntityId } from "../model/ids";
import { applyCoreTransaction } from "../transactions/transactionApplier";

describe("domain mutation invariants", () => {
  for (const [index, scenario] of coreCommandScenarios.entries()) {
    it.effect(`${scenario.name} has complete forward and inverse transaction evidence`, () =>
      Effect.gen(function* () {
        const before = scenario.document();
        const command = yield* Schema.decodeUnknownEffect(CoreCommandSchema)(
          scenario.command(),
          strictDecodeOptions,
        );
        const result = yield* executeCoreCommandEffect(before, command, {
          commandId: `domain-invariant-${index + 1}`,
          idSerialInitial: 1_000 + index * 100,
        });

        const resultDetail = "message" in result ? result.message : result.status;
        expect(result.status, `${scenario.name}: ${resultDetail}`).toBe("committed");
        if (result.status !== "committed") return;

        yield* Schema.decodeUnknownEffect(CoreTransactionSchema)(
          result.transaction,
          strictDecodeOptions,
        );

        // Canonical application also rejects changed-ID lists that diverge from patch evidence.
        const reapplied = applyCoreTransaction(before, result.transaction, "redo");
        expect(reapplied).toEqual(result.after);

        const restored = applyCoreTransaction(result.after, result.transaction, "undo");
        expect(restored).toEqual(before);

        yield* Schema.decodeUnknownEffect(ShapeDocumentSchema)(result.after, strictDecodeOptions);
        expect(
          validateSketchState(result.after.sketch).filter(
            (diagnostic) => diagnostic.severity === "error",
          ),
        ).toEqual([]);
        expect(result.transaction.commandType).toBe(result.command.type);
      }),
    );
  }

  it.effect("rejected and no-op commands preserve the input document value", () =>
    Effect.gen(function* () {
      const rejectedBefore = blankDocument();
      const rejected = yield* executeCoreCommandEffect(
        rejectedBefore,
        {
          type: "applyLineAxisConstraint",
          payload: {
            axis: "horizontal",
            entityIds: [unsafeBrandEntityId("missing")],
          },
        },
        { commandId: "invariant-rejected-1", idSerialInitial: 1 },
      );

      expect(rejected.status).toBe("rejected");
      expect(rejected.after).toEqual(rejectedBefore);

      const noOpBefore = blankDocument();
      const noOp = yield* executeCoreCommandEffect(
        noOpBefore,
        {
          type: "renameDocument",
          payload: { title: noOpBefore.title },
        },
        { commandId: "invariant-no-op-1", idSerialInitial: 1 },
      );

      expect(noOp.status).toBe("no-op");
      expect(noOp.after).toEqual(noOpBefore);
    }),
  );
});
