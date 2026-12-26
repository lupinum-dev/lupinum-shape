import { assert, describe, it } from "@effect/vitest";
import { agentEvalScenarios } from "./evalScenarios";

describe("agent evaluation scenarios", () => {
  it("keeps the six production scenarios explicit and uniquely named", () => {
    const names = agentEvalScenarios.map((scenario) => scenario.name);
    assert.deepStrictEqual(names, [
      "under-constrained-repair",
      "constrained-plate",
      "mixed-curved-region",
      "negative-space",
      "corner-recovery",
      "mirrored-wing",
    ]);
    assert.strictEqual(new Set(names).size, 6);
  });
});
