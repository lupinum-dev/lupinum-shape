import type { SketchPoint } from "@lupinum/shape/model";
import { operationForName, operations, pressEnter, runOperation, tooltip } from "./operations";
import type { Studio } from "./studio";

export type CommandLineResult = { readonly ok: boolean; readonly message?: string };

/** Runs one command line entry: a command, a relation, `d3 = 40`, or a value for the active tool. */
export function runCommandLine(studio: Studio, input: string): CommandLineResult {
  const text = input.trim();
  if (!text) {
    pressEnter(studio);
    return { ok: true };
  }

  const assignment = text.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/);
  if (assignment) {
    // An existing name changes; a new one joins the parameter table (`band = 330`).
    if (!studio.setNamedValue(assignment[1]!, assignment[2]!))
      studio.addParameter(assignment[1]!, assignment[2]!);
    return { ok: true };
  }

  const point = typedPoint(text, studio.tool.value.anchor());
  if (point) {
    if (point === "no-anchor")
      return { message: "Place a first point before a relative one (@dx,dy)", ok: false };
    if (!studio.tool.value.typePoint(point))
      return {
        message: "The active tool takes no points. Start Line, Rectangle or Circle.",
        ok: false,
      };
    studio.bumpTool();
    return { ok: true };
  }

  const numbers = text.split(/\s+/).map(Number);
  if (numbers.every((value) => Number.isFinite(value))) {
    const fields = studio.tool.value.fields();
    if (fields.length === 0) return { message: "The active tool takes no typed values", ok: false };
    fields.forEach((field, index) => {
      if (numbers[index] !== undefined) studio.tool.value.setField(field.key, numbers[index]!);
    });
    studio.tool.value.commit();
    studio.bumpTool();
    return { ok: true };
  }

  const [word, rest] = splitWord(text.toLowerCase());
  if (word === "help" || word === "?") {
    studio.say(helpText(rest), "info");
    return { ok: true };
  }
  const argument = rest !== "" && Number.isFinite(Number(rest)) ? Number(rest) : null;
  const operation = operationForName(word);
  if (operation) {
    runOperation(studio, operation, argument);
    return { ok: true };
  }
  return {
    message: `Unknown command “${word}”. Type help for the list, or try line, round 8, gap = 10, 30,40.`,
    ok: false,
  };
}

/** `help` lists the groups; `help trim` explains one command and its names. */
function helpText(topic: string): string {
  const operation = topic ? operationForName(topic) : undefined;
  if (operation) return `${tooltip(operation)} Names: ${operation.aliases.join(", ")}.`;
  const names = operations.map((entry) => entry.aliases[0]!).join(", ");
  return `Commands: ${names}. Type help and a name for more.`;
}

/**
 * AutoCAD point input: `x,y` absolute, `@dx,dy` relative to the last point,
 * `@length<angle` polar (degrees, counter-clockwise on screen).
 */
export function typedPoint(
  text: string,
  anchor: SketchPoint | undefined,
): SketchPoint | "no-anchor" | null {
  const number = "(-?\\d*\\.?\\d+)";
  const absolute = text.match(new RegExp(`^${number}\\s*,\\s*${number}$`));
  if (absolute) return { x: Number(absolute[1]), y: Number(absolute[2]) };
  const relative = text.match(new RegExp(`^@${number}\\s*,\\s*${number}$`));
  const polar = text.match(new RegExp(`^@${number}\\s*<\\s*${number}$`));
  if (!relative && !polar) return null;
  if (!anchor) return "no-anchor";
  if (relative) return { x: anchor.x + Number(relative[1]), y: anchor.y + Number(relative[2]) };
  const length = Number(polar![1]);
  const angle = (Number(polar![2]) * Math.PI) / 180;
  // Screen angles run counter-clockwise; model y points down.
  return { x: anchor.x + Math.cos(angle) * length, y: anchor.y - Math.sin(angle) * length };
}

function splitWord(text: string): [string, string] {
  const index = text.search(/\s/);
  return index === -1 ? [text, ""] : [text.slice(0, index), text.slice(index + 1).trim()];
}

/** Completion: the first name of each operation that starts with the typed text. */
export function commandSuggestions(input: string): string[] {
  const text = input.trim().toLowerCase();
  if (!text || /[\s=,@]/.test(text)) return [];
  const names = operations.flatMap((operation) =>
    operation.aliases.some((alias) => alias.startsWith(text)) ? [operation.aliases[0]!] : [],
  );
  return [...new Set(names)].slice(0, 5);
}
