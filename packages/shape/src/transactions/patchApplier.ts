import { Schema } from "effect";
import type { SketchState } from "../model/sketch";
import type { DomainPatch, DomainPatchSet } from "./domainPatch";
import { stableStructuralEqual } from "./stableStructuralEqual";

export class PatchApplyError extends Schema.TaggedError<PatchApplyError>()("PatchApplyError", {
  patchKind: Schema.String,
  targetId: Schema.String,
  reason: Schema.String,
}) {}

export class PatchInvertError extends Schema.TaggedError<PatchInvertError>()("PatchInvertError", {
  patchKind: Schema.String,
  reason: Schema.String,
}) {}

/** Where each kind of record lives in a sketch. Every one is added, removed and replaced alike. */
const lists = {
  annotation: "annotations",
  constraint: "constraints",
  dimension: "dimensions",
  entity: "entities",
  point: "points",
  region: "regions",
  stroke: "strokes",
} as const satisfies Record<string, keyof SketchState>;
type RecordName = keyof typeof lists;
type SketchRecord = { readonly id: string };
type RecordPatch = Exclude<DomainPatch, { readonly kind: "parametersReplace" }>;

/** The parts all record patches share, whatever their kind calls them. */
type RecordChange = { readonly id: string; readonly name: RecordName } & (
  | {
      readonly item: SketchRecord;
      readonly operation: "Add";
      readonly position?: number | undefined;
    }
  | {
      readonly before: SketchRecord;
      readonly operation: "Remove";
      readonly removeArrayIfEmpty?: boolean | undefined;
    }
  | { readonly after: SketchRecord; readonly before: SketchRecord; readonly operation: "Replace" }
);

/**
 * `pointRemove` holds a `pointId`, `strokeAdd` a `stroke`, and so on: the patch schema ties each
 * kind to these field names, and only this function and `recordPatch` rely on it.
 */
function recordChange(patch: RecordPatch): RecordChange {
  const [, name, operation] = /^(.+)(Add|Remove|Replace)$/.exec(patch.kind) as unknown as [
    string,
    RecordName,
    RecordChange["operation"],
  ];
  const fields = patch as unknown as {
    readonly [field: string]: unknown;
    readonly after: SketchRecord;
    readonly before: SketchRecord;
    readonly position?: number;
    readonly removeArrayIfEmpty?: boolean;
  };
  const { after, before, position, removeArrayIfEmpty } = fields;
  if (operation === "Add") {
    const item = fields[name] as SketchRecord;
    return { id: item.id, item, name, operation, position };
  }
  const id = fields[`${name}Id`] as string;
  return operation === "Remove"
    ? { before, id, name, operation, removeArrayIfEmpty }
    : { after, before, id, name, operation };
}

/** The patch that says a change, the reverse of `recordChange`. */
function recordPatch(change: RecordChange): DomainPatch {
  const { name, operation } = change;
  const kind = `${name}${operation}`;
  if (change.operation === "Add") {
    const { item, position } = change;
    return { kind, [name]: item, ...(position === undefined ? {} : { position }) } as DomainPatch;
  }
  const { before, id } = change;
  const target = { kind, [`${name}Id`]: id, before };
  if (change.operation === "Replace") return { ...target, after: change.after } as DomainPatch;
  return {
    ...target,
    ...(change.removeArrayIfEmpty ? { removeArrayIfEmpty: true } : {}),
  } as DomainPatch;
}

/**
 * Apply a patch set to a sketch state, returning a new value. Throws
 * PatchApplyError if a patch cannot be applied to the current state.
 */
export function applyPatchSet(state: SketchState, patches: DomainPatchSet): SketchState {
  let parameters = state.parameters;
  // Each list is copied once, when the first patch touches it.
  const changed: { [List in (typeof lists)[RecordName]]?: SketchRecord[] | undefined } = {};
  for (const patch of patches) {
    if (patch.kind === "parametersReplace") {
      if (!stableStructuralEqual(parameters ?? [], patch.before))
        throw new PatchApplyError({
          patchKind: patch.kind,
          targetId: "parameters",
          reason: "parameters before value mismatch",
        });
      parameters = patch.after;
      continue;
    }
    const change = recordChange(patch);
    const { id, name } = change;
    const refuse = (reason: string) => {
      throw new PatchApplyError({ patchKind: patch.kind, targetId: id, reason });
    };
    const list = (changed[lists[name]] ??= [...(state[lists[name]] ?? [])]);
    const index = list.findIndex((record) => record.id === id);
    if (change.operation === "Add") {
      if (index >= 0) refuse(`${name} already exists`);
      const position = change.position ?? list.length;
      if (!Number.isInteger(position) || position < 0 || position > list.length)
        refuse("invalid insertion position");
      list.splice(position, 0, change.item);
      continue;
    }
    if (index < 0) refuse(`${name} not found`);
    if (change.before.id !== id || (change.operation === "Replace" && change.after.id !== id))
      refuse(`${name} ${change.operation.toLowerCase()} id mismatch`);
    if (!stableStructuralEqual(list[index], change.before)) refuse(`${name} before value mismatch`);
    if (change.operation === "Replace") list[index] = change.after;
    else {
      list.splice(index, 1);
      if (change.removeArrayIfEmpty && list.length === 0) changed[lists[name]] = undefined;
    }
  }
  // An empty table is left out, so files without parameters stay unchanged.
  if (parameters?.length === 0 && state.parameters !== parameters) parameters = undefined;
  // `annotations`, `strokes` and `parameters` are absent, not undefined, when a sketch has none.
  return Object.fromEntries(
    Object.entries({ ...state, ...changed, parameters }).filter(([, value]) => value !== undefined),
  ) as SketchState;
}

/**
 * Invert a single domain patch. Pure function — replay equality and undo build
 * on top of this.
 */
export function invertPatch(patch: DomainPatch, state: SketchState): DomainPatch {
  if (patch.kind === "parametersReplace")
    return { after: patch.before, before: patch.after, kind: "parametersReplace" };
  const change = recordChange(patch);
  const { id, name } = change;
  const list: readonly SketchRecord[] | undefined = state[lists[name]];
  if (change.operation === "Replace")
    return recordPatch({ ...change, after: change.before, before: change.after });
  if (change.operation === "Add")
    return recordPatch({
      before: change.item,
      id,
      name,
      operation: "Remove",
      ...(list === undefined ? { removeArrayIfEmpty: true } : {}),
    });
  const position = list?.findIndex((record) => record.id === id) ?? -1;
  if (position < 0 || !stableStructuralEqual(list![position], change.before))
    throw new PatchInvertError({
      patchKind: patch.kind,
      reason: `cannot invert ${patch.kind} for ${id}: ${position < 0 ? "not present in pre-state" : "before value mismatch"}`,
    });
  return recordPatch({ id, item: change.before, name, operation: "Add", position });
}

/**
 * Inversion runs over the pre-state list in reverse so dependent removes use
 * the correct positions. Returns the inverse list in apply-order.
 */
export function invertPatchSet(state: SketchState, patches: DomainPatchSet): DomainPatch[] {
  const inverse: DomainPatch[] = [];
  let walking = state;

  for (const patch of patches) {
    inverse.unshift(invertPatch(patch, walking));
    walking = applyPatchSet(walking, [patch]);
  }

  return inverse;
}
