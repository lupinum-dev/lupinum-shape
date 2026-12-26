import { createHash } from "node:crypto";
import type { ShapeDocument } from "@lupinum/shape/model";
import { serializeShapeDocument } from "@lupinum/shape/model";

export function documentRevision(document: ShapeDocument) {
  const digest = createHash("sha256").update(serializeShapeDocument(document)).digest("hex");
  return `sha256:${digest}`;
}
