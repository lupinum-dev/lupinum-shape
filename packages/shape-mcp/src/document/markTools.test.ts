import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { createShapeDocument } from "@lupinum/shape/model";
import { importSupportedSvg } from "@lupinum/shape/export";
import { createDrawingSession } from "./session";
import { drawingSessionAuthority } from "./sessionAuthority";
import { createAgentFileAccess } from "./fileAccess";
import { agentTools, callAgentTool } from "./tools";
import { AgentToolEnvelope } from "../protocol";

const squares =
  '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0H10V10H0Z M20 0H30V10H20Z" fill="#111111"/></svg>';
const bullseye =
  '<svg xmlns="http://www.w3.org/2000/svg"><path d="M10 0A10 10 0 1 0 -10 0A10 10 0 1 0 10 0Z M20 0A20 20 0 1 0 -20 0A20 20 0 1 0 20 0Z M30.8 0A30.8 30.8 0 1 0 -30.8 0A30.8 30.8 0 1 0 30.8 0Z" fill="#111111" fill-rule="evenodd"/></svg>';

const Focus = Schema.Struct({ x: Schema.Number, y: Schema.Number, radius: Schema.Number });
const Facts = Schema.Struct({
  facts: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      kind: Schema.String,
      provenance: Schema.String,
      tier: Schema.String,
      deviation: Schema.Number,
      support: Schema.Number,
      focus: Focus,
      values: Schema.Record(Schema.String, Schema.Number),
      sentence: Schema.String,
    }),
  ),
});

function fixture(svg = bullseye) {
  const imported = importSupportedSvg(svg);
  if (!imported.ok) throw new Error(JSON.stringify(imported.losses));
  const document = createShapeDocument(imported.sketch, {}, "Before");
  const drawing = createDrawingSession(document);
  const session = drawingSessionAuthority(drawing);
  const call = (name: string, args: unknown, root?: string) =>
    Effect.runPromise(
      callAgentTool(session, createAgentFileAccess(root), name, args).pipe(
        Effect.provide(NodeFileSystem.layer),
      ),
    );
  return { document, drawing, call };
}

function success(response: Awaited<ReturnType<ReturnType<typeof fixture>["call"]>>) {
  expect(response.isError).toBe(false);
  const envelope = Schema.decodeUnknownSync(AgentToolEnvelope)(response.envelope);
  if (!envelope.ok) throw new Error(envelope.error.message);
  return envelope.result;
}

describe("mark direction MCP tools", () => {
  it("imports two squares as one undoable step and rejects unsupported SVG without changing state", async () => {
    const { document, drawing, call } = fixture();
    expect(
      agentTools.find((tool) => tool.name === "import_svg")?.annotations?.destructiveHint,
    ).toBe(true);
    const before = drawing.inspect();
    const imported = success(await call("import_svg", { svg: squares, title: "Two squares" }));
    expect(imported).toMatchObject({ title: "Two squares", entities: 8, regions: 2, notices: [] });
    expect(imported.revision).not.toBe(before.revision);
    expect(drawing.currentDocument().title).toBe("Two squares");
    const analysis = Schema.decodeUnknownSync(Facts)(success(await call("analyze_mark", {})));
    expect(analysis.facts.length).toBeGreaterThan(0);
    const current = drawing.inspect();
    success(
      await call("undo", {
        expectedRevision: current.revision,
        expectedGeneration: current.sessionGeneration,
      }),
    );
    expect(drawing.currentDocument()).toEqual(document);
    expect(drawing.inspect().revision).toBe(before.revision);
    expect(drawing.inspect().history.canUndo).toBe(false);
    const restored = drawing.inspect();
    const rejected = await call("import_svg", {
      svg: '<svg xmlns="http://www.w3.org/2000/svg"><text>unsupported</text></svg>',
    });
    expect(rejected.isError).toBe(true);
    expect(rejected.envelope).toMatchObject({
      ok: false,
      error: { _tag: "AgentInputError", message: expect.stringContaining("text") },
    });
    expect(drawing.currentDocument()).toEqual(document);
    expect(drawing.inspect()).toEqual(restored);
    for (const args of [{}, { svg: squares, path: "mark.svg" }]) {
      expect((await call("import_svg", args)).envelope).toMatchObject({
        ok: false,
        error: { _tag: "AgentInputError", message: "Provide exactly one of svg or path" },
      });
    }
    const root = await mkdtemp(path.join(tmpdir(), "agent-import-"));
    try {
      await writeFile(path.join(root, "mark.svg"), squares);
      expect((await call("import_svg", { path: "../outside.svg" }, root)).isError).toBe(true);
      expect(drawing.currentDocument()).toEqual(document);
      success(await call("import_svg", { path: "mark.svg" }, root));
      expect(drawing.currentDocument().sketch.entities).toHaveLength(8);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("analyzes bullseye proportions with plain captions, rounded values, filtering and stable ordering", async () => {
    const { drawing, call } = fixture();
    const before = drawing.inspect();
    expect(agentTools.find((tool) => tool.name === "analyze_mark")?.annotations?.readOnlyHint).toBe(
      true,
    );
    const result = success(await call("analyze_mark", {}));
    const { facts } = Schema.decodeUnknownSync(Facts)(result, { onExcessProperty: "error" });
    expect(facts).toContainEqual(
      expect.objectContaining({
        kind: "proportion",
        sentence: "Centre radius to ring widths: 1 : 1 : 1.08",
      }),
    );
    expect(facts.map((fact) => fact.id)).toEqual(
      [...facts]
        .sort((a, b) => b.support - a.support || a.id.localeCompare(b.id))
        .map((fact) => fact.id),
    );
    for (const fact of facts) {
      expect(fact).not.toHaveProperty("relation");
      for (const value of [
        fact.deviation,
        fact.support,
        ...Object.values(fact.focus),
        ...Object.values(fact.values),
      ]) {
        expect(value * 10000).toBeCloseTo(Math.round(value * 10000), 6);
      }
    }
    const filtered = Schema.decodeUnknownSync(Facts)(
      success(await call("analyze_mark", { kinds: ["proportion"] })),
    );
    expect(filtered.facts).toEqual(facts.filter((fact) => fact.kind === "proportion"));
    expect(success(await call("analyze_mark", { kinds: ["unknown"] }))).toEqual({ facts: [] });
    expect(drawing.inspect()).toEqual(before);
  });

  it("renders a known fact as PNG with an accent focus circle and rejects unknown ids", async () => {
    const { drawing, call } = fixture();
    const before = drawing.inspect();
    expect(agentTools.find((tool) => tool.name === "render_fact")?.annotations?.readOnlyHint).toBe(
      true,
    );
    const unknown = await call("render_fact", { id: "missing" });
    expect(unknown.envelope).toMatchObject({
      ok: false,
      error: {
        _tag: "AgentInputError",
        message: "The mark has no fact missing; call analyze_mark",
      },
    });
    const { facts } = Schema.decodeUnknownSync(Facts)(success(await call("analyze_mark", {})));
    const fact = facts.find((fact) => fact.kind === "proportion");
    if (!fact) throw new Error("Expected proportion fact");
    const rendered = await call("render_fact", { id: fact.id });
    expect(success(rendered)).toEqual({ id: fact.id, sentence: fact.sentence, focus: fact.focus });
    const image = rendered.content.find((item) => item.type === "image");
    if (!image) throw new Error("Expected PNG image");
    expect(image.mimeType).toBe("image/png");
    const png = Buffer.from(image.data, "base64");
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    expect(width).toBe(800);
    // Decode the returned PNG, rather than inspect the renderer's source SVG.
    const pixels = new Resvg(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><image href="data:image/png;base64,${image.data}" width="${width}" height="${height}"/></svg>`,
    ).render().pixels;
    const view = Schema.decodeUnknownSync(
      Schema.Struct({
        bounds: Schema.Struct({ minX: Schema.Number, maxX: Schema.Number, minY: Schema.Number }),
      }),
    )(success(await call("render_view", { width })));
    const scale = width / (view.bounds.maxX - view.bounds.minX);
    const x = Math.floor((fact.focus.x + fact.focus.radius - view.bounds.minX) * scale);
    const y = Math.floor((fact.focus.y - view.bounds.minY) * scale);
    const offset = (y * width + x) * 4;
    const actual = [...pixels.subarray(offset, offset + 3)];
    console.info(
      "render_fact focus pixel:",
      JSON.stringify({ x, y, actual, expected: [229, 72, 77] }),
    );
    for (const [channel, expected] of [229, 72, 77].entries()) {
      expect(Math.abs((actual[channel] ?? -255) - expected)).toBeLessThanOrEqual(40);
    }
    expect((await call("render_fact", { id: fact.id, width: 2001 })).isError).toBe(true);
    expect(drawing.inspect()).toEqual(before);
  });
});
