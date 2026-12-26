import path from "node:path";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, layer } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { createDocument } from "@lupinum/shape/model";
import { createAgentFileAccess } from "./fileAccess";

const maximumProjectBytes = 10 * 1024 * 1024;
const temporaryFilePrefix = ".lupinum-agent-";

describe("agent file access", () => {
  layer(NodeFileSystem.layer)((it) => {
    it.effect("rejects final-component symlinks without modifying their outside targets", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const sandbox = yield* makeSandbox(fs);
        const outsideProject = path.join(sandbox.outside, "outside.lshape");
        const outsideSvg = path.join(sandbox.outside, "outside.svg");
        const projectLink = path.join(sandbox.root, "linked.lshape");
        const svgLink = path.join(sandbox.root, "linked.svg");
        yield* fs.writeFileString(outsideProject, "outside project");
        yield* fs.writeFileString(outsideSvg, "outside svg");
        yield* fs.symlink(outsideProject, projectLink);
        yield* fs.symlink(outsideSvg, svgLink);

        const files = createAgentFileAccess(sandbox.root);
        const saveError = yield* Effect.flip(
          files.saveProject({
            document: createDocument({ title: "Must not escape" }),
            overwrite: true,
            path: "linked.lshape",
          }),
        );
        const exportError = yield* Effect.flip(
          files.exportSvg({
            document: createDocument({ title: "Must not escape" }),
            overwrite: true,
            path: "linked.svg",
          }),
        );

        assert.strictEqual(saveError._tag, "AgentPermissionError");
        assert.strictEqual(exportError._tag, "AgentPermissionError");
        assert.strictEqual(yield* fs.readFileString(outsideProject), "outside project");
        assert.strictEqual(yield* fs.readFileString(outsideSvg), "outside svg");
        assert.strictEqual(yield* fs.readLink(projectLink), outsideProject);
        assert.strictEqual(yield* fs.readLink(svgLink), outsideSvg);
        yield* assertNoTemporaryFiles(fs, sandbox.root);
      }),
    );

    it.effect(
      "creates without overwrite, preserves an existing file, then atomically replaces it",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const sandbox = yield* makeSandbox(fs);
          const files = createAgentFileAccess(sandbox.root);
          const target = path.join(sandbox.root, "project.lshape");

          yield* files.saveProject({
            document: createDocument({ title: "First" }),
            overwrite: false,
            path: "project.lshape",
          });
          const noOverwriteError = yield* Effect.flip(
            files.saveProject({
              document: createDocument({ title: "Second" }),
              overwrite: false,
              path: "project.lshape",
            }),
          );

          assert.strictEqual(noOverwriteError._tag, "AgentFileError");
          assert.include(yield* fs.readFileString(target), '"title": "First"');
          yield* assertNoTemporaryFiles(fs, sandbox.root);

          yield* files.saveProject({
            document: createDocument({ title: "Second" }),
            overwrite: true,
            path: "project.lshape",
          });

          assert.include(yield* fs.readFileString(target), '"title": "Second"');
          yield* assertNoTemporaryFiles(fs, sandbox.root);
        }),
    );

    it.effect("cleans its temporary file when the atomic replacement fails", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const sandbox = yield* makeSandbox(fs);
        const blockedTarget = path.join(sandbox.root, "blocked.lshape");
        yield* fs.makeDirectory(blockedTarget);
        const files = createAgentFileAccess(sandbox.root);

        const error = yield* Effect.flip(
          files.saveProject({
            document: createDocument({ title: "Blocked" }),
            overwrite: true,
            path: "blocked.lshape",
          }),
        );

        assert.strictEqual(error._tag, "AgentFileError");
        assert.strictEqual((yield* fs.stat(blockedTarget)).type, "Directory");
        yield* assertNoTemporaryFiles(fs, sandbox.root);
      }),
    );

    it.effect("rejects absolute outside paths and the root directory itself as write targets", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const sandbox = yield* makeSandbox(fs);
        const files = createAgentFileAccess(sandbox.root);
        const outsideTarget = path.join(sandbox.outside, "escaped.lshape");

        const outsideError = yield* Effect.flip(
          files.saveProject({
            document: createDocument(),
            overwrite: false,
            path: outsideTarget,
          }),
        );
        const rootError = yield* Effect.flip(
          files.saveProject({
            document: createDocument(),
            overwrite: true,
            path: ".",
          }),
        );

        assert.strictEqual(outsideError._tag, "AgentPermissionError");
        assert.strictEqual(rootError._tag, "AgentPermissionError");
        assert.isFalse(yield* fs.exists(outsideTarget));
        yield* assertNoTemporaryFiles(fs, sandbox.root);
      }),
    );

    it.effect("enforces the ten MiB limit on both reads and saves", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const sandbox = yield* makeSandbox(fs);
        const files = createAgentFileAccess(sandbox.root);
        const oversizedReadPath = path.join(sandbox.root, "oversized.lshape");
        yield* fs.writeFile(oversizedReadPath, new Uint8Array(maximumProjectBytes + 1));

        const readError = yield* Effect.flip(files.readProject("oversized.lshape"));
        const saveError = yield* Effect.flip(
          files.saveProject({
            document: createDocument({ title: "x".repeat(maximumProjectBytes) }),
            overwrite: false,
            path: "too-large.lshape",
          }),
        );

        assert.strictEqual(readError._tag, "AgentFileError");
        assert.include(readError.message, `${maximumProjectBytes} byte limit`);
        assert.strictEqual(saveError._tag, "AgentFileError");
        assert.include(saveError.message, `${maximumProjectBytes} byte limit`);
        assert.isFalse(yield* fs.exists(path.join(sandbox.root, "too-large.lshape")));
        yield* assertNoTemporaryFiles(fs, sandbox.root);
      }),
    );
  });
});

const makeSandbox = Effect.fn("AgentFileAccessTest.makeSandbox")(function* (
  fs: FileSystem.FileSystem,
) {
  const parent = yield* fs.makeTempDirectoryScoped({
    prefix: "lupinum-agent-file-access-",
  });
  const root = path.join(parent, "root");
  const outside = path.join(parent, "outside");
  yield* fs.makeDirectory(root);
  yield* fs.makeDirectory(outside);
  return { outside, root };
});

const assertNoTemporaryFiles = Effect.fn("AgentFileAccessTest.assertNoTemporaryFiles")(function* (
  fs: FileSystem.FileSystem,
  root: string,
) {
  const names = yield* fs.readDirectory(root);
  assert.deepStrictEqual(
    names.filter((name) => name.startsWith(temporaryFilePrefix)),
    [],
  );
});
