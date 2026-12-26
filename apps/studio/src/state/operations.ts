import {
  relationCommand,
  relationInfo,
  type Pick as RelationPick,
  type RelationKind,
} from "../core/relations";
import type { ToolId } from "../core/tools/types";
import type { StudioIconName } from "../ui/icons";
import { download, fileSlug } from "./files";
import type { Studio } from "./studio";

/**
 * Every operation a person can start, in one list. The toolbar, the keys, the
 * command line (names, completion, `help`), tooltips and the context menu all
 * read it, so a name, key or hint is written once and cannot drift.
 */

export type Mode = "build" | "preview" | "present";

export type ToolGroup =
  | "select"
  | "construct"
  | "draw"
  | "modify"
  | "rules"
  | "finish"
  | "annotate";

export const groupTitles: Record<ToolGroup, string> = {
  construct: "Construct",
  draw: "Draw",
  annotate: "Annotate",
  finish: "Finish",
  modify: "Modify",
  rules: "Rules",
  select: "Edit",
};

/** A key as `KeyboardEvent.key` reports it, lower case, plus modifiers. */
export type Shortcut = { readonly key: string; readonly shift?: boolean; readonly mod?: boolean };

type Common = {
  readonly id: string;
  readonly label: string;
  /** Command line names. The first is the one completion offers. */
  readonly aliases: readonly string[];
  readonly key?: Shortcut;
  readonly help: string;
  readonly modes: readonly Mode[];
  /** The words in the right-click menu, when they differ from the label. */
  readonly contextLabel?: (studio: Studio) => string;
};

export type ToolOperation = Common & {
  readonly kind: "tool";
  readonly tool: Exclude<ToolId, "relation">;
  readonly group: ToolGroup;
  readonly icon: StudioIconName;
  /** Runs instead of starting the tool, for example on a selection. Returns true if it acted. */
  readonly onSelection?: (studio: Studio) => boolean;
  /** A typed number after the name (`fillet 8`) is remembered before the tool starts. */
  readonly argument?: (studio: Studio, value: number) => void;
};

export type RelationOperation = Common & {
  readonly kind: "relation";
  readonly relation: RelationKind;
};

export type ActionOperation = Common & {
  readonly kind: "action";
  readonly group?: ToolGroup;
  readonly icon?: StudioIconName;
  readonly run: (studio: Studio) => void;
};

export type ToggleOperation = Common & {
  readonly kind: "toggle";
  readonly group?: ToolGroup;
  readonly icon?: StudioIconName;
  readonly on: (studio: Studio) => boolean;
  readonly run: (studio: Studio) => void;
};

export type Operation = ToolOperation | RelationOperation | ActionOperation | ToggleOperation;

const build: readonly Mode[] = ["build"];
const everywhere: readonly Mode[] = ["build", "preview", "present"];

function tool(
  id: Exclude<ToolId, "relation">,
  group: ToolGroup,
  label: string,
  icon: StudioIconName,
  aliases: readonly string[],
  help: string,
  extra: Partial<
    Pick<ToolOperation, "key" | "onSelection" | "argument" | "modes" | "contextLabel">
  > = {},
): ToolOperation {
  return {
    aliases,
    group,
    help,
    icon,
    id,
    kind: "tool",
    label,
    modes: build,
    tool: id,
    ...extra,
  };
}

function relation(
  kind: RelationKind,
  aliases: readonly string[],
  key?: Shortcut,
): RelationOperation {
  const info = relationInfo[kind];
  return {
    aliases: [kind, ...aliases],
    help: info.hint,
    id: kind,
    kind: "relation",
    label: info.label,
    modes: build,
    relation: kind,
    ...(key ? { key } : {}),
  };
}

function selectedEntityIds(studio: Studio) {
  return studio.selection.value.flatMap((ref) => (ref.kind === "entity" ? [ref.entityId] : []));
}

export function setMode(studio: Studio, mode: Mode) {
  studio.settings.preview = mode === "preview";
  studio.settings.present = mode === "present";
  if (mode !== "present") studio.sheetOpen.value = false;
}

export function currentMode(studio: Studio): Mode {
  return studio.settings.present ? "present" : studio.settings.preview ? "preview" : "build";
}

export function saveProject(studio: Studio) {
  return studio.save();
}

export function saveProjectAs(studio: Studio) {
  return studio.saveAs();
}

export function exportMark(studio: Studio) {
  if (
    studio.scene.value.regions.length === 0 &&
    studio.scene.value.strokes.length === 0 &&
    studio.scene.value.entities.every((entity) => entity.construction)
  ) {
    studio.say("Nothing to export yet. Fill a closed shape (B) or stroke a path (⇧B).", "warn");
    return;
  }
  download(`${fileSlug(studio.doc.value.title)}.svg`, studio.svg(), "image/svg+xml");
  studio.say("Mark exported as SVG: shapes and strokes, no construction", "success");
}

/** The technical sheet at its own size, from its editor. */
export function exportSheet(studio: Studio) {
  download(
    `${fileSlug(studio.doc.value.title)}-sheet.svg`,
    studio.sheet.value.svg,
    "image/svg+xml",
  );
  studio.say("Technical sheet exported as SVG", "success");
}

export const operations: readonly Operation[] = [
  tool(
    "select",
    "select",
    "Select",
    "select",
    ["select"],
    "Select, drag and edit. Esc returns here.",
    { modes: ["build", "present"] },
  ),

  tool(
    "helper",
    "construct",
    "Guide",
    "helper",
    ["guide", "xline", "xl", "g"],
    "Construction line through a point: infinite, or a segment. Never exported.",
    { key: { key: "g" } },
  ),
  {
    aliases: ["construction", "x"],
    group: "construct",
    help: "Draw new geometry as construction. With a selection, turn it into construction and back.",
    icon: "helperMode",
    id: "construction",
    key: { key: "x" },
    kind: "toggle",
    label: "Construction",
    modes: build,
    on: (studio) => studio.settings.helperMode,
    run: (studio) => studio.toggleHelper(),
    contextLabel: (studio) =>
      selectedEntityIds(studio).every((id) => studio.scene.value.entityById.get(id)?.construction)
        ? "Make edges"
        : "Make construction",
  },
  tool(
    "golden",
    "construct",
    "Golden",
    "golden",
    ["golden", "phi"],
    "Golden rectangle: its squares and spiral as construction, sized by the long side.",
  ),

  tool(
    "pen",
    "draw",
    "Pen",
    "pen",
    ["pen", "n", "curve", "bezier", "spline"],
    "Click for corners, drag for smooth curves, click the first point to close.",
    { key: { key: "n" } },
  ),
  tool(
    "line",
    "draw",
    "Line",
    "line",
    ["line", "l"],
    "Chain of lines. Type a length, Tab for the angle.",
    { key: { key: "l" } },
  ),
  tool(
    "rectangle",
    "draw",
    "Rectangle",
    "rectangle",
    ["rectangle", "rect", "rec", "r"],
    "Two corners. Type width, Tab, height.",
    { key: { key: "r" } },
  ),
  tool("circle", "draw", "Circle", "circle", ["circle", "c"], "Center, then radius.", {
    key: { key: "c" },
  }),
  tool(
    "arc",
    "draw",
    "Arc",
    "arc",
    ["arc", "a"],
    "Center, start, end. Move the pointer the way it should sweep, or type the sweep.",
    { key: { key: "a" } },
  ),

  tool(
    "trim",
    "modify",
    "Trim",
    "trim",
    ["trim", "tr", "t"],
    "Cut away the piece you click. Shift extends.",
    {
      key: { key: "t" },
    },
  ),
  tool(
    "extend",
    "modify",
    "Extend",
    "extend",
    ["extend", "ex"],
    "Lengthen a line to the next edge. Shift trims.",
    { key: { key: "t", shift: true } },
  ),
  tool(
    "split",
    "modify",
    "Split",
    "split",
    ["split", "break", "br", "k"],
    "Break an edge in two at a point.",
    {
      key: { key: "k" },
    },
  ),
  tool(
    "offset",
    "modify",
    "Offset",
    "offset",
    ["offset", "o"],
    "Parallel copy at a distance. Type the distance first: offset 8.",
    {
      argument: (studio, value) => {
        if (value > 0) studio.memory.offsetDistance = value;
      },
      key: { key: "o" },
    },
  ),
  tool(
    "mirror",
    "modify",
    "Mirror",
    "mirror",
    ["mirror", "mi", "reflect", "symmetric"],
    "Mirror the selection across a line, or draw symmetric across it.",
    { key: { key: "m", shift: true } },
  ),
  tool("move", "modify", "Move", "move", ["move", "m"], "Move from a base point to a target.", {
    key: { key: "m" },
  }),
  tool(
    "copy",
    "modify",
    "Copy",
    "copy",
    ["copy", "co", "cp"],
    "Copy from a base point to a target. Repeats.",
    {
      key: { key: "c", shift: true },
    },
  ),

  tool(
    "rotate",
    "modify",
    "Rotate",
    "rotate",
    ["rotate", "ro"],
    "Turn the selection about a base point. Type the angle, or pick a reference and a target.",
    { key: { key: "r", shift: true } },
  ),
  tool(
    "scale",
    "modify",
    "Scale",
    "scale",
    ["scale", "sc"],
    "Resize the selection from a base point. Type the factor, or pick a reference and a target.",
    { key: { key: "s", shift: true } },
  ),

  tool(
    "dimension",
    "rules",
    "Dimension",
    "dimension",
    ["dimension", "dim", "d"],
    "Pick one or two items, click to place, type a value or a formula like d3 / 2.",
    { key: { key: "d" } },
  ),
  relation("horizontal", ["h"], { key: "h" }),
  relation("vertical", ["v"], { key: "v" }),
  relation("equal", ["eq"], { key: "e" }),
  relation("coincident", ["coi", "join"]),
  relation("parallel", ["par"]),
  relation("perpendicular", ["perp"]),
  relation("tangent", ["tan"]),
  relation("smooth", ["sm", "g2"]),
  relation("concentric", ["con"]),
  relation("fix", ["pin"]),
  {
    aliases: ["define", "autodefine", "auto"],
    group: "rules",
    help: "Tie every edge to its neighbours with dimensions and relations, so only the position stays free.",
    icon: "lock",
    id: "defineLayout",
    kind: "action",
    label: "Define layout",
    modes: build,
    run: (studio) => studio.lockLayout(),
  },

  tool(
    "fill",
    "finish",
    "Fill",
    "fill",
    ["fill", "b"],
    "Click any closed area, also where outlines overlap; inner loops become holes. Shift-click adds an area to the same shape.",
    { key: { key: "b" } },
  ),
  tool(
    "stroke",
    "finish",
    "Stroke",
    "stroke",
    ["stroke", "addstroke"],
    "Give a path a width: click an edge of it. The edges stay its centerline.",
    {
      contextLabel: () => "Add stroke",
      key: { key: "b", shift: true },
      onSelection: (studio) => {
        const ids = selectedEntityIds(studio);
        if (ids.length === 0) return false;
        studio.addStroke(ids);
        return true;
      },
    },
  ),
  tool(
    "fillet",
    "finish",
    "Round corners",
    "fillet",
    ["round", "corners", "fillet", "f"],
    "Click a corner to round it. Type the radius first: round 8.",
    {
      argument: (studio, value) => {
        if (value > 0) studio.memory.filletRadius = value;
      },
      key: { key: "f" },
    },
  ),

  tool(
    "note",
    "annotate",
    "Note",
    "note",
    ["note", "callout"],
    "Click a point of the mark to attach a note; drag a note to move it.",
    {
      modes: ["present"],
    },
  ),

  {
    aliases: ["build"],
    help: "Draw, modify and tie the mark with rules",
    id: "build",
    kind: "action",
    label: "Build",
    modes: everywhere,
    run: (studio) => setMode(studio, "build"),
  },
  {
    aliases: ["preview", "p"],
    help: "The mark exactly as it exports",
    id: "preview",
    key: { key: "p" },
    kind: "toggle",
    label: "Preview",
    modes: everywhere,
    on: (studio) => currentMode(studio) === "preview",
    run: (studio) => setMode(studio, currentMode(studio) === "preview" ? "build" : "preview"),
  },
  {
    aliases: ["present", "slides", "deck"],
    help: "Slides that show how the mark is built, ready for a client",
    id: "present",
    kind: "toggle",
    label: "Present",
    modes: everywhere,
    on: (studio) => currentMode(studio) === "present",
    run: (studio) => setMode(studio, currentMode(studio) === "present" ? "build" : "present"),
  },
  {
    aliases: ["fit", "zoom", "z"],
    help: "Show the whole mark",
    id: "fit",
    key: { key: "!", shift: true },
    kind: "action",
    label: "Zoom to fit",
    // Judging the mark in Preview starts with seeing all of it.
    modes: ["build", "preview"],
    run: (studio) => studio.fit(),
  },
  {
    aliases: ["relations"],
    help: "Show every relation, not only those of what you point at",
    id: "allRelations",
    key: { key: "f8" },
    kind: "toggle",
    label: "Show relations",
    modes: build,
    on: (studio) => studio.settings.allRelations,
    run: (studio) => (studio.settings.allRelations = !studio.settings.allRelations),
  },
  {
    aliases: ["dimensions"],
    help: "Show every dimension, not only those of what you point at",
    id: "allDimensions",
    key: { key: "f9" },
    kind: "toggle",
    label: "Show dimensions",
    modes: build,
    on: (studio) => studio.settings.allDimensions,
    run: (studio) => (studio.settings.allDimensions = !studio.settings.allDimensions),
  },
  {
    aliases: ["drawsymmetric"],
    help: "Draw half: every new edge gets its mirror image across the selected line",
    id: "drawSymmetric",
    kind: "action",
    label: "Draw symmetric",
    modes: build,
    run: (studio) => {
      const [axis] = selectedEntityIds(studio);
      if (axis && studio.scene.value.entityById.get(axis)?.kind === "line")
        studio.setSymmetryAxis(axis);
      else studio.say("Select one straight line to draw symmetric across", "warn");
    },
  },
  {
    aliases: ["close", "cl"],
    help: "Join the line chain back to its start",
    id: "close",
    kind: "action",
    label: "Close",
    modes: build,
    run: (studio) => {
      if (studio.tool.value.close()) studio.bumpTool();
      else studio.say("Nothing to close: draw at least two segments first", "warn");
    },
  },
  {
    aliases: ["delete", "del", "erase"],
    help: "Delete the selection",
    id: "delete",
    key: { key: "delete" },
    kind: "action",
    label: "Delete",
    modes: build,
    run: (studio) => studio.deleteSelection(),
  },
  {
    aliases: ["new"],
    help: "Start a new mark; the reference stays",
    id: "new",
    kind: "action",
    label: "New mark",
    modes: everywhere,
    run: (studio) => studio.newDocument(),
  },
  {
    aliases: ["undo", "u"],
    help: "Undo the last step",
    id: "undo",
    key: { key: "z", mod: true },
    kind: "action",
    label: "Undo",
    modes: everywhere,
    run: (studio) => studio.undo(),
  },
  {
    aliases: ["redo"],
    help: "Redo the step you undid",
    id: "redo",
    key: { key: "z", mod: true, shift: true },
    kind: "action",
    label: "Redo",
    modes: everywhere,
    run: (studio) => studio.redo(),
  },
  {
    aliases: ["save"],
    help: "Save the project with all its rules",
    id: "save",
    key: { key: "s", mod: true },
    kind: "action",
    label: "Save",
    modes: everywhere,
    run: saveProject,
  },
  {
    aliases: ["saveas"],
    help: "Save the project as a new file",
    id: "saveAs",
    key: { key: "s", mod: true, shift: true },
    kind: "action",
    label: "Save as…",
    modes: everywhere,
    run: (studio) => void saveProjectAs(studio),
  },
  {
    aliases: ["export"],
    help: "Download the mark as clean SVG",
    id: "exportMark",
    key: { key: "e", mod: true },
    kind: "action",
    label: "Export mark SVG",
    modes: everywhere,
    run: exportMark,
  },
  {
    aliases: ["export all", "handover"],
    help: "Everything for the client in one ZIP: SVG, PNGs, favicon set, variants, slides",
    id: "deliver",
    key: { key: "e", mod: true, shift: true },
    kind: "action",
    label: "Deliver files…",
    modes: everywhere,
    run: (studio) => {
      studio.deliverOpen.value = true;
    },
  },
];

export function operationById(id: string): Operation | undefined {
  return operations.find((operation) => operation.id === id);
}

export function toolOperation(id: Exclude<ToolId, "relation">): ToolOperation | undefined {
  return operations.find(
    (operation): operation is ToolOperation => operation.kind === "tool" && operation.tool === id,
  );
}

/** Starts an operation the way every entry point does: button, key, command line or menu. */
export function runOperation(studio: Studio, operation: Operation, argument: number | null = null) {
  if (!operation.modes.includes(currentMode(studio))) setMode(studio, operation.modes[0]!);
  switch (operation.kind) {
    case "tool":
      if (argument !== null) operation.argument?.(studio, argument);
      if (operation.onSelection?.(studio)) return;
      studio.setTool(operation.tool);
      return;
    case "relation":
      studio.relation(operation.relation);
      return;
    case "action":
    case "toggle":
      operation.run(studio);
  }
}

/** Enter commits what the tool holds; with nothing to commit, it repeats the last tool. */
export function pressEnter(studio: Studio) {
  if (!studio.tool.value.commit() && studio.tool.value.id === "select") studio.repeatLastTool();
  studio.bumpTool();
}

export function shortcutLabel(shortcut: Shortcut): string {
  const key =
    shortcut.key === "!" ? "1" : shortcut.key === "delete" ? "⌫" : shortcut.key.toUpperCase();
  return `${shortcut.shift ? "⇧" : ""}${shortcut.mod ? "⌘" : ""}${key}`;
}

/** `Trim (T) — Cut away …`: the tooltip every surface shows. */
export function tooltip(operation: Operation): string {
  const key = operation.key
    ? ` (${shortcutLabel(operation.key)})`
    : operation.id === "select"
      ? " (Esc)"
      : "";
  return `${operation.label}${key} — ${operation.help}`;
}

/**
 * The operation a key press starts in this mode, if any. `key` is `KeyboardEvent.key`.
 * A key only does what the mode offers: in Present, S and H never reach Build tools.
 */
export function operationForKey(
  key: string,
  modifiers: { shift: boolean; mod: boolean },
  mode: Mode,
): Operation | undefined {
  const pressed = key === "Backspace" ? "delete" : key.toLowerCase();
  return operations.find(
    (operation) =>
      operation.key !== undefined &&
      operation.modes.includes(mode) &&
      operation.key.key === pressed &&
      !!operation.key.shift === modifiers.shift &&
      !!operation.key.mod === modifiers.mod,
  );
}

export function operationForName(name: string): Operation | undefined {
  const word = name.toLowerCase();
  return operations.find((operation) => operation.aliases.includes(word));
}

/**
 * What the right-click menu offers: for a selection, what applies to it
 * (relations the engine accepts, checked by a dry run); with nothing
 * selected, the most used ways to start.
 */
export function contextOperations(studio: Studio): Operation[] {
  const pick = (...ids: string[]) =>
    ids.flatMap((id) => {
      const operation = operationById(id);
      return operation ? [operation] : [];
    });
  const mode = currentMode(studio);
  if (mode === "preview") return pick("build", "present");
  if (studio.selectedRegion.value) return pick("delete");
  const picks = studio.selection.value.flatMap((ref): RelationPick[] =>
    ref.kind === "entity"
      ? [{ entityId: ref.entityId, kind: "entity" }]
      : ref.kind === "point"
        ? [{ kind: "point", pointId: ref.pointId }]
        : [],
  );
  if (picks.length === 0)
    return pick("pen", "line", "circle", "helper", "fill", "fit", "preview", "present");
  const scene = studio.scene.value;
  const relations = operations.filter((operation): operation is RelationOperation => {
    if (operation.kind !== "relation") return false;
    const command = relationCommand(operation.relation, scene, picks);
    return !!command && studio.host.preview(command).status === "committed";
  });
  const ids = selectedEntityIds(studio);
  const edges = ids.flatMap((id) => {
    const entity = scene.entityById.get(id);
    return entity && !entity.construction ? [entity] : [];
  });
  const oneLine = ids.length === 1 && scene.entityById.get(ids[0]!)?.kind === "line";
  return [
    ...relations,
    ...pick(...(picks.length <= 2 ? ["dimension"] : [])),
    ...pick(...(edges.length ? ["stroke"] : [])),
    ...pick(...(oneLine ? ["drawSymmetric"] : [])),
    ...pick(...(ids.length ? ["construction", "move", "copy", "rotate", "scale", "mirror"] : [])),
    ...pick("delete"),
  ];
}
