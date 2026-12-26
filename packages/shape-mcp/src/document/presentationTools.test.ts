import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, Schema } from "effect";
import { describe, expect, it, vi } from "vitest";
import { createShapeDocument } from "@lupinum/shape/model";
import { exportSketchSvg, importSupportedSvg } from "@lupinum/shape/export";
import { parseShapeDocumentEffect } from "@lupinum/shape/schema";
import { createDrawingSession } from "./session";
import { drawingSessionAuthority } from "./sessionAuthority";
import { createAgentFileAccess } from "./fileAccess";
import { callAgentTool } from "./tools";
import { AgentPermissionError, AgentToolEnvelope } from "../protocol";

const DeckSummary = Schema.Struct({
  deck: Schema.Struct({ id: Schema.String, name: Schema.String, saved: Schema.Boolean }),
  slides: Schema.Array(
    Schema.Struct({
      index: Schema.Number,
      id: Schema.String,
      name: Schema.optionalKey(Schema.String),
      width: Schema.Number,
      height: Schema.Number,
    }),
  ),
  issues: Schema.Array(Schema.Json),
});

function cubicCircle(cx: number, radius: number) {
  const k = radius * 0.5522847498;
  const p = (x: number, y: number) =>
    `${Math.round((cx + x) * 100) / 100} ${Math.round((50 + y) * 100) / 100}`;
  return `M ${p(radius, 0)} C ${p(radius, k)} ${p(k, radius)} ${p(0, radius)} C ${p(-k, radius)} ${p(-radius, k)} ${p(-radius, 0)} C ${p(-radius, -k)} ${p(-k, -radius)} ${p(0, -radius)} C ${p(k, -radius)} ${p(radius, -k)} ${p(radius, 0)} Z`;
}
function dotsDocument() {
  const imported = importSupportedSvg(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><path d="${cubicCircle(50, 30.004)}" fill="#111111"/><path d="${cubicCircle(150, 29.997)}" fill="#111111"/></svg>`,
  );
  if (!imported.ok) throw new Error("Circle fixture could not be imported");
  return createShapeDocument(imported.sketch, {}, "Dots");
}

describe("presentation MCP tools", () => {
  it("shows the starter deck of a mark that has none, whole and slide by slide", async () => {
    const json = await readFile(
      new URL("../../../../examples/studio/lupinum-mark.lshape.json", import.meta.url),
      "utf8",
    );
    const document = await Effect.runPromise(parseShapeDocumentEffect(json));
    const session = drawingSessionAuthority(createDrawingSession(document));
    const result = await Effect.runPromise(
      callAgentTool(session, createAgentFileAccess(undefined), "render_slides", {}).pipe(
        Effect.provide(NodeFileSystem.layer),
      ),
    );
    expect(result.isError).toBe(false);
    const image = result.content.find((item) => item.type === "image");
    expect(image?.mimeType).toBe("image/png");
    const decoded = Schema.decodeUnknownSync(AgentToolEnvelope)(result.envelope);
    if (!decoded.ok) throw new Error("Slide render failed");
    const summary = Schema.decodeUnknownSync(DeckSummary)(decoded.result);
    expect(summary.deck.saved).toBe(false);
    expect(summary.slides.length).toBeGreaterThanOrEqual(4);
    expect(summary.issues).toEqual([]);

    const beyond = await Effect.runPromise(
      callAgentTool(session, createAgentFileAccess(undefined), "render_slides", {
        slide: summary.slides.length,
      }).pipe(Effect.provide(NodeFileSystem.layer)),
    );
    expect(beyond.isError).toBe(true);
  });

  it("makes cubic circles exact in one step and undo restores the previous document", async () => {
    const document = dotsDocument();
    const drawing = createDrawingSession(document);
    const session = drawingSessionAuthority(drawing);
    const files = createAgentFileAccess(undefined);
    const initial = drawing.inspect();
    const result = await Effect.runPromise(
      callAgentTool(session, files, "apply_exact", {
        ids: "confident",
        expectedRevision: initial.revision,
        expectedGeneration: initial.sessionGeneration,
      }).pipe(Effect.provide(NodeFileSystem.layer)),
    );
    expect(result.isError).toBe(false);
    const kinds = drawing.currentDocument().sketch.entities.map((entity) => entity.kind);
    expect(kinds.filter((kind) => kind === "bezier")).toHaveLength(0);
    expect(kinds.filter((kind) => kind === "arc")).toHaveLength(8);
    const current = drawing.inspect();
    const undone = await Effect.runPromise(
      callAgentTool(session, files, "undo", {
        expectedRevision: current.revision,
        expectedGeneration: current.sessionGeneration,
      }).pipe(Effect.provide(NodeFileSystem.layer)),
    );
    expect(undone.isError).toBe(false);
    expect(drawing.currentDocument()).toEqual(document);
  });

  it("reads no reference file when the document's owner refuses it", async () => {
    const session = drawingSessionAuthority(createDrawingSession(dotsDocument()));
    const readSvg = vi.fn();
    const result = await Effect.runPromise(
      callAgentTool(
        {
          ...session,
          authorize: () =>
            Effect.fail(AgentPermissionError.make({ message: "No", operation: "authorize" })),
        },
        { ...createAgentFileAccess(tmpdir()), readSvg },
        "compare_reference",
        { referencePath: "reference.svg" },
      ).pipe(Effect.provide(NodeFileSystem.layer)),
    );
    expect(result.envelope).toMatchObject({ error: { _tag: "AgentPermissionError" }, ok: false });
    expect(readSvg).not.toHaveBeenCalled();
  });

  it("compares the mark against its own SVG without colour loss and returns a diff PNG", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "agent-reference-"));
    try {
      const document = dotsDocument();
      await writeFile(path.join(root, "reference.svg"), exportSketchSvg(document.sketch).svg);
      const session = drawingSessionAuthority(createDrawingSession(document));
      const result = await Effect.runPromise(
        callAgentTool(session, createAgentFileAccess(root), "compare_reference", {
          referencePath: "reference.svg",
        }).pipe(Effect.provide(NodeFileSystem.layer)),
      );
      expect(result.isError).toBe(false);
      const decoded = Schema.decodeUnknownSync(AgentToolEnvelope)(result.envelope);
      if (!decoded.ok) throw new Error("Reference comparison failed");
      const scores = Schema.decodeUnknownSync(
        Schema.Struct({ iou: Schema.Number, colourIou: Schema.Number }),
      )(decoded.result);
      expect(scores.colourIou).toBeGreaterThanOrEqual(0.999);
      expect(result.content.some((item) => item.type === "image")).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 15000);
});
