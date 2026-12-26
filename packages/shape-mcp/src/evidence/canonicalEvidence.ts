import type { SelectionRef } from "@lupinum/shape/model";
import { cloneCoreTransaction, type CoreTransaction } from "@lupinum/shape/schema";

export function previewEvidencePayload(input: {
  readonly message: string;
  readonly selection?: readonly SelectionRef[] | null;
  readonly transaction: CoreTransaction;
}) {
  return {
    message: input.message,
    selection: input.selection ?? null,
    transaction: cloneCoreTransaction(input.transaction),
  };
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "number") {
    return JSON.stringify(value);
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([first], [second]) => first.localeCompare(second))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(null);
}
