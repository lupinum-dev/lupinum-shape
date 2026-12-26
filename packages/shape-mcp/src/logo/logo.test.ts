import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { parseShapeDocumentEffect } from "@lupinum/shape/schema";
import { afterAll, beforeAll, expect, test } from "vitest";
import { analyzeConstruction, goldenRatio as phi } from "@lupinum/shape/export";
import { buildLogo } from "./build";
import { spacings } from "./facts";
import { loadFont, setText } from "./fonts";
import { contains, sample } from "./outline";
import { callLogoTool } from "./tools";
import { createWorkspace } from "./workspace";

let root = "";
beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "logo-"));
});
afterAll(() => rm(root, { recursive: true, force: true }));

async function call(tool: string, input: Record<string, unknown>) {
  const { content, isError } = await callLogoTool(createWorkspace(root), tool, input);
  const text = content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  return {
    text,
    failed: isError === true,
    pictures: content.filter((p) => p.type === "image").length,
  };
}

const apple = {
  title: "Apple",
  unit: "u",
  let: { u: 10 },
  shapes: {
    ul: { circle: ["-3u", "-1.5u"], r: "5u" },
    ur: { mirror: "ul" },
    bl: { circle: ["-2.5u", "6u"], r: "3u" },
    br: { mirror: "bl" },
    sl: { tangent: ["in ul", "in bl"], r: "13u", near: ["5u", 0] },
    sr: { mirror: "sl" },
    dip: { tangent: ["ul", "ur"], r: "u", near: [0, "-6u"] },
    dent: { tangent: ["bl", "br"], r: "u", near: [0, "9u"] },
    body: { outline: ["ul", "-dip", "ur", "sr", "br", "-dent", "bl", "sl"] },
    bite: { circle: ["8.6u", "-0.6u"], r: "3u" },
  },
  mark: [{ area: "body - bite" }],
};

test("an outline that runs from circle to touching circle is smooth and keeps its sizes", async () => {
  const { text, pictures } = await call("draw", { name: "apple", logo: apple });
  expect(pictures).toBe(1);
  expect(text).toContain("Fibonacci sizes 1 : 3 : 5 : 13");
  expect(text).not.toContain("kink");
});

test("a change that does not draw leaves the saved logo as it was", async () => {
  await call("draw", { name: "kept", logo: apple });
  const failed = await call("draw", { name: "kept", change: { shapes: { bite: { r: "3uu" } } } });
  expect(failed.failed).toBe(true);
  expect((await createWorkspace(root).read("kept")).shapes.bite).toEqual(apple.shapes.bite);
  const changed = await call("draw", { name: "kept", change: { let: { u: 20 } } });
  expect(changed.text).toContain("Radii in units of 20");
});

test.each([
  [{ shapes: { a: { circle: [0, 0], radius: 5 } } }, 'has no "radius"'],
  [{ shapes: { ear: { circle: [0, 0], r: 5 } }, mark: [{ area: "eer" }] }, 'Did you mean "ear"'],
  [
    { shapes: { a: { circle: ["b.x", 0], r: 1 }, b: { circle: ["a.x", 0], r: 1 } } },
    "depends on itself",
  ],
  [
    {
      shapes: { a: { circle: [0, 0], r: 1 }, b: { circle: [9, 0], r: 1 } },
      mark: [{ area: "a & b" }],
    },
    "covers nothing",
  ],
])("a wrong description says what to change (%#)", async (part, expected) => {
  const { text, failed } = await call("draw", {
    name: "wrong",
    logo: { title: "Wrong", mark: [{ area: "a" }], ...part },
  });
  expect(failed).toBe(true);
  expect(text).toContain(expected);
});

const pair = (ratio: number) => ({
  title: "Pair",
  shapes: { a: { circle: [0, 0], r: 50 }, b: { circle: [70, 0], r: 50 / ratio } },
  mark: [{ area: "a + b" }],
});
test.each([
  { ratio: 1.618, drawing: "\nGolden ratio: a : b", slide: "1 slides: ratio", golden: true },
  { ratio: 1.628, drawing: "Almost the golden ratio", slide: "neither the golden", golden: false },
  { ratio: 1.45, drawing: "Radii in", slide: "neither the golden", golden: false },
])("logo mode and Studio agree on the golden ratio ($ratio)", async (example) => {
  const drawn = await call("draw", { name: "pair", logo: pair(example.ratio) });
  expect(drawn.text).toContain(example.drawing);
  const shown = await call("present", { name: "pair", slides: ["ratio"] });
  expect(shown.text).toContain(example.slide);
  const { document } = await buildLogo(pair(example.ratio) as never);
  const named = analyzeConstruction(document).relations.some(
    (relation) => relation.kind === "series" && relation.ratioName === "golden",
  );
  expect(named).toBe(example.golden);
});

test("a reference drawn with free curves is read as circles and a rough copy tunes onto it", async () => {
  // Two overlapping circles, each from four cubics, as a design program exports them.
  const k = 0.5522847498;
  const circle = (x: number, r: number) =>
    `M${x - r} 0C${x - r} ${-k * r} ${x - k * r} ${-r} ${x} ${-r}C${x + k * r} ${-r} ${x + r} ${-k * r} ${x + r} 0C${x + r} ${k * r} ${x + k * r} ${r} ${x} ${r}C${x - k * r} ${r} ${x - r} ${k * r} ${x - r} 0Z`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -60 220 120"><path d="${circle(50, 50)}"/><path d="${circle(160, 40)}"/></svg>`;
  expect((await call("measure", { svg })).text).toMatch(
    /circle \[-25, 0\] r 25[\s\S]*circle \[30, 0\] r 20/,
  );
  await call("draw", {
    name: "rough",
    logo: {
      title: "Rough",
      let: { x: -22, r: 23, s: 21 },
      shapes: { a: { circle: ["x", 0], r: "r" }, b: { circle: [30, 0], r: "s" } },
      mark: [{ area: "a + b" }],
    },
  });
  const { text } = await call("compare", { name: "rough", svg, tune: true });
  expect(Number(/Overlap ([\d.]+)/.exec(text)![1])).toBeGreaterThan(99.8);
});

test("the wordmark reaches the Studio project as a live fill", async () => {
  await call("draw", {
    name: "word",
    logo: { ...pair(2), word: { text: "Bobo", font: "Inter", place: "below" } },
  });
  await call("export", { name: "word" });
  const file = await readFile(path.join(root, "word/word.lshape.json"), "utf8");
  const project = await Effect.runPromise(parseShapeDocumentEffect(file));
  expect(project.sketch.regions.map((region) => String(region.id))).toEqual(["mark", "word"]);
});

test("files outside the working folder stay closed", async () => {
  expect((await call("measure", { file: "../../../../etc/hosts" })).failed).toBe(true);
});

test("letters whose outlines overlap keep no hole where the strokes cross", async () => {
  // Inter draws "e" and "n" from overlapping strokes; Studio and the slides paint even-odd.
  const font = await loadFont("Inter", 600, false, "test");
  const [n] = setText(font, "n", 100, 0).glyphs;
  expect(n!.loops).toHaveLength(1);
  const pieces = n!.loops[0]!.loop.kind === "pieces" ? n!.loops[0]!.loop.pieces : [];
  // Points in the stem beside the arch: inside once, never twice.
  for (const y of [-10, -30, -45])
    expect(contains(sample({ kind: "pieces", pieces }, 32), { x: 12, y })).toBe(true);
  const [e] = setText(font, "e", 100, 0).glyphs;
  expect(e!.loops.map(({ inside }) => inside)).toEqual([null, 0]);
});

test("a line that ends on itself keeps no hole there", async () => {
  const { shapes } = await buildLogo({
    title: "P from one pipe",
    shapes: {
      pipe: {
        line: [
          [-30, 60],
          [-30, -40],
          [30, -40],
          [30, 10],
          [-30, 10],
        ],
        width: 20,
        bend: 25,
      },
    },
    mark: [{ area: "pipe" }],
  });
  const outlines = shapes[0]!.loops.map(({ loop }) => sample(loop));
  const painted = (x: number, y: number) =>
    outlines.filter((outline) => contains(outline, { x, y })).length % 2 === 1;
  // The end of the line lies in its own stem; the bowl stays open.
  expect([painted(-25, 10), painted(-35, 10), painted(0, 10), painted(0, -15)]).toEqual([
    true,
    true,
    true,
    false,
  ]);
});

test("a point on a straight stretch of a line is no corner to round", async () => {
  const wave = (points: number[][]) =>
    call("draw", {
      name: "wave",
      logo: {
        title: "Wave",
        shapes: { wave: { line: points, width: 12, bend: 16 } },
        mark: [{ area: "wave" }],
      },
    });
  const { failed, text } = await wave([
    [-50, 0],
    [-25, -14],
    [0, 0],
    [25, 14],
    [50, 0],
  ]);
  expect(failed, text).toBe(false);
});

test("the round parts of bands count as circles of the construction", async () => {
  const { text } = await call("draw", {
    name: "bands",
    logo: {
      title: "Bands",
      unit: "u",
      let: { u: 10 },
      shapes: {
        out: { band: [0, 0], r: "5u", width: "2u", from: 180, to: 270 },
        in: { band: [0, 0], r: "2u", width: "2u", from: 180, to: 270 },
      },
      mark: [{ area: "out + in" }],
    },
  });
  expect(text).toContain("1 (in); 3 (in); 4 (out); 6 (out)");
  expect((await call("present", { name: "bands", slides: ["spacing", "sizes"] })).text).toContain(
    "2 slides: sizes, spacing",
  );
});

test("a new presentation replaces the slides of the last one and nothing else", async () => {
  await call("draw", { name: "again", logo: pair(phi) });
  await call("present", { name: "again", slides: ["mark", "sizes", "ratio"] });
  const slides = path.join(root, "again/slides");
  await writeFile(path.join(slides, "notes.txt"), "mine");
  await call("present", { name: "again", slides: ["ratio"] });
  await call("present", { name: "again", show: "mark" });
  expect((await readdir(slides)).sort()).toEqual(["01-ratio.png", "01-ratio.svg", "notes.txt"]);
});

test("a first drawing that fails is kept, so the next call sends only the change", async () => {
  const square = {
    title: "Square",
    shapes: { a: { rect: [0, 0, 20, 20] } },
    mark: [{ id: "m", area: "a", round: 14 }],
  };
  const failed = await call("draw", { name: "firsttry", logo: square });
  expect(failed.text).toContain("The largest here is");
  expect((await call("read", {})).text).not.toContain("firsttry");
  const drawn = await call("draw", {
    name: "firsttry",
    change: { mark: [{ id: "m", area: "a", round: 4 }] },
  });
  expect(drawn.text).toContain("Mark 20 x 20");
});

test("a changed shape may become another kind", async () => {
  await call("draw", {
    name: "kind",
    logo: {
      title: "Kind",
      shapes: { a: { rect: [0, 0, 20, 20], label: "Feld" } },
      mark: [{ area: "a" }],
    },
  });
  const { text } = await call("draw", {
    name: "kind",
    change: { shapes: { a: { circle: [0, 0], r: 15 } } },
  });
  expect(text).toContain("Mark 30 x 30");
  expect((await call("read", { name: "kind" })).text).toContain('"label":"Feld"');
});

test("slides keep their settings, and count what the eye counts", async () => {
  await call("draw", {
    name: "count",
    logo: {
      title: "Count",
      unit: "u",
      let: { u: 10 },
      shapes: {
        big: { circle: [0, 0], r: "4u" },
        lamp: { circle: [0, 0], r: "u" },
        same: { mirror: "big" },
        gap: { grow: "lamp", by: "u/2" },
      },
      mark: [
        { id: "ring", area: "(big + same) - gap" },
        { id: "lamp", area: "lamp" },
      ],
    },
  });
  await call("present", { name: "count", language: "en", slides: ["sizes", "ratio", "spacing"] });
  await call("present", { name: "count" });
  const slides = path.join(root, "count/slides");
  expect((await readdir(slides)).filter((file) => file.endsWith(".svg"))).toEqual([
    "01-sizes.svg",
    "02-ratio.svg",
    "03-spacing.svg",
  ]);
  expect(await readFile(path.join(slides, "01-sizes.svg"), "utf8")).toContain("2 circles, 2 sizes");
});

test("a dark logo stays readable on a dark look, and its light accent keeps its colour", async () => {
  await call("draw", {
    name: "night",
    logo: {
      title: "Night",
      shapes: { body: { circle: [0, 0], r: 20 }, lamp: { circle: [0, -40], r: 8 } },
      mark: [
        { area: "body", fill: "#0f2f40" },
        { area: "lamp", fill: "#f2a516" },
      ],
    },
  });
  await call("present", { name: "night", look: "ink", slides: ["mark"] });
  const slide = await readFile(path.join(root, "night/slides/01-mark.svg"), "utf8");
  expect(slide).not.toContain("#0f2f40");
  expect(slide).toContain("#f2a516");
});

test("one ink prints touching colours as one shape", async () => {
  await call("draw", {
    name: "halves",
    logo: {
      title: "Halves",
      colors: { red: "#cc0000", blue: "#0000cc" },
      shapes: { a: { rect: [0, 0, 10, 20] }, b: { rect: [10, 0, 10, 20] } },
      mark: [
        { id: "l", area: "a", fill: "red" },
        { id: "r", area: "b", fill: "blue" },
      ],
    },
  });
  await call("export", { name: "halves" });
  const black = await readFile(path.join(root, "halves/kit/mark/mark-black.svg"), "utf8");
  expect(black.match(/<path/g)).toHaveLength(1);
  expect(black.match(/M/g)).toHaveLength(1);
});

test("a variant keeps the client's words, and old scenes do not stay behind", async () => {
  await call("draw", { name: "base", logo: pair(phi) });
  await call("mockups", {
    name: "base",
    scenes: ["cards", "poster"],
    texts: { person: "Ida Kern", claim: "Holz trägt." },
  });
  // The first try fails; the way back in is a short change without "from".
  await call("draw", { name: "next", from: "base", change: { mark: [{ area: "nowhere" }] } });
  await call("draw", { name: "next", change: { mark: pair(phi).mark } });
  const { text } = await call("mockups", { name: "next", scenes: ["cards"] });
  expect(text).toContain("placeholders in use for role, phone, web, address");
  expect(await readFile(path.join(root, "next/mockups/cards.svg"), "utf8")).toContain("Ida Kern");
  await call("mockups", { name: "base", scenes: ["cards"] });
  expect((await readdir(path.join(root, "base/mockups"))).sort()).toEqual([
    "cards.png",
    "cards.svg",
  ]);
});

test("an offset follows the finished outline of an area, not the shapes it is made from", async () => {
  // A bar with a round bite out of its right end; only half of the bite's circle is an edge.
  const logo = {
    title: "Fit",
    shapes: {
      bar: { rect: [0, 0, 100, 40] },
      bite: { circle: [100, 20], r: 15 },
      part: { area: "bar - bite" },
      halo: { grow: "part", by: 5 },
    },
    mark: [{ area: "halo" }],
  };
  await call("draw", { name: "fit", logo });
  const [fill] = (await createWorkspace(root).load("fit")).fills;
  expect(fill!.box).toMatchObject({ minX: -5, minY: -5, maxX: 105, maxY: 45 });
  const outline = fill!.outline.map((loop) => sample(loop, 64));
  const painted = (x: number, y: number) =>
    outline.filter((loop) => contains(loop, { x, y })).length % 2 === 1;
  // The bite is 5 smaller, and there is one of it: the part's own edge at 85, the halo's at 90.
  expect([painted(89, 20), painted(91, 20), painted(104, 20)]).toEqual([true, false, false]);
  expect(painted(104, 2)).toBe(true);
});

test("a circle cuts a bar whose middle is level with its own", async () => {
  await call("draw", {
    name: "bars",
    logo: {
      title: "Bars",
      shapes: {
        light: { circle: [0, 0], r: 44 },
        bar: { rect: [20, -70, 20, 140], round: 10 },
      },
      mark: [{ area: "bar - light" }],
    },
  });
  expect((await createWorkspace(root).load("bars")).fills[0]!.outline).toHaveLength(2);
});

test("an offset keeps parts that touch, refuses to use up a shape and reports sharp tips", async () => {
  // The circle stands on the bar and touches it in one point.
  const shapes = {
    circle: { circle: [20, -40], r: 20 },
    bar: { rect: [-20, -20, 80, 30] },
    part: { area: "circle + bar" },
    less: { grow: "part", by: -8 },
  };
  const logo = { title: "Less", shapes, mark: [{ area: "less" }] };
  await call("draw", { name: "less", logo });
  const [fill] = (await createWorkspace(root).load("less")).fills;
  expect(fill!.box).toMatchObject({ minX: -12, minY: -52, maxX: 52, maxY: 2 });
  const gone = await call("draw", { name: "less", change: { shapes: { less: { by: -16 } } } });
  expect(gone.failed).toBe(true);

  // The bite touches both long edges of the bar and leaves two tips of no thickness.
  const joint = {
    title: "Joint",
    shapes: {
      ring: { rect: [-60, 0, 160, 40] },
      bite: { circle: [0, 20], r: 20 },
      half: { rect: [0, 0, 100, 40] },
      part: { area: "half - bite" },
      halo: { grow: "part", by: 6 },
    },
    mark: [{ area: "ring - halo" }, { area: "part" }],
  };
  expect((await call("draw", { name: "joint", logo: joint })).text).toContain("sharp tip");
});

test("slides find equal gaps however they were drawn", async () => {
  const logo = {
    title: "Gaps",
    shapes: {
      a: { rect: [0, 0, 30, 20] },
      b: { rect: [0, 26, 30, 20] },
      c: { rect: [0, 52, 30, 20] },
    },
    mark: [{ area: "a + b + c" }],
  };
  await call("draw", { name: "gaps", logo });
  expect(spacings(await createWorkspace(root).load("gaps"))).toMatchObject([
    { value: 6, gap: true },
  ]);
  // Gaps of different width are no rule.
  await call("draw", { name: "gaps", change: { shapes: { c: { rect: [0, 57, 30, 20] } } } });
  expect(spacings(await createWorkspace(root).load("gaps"))).toEqual([]);
});

test("a sheet of sketches numbers what draws and names what does not", async () => {
  const { text, pictures } = await call("sketch", {
    logos: {
      "sk-disc": { title: "Disc", shapes: { a: { circle: [0, 0], r: 5 } }, mark: [{ area: "a" }] },
      "sk-bad": { title: "Bad", shapes: { a: { circle: [0, 0], r: 5 } }, mark: [{ area: "b" }] },
      // An ellipse joins and cuts like any other shape.
      "sk-eye": {
        title: "Eye",
        shapes: { a: { ellipse: [0, 0], rx: 20, ry: 8 }, b: { circle: [0, 0], r: 5 } },
        mark: [{ area: "a - b" }],
      },
    },
  });
  expect(pictures).toBe(1);
  expect(text).toContain("1 sk-disc\n2 sk-eye\nsk-bad is not shown:");
  const eye = await createWorkspace(root).load("sk-eye");
  expect(eye.box).toMatchObject({ minX: -20, maxX: 20, minY: -8, maxY: 8 });
  expect(eye.fills[0]!.outline).toHaveLength(2);
});

test("the slides of one logo can start from the choices of another", async () => {
  const words = { cover: { text: "Zweites Leben" } };
  await call("present", { name: "apple", client: "Hof", language: "de", slides: ["cover"], words });
  await call("draw", { name: "like-b", logo: apple });
  const { text } = await call("present", { name: "like-b", like: "apple" });
  expect(text).toContain("1 slides: cover");
  const saved = JSON.parse(await readFile(path.join(root, "like-b", "settings.json"), "utf8"));
  expect(saved.present).toMatchObject({ client: "Hof", words });
});

test("a chance pair among many sizes is no golden ratio, but the golden angle is shown", async () => {
  const turn = 137.50776;
  const seed = (n: number, step: number) => {
    const at = ((n * step) % 360) * (Math.PI / 180);
    const far = 13 * Math.sqrt(n);
    return { circle: [far * Math.cos(at), far * Math.sin(at)], r: 4 + n / 10 };
  };
  const seeds = (step: number) => {
    const shapes = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`s${i + 1}`, seed(i + 1, step)]),
    );
    return { title: "Seeds", shapes, mark: [{ area: Object.keys(shapes).join(" + ") }] };
  };
  const slides = ["mark", "sizes", "ratio"];
  await call("draw", { name: "seeds", logo: seeds(turn) });
  expect((await call("present", { name: "seeds", slides })).text).toContain(
    "2 slides: mark, ratio",
  );
  await call("draw", { name: "seeds", logo: seeds(130) });
  expect((await call("present", { name: "seeds", slides })).text).toContain("1 slides: mark");
});

test("a simpler version stands in at small sizes and is part of the files", async () => {
  await call("draw", { name: "simple", logo: apple });
  await call("draw", { name: "full", logo: { ...apple, small: "simple" } });
  expect((await call("export", { name: "full" })).text).toContain("mark/mark-small-black.svg");
  const lost = await call("draw", { name: "lost", logo: { ...apple, small: "nowhere" } });
  expect(lost.text).toContain('No logo "nowhere" here');
});

test("the kit keeps the slides of the project and drops files of an earlier logo", async () => {
  const project = async () =>
    JSON.parse(await readFile(path.join(root, "kit/kit.lshape.json"), "utf8")) as {
      presentation?: { decks?: { slides: unknown[] }[] };
    };
  await call("draw", { name: "kit", logo: { ...pair(phi), word: { text: "Kit" } } });
  await call("present", { name: "kit", slides: ["mark", "sizes"] });
  expect((await call("export", { name: "kit" })).text).not.toContain("earlier version");
  expect((await project()).presentation?.decks?.[0]?.slides).toHaveLength(2);
  await writeFile(path.join(root, "kit/kit/mark/notes.txt"), "mine");

  await call("draw", { name: "kit", change: { word: null } });
  expect((await call("export", { name: "kit" })).text).toContain("earlier version");
  expect((await project()).presentation?.decks?.[0]?.slides).toHaveLength(2);
  expect(await readdir(path.join(root, "kit/kit/lockup"))).toEqual([]);
  expect(await readdir(path.join(root, "kit/kit/wordmark"))).toEqual([]);
  expect(await readdir(path.join(root, "kit/kit/mark"))).toContain("notes.txt");
});

test.each([
  ["M0 0L10 0L10 10Z 5 5", 'after "Z"'],
  ["M0 0L10 0 ? L10 10Z", 'cannot hold "?"'],
])("a path that cannot be read is refused: %s", async (d, said) => {
  const { failed, text } = await call("draw", {
    name: "typo",
    logo: { title: "Typo", shapes: { a: { path: d } }, mark: [{ area: "a" }] },
  });
  expect(failed).toBe(true);
  expect(text).toContain(said);
});

test("choices that would change nothing are refused", async () => {
  await call("draw", { name: "strict", logo: { ...pair(phi), word: { text: "Strict" } } });
  const refused = async (tool: string, input: Record<string, unknown>, said: string) => {
    const { failed, text } = await call(tool, { name: "strict", ...input });
    expect(failed).toBe(true);
    expect(text).toContain(said);
  };
  await refused("draw", { change: { word: { place: "left" } } }, "right, below");
  await refused("present", { words: { reversed: { title: "x" } } }, "shows no words");
  await refused("present", { words: { cover: { subtitle: "x" } } }, 'not "subtitle"');
  await refused("mockups", { texts: { company: "x" } }, 'no "company"');
});

test("a mockup SVG carries its own fonts, so it looks the same without them installed", async () => {
  await call("draw", { name: "carries", logo: pair(phi) });
  await call("mockups", { name: "carries", scenes: ["cards", "sign"] });
  const cards = await readFile(path.join(root, "carries/mockups/cards.svg"), "utf8");
  const used = new Set([...cards.matchAll(/<text[^>]* font-weight="(\d+)"/g)].map((m) => m[1]));
  const carried = new Set(
    [...cards.matchAll(/@font-face{[^}]*font-weight:(\d+)/g)].map((m) => m[1]),
  );
  expect(used.size).toBeGreaterThan(0);
  expect(carried).toEqual(used);
  // Outlines only: nothing to carry.
  const sign = await readFile(path.join(root, "carries/mockups/sign.svg"), "utf8");
  expect(sign).not.toContain("@font-face");
});

test("mockups speak the language of the slides", async () => {
  await call("draw", { name: "english", logo: pair(phi) });
  await call("present", { name: "english", language: "en", slides: ["mark"] });
  await call("mockups", { name: "english", scenes: ["website"] });
  const website = await readFile(path.join(root, "english/mockups/website.svg"), "utf8");
  expect(website).toContain("Contact");
  expect(website).not.toContain("Kontakt");
});
