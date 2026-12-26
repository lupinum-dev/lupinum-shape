import { Option, Schema } from "effect";
import type { ShapeDocument } from "../model/shapeDocument";
import { validateSketchState } from "../constraints/validate";
import type { DomainDiagnostic } from "../commands/domainDiagnostic";
import { strictDecodeOptions } from "./decodeOptions";
import { ShapeDocumentSchema } from "./shapeDocument";

export type DocumentValidationResult =
  | {
      readonly valid: true;
      readonly diagnostics: readonly DomainDiagnostic[];
    }
  | {
      readonly valid: false;
      readonly diagnostics: readonly DomainDiagnostic[];
    };

export function validateDocument(document: ShapeDocument): DocumentValidationResult {
  if (
    Option.isNone(Schema.decodeUnknownOption(ShapeDocumentSchema)(document, strictDecodeOptions))
  ) {
    return {
      valid: false,
      diagnostics: [
        {
          code: "invalid-document-schema",
          message: "Document does not match the durable ShapeDocument schema",
          severity: "error",
        },
      ],
    };
  }

  const diagnostics: DomainDiagnostic[] = [...validateSketchState(document.sketch)];
  if (document.title.trim().length === 0) {
    diagnostics.unshift({
      code: "invalid-document-title",
      message: "Document title must contain at least one non-whitespace character",
      severity: "error",
    });
  }

  return diagnostics.some((diagnostic) => diagnostic.severity === "error")
    ? { valid: false, diagnostics }
    : { valid: true, diagnostics };
}

export function shapeDocumentValidationError(document: ShapeDocument) {
  const firstError = validateDocument(document).diagnostics.find(
    (diagnostic) => diagnostic.severity === "error",
  );
  if (!firstError) {
    return null;
  }
  if (firstError.code === "invalid-document-title") {
    return "Project title is invalid";
  }
  if (firstError.code === "invalid-document-schema") {
    return firstError.message;
  }
  return `Project sketch constraints are invalid: ${firstError.message}`;
}
