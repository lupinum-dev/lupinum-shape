import { randomUUID } from "node:crypto";
import path from "node:path";
import { Effect, FileSystem, Option } from "effect";
import type { ShapeDocument } from "@lupinum/shape/model";
import { serializeShapeDocument } from "@lupinum/shape/model";
import { currentSvgExport, projectExportInputFromDocument } from "@lupinum/shape/export";
import { parseShapeDocumentEffect } from "@lupinum/shape/schema";
import { AgentFileError, AgentPermissionError } from "../protocol";

const maximumProjectBytes = 10 * 1024 * 1024;
const readChunkBytes = 64 * 1024;
const temporaryFilePrefix = ".lupinum-agent-";

export type AgentFileAccess = ReturnType<typeof createAgentFileAccess>;

export function createAgentFileAccess(root: string | undefined) {
  const readProject = Effect.fn("Agent.readProject")(function* (inputPath: string) {
    const fs = yield* FileSystem.FileSystem;
    const resolved = yield* resolveReadablePath(fs, root, inputPath, "openProject");
    const info = yield* fs
      .stat(resolved)
      .pipe(Effect.mapError((error) => fileError("openProject", resolved, error)));
    if (info.type !== "File") {
      return yield* Effect.fail(
        AgentFileError.make({
          message: "Project path must reference a file",
          operation: "openProject",
          path: resolved,
        }),
      );
    }
    if (info.size > BigInt(maximumProjectBytes)) {
      return yield* Effect.fail(fileLimitError("openProject", resolved));
    }
    const json = yield* readBoundedTextFile(fs, resolved, "openProject");
    const document = yield* parseShapeDocumentEffect(json).pipe(
      Effect.mapError((error) =>
        AgentFileError.make({
          message: error.message,
          operation: "openProject",
          path: resolved,
        }),
      ),
    );
    return { document, path: resolved };
  });

  const saveProject = Effect.fn("Agent.saveProject")(function* (input: {
    readonly document: ShapeDocument;
    readonly overwrite: boolean;
    readonly path: string;
  }) {
    const json = yield* Effect.try({
      try: () => serializeShapeDocument(input.document),
      catch: (cause) => fileError("saveProject", input.path, cause),
    });
    const resolved = yield* writeOutput({
      contents: json,
      operation: "saveProject",
      overwrite: input.overwrite,
      path: input.path,
    });
    return {
      bytes: Buffer.byteLength(json, "utf8"),
      path: resolved,
    };
  });

  const exportSvg = Effect.fn("Agent.exportSvg")(function* (input: {
    readonly document: ShapeDocument;
    readonly overwrite: boolean;
    readonly path?: string;
  }) {
    const exported = yield* Effect.try({
      try: () => currentSvgExport(projectExportInputFromDocument(input.document)),
      catch: (cause) => fileError("exportSvg", input.path ?? "<inline>", cause),
    });
    const bytes = Buffer.byteLength(exported.svg, "utf8");
    if (bytes > maximumProjectBytes) {
      return yield* Effect.fail(fileLimitError("exportSvg", input.path ?? "<inline>"));
    }
    if (!input.path) {
      return {
        bounds: exported.bounds,
        bytes,
        entityCount: exported.entityCount,
        path: null,
        pathCount: exported.pathCount,
        svg: exported.svg,
        svgObjectCount: exported.svgObjectCount,
        viewBox: exported.viewBox,
        warnings: exported.warnings,
      };
    }
    const resolved = yield* writeOutput({
      contents: exported.svg,
      operation: "exportSvg",
      overwrite: input.overwrite,
      path: input.path,
    });
    return {
      bounds: exported.bounds,
      bytes,
      entityCount: exported.entityCount,
      path: resolved,
      pathCount: exported.pathCount,
      svg: exported.svg,
      svgObjectCount: exported.svgObjectCount,
      viewBox: exported.viewBox,
      warnings: exported.warnings,
    };
  });

  const writeOutput = Effect.fn("Agent.writeOutput")(function* (input: {
    readonly contents: string | Uint8Array;
    readonly operation: string;
    readonly overwrite: boolean;
    readonly path: string;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const byteLength =
      typeof input.contents === "string"
        ? Buffer.byteLength(input.contents, "utf8")
        : input.contents.byteLength;
    if (byteLength > maximumProjectBytes) {
      return yield* Effect.fail(fileLimitError(input.operation, input.path));
    }

    const target = yield* resolveWritablePath(fs, root, input.path, input.operation);
    yield* requireSafeWritableTarget(fs, target.allowedRoot, target.path, input.operation);

    return yield* Effect.acquireUseRelease(
      createTemporaryFile(fs, target.parent, input.contents, input.operation),
      (temporaryPath) =>
        (input.overwrite
          ? fs.rename(temporaryPath, target.path)
          : fs.link(temporaryPath, target.path)
        ).pipe(
          Effect.mapError((error) => fileError(input.operation, target.path, error)),
          Effect.as(target.path),
        ),
      (temporaryPath) =>
        fs
          .remove(temporaryPath, { force: true })
          .pipe(
            Effect.mapError((error) =>
              fileError(`${input.operation}.cleanup`, temporaryPath, error),
            ),
          ),
    );
  });

  return {
    writeOutput,
    readSvg: Effect.fn("Agent.readSvg")(function* (inputPath: string) {
      const fs = yield* FileSystem.FileSystem;
      const resolved = yield* resolveReadablePath(fs, root, inputPath, "compareReference");
      const info = yield* fs
        .stat(resolved)
        .pipe(Effect.mapError((error) => fileError("compareReference", resolved, error)));
      if (info.type !== "File" || info.size > BigInt(maximumProjectBytes))
        return yield* Effect.fail(fileLimitError("compareReference", resolved));
      return yield* readBoundedTextFile(fs, resolved, "compareReference");
    }),
    exportSvg,
    readProject,
    saveProject,
  };
}

function resolveReadablePath(
  fs: FileSystem.FileSystem,
  root: string | undefined,
  inputPath: string,
  operation: string,
) {
  return Effect.gen(function* () {
    const allowedRoot = yield* requireRoot(fs, root, operation);
    const requested = path.isAbsolute(inputPath)
      ? path.resolve(inputPath)
      : path.resolve(allowedRoot, inputPath);
    const resolved = yield* fs
      .realPath(requested)
      .pipe(Effect.mapError((error) => fileError(operation, requested, error)));
    yield* requireWithinRoot(allowedRoot, resolved, operation);
    return resolved;
  });
}

function resolveWritablePath(
  fs: FileSystem.FileSystem,
  root: string | undefined,
  inputPath: string,
  operation: string,
) {
  return Effect.gen(function* () {
    const allowedRoot = yield* requireRoot(fs, root, operation);
    const requested = path.isAbsolute(inputPath)
      ? path.resolve(inputPath)
      : path.resolve(allowedRoot, inputPath);
    const parent = yield* fs
      .realPath(path.dirname(requested))
      .pipe(Effect.mapError((error) => fileError(operation, requested, error)));
    yield* requireWithinRoot(allowedRoot, parent, operation);
    const resolved = path.join(parent, path.basename(requested));
    yield* requireWithinRoot(allowedRoot, resolved, operation);
    return {
      allowedRoot,
      parent,
      path: resolved,
    };
  });
}

function requireRoot(fs: FileSystem.FileSystem, root: string | undefined, operation: string) {
  if (!root) {
    return Effect.fail(
      AgentPermissionError.make({
        message:
          "File operations are disabled; start the server with --file-root and the folder it may use",
        operation,
      }),
    );
  }
  return fs.realPath(root).pipe(Effect.mapError((error) => fileError(operation, root, error)));
}

function requireWithinRoot(root: string, candidate: string, operation: string) {
  const relative = path.relative(root, candidate);
  if (
    relative === "" ||
    (!path.isAbsolute(relative) && !relative.startsWith(`..${path.sep}`) && relative !== "..")
  ) {
    return Effect.void;
  }
  return Effect.fail(
    AgentPermissionError.make({
      message: `Path is outside the allowed file root: ${candidate}`,
      operation,
    }),
  );
}

const readBoundedTextFile = Effect.fn("Agent.readBoundedTextFile")(function* (
  fs: FileSystem.FileSystem,
  filePath: string,
  operation: string,
) {
  const bytes = yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fs
        .open(filePath, { flag: "r" })
        .pipe(Effect.mapError((error) => fileError(operation, filePath, error)));
      const chunks: Array<Uint8Array> = [];
      let totalBytes = 0;

      while (totalBytes <= maximumProjectBytes) {
        const remaining = maximumProjectBytes + 1 - totalBytes;
        const chunk = yield* file
          .readAlloc(Math.min(readChunkBytes, remaining))
          .pipe(Effect.mapError((error) => fileError(operation, filePath, error)));
        if (Option.isNone(chunk)) break;
        chunks.push(chunk.value);
        totalBytes += chunk.value.byteLength;
      }

      if (totalBytes > maximumProjectBytes) {
        return yield* Effect.fail(fileLimitError(operation, filePath));
      }

      const combined = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return combined;
    }),
  );

  return yield* Effect.try({
    try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    catch: (cause) => fileError(operation, filePath, cause),
  });
});

const createTemporaryFile = Effect.fn("Agent.createTemporaryFile")(function* (
  fs: FileSystem.FileSystem,
  parent: string,
  contents: string | Uint8Array,
  operation: string,
) {
  const temporaryPath = path.join(parent, `${temporaryFilePrefix}${randomUUID()}.tmp`);
  yield* fs
    .writeFile(
      temporaryPath,
      typeof contents === "string" ? Buffer.from(contents, "utf8") : contents,
      {
        flag: "wx",
        mode: 0o600,
      },
    )
    .pipe(
      Effect.mapError((error) => fileError(operation, temporaryPath, error)),
      Effect.onError(() => fs.remove(temporaryPath, { force: true }).pipe(Effect.ignore)),
    );
  return temporaryPath;
});

const requireSafeWritableTarget = Effect.fn("Agent.requireSafeWritableTarget")(function* (
  fs: FileSystem.FileSystem,
  allowedRoot: string,
  candidate: string,
  operation: string,
) {
  const isSymbolicLink = yield* fs.readLink(candidate).pipe(
    Effect.match({
      onFailure: () => false,
      onSuccess: () => true,
    }),
  );
  if (isSymbolicLink) {
    return yield* Effect.fail(
      AgentPermissionError.make({
        message: `Refusing to write through a symbolic link: ${candidate}`,
        operation,
      }),
    );
  }

  yield* fs.realPath(candidate).pipe(
    Effect.matchEffect({
      onFailure: (error) =>
        error.reason._tag === "NotFound"
          ? Effect.void
          : Effect.fail(fileError(operation, candidate, error)),
      onSuccess: (resolved) => requireWithinRoot(allowedRoot, resolved, operation),
    }),
  );
});

function fileLimitError(operation: string, filePath: string) {
  return AgentFileError.make({
    message: `File exceeds the ${maximumProjectBytes} byte limit`,
    operation,
    path: filePath,
  });
}

function fileError(operation: string, filePath: string, cause: unknown) {
  return AgentFileError.make({
    message: cause instanceof Error ? cause.message : String(cause),
    operation,
    path: filePath,
  });
}
