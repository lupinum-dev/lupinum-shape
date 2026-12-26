import { createHash } from "node:crypto";
import { Schema } from "effect";
import { canonicalJson } from "./canonicalEvidence";

const maximumClientMetadataFields = 32;
const maximumJsonArrayItems = 32;
const maximumJsonDepth = 6;
const maximumJsonObjectFields = 64;
const maximumSanitizedStringLength = 1_024;

export type EvidenceJsonValue = Schema.Schema.Type<typeof Schema.Json>;

export type SanitizationState = {
  count: number;
};

export function sanitizeClientMetadata(
  input: Readonly<Record<string, unknown>>,
  state: SanitizationState,
): Readonly<Record<string, EvidenceJsonValue>> {
  return sanitizeObject(input, state, 0, maximumClientMetadataFields);
}

export function sanitizeToolInput(
  input: unknown,
  state: SanitizationState,
): Readonly<Record<string, EvidenceJsonValue>> {
  return isRecord(input)
    ? sanitizeObject(input, state, 0, maximumJsonObjectFields)
    : {
        value: sanitizeJsonValue(input, state, 0),
      };
}

export function toolApprovalKey(tool: string, input: unknown) {
  const canonical = (() => {
    try {
      return canonicalJson({ input, tool });
    } catch {
      return JSON.stringify({ tool, inputType: typeof input });
    }
  })();
  return createHash("sha256").update(canonical).digest("hex");
}

function sanitizeObject(
  input: Readonly<Record<string, unknown>>,
  state: SanitizationState,
  depth: number,
  fieldLimit: number,
): Readonly<Record<string, EvidenceJsonValue>> {
  const entries = Object.entries(input);
  const output: Record<string, EvidenceJsonValue> = {};
  for (const [key, value] of entries.slice(0, fieldLimit)) {
    if (isSensitiveKey(key)) {
      state.count += 1;
      continue;
    }
    output[key] = sanitizeJsonValue(value, state, depth + 1);
  }
  if (entries.length > fieldLimit) state.count += entries.length - fieldLimit;
  return output;
}

function sanitizeJsonValue(
  value: unknown,
  state: SanitizationState,
  depth: number,
): EvidenceJsonValue {
  if (depth > maximumJsonDepth) {
    state.count += 1;
    return "[max-depth]";
  }
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (Number.isFinite(value)) return value;
    state.count += 1;
    return "[non-finite-number]";
  }
  if (typeof value === "string") return sanitizeString(value, state);
  if (Array.isArray(value)) {
    const result = value
      .slice(0, maximumJsonArrayItems)
      .map((item) => sanitizeJsonValue(item, state, depth + 1));
    if (value.length > maximumJsonArrayItems) {
      state.count += value.length - maximumJsonArrayItems;
    }
    return result;
  }
  if (isRecord(value)) {
    return sanitizeObject(value, state, depth, maximumJsonObjectFields);
  }
  state.count += 1;
  return `[${typeof value}]`;
}

export function sanitizeString(value: string, state: SanitizationState): string {
  if (looksLikeBinary(value)) {
    state.count += 1;
    return "[redacted-binary]";
  }
  let result = value;
  const withoutPreviewTokens = result.replace(previewTokenPattern, "[redacted-token]");
  if (withoutPreviewTokens !== result) {
    result = withoutPreviewTokens;
    state.count += 1;
  }
  const withoutUrls = result.replace(urlPattern, "[redacted-url]");
  if (withoutUrls !== result) {
    result = withoutUrls;
    state.count += 1;
  }
  const withoutPaths = result.replace(absolutePathPattern, "[redacted-path]");
  if (withoutPaths !== result) {
    result = withoutPaths;
    state.count += 1;
  }
  const withoutSecrets = result.replace(secretAssignmentPattern, "$1=[redacted]");
  if (withoutSecrets !== result) {
    result = withoutSecrets;
    state.count += 1;
  }
  if (result.length > maximumSanitizedStringLength) {
    result = `${result.slice(0, maximumSanitizedStringLength - 11)}[truncated]`;
    state.count += 1;
  }
  return result;
}

export function containsForbiddenSensitiveString(value: unknown): boolean {
  if (typeof value === "string") {
    return (
      previewTokenTestPattern.test(value) ||
      urlTestPattern.test(value) ||
      absolutePathTestPattern.test(value) ||
      secretAssignmentTestPattern.test(value) ||
      looksLikeBinary(value)
    );
  }
  if (Array.isArray(value)) {
    return value.some(containsForbiddenSensitiveString);
  }
  if (isRecord(value)) {
    return Object.values(value).some(containsForbiddenSensitiveString);
  }
  return false;
}

function isSensitiveKey(key: string): boolean {
  const normalized = key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  if (normalized === "api_key" || normalized === "project_json") return true;
  const tokens = normalized.split(/[_-]+/);
  return tokens.some((token) => sensitiveKeyTokens.has(token));
}

function looksLikeBinary(value: string): boolean {
  return (
    dataUrlTestPattern.test(value) ||
    (value.length > maximumSanitizedStringLength && base64TestPattern.test(value))
  );
}

export function resultString(
  result: Readonly<Record<string, EvidenceJsonValue>>,
  key: string,
): string | undefined {
  const value = result[key];
  return typeof value === "string" ? value : undefined;
}

export function stringInputField(input: unknown, key: string): string | undefined {
  if (!isRecord(input)) return undefined;
  const value = input[key];
  return typeof value === "string" ? value : undefined;
}

export function booleanInputField(input: unknown, key: string): boolean | undefined {
  if (!isRecord(input)) return undefined;
  const value = input[key];
  return typeof value === "boolean" ? value : undefined;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isDocumentRevision(value: string | undefined): value is string {
  return value !== undefined && /^sha256:[0-9a-f]{64}$/.test(value);
}

const sensitiveKeyTokens = new Set([
  "authorization",
  "credential",
  "data",
  "document",
  "endpoint",
  "image",
  "password",
  "path",
  "png",
  "secret",
  "svg",
  "token",
  "url",
]);
const urlPattern = /\b(?:https?|file|wss?):\/\/[^\s)]+/gi;
const urlTestPattern = /\b(?:https?|file|wss?):\/\/[^\s)]+/i;
const absolutePathPattern =
  /(?:^|[\s("'=])\/(?!\/)[^\s),;"']+|[A-Za-z]:\\[^\s),;]+|\\\\[^\\\s]+\\[^\s),;]+/g;
const absolutePathTestPattern =
  /(?:^|[\s("'=])\/(?!\/)[^\s),;"']+|[A-Za-z]:\\[^\s),;]+|\\\\[^\\\s]+\\[^\s),;]+/;
const secretAssignmentPattern =
  /\b(api[_-]?key|authorization|credential|password|secret|token)\b\s*[:=]\s*[^\s,;&]+/gi;
const secretAssignmentTestPattern =
  /\b(?:api[_-]?key|authorization|credential|password|secret|token)\b\s*[:=]\s*[^\s,;&]+/i;
const dataUrlTestPattern = /^data:image\/[a-z0-9.+-]+;base64,/i;
const base64TestPattern = /^(?:[A-Za-z0-9+/]{4}){256,}(?:==|=)?$/;
const previewTokenPattern = /\blupinum-preview-v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;
const previewTokenTestPattern = /\blupinum-preview-v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/;
