import { describe, expect, it } from "vitest";
import { executeCommand } from "@lupinum/shape/commands";
import { createDocument } from "@lupinum/shape/model";
import {
  agentResourceLimits,
  commandNumericLimitViolation,
  commandRequestLimitViolation,
  documentLimitViolation,
  elapsedCommandLimitViolation,
  evidenceLimitViolation,
  measureSynchronousExecution,
} from "./resourceLimits";

describe("shared agent resource limits", () => {
  it("bounds UTF-8 command request bytes and numeric magnitude", () => {
    expect(
      commandRequestLimitViolation({
        command: "é".repeat(agentResourceLimits.maximumCommandRequestBytes),
      }),
    ).toMatchObject({
      kind: "command-request-bytes",
      limit: 512 * 1_024,
    });
    expect(
      commandNumericLimitViolation({
        payload: { point: { x: 1_000_000_001, y: 0 } },
      }),
    ).toMatchObject({
      kind: "command-numeric",
      limit: 1_000_000_000,
    });
  });

  it("bounds canonical document items and coordinates independently", () => {
    const line = executeCommand(
      createDocument(),
      {
        payload: {
          construction: false,
          end: { kind: "new", point: { x: 10, y: 0 } },
          start: { kind: "new", point: { x: 0, y: 0 } },
        },
        type: "createLine",
      },
      { commandId: "resource-line", idSerialInitial: 1 },
    );
    if (line.status !== "committed") throw new Error("Expected line command");
    const point = line.after.sketch.points[0];
    if (!point) throw new Error("Expected generated point");

    expect(
      documentLimitViolation({
        ...line.after,
        sketch: {
          ...line.after.sketch,
          points: Array.from({ length: agentResourceLimits.maximumDocumentItemCount }, () => point),
        },
      }),
    ).toMatchObject({
      kind: "document-items",
      limit: 100_000,
    });

    expect(
      documentLimitViolation({
        ...createDocument(),
        title: "x".repeat(agentResourceLimits.maximumDocumentBytes),
      }),
    ).toMatchObject({
      kind: "document-bytes",
      limit: 2 * 1_024 * 1_024,
    });

    expect(
      documentLimitViolation({
        ...createDocument(),
        exportSettings: {
          ...createDocument().exportSettings,
          padding: 1_000_000_001,
        },
      }),
    ).toMatchObject({
      kind: "document-numeric",
      limit: 1_000_000_000,
    });
  });

  it("bounds evidence bytes", () => {
    expect(
      evidenceLimitViolation({
        diagnostics: ["x".repeat(agentResourceLimits.maximumEvidenceBytes)],
      }),
    ).toMatchObject({
      kind: "evidence-bytes",
      limit: 2 * 1_024 * 1_024,
    });
  });

  it("describes the elapsed budget as post-evaluation rejection, not cancellation", () => {
    const readings = [10, 2_011];
    const measured = measureSynchronousExecution(
      () => "finished",
      () => readings.shift() ?? 2_011,
    );
    const violation = elapsedCommandLimitViolation(measured.elapsedMs);

    expect(measured).toEqual({
      elapsedMs: 2_001,
      value: "finished",
    });
    expect(violation).toMatchObject({
      kind: "command-elapsed",
      limit: 2_000,
    });
    expect(violation?.message).toContain("evaluation completed and its result was discarded");
  });
});
