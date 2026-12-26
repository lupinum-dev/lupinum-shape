import path from "node:path";

/**
 * What the server offers: logo tools over a folder, exact commands over one drawing, or those
 * same commands over the drawing that is open in Shape Studio.
 */
export type ServerMode = "logo" | "drawing" | "studio";

export type ServerConfig = {
  readonly allowedOrigins: ReadonlyArray<string>;
  readonly copyPairingToClipboard: boolean;
  readonly fileRoot?: string;
  readonly mode: ServerMode;
  readonly project?: string;
};

const hostedStudio = "https://shape.lupinum.com";
const modes: readonly ServerMode[] = ["logo", "drawing", "studio"];

export function parseServerConfig(args: readonly string[]): ServerConfig {
  let mode: ServerMode = "logo";
  let fileRoot: string | undefined;
  let project: string | undefined;
  let copyPairingToClipboard = true;
  const allowedOrigins = new Set<string>();

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    switch (arg) {
      case "--mode":
        mode = parseMode(requiredValue(args, index, arg));
        index += 1;
        break;
      case "--allow-origin":
        allowedOrigins.add(requiredValue(args, index, arg));
        index += 1;
        break;
      case "--file-root":
        fileRoot = requiredValue(args, index, arg);
        index += 1;
        break;
      case "--project":
        project = requiredValue(args, index, arg);
        index += 1;
        break;
      case "--no-copy-pairing":
        copyPairingToClipboard = false;
        break;
      default:
        throw new Error(
          `Unknown option "${arg}"; expected --mode, --file-root, --project, --allow-origin or --no-copy-pairing`,
        );
    }
  }

  if (project && mode !== "drawing")
    throw new Error("--project opens a drawing; it needs --mode drawing");
  if (allowedOrigins.size > 0 && mode !== "studio")
    throw new Error("--allow-origin names a Studio; it needs --mode studio");
  if (mode === "studio" && allowedOrigins.size === 0) allowedOrigins.add(hostedStudio);
  if (mode === "logo") fileRoot ??= "logos";
  if (project) fileRoot ??= path.dirname(path.resolve(project));

  return {
    allowedOrigins: [...allowedOrigins].sort(),
    copyPairingToClipboard,
    ...(fileRoot ? { fileRoot: path.resolve(fileRoot) } : {}),
    mode,
    ...(project ? { project: path.resolve(project) } : {}),
  };
}

function parseMode(value: string): ServerMode {
  const mode = modes.find((known) => known === value);
  if (!mode) throw new Error(`Unknown mode "${value}"; expected ${modes.join(", ")}`);
  return mode;
}

function requiredValue(args: readonly string[], index: number, option: string) {
  const value = args[index + 1]?.trim();
  if (!value || value.startsWith("--")) throw new Error(`${option} requires a value`);
  return value;
}
