import { spawnSync } from "node:child_process";
import process from "node:process";

export type PairingClipboardCommand = {
  readonly args: ReadonlyArray<string>;
  readonly command: string;
};

export type PairingClipboardRunner = (
  command: string,
  args: ReadonlyArray<string>,
  input: string,
) => boolean;

export function pairingClipboardCommands(
  platform: NodeJS.Platform,
): ReadonlyArray<PairingClipboardCommand> {
  switch (platform) {
    case "darwin":
      return [{ args: [], command: "pbcopy" }];
    case "win32":
      return [{ args: [], command: "clip.exe" }];
    case "linux":
      return [
        { args: [], command: "wl-copy" },
        { args: ["-selection", "clipboard"], command: "xclip" },
        { args: ["--clipboard", "--input"], command: "xsel" },
      ];
    default:
      return [];
  }
}

export function copyPairingDescriptorToClipboard(
  descriptorText: string,
  options: {
    readonly platform?: NodeJS.Platform;
    readonly run?: PairingClipboardRunner;
  } = {},
) {
  const platform = options.platform ?? process.platform;
  const run = options.run ?? runClipboardCommand;
  return pairingClipboardCommands(platform).some(({ args, command }) =>
    run(command, args, descriptorText),
  );
}

function runClipboardCommand(command: string, args: ReadonlyArray<string>, input: string): boolean {
  const result = spawnSync(command, [...args], {
    encoding: "utf8",
    input,
    stdio: ["pipe", "ignore", "ignore"],
    timeout: 2_000,
  });
  return result.status === 0;
}
