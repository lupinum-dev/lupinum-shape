import { assert, describe, it } from "@effect/vitest";
import {
  copyPairingDescriptorToClipboard,
  pairingClipboardCommands,
  type PairingClipboardRunner,
} from "./pairingClipboard";

describe("attached pairing clipboard", () => {
  it("uses the native macOS clipboard command without a shell", () => {
    assert.deepStrictEqual(pairingClipboardCommands("darwin"), [{ args: [], command: "pbcopy" }]);
  });

  it("tries common Linux clipboard commands until one succeeds", () => {
    const attempts: Array<string> = [];
    const run: PairingClipboardRunner = (command, args, input) => {
      attempts.push(`${command} ${args.join(" ")} ${input}`);
      return command === "xclip";
    };

    assert.isTrue(
      copyPairingDescriptorToClipboard('{"credential":"private"}', {
        platform: "linux",
        run,
      }),
    );
    assert.deepStrictEqual(attempts, [
      'wl-copy  {"credential":"private"}',
      'xclip -selection clipboard {"credential":"private"}',
    ]);
  });

  it("returns false when the platform has no supported clipboard command", () => {
    assert.isFalse(
      copyPairingDescriptorToClipboard("private", {
        platform: "aix",
        run: () => {
          throw new Error("Unsupported platforms must not run a command");
        },
      }),
    );
  });
});
