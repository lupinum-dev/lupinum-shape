import { Effect, FileSystem, Schema } from "effect";
import {
  AttachedPairingDescriptorSchema,
  type AttachedPairingDescriptor,
} from "./attachedProtocol";
import { AgentFileError } from "../protocol";

export const writePairingDescriptorFile = Effect.fn("AttachedGateway.writePairingDescriptorFile")(
  function* (descriptor: AttachedPairingDescriptor) {
    const fs = yield* FileSystem.FileSystem;
    const encoded = yield* Schema.encodeUnknownEffect(AttachedPairingDescriptorSchema)(
      descriptor,
    ).pipe(
      Effect.mapError(() =>
        AgentFileError.make({
          message: "Unable to encode the attached pairing descriptor",
          operation: "writePairingDescriptor",
          path: "[temporary pairing file]",
        }),
      ),
    );
    const filePath = yield* fs
      .makeTempFileScoped({
        prefix: "lupinum-agent-pairing-",
        suffix: ".json",
      })
      .pipe(
        Effect.mapError(() =>
          AgentFileError.make({
            message: "Unable to create the attached pairing descriptor",
            operation: "writePairingDescriptor",
            path: "[temporary pairing file]",
          }),
        ),
      );
    const contents = `${JSON.stringify(encoded, null, 2)}\n`;
    yield* fs.chmod(filePath, 0o600).pipe(
      Effect.andThen(
        fs.writeFileString(filePath, contents, {
          flag: "w",
          mode: 0o600,
        }),
      ),
      Effect.mapError(() =>
        AgentFileError.make({
          message: "Unable to write the attached pairing descriptor",
          operation: "writePairingDescriptor",
          path: filePath,
        }),
      ),
    );
    return {
      contents,
      path: filePath,
    };
  },
);
