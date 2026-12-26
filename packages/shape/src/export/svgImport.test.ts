import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";
import { validateSketchState } from "../constraints/validate";
import { resolveEntities } from "../model/resolveEntity";
import { importSupportedSvg, importSupportedSvgEffect } from "./svgImport";
import { exportSketchSvg } from "./svgExport";
import { parseSupportedSvgPath, svgIdentityMatrix } from "./svgPathData";
import monogramSvg from "../test/fixtures/logos/lupinum-monogram.svg?raw";
import ribbonSvg from "../test/fixtures/logos/lupinum-ribbon.svg?raw";
import unsupportedSvg from "../test/fixtures/logos/unsupported.svg?raw";

const fixtures = {
  "lupinum-monogram.svg": monogramSvg,
  "lupinum-ribbon.svg": ribbonSvg,
  "unsupported.svg": unsupportedSvg,
} as const;

describe("supported SVG import", () => {
  it("joins nearly touching triangle tips before checking regions", () => {
    const result = importSupportedSvg(`<svg viewBox="0 0 10 10">
<path fill="currentColor" d="M0 0L5.0001 5L0 10Z M10 0L5 5L10 10Z"/>
</svg>`);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(result.sketch.regions).toHaveLength(2);
    expect(result.notices).toMatchObject([{ code: "geometry-repaired", count: 1 }]);
    expect(result.notices[0]!.detail).toContain("Joined 2 points");
  });

  it("refuses overlapping triangle tips above the repair tolerance", () => {
    const result = importSupportedSvg(`<svg viewBox="0 0 10 10">
<path d="M0 0L5.1 5L0 10Z M10 0L5 5L10 10Z"/>
</svg>`);
    expect(result).toMatchObject({
      ok: false,
      losses: [{ code: "invalid-topology", detail: "Region boundaries touch or intersect" }],
    });
  });

  it.each([
    ["line", "M0 0H10V10H0V0.0001V0Z"],
    ["cubic", "M0 0H10V10H0C0 10.01 0 0 0 0Z"],
    ["closed cubic", "M0 0H10V10H0V0C0 -0.0001 0 -0.0001 0 0Z"],
    ["closing edge", "M0 0V10H10V0H0V0.0001Z"],
  ])("removes an invisible %s retrace", (_name, d) => {
    const result = importSupportedSvg(`<svg viewBox="0 0 10 10"><path d="${d}"/></svg>`);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(result.notices.some((notice) => notice.code === "geometry-repaired")).toBe(true);
    expect(result.sketch.entities).toHaveLength(4);
    expect(validateSketchState(result.sketch)).toEqual([]);
  });

  it.each([
    ["line", "M0 0H10V10H0V-0.1V0Z"],
    ["cubic", "M0 0H10V10H0C0 11 0 11 0 0Z"],
    ["closing edge", "M0 0V10H10V0H0V0.1Z"],
  ])("refuses a %s overlap above the repair tolerance", (_name, d) => {
    const result = importSupportedSvg(`<svg viewBox="0 0 10 10"><path d="${d}"/></svg>`);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.losses[0]!.code).toBe("invalid-topology");
  });

  it("leaves a clean square unchanged without repair notices", () => {
    const result = importSupportedSvg(
      `<svg viewBox="0 0 10 10"><path fill="currentColor" d="M0 0H10V10H0Z"/></svg>`,
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.notices).toEqual([]);
  });

  it.each([
    ["chrome", "M1 1V20H20V1H1.0001Z"],
    ["google-drive", "M1 1V20H20V1H1.0001Z"],
    ["instagram", "M1 1V20H20V1H1.0001Z"],
    ["spotify", "M1 1V20H20V1H1.0001Z"],
    ["taco-bell", "M1 1V20H20V1H1.0001Z"],
    ["apple-music", "M10 10a5 5 0 00-5-5z"],
    ["whatsapp", "M10 10a5 5 0 01-5-5z"],
  ])("imports the %s reduced proximity repro", (_name, d) => {
    const result = importSupportedSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="${d}"/></svg>`,
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (result.ok) expect(exportSketchSvg(result.sketch).pathCount).toBe(1);
  });

  it.each([
    ["tip-to-tip diamonds", "M0 0L2 -2L4 0L2 2Z M4 0L6 -2L8 0L6 2Z", 2, 0],
    ["pinched contour", "M0 0L-2 -2L-4 0L-2 2L0 0L2 -2L4 0L2 2Z", 2, 0],
    ["hole touching outer vertex", "M0 0H10V10H0Z M0 0L2 1L1 2Z", 1, 1],
    ["hole touching outer edge", "M0 0H10V10H0Z M0 5L2 4L2 6Z", 1, 1],
  ])("imports isolated contact with correct fill: %s", (_name, d, count, holes) => {
    const source = `<svg><path fill-rule="evenodd" d="${d}"/></svg>`;
    const result = importSupportedSvg(source);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(result.sketch.regions).toHaveLength(count);
    expect(result.sketch.regions.flatMap((region) => region.holeSeedEntityIds)).toHaveLength(holes);
    expect(validateSketchState(result.sketch)).toEqual([]);
  });

  it.each([
    [
      "Dropbox's actual crossing tips",
      "M6 1.807L0 5.629L6 9.451L12.001 5.629Z M18 1.807L12 5.629L18 9.451L24 5.629Z",
    ],
    [
      "FedEx's actual collinear cubic retrace",
      "M16.079 12.4C16.393 11.048 17.442 10.165 18.751 10.165C20.192 10.165 21.187 11.021 21.449 12.4C21.559 12.4 16.079 12.4 16.079 12.4Z",
    ],
    ["crossing at two shared vertices", "M0 0L2 -2L4 0L2 2Z M0 0L4 0L2 4Z"],
    ["overlapping edge after pinch split", "M0 0H4V4H0Z M0 0H2V2H0Z"],
  ])("keeps real crossing/overlap refusal: %s", (_name, d) => {
    const result = importSupportedSvg(`<svg><path d="${d}"/></svg>`);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.losses.every((loss) => loss.code === "invalid-topology")).toBe(true);
      if (_name === "FedEx's actual collinear cubic retrace") {
        expect(result.losses[0]!.detail).toContain("at (21.449, 12.4)");
      }
    }
  });

  it("keeps a precise refusal when a pinch split would change stroke joins", () => {
    const result = importSupportedSvg(
      '<svg><path stroke="red" d="M0 0L-2 -2L-4 0L-2 2L0 0L2 -2L4 0L2 2Z"/></svg>',
    );
    expect(result).toMatchObject({
      ok: false,
      losses: [
        {
          code: "invalid-topology",
          detail: "Cannot split contour at (0, 0) without changing stroke joins",
        },
      ],
    });
  });

  it("refines two separate cubic boundaries only 1e-4 of their span apart", () => {
    const result = importSupportedSvg(
      '<svg><path d="M0 0C3 -2 7 -2 10 0V-10H0Z"/><path d="M0 .001C3 -1.999 7 -1.999 10 .001V10H0Z"/></svg>',
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (result.ok) expect(result.sketch.regions).toHaveLength(2);
  });

  it.each([
    ["figure-eight crossing", "M0 0L10 10L0 10L10 0Z"],
    ["collinear cubic overshoot", "M0 0C20 0 20 0 10 0V10H0Z"],
  ])("still refuses %s", (_name, d) => {
    const result = importSupportedSvg(`<svg><path d="${d}"/></svg>`);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.losses[0]!.code).toBe("invalid-topology");
  });

  it.each([
    [
      "legacy export hint",
      '<svg enable-background="new 0 0 24 24"><path d="M1 1h10v10H1z"/></svg>',
      "M 1 1 L 11 1 L 11 11 L 1 11 Z",
    ],
    [
      "unit opacity and interaction CSS",
      '<svg style="pointer-events:none"><path style="opacity:1" d="M1 1h10v10H1z"/></svg>',
      "M 1 1 L 11 1 L 11 11 L 1 11 Z",
    ],
    [
      "metadata text",
      '<svg><metadata><format>image/svg+xml</format></metadata><path d="M1 1h10v10H1z"/></svg>',
      "M 1 1 L 11 1 L 11 11 L 1 11 Z",
    ],
    [
      "compact arc flags",
      '<svg><path d="M10 10a5 5 0 00-5-5z"/></svg>',
      "M 10 10 L 5 5 A 5 5 0 0 1 10 10 Z",
    ],
  ])("preserves exported geometry with %s", (_name, svg, expectedPath) => {
    const result = importSupportedSvg(svg);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(exportSketchSvg(result.sketch, { clean: false }).svg).toContain(`d="${expectedPath}"`);
  });

  it.each(["1", "1.000", "01", "+1", "1e0", ".1e1", "100%", "100.0%", "1e2%"])(
    "ignores unit opacity spelled %s in styles and attributes",
    (value) => {
      const result = importSupportedSvg(
        `<svg opacity="${value}"><g fill-opacity="${value}" style="stroke-opacity:${value}"><path style="opacity:${value};fill-opacity:${value}" d="M1 1h10v10H1z"/></g></svg>`,
      );
      expect(result.ok).toBe(true);
      if (result.ok)
        expect(exportSketchSvg(result.sketch).bounds).toEqual({
          minX: 1,
          minY: 1,
          maxX: 11,
          maxY: 11,
        });
    },
  );

  it("ignores interaction CSS and export hints throughout the element tree", () => {
    const result = importSupportedSvg(
      '<svg enable-background="new"><g enable-background="new" pointer-events="none" cursor="pointer" user-select="none" isolation="auto" mix-blend-mode="normal"><path enable-background="new" style="pointer-events:none;cursor:pointer;user-select:none;isolation:auto;mix-blend-mode:normal" d="M1 1h10v10H1z"/></g></svg>',
    );
    expect(result.ok).toBe(true);
    if (result.ok)
      expect(exportSketchSvg(result.sketch).bounds).toEqual({
        minX: 1,
        minY: 1,
        maxX: 11,
        maxY: 11,
      });
  });

  it.each([
    '<title><span>title</span></title><desc>Description</desc><sodipodi:namedview><path d="invalid"/>editor</sodipodi:namedview>',
    '<metadata><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description>RDF text</rdf:Description></rdf:RDF><![CDATA[<text>]]></metadata>',
    ...[
      "http://www.inkscape.org/namespaces/inkscape",
      "http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd",
      "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
      "http://creativecommons.org/ns#",
      "http://purl.org/dc/elements/1.1/",
    ].map(
      (namespace) =>
        `<editor:node xmlns:editor="${namespace}"><path d="invalid"/>text</editor:node>`,
    ),
  ])("skips complete non-rendered subtrees: %s", (metadata) => {
    const result = importSupportedSvg(`<svg>${metadata}<path d="M1 1h10v10H1z"/></svg>`);
    expect(result.ok).toBe(true);
    if (result.ok)
      expect(exportSketchSvg(result.sketch).bounds).toEqual({
        minX: 1,
        minY: 1,
        maxX: 11,
        maxY: 11,
      });
  });

  it("accepts the reported outer sizing and identity SVG wrapper", () => {
    const result = importSupportedSvg(
      '<svg viewBox="0 0 24  24" focusable="false" style="pointer-events:none;display:block;width:100%;height:100%"><svg viewBox="0 0 24 24" preserveAspectRatio="xMidYMid meet"><path d="M1 1h10v10H1z"/></svg></svg>',
    );
    expect(result.ok).toBe(true);
    if (result.ok)
      expect(exportSketchSvg(result.sketch).bounds).toEqual({
        minX: 1,
        minY: 1,
        maxX: 11,
        maxY: 11,
      });
  });

  it.each([
    '<svg><path opacity="0.5" d="M1 1h10v10H1z"/></svg>',
    '<svg><path style="fill-opacity:0.5" d="M1 1h10v10H1z"/></svg>',
    '<svg enable-background="new"><path filter="url(#blur)" d="M1 1h10v10H1z"/></svg>',
    '<svg><g><text>Visible lettering</text><path d="M1 1h10v10H1z"/></g></svg>',
    '<svg><path d="M10 10a5 5 0 2 0-5-5z"/></svg>',
    '<svg><g>Visible text<path d="M1 1h10v10H1z"/></g></svg>',
    '<svg><path style="isolation:isolate" d="M1 1h10v10H1z"/></svg>',
    '<svg><path style="mix-blend-mode:multiply" d="M1 1h10v10H1z"/></svg>',
    '<svg style="display:none"><path d="M1 1h10v10H1z"/></svg>',
    '<svg viewBox="0 0 24 24"><svg viewBox="0 0 12 12"><path d="M1 1h10v10H1z"/></svg></svg>',
    '<svg viewBox="0 0 24 24"><svg viewBox="0 0 24 24" width="12"><path d="M1 1h10v10H1z"/></svg></svg>',
    '<svg xmlns:dc="urn:renderable"><dc:node>text</dc:node><path d="M1 1h10v10H1z"/></svg>',
    '<svg><path data-note="xmlns=\'http://purl.org/dc/elements/1.1/\'" filter="url(#blur)" d="M1 1h10v10H1z"/></svg>',
    '<svg><path d="M10 10a5 5 0 0.0 1 -5 -5z"/></svg>',
    '<svg viewBox="1 1 24 24"><svg viewBox="1 1 24 24"><path d="M1 1h10v10H1z"/></svg></svg>',
  ])("retains refusals for rendering changes: %s", (svg) => {
    expect(importSupportedSvg(svg).ok).toBe(false);
  });

  it.each([
    ["a5 5 0 00-5-5", "a5 5 0 0 0 -5 -5"],
    ["a5 5 0 1 1 10 0", "a5 5 0 1 1 10 0"],
    ["a1 1 0 011 1 1 1 0 011 1", "a1 1 0 0 1 1 1 1 1 0 0 1 1 1"],
    ["a9.23 9.23 0 00-.24-2.19", "a9.23 9.23 0 0 0 -.24 -2.19"],
    ["a.5.5 0 01.5.5", "a.5 .5 0 0 1 .5 .5"],
    ["A5e0 5e0 0 015e0-5e0", "A5e0 5e0 0 0 1 5e0 -5e0"],
  ])("lexes arc flag positions in %s", (compact, spaced) => {
    const parsed = parseSupportedSvgPath(`M10 10${compact}`, svgIdentityMatrix);
    expect(parsed.ok).toBe(true);
    expect(parsed).toEqual(parseSupportedSvgPath(`M10 10${spaced}`, svgIdentityMatrix));
    if (parsed.ok)
      expect(parsed.subpaths[0]?.segments.every((segment) => segment.kind === "arc")).toBe(true);
  });

  it("loads the authored Line monogram with deterministic explicit welding", () => {
    const first = load("lupinum-monogram.svg");
    const second = load("lupinum-monogram.svg");
    expect(first).toEqual(second);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.losses).toEqual([]);
    expect(first.sketch.entities.map((entity) => entity.kind)).toEqual([
      "line",
      "line",
      "line",
      "line",
      "line",
      "line",
    ]);
    expect(first.sketch.entities.map((entity) => entity.id)).toEqual([
      "svg-e1",
      "svg-e2",
      "svg-e3",
      "svg-e4",
      "svg-e5",
      "svg-e6",
    ]);
    expect(first.sketch.points).toHaveLength(6);
    expect(first.sketch.regions).toEqual([
      {
        fill: "currentColor",
        fillRule: "nonzero",
        holeSeedEntityIds: [],
        id: "svg-r1",
        outerSeedEntityId: "svg-e1",
      },
    ]);
    expectClosedChain(first.sketch);
    expect(validateSketchState(first.sketch).filter((item) => item.severity === "error")).toEqual(
      [],
    );
  });

  it("loads the authored mixed ribbon as Line/Bezier/Arc topology", () => {
    const result = load("lupinum-ribbon.svg");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sketch.entities.map((entity) => entity.kind)).toEqual([
      "line",
      "bezier",
      "arc",
      "bezier",
      "line",
    ]);
    expect(result.sketch.points).toHaveLength(10);
    expectClosedChain(result.sketch);
    expect(resolveEntities(result.sketch).map((entity) => entity.kind)).toEqual([
      "line",
      "bezier",
      "arc",
      "bezier",
      "line",
    ]);
    expect(validateSketchState(result.sketch).filter((item) => item.severity === "error")).toEqual(
      [],
    );
  });

  it("accepts structural groups and inert classes", () => {
    const path = '<path d="M 0 0 L 10 0 L 10 10 Z" fill="currentColor" />';
    expect(importSupportedSvg(`<svg><g>${path}</g></svg>`).ok).toBe(true);
    expect(importSupportedSvg(`<svg><g class="mark">${path}</g></svg>`).ok).toBe(true);
  });

  it("accepts relative commands, implicit repetition, and implicit line-to after move-to", () => {
    const result = importSupportedSvg(
      '<svg><path d="m 1 2 3 0 h 2 2 v 3 -1 c 1 0 2 1 3 1 1 0 2 -1 3 -1 a 2 2 0 0 1 4 0 2 2 0 0 1 4 0 z" fill="none" /></svg>',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.notices).toEqual([]);
    expect(result.sketch.entities.map((entity) => entity.kind)).toEqual([
      "line",
      "line",
      "line",
      "line",
      "line",
      "bezier",
      "bezier",
      "arc",
      "arc",
      "line",
    ]);
    const resolved = resolveEntities(result.sketch);
    expect(resolved[0]).toMatchObject({ start: { x: 1, y: 2 }, end: { x: 4, y: 2 } });
    expect(resolved[4]).toMatchObject({ end: { x: 8, y: 4 } });
    expect(resolved[6]).toMatchObject({ end: { x: 14, y: 4 } });
    expect(resolved[8]).toMatchObject({ end: { x: 22, y: 4 } });
    expectClosedChain(result.sketch);
  });

  it("composes nested affine transforms and preserves arcs under similarities", () => {
    const result = importSupportedSvg(
      '<svg transform="translate(10 20)"><g transform="rotate(90)"><path transform="scale(2)" d="M 0 0 L 1 0 A 1 1 0 0 1 3 0" fill="none" /></g></svg>',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(resolveEntities(result.sketch)).toMatchObject([
      { kind: "line", start: { x: 10, y: 20 }, end: { x: 10, y: 22 } },
      {
        kind: "arc",
        start: { x: 10, y: 22 },
        end: { x: 10, y: 26 },
        radius: 2,
        sweepDirection: "positive",
      },
    ]);
  });

  it("accepts affine geometry and converts distorted circular arcs to cubics", () => {
    expect(
      importSupportedSvg('<svg><path transform="skewX(20)" d="M 0 0 L 10 0" fill="none" /></svg>')
        .ok,
    ).toBe(true);
    const transformed = importSupportedSvg(
      '<svg><path transform="scale(2 1)" d="M 0 0 A 10 10 0 0 1 20 0" fill="none" /></svg>',
    );
    expect(transformed.ok).toBe(true);
    if (transformed.ok)
      expect(transformed.sketch.entities.map((entity) => entity.kind)).toEqual([
        "bezier",
        "bezier",
      ]);
  });

  it("preserves hex Region fills and normalizes unsupported paint vocabulary with notices", () => {
    const defaultPaint = importSupportedSvg('<svg><path d="M 0 0 L 10 0 L 0 10 Z" /></svg>');
    expect(defaultPaint.ok).toBe(true);
    if (!defaultPaint.ok) return;
    expect(defaultPaint.notices).toEqual([
      {
        code: "paint-normalized",
        detail: "Default SVG fill black was normalized to currentColor",
      },
    ]);
    expect(defaultPaint.sketch.regions).toMatchObject([{ fill: "currentColor" }]);

    const inherited = importSupportedSvg(
      '<svg fill="#e11d48"><g stroke="rgb(0, 0, 255)" stroke-width="2"><path d="M 0 0 L 10 0 L 0 10 Z" /></g></svg>',
    );
    expect(inherited.ok).toBe(true);
    if (!inherited.ok) return;
    expect(inherited.notices).toEqual([]);
    expect(inherited.sketch.regions).toMatchObject([{ fill: "#e11d48" }]);
    expect(inherited.sketch.strokes).toMatchObject([
      { paint: "#0000ff", width: 2, cap: "butt", join: "miter" },
    ]);
    expect(inherited.sketch.entities[0]?.appearance).toEqual({ stroke: "none", strokeWidth: 2 });
  });

  it("accepts supported inline presentation styles with CSS precedence", () => {
    const result = importSupportedSvg(
      '<svg fill="none"><g style="fill: #e63946; fill-rule: evenodd"><path fill="black" style="stroke: rgb(0, 0, 0); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round" d="m 0 0 10 0 0 10 z" /></g></svg>',
    );

    expect(result).toMatchObject({
      losses: [],
      notices: [],
      ok: true,
      sketch: {
        entities: expect.arrayContaining([
          expect.objectContaining({ appearance: { stroke: "none", strokeWidth: 2 } }),
        ]),
        regions: [expect.objectContaining({ fillRule: "evenodd" })],
      },
    });
  });

  it("rejects non-title character content and trailing markup residue atomically", () => {
    for (const source of [
      '<svg><path d="M 0 0 L 10 0" /></svg>trailing',
      '<svg>unexpected<path d="M 0 0 L 10 0" /></svg>',
    ]) {
      const result = importSupportedSvg(source);
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.losses).toContainEqual({
        code: "malformed-path",
        detail: "SVG markup is unterminated or contains unsupported character content",
      });
    }

    expect(
      importSupportedSvg(
        '<svg><title>Supported title</title><path fill="none" d="M 0 0 L 10 0" /></svg>',
      ).ok,
    ).toBe(true);
  });

  it("rejects missing paint servers, transparency, and singular transforms atomically", () => {
    const result = importSupportedSvg(
      '<svg><g style="fill:red"><path class="mark" opacity=".5" transform="scale(0)" d="M 0 0 L 10 0 Z" fill="url(#paint)" stroke="rgba(0,0,0,.5)" /></g></svg>',
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.losses.map((loss) => loss.code)).toEqual([
      "unsupported-attribute",
      "transform",
      "unsupported-attribute",
    ]);
  });

  it("round trips the supported compound path semantically through canonical SVG export", () => {
    const imported = load("lupinum-ribbon.svg");
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    const svg = exportSketchSvg(imported.sketch, { precision: 6, title: "Imported ribbon" }).svg;
    expect(exportSketchSvg(imported.sketch, { precision: 6, title: "Imported ribbon" }).svg).toBe(
      svg,
    );
    const reimported = importSupportedSvg(svg);
    expect(reimported.ok).toBe(true);
    if (!reimported.ok) return;
    expect(reimported.sketch.entities.map((entity) => entity.kind)).toEqual(
      imported.sketch.entities.map((entity) => entity.kind),
    );
    expect(reimported.sketch.regions.map((region) => region.fillRule)).toEqual(
      imported.sketch.regions.map((region) => region.fillRule),
    );
    expect(reimported.sketch.regions.map((region) => region.fill)).toEqual(
      imported.sketch.regions.map((region) => region.fill),
    );
  });

  it("round trips multiple canonical Region colors through SVG export and import", () => {
    const first = importSupportedSvg(
      '<svg><path d="M 0 0 L 10 0 L 0 10 Z" fill="#89e5d2" /></svg>',
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const svg = exportSketchSvg(first.sketch, { precision: 3 }).svg;
    expect(svg).toContain('fill="#89e5d2"');
    const second = importSupportedSvg(svg);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.sketch.regions).toMatchObject([{ fill: "#89e5d2" }]);
  });

  it("imports the formerly unsupported quadratic fixture", () => {
    const result = load("unsupported.svg");
    expect(result.ok).toBe(true);
    if (result.ok)
      expect(result.sketch.entities.map((entity) => entity.kind)).toEqual(["bezier", "line"]);
    expect(importSupportedSvg('<svg><path d="M0 0 R10 20"/></svg>')).toMatchObject({
      ok: false,
      losses: [
        {
          code: "unsupported-command",
          detail: "Path command R is outside the M/L/H/V/C/S/Q/T/A/Z subset",
        },
      ],
    });
  });

  it("rejects path-data residue instead of silently dropping it", () => {
    expect(
      importSupportedSvg(
        '<svg xmlns="http://www.w3.org/2000/svg"><path d="M 0 0 L 10 @ 0 Z" fill="currentColor" /></svg>',
      ),
    ).toEqual({
      losses: [
        {
          code: "malformed-path",
          detail: "Path data contains invalid tokens or separators",
        },
      ],
      ok: false,
    });
  });

  it("reports unsupported arc parameters and flags explicitly", () => {
    expect(
      importSupportedSvg(
        '<svg><path d="M 0 0 A 10 8 15 2 0 20 0" fill="none" stroke="currentColor" /></svg>',
      ),
    ).toEqual({
      losses: [
        {
          code: "invalid-arc",
          detail: "Arc flags must be binary",
        },
      ],
      ok: false,
    });
  });

  it("closes a subpath that returns to its start without a zero-length line", () => {
    const result = importSupportedSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><path d="M 0 50 A 50 50 0 0 1 100 50 A 50 50 0 0 1 0 50 Z" fill="currentColor" /></svg>',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sketch.entities.map((entity) => entity.kind)).toEqual(["arc", "arc"]);
    expect(result.sketch.points).toHaveLength(4);
  });

  it("ignores comments, the XML declaration and a plain DOCTYPE, as design tools export them", () => {
    const result = importSupportedSvg(
      '<?xml version="1.0" encoding="UTF-8"?>\n<!-- Generator: Adobe Illustrator 28.0 -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n<svg xmlns="http://www.w3.org/2000/svg"><!-- a > b --><path d="M 0 0 L 10 0 L 10 10 Z" fill="#000000" /></svg>',
    );
    expect(result.ok).toBe(true);
    const entities = importSupportedSvg(
      '<!DOCTYPE svg [<!ENTITY a "M 0 0">]><svg xmlns="http://www.w3.org/2000/svg"><path d="M 0 0 L 10 0 L 10 10 Z" /></svg>',
    );
    expect(entities.ok).toBe(false);
  });

  it.effect("decodes unknown input at the Effect boundary", () =>
    Effect.gen(function* () {
      const imported = yield* importSupportedSvgEffect(monogramSvg);
      expect(imported.ok).toBe(true);
      const failure = yield* Effect.exit(importSupportedSvgEffect({ svg: monogramSvg }));
      expect(failure._tag).toBe("Failure");
      if (failure._tag === "Failure")
        expect(String(failure.cause)).toContain("DocumentDecodeError");
    }),
  );
});

function load(name: keyof typeof fixtures) {
  return importSupportedSvg(fixtures[name]);
}

function expectClosedChain(sketch: Extract<ReturnType<typeof load>, { ok: true }>["sketch"]) {
  const endpoints = sketch.entities.map((entity) => {
    if (entity.kind !== "line" && entity.kind !== "arc" && entity.kind !== "bezier") {
      throw new Error(`Unexpected closed-chain entity ${entity.kind}`);
    }
    return { end: entity.endPointId, start: entity.startPointId };
  });
  for (const [index, endpoint] of endpoints.entries()) {
    expect(endpoint.end).toBe(endpoints[(index + 1) % endpoints.length]?.start);
  }
}

// Each row catches a distinct exported SVG geometry or paint losing its shape during import.
const designToolCases: readonly {
  name: string;
  svg: string;
  kinds: readonly string[];
  geometry?: readonly object[];
  fill?: object | string;
}[] = [
  {
    name: "circle with inherited transform",
    svg: '<g transform="translate(3 4) scale(2)"><circle cx="5" cy="6" r="2"/></g>',
    kinds: ["circle"],
    geometry: [{ center: { x: 13, y: 16 }, radius: 4 }],
  },
  {
    name: "axis-aligned ellipse",
    svg: '<ellipse cx="10" cy="12" rx="8" ry="4" transform="scale(2 3)"/>',
    kinds: ["bezier", "bezier", "bezier", "bezier"],
    geometry: [
      {
        start: { x: 36, y: 36 },
        control1: { x: 36, y: 42.627417 },
        control2: { x: 28.836556, y: 48 },
        end: { x: 20, y: 48 },
      },
      { end: { x: 4, y: 36 } },
      { end: { x: 20, y: 24 } },
      { end: { x: 36, y: 36 } },
    ],
  },
  {
    name: "unfilled ellipse",
    svg: '<ellipse cx="10" cy="12" rx="8" ry="4" fill="none" stroke="#123456"/>',
    kinds: ["bezier", "bezier", "bezier", "bezier"],
    geometry: [{ start: { x: 18, y: 12 }, end: { x: 10, y: 16 } }],
  },
  {
    name: "equal-radius SVG ellipse remains four cubics",
    svg: '<ellipse rx="8" ry="8"/>',
    kinds: ["bezier", "bezier", "bezier", "bezier"],
  },
  {
    name: "ellipse transformed into a circle remains four cubics",
    svg: '<ellipse rx="8" ry="4" transform="scale(1 2)"/>',
    kinds: ["bezier", "bezier", "bezier", "bezier"],
    geometry: [{ start: { x: 8, y: 0 }, end: { x: 0, y: 8 } }],
  },
  {
    name: "circle transformed into an ellipse",
    svg: '<circle cx="10" cy="12" r="4" transform="scale(2 3)"/>',
    kinds: ["bezier", "bezier", "bezier", "bezier"],
    geometry: [{ start: { x: 28, y: 36 }, end: { x: 20, y: 48 } }],
  },
  {
    name: "rotated ellipse",
    svg: '<ellipse cx="0" cy="0" rx="10" ry="5" transform="rotate(30)"/>',
    kinds: ["bezier", "bezier", "bezier", "bezier"],
  },
  {
    name: "skewed circle",
    svg: '<circle r="5" transform="skewX(20)"/>',
    kinds: ["bezier", "bezier", "bezier", "bezier"],
  },
  {
    name: "rectangle",
    svg: '<rect x="1" y="2" width="10" height="8"/>',
    kinds: ["line", "line", "line", "line"],
    geometry: [{ start: { x: 1, y: 2 }, end: { x: 11, y: 2 } }],
  },
  {
    name: "rounded rectangle rx only",
    svg: '<rect width="20" height="10" rx="2"/>',
    kinds: ["line", "arc", "line", "arc", "line", "arc", "line", "arc"],
    geometry: [
      { start: { x: 2, y: 0 }, end: { x: 18, y: 0 } },
      { center: { x: 18, y: 2 }, radius: 2 },
    ],
  },
  {
    name: "rounded rectangle ry only",
    svg: '<rect width="20" height="10" ry="2"/>',
    kinds: ["line", "arc", "line", "arc", "line", "arc", "line", "arc"],
  },
  {
    name: "unequal rounded rectangle",
    svg: '<rect width="20" height="10" rx="3" ry="2"/>',
    kinds: ["line", "bezier", "line", "bezier", "line", "bezier", "line", "bezier"],
  },
  {
    name: "clamped rounded rectangle",
    svg: '<rect width="20" height="10" rx="99"/>',
    kinds: ["bezier", "bezier", "bezier", "bezier"],
  },
  {
    name: "line ignores fill",
    svg: '<line x1="1" y1="2" x2="10" y2="20" fill="url(#missing)" stroke="#123456"/>',
    kinds: ["line"],
    geometry: [{ start: { x: 1, y: 2 }, end: { x: 10, y: 20 } }],
  },
  {
    name: "open polyline",
    svg: '<polyline points="0,0 10,0 10,10" fill="none" stroke="currentColor"/>',
    kinds: ["line", "line"],
  },
  { name: "polygon", svg: '<polygon points="0,0 10,0 10,10"/>', kinds: ["line", "line", "line"] },
  {
    name: "quadratic and smooth quadratic",
    svg: '<path d="M0 0 Q3 6 6 0 T12 0" fill="none"/>',
    kinds: ["bezier", "bezier"],
    geometry: [
      { control1: { x: 2, y: 4 }, control2: { x: 4, y: 4 }, end: { x: 6, y: 0 } },
      { control1: { x: 8, y: -4 }, control2: { x: 10, y: -4 }, end: { x: 12, y: 0 } },
    ],
  },
  {
    name: "relative quadratic commands",
    svg: '<path d="m0 0 q3 6 6 0 t6 0" fill="none"/>',
    kinds: ["bezier", "bezier"],
    geometry: [{ control1: { x: 2, y: 4 } }, { end: { x: 12, y: 0 }, control2: { x: 10, y: -4 } }],
  },
  {
    name: "smooth cubic",
    svg: '<path d="M0 0 C0 3 3 3 3 0 S6 -3 6 0" fill="none"/>',
    kinds: ["bezier", "bezier"],
    geometry: [
      { control2: { x: 3, y: 3 } },
      { control1: { x: 3, y: -3 }, control2: { x: 6, y: -3 } },
    ],
  },
  {
    name: "relative smooth cubic",
    svg: '<path d="m0 0 c0 3 3 3 3 0 s3 -3 3 0" fill="none"/>',
    kinds: ["bezier", "bezier"],
    geometry: [{ end: { x: 3, y: 0 } }, { control1: { x: 3, y: -3 }, end: { x: 6, y: 0 } }],
  },
  {
    name: "smooth controls reset after line",
    svg: '<path d="M0 0 C0 3 3 3 3 0 L4 0 S5 3 6 0 T8 0" fill="none"/>',
    kinds: ["bezier", "line", "bezier", "bezier"],
    geometry: [{}, {}, { control1: { x: 4, y: 0 } }, { control1: { x: 6, y: 0 } }],
  },
  {
    name: "elliptical arc",
    svg: '<path d="M0 0 A10 5 0 0 1 20 0" fill="none"/>',
    kinds: ["bezier", "bezier"],
    geometry: [{ end: { x: 10, y: -5 } }, { end: { x: 20, y: 0 } }],
  },
  {
    name: "rotated relative arc",
    svg: '<path d="M0 0 a10 5 30 0 1 20 0" fill="none"/>',
    kinds: ["bezier", "bezier"],
  },
  {
    name: "arc radii correction",
    svg: '<path d="M0 0 A1 2 0 0 1 10 0" fill="none"/>',
    kinds: ["bezier", "bezier"],
    geometry: [{ end: { x: 5, y: -10 } }, { end: { x: 10, y: 0 } }],
  },
  {
    name: "implicit filled closure",
    svg: '<path d="M0 0 L10 0 L10 10"/>',
    kinds: ["line", "line", "line"],
  },
  {
    name: "implicit closure reuses endpoint",
    svg: '<path d="M0 0 L10 0 L10 10 L0 0"/>',
    kinds: ["line", "line", "line"],
  },
  {
    name: "default gradient with named and RGB stops",
    svg: '<defs><linearGradient id="g"><stop offset="0%" stop-color="red"/><stop offset="100%" stop-color="rgb(0,0,255)"/></linearGradient></defs><rect width="20" height="10" fill="url(#g)"/>',
    kinds: ["line", "line", "line", "line"],
    fill: {
      type: "linear",
      angle: 90,
      stops: [
        { offset: 0, color: "#ff0000" },
        { offset: 1, color: "#0000ff" },
      ],
    },
  },
  {
    name: "remapped gradient stops",
    svg: '<linearGradient id="g" x1="25%" x2="75%"><stop offset="0" stop-color="#f00"/><stop offset="1" stop-color="#00f"/></linearGradient><rect width="20" height="10" fill="url(#g)"/>',
    kinds: ["line", "line", "line", "line"],
    fill: {
      stops: [
        { offset: 0.25, color: "#ff0000" },
        { offset: 0.75, color: "#0000ff" },
      ],
    },
  },
  {
    name: "user-space inherited gradient stops",
    svg: '<defs><linearGradient id="base"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient><linearGradient id="g" xlink:href="#base" gradientUnits="userSpaceOnUse" x1="10" y1="20" x2="10" y2="40"/></defs><rect x="10" y="20" width="20" height="20" fill="url(#g)"/>',
    kinds: ["line", "line", "line", "line"],
    fill: {
      angle: 180,
      stops: [
        { offset: 0, color: "#ff0000" },
        { offset: 1, color: "#0000ff" },
      ],
    },
  },
  {
    name: "transformed gradient and href",
    svg: '<linearGradient id="base"><stop offset="0" stop-color="green"/><stop offset="1" stop-color="blue"/></linearGradient><linearGradient id="g" href="#base" gradientTransform="translate(1 0) rotate(90) scale(1)"/><rect width="20" height="20" fill="url(#g)"/>',
    kinds: ["line", "line", "line", "line"],
    fill: { angle: 180 },
  },
  {
    name: "inert design-tool metadata",
    svg: '<g id="a" class="mark" data-name="a" aria-label="a" inkscape:label="a" sodipodi:type="a" xml:space="preserve"><polygon points="0 0 10 0 10 10"/></g>',
    kinds: ["line", "line", "line"],
  },
];

it.each(designToolCases)("imports design-tool SVG: $name", ({ svg, kinds, geometry, fill }) => {
  const imported = importSupportedSvg(`<svg xmlns="http://www.w3.org/2000/svg">${svg}</svg>`);
  expect(imported.ok, JSON.stringify(imported)).toBe(true);
  if (!imported.ok) return;
  const entities = resolveEntities(imported.sketch);
  expect(entities.map((entity) => entity.kind)).toEqual(kinds);
  if (geometry)
    for (const [index, expected] of geometry.entries())
      expectRoundedGeometry(entities[index], expected);
  if (fill)
    expect(imported.sketch.regions[0]?.fill).toMatchObject(typeof fill === "string" ? {} : fill);
});

function expectRoundedGeometry(actual: unknown, expected: object) {
  // Trigonometric arc conversion can differ by a few ulps at exact cardinal endpoints.
  const rounded: unknown = JSON.parse(
    JSON.stringify(actual, (_key, value: unknown) =>
      typeof value === "number" ? Math.round(value * 1e8) / 1e8 : value,
    ),
  );
  expect(rounded).toMatchObject(expected);
}

// These inputs catch order-based roles, parity substituted for winding, and lost islands.
it.each([
  {
    name: "adidas counter before outer",
    path: '<path d="M6 6v4h4V6z M2 2h16v16H2z"/>',
    roles: [{ outerSeedEntityId: "svg-e5", holeSeedEntityIds: ["svg-e1"] }],
    notices: 0,
  },
  {
    name: "slack/windows disjoint squares",
    path: '<path d="M1 1h5v5H1z M10 1h5v5H10z"/>',
    roles: [
      { outerSeedEntityId: "svg-e1", holeSeedEntityIds: [] },
      { outerSeedEntityId: "svg-e5", holeSeedEntityIds: [] },
    ],
    notices: 0,
  },
  ...["evenodd", "nonzero"].map((rule) => ({
    name: `same-direction nested discs with ${rule}`,
    path: `<path fill-rule="${rule}" d="M22 12 A10 10 0 0 1 2 12 A10 10 0 0 1 22 12Z M19 12 A7 7 0 0 1 5 12 A7 7 0 0 1 19 12Z M15 12 A3 3 0 0 1 9 12 A3 3 0 0 1 15 12Z"/>`,
    roles:
      rule === "evenodd"
        ? [
            { outerSeedEntityId: "svg-e1", holeSeedEntityIds: ["svg-e3"] },
            { outerSeedEntityId: "svg-e5", holeSeedEntityIds: [] },
          ]
        : [{ outerSeedEntityId: "svg-e1", holeSeedEntityIds: [] }],
    notices: rule === "evenodd" ? 0 : 2,
  })),
  {
    name: "bluetooth nonzero island",
    path: '<path d="M1 1h20v20H1z M4 4v14h14V4z M8 8h6v6H8z"/>',
    roles: [
      { outerSeedEntityId: "svg-e1", holeSeedEntityIds: ["svg-e5"] },
      { outerSeedEntityId: "svg-e9", holeSeedEntityIds: [] },
    ],
    notices: 0,
  },
  {
    name: "nonzero hole through two contours with no role",
    path: '<path d="M0 0h30v30H0z M3 3h24v24H3z M6 6v18h18V6z M9 9v12h12V9z"/>',
    roles: [{ outerSeedEntityId: "svg-e1", holeSeedEntityIds: ["svg-e13"] }],
    notices: 2,
  },
  {
    name: "deutsche-bank evenodd island before its ancestors",
    path: '<path fill-rule="evenodd" d="M8 8h6v6H8z M4 4h14v14H4z M1 1h20v20H1z"/>',
    roles: [
      { outerSeedEntityId: "svg-e9", holeSeedEntityIds: ["svg-e5"] },
      { outerSeedEntityId: "svg-e1", holeSeedEntityIds: [] },
    ],
    notices: 0,
  },
])("assigns SVG Region roles: $name", ({ path, roles, notices }) => {
  const imported = importSupportedSvg(`<svg>${path}</svg>`);
  expect(imported.ok, JSON.stringify(imported)).toBe(true);
  if (!imported.ok) return;
  expect(
    imported.sketch.regions.map(({ outerSeedEntityId, holeSeedEntityIds }) => ({
      outerSeedEntityId,
      holeSeedEntityIds,
    })),
  ).toEqual(roles);
  expect(imported.sketch.regions.map((region) => region.id)).toEqual(
    roles.map((_, index) => `svg-r${index + 1}`),
  );
  expect(
    imported.notices.filter((notice) => notice.detail.includes("no Region role")),
  ).toHaveLength(notices);
});

it.each([
  "M1 1h10v10H1z M11 3h5v5H11z",
  "M1 1h10v10H1z M8 3h5v5H8z",
  "M1 1h20v20H1z M4 4h10v10H4z M14 6h4v4H14z",
])("still refuses touching or crossing subpaths: %s", (d) => {
  expect(importSupportedSvg(`<svg><path d="${d}"/></svg>`)).toMatchObject({
    ok: false,
    losses: [{ code: "invalid-topology" }],
  });
});

it.each(["radialGradient", "pattern", "mask", "clipPath", "filter", "text", "image", "use"])(
  "refuses %s with actionable conversion instructions",
  (name) => {
    const result = importSupportedSvg(`<svg><${name}/><path d="M0 0 L10 0 L10 10 Z"/></svg>`);
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.losses).toContainEqual({
        code: "unsupported-element",
        detail: `SVG element ${name.toLowerCase()} is unsupported; convert to outlines or a flat colour first`,
      });
  },
);

it("refuses translucent stops and cyclic or missing gradient references, and reports clamping", () => {
  const rectangle = '<rect width="20" height="20" fill="url(#g)"/>';
  for (const definition of [
    '<linearGradient id="g"><stop offset="0" stop-color="red" stop-opacity="0.5"/><stop offset="1" stop-color="blue"/></linearGradient>',
    '<linearGradient id="g" href="#g"/>',
    '<linearGradient id="g" href="#missing"/>',
  ]) {
    const result = importSupportedSvg(`<svg>${definition}${rectangle}</svg>`);
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.losses.some((loss) => loss.code === "unsupported-fill")).toBe(true);
  }
  const result = importSupportedSvg(
    `<svg><linearGradient id="g" x1="-1" x2="2"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>${rectangle}</svg>`,
  );
  expect(result.ok).toBe(true);
  if (result.ok)
    expect(result.notices.some((notice) => notice.detail.includes("clamped"))).toBe(true);
});

it("keeps an arc valid when a repair moves its end onto a nearby point", () => {
  // The arc ends 0.0013 from the shape's start; joining them must move the arc's centre too,
  // or its ends no longer share one radius and the drawing cannot become a document.
  const imported = importSupportedSvg(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 12"><path d="M20 10 L0 10 A10 10 0 0 1 20.0012 10.0005 Z"/></svg>`,
  );
  expect(imported.ok).toBe(true);
  if (imported.ok)
    expect(imported.notices.map((notice) => notice.code)).toContain("geometry-repaired");
});
