import { Effect, Exit } from "effect";
import { shapeDocumentVersion, type ShapeDocument } from "@lupinum/shape/model";
import { parseShapeDocumentEffect } from "@lupinum/shape/schema";

/** Decode files and browser storage through the package schema. */
export function decodeProjectJson(
  json: string,
): { ok: true; document: ShapeDocument } | { ok: false; reason: "newer" | "invalid" } {
  try {
    const value: unknown = JSON.parse(json);
    if (
      typeof value === "object" &&
      value !== null &&
      "version" in value &&
      typeof value.version === "number" &&
      value.version > shapeDocumentVersion
    )
      return { ok: false, reason: "newer" };
  } catch {
    return { ok: false, reason: "invalid" };
  }
  const exit = Effect.runSyncExit(parseShapeDocumentEffect(json));
  return Exit.isSuccess(exit)
    ? { ok: true, document: exit.value }
    : { ok: false, reason: "invalid" };
}
