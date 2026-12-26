import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { AttachedProtocolVersion, type AttachedPairingDescriptor } from "./attachedProtocol";
import { writePairingDescriptorFile } from "./pairingDescriptorFile";

const descriptor: AttachedPairingDescriptor = {
  credential: "a".repeat(43),
  endpoint: "ws://127.0.0.1:43123/attached",
  expiresAt: 1_800_000_000_000,
  protocolVersion: AttachedProtocolVersion,
};

describe("attached pairing descriptor file", () => {
  it.effect("writes a private scoped descriptor and removes it with the scope", () =>
    Effect.gen(function* () {
      let filePath = "";
      yield* Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const handoff = yield* writePairingDescriptorFile(descriptor);
          filePath = handoff.path;
          assert.strictEqual(handoff.contents, yield* fs.readFileString(filePath));
          assert.deepStrictEqual(JSON.parse(handoff.contents), descriptor);
          const info = yield* fs.stat(filePath);
          assert.strictEqual(Number(info.mode) & 0o777, 0o600);
        }),
      );
      const fs = yield* FileSystem.FileSystem;
      assert.isFalse(yield* fs.exists(filePath));
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});
