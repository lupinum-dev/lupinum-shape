import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { Logo } from "./build";
import { compareWithTrace, describeComparison } from "./compare";
import { LogoError, nearest } from "./errors";
import { fontList } from "./fonts";
import { inspectLogo, show } from "./facts";
import { exportKit } from "./kit";
import { mockupNames, mockups, textKeys } from "./mockups";
import { toPng, workSvg } from "./picture";
import { checkWords, present, slideNames } from "./present";
import { boardSvg, sheetSvg, sketchSvg } from "./sheet";
import { describeTrace, traceSvg } from "./trace";
import { tuneToReference } from "./tune";
import { readSpec } from "./spec";
import type { Workspace } from "./workspace";

const formatGuide = `Draw or change one logo; returns a picture (mark, construction with shape names, small sizes, reversed) and measured facts. It is saved only when it draws.

New: {name, logo}. Change: {name, change}, a merge patch: {"let":{"gap":8}}, {"shapes":{"ear":{"r":"4u"}}}; null deletes; lists such as "mark" are replaced whole; a shape given another kind starts anew. A first drawing with an error is kept: send only the change. Variant: {name:"b", from:"a", change}; it also takes over the choices for slides and mockups.

logo = {
 "title": "Nordwind", "idea": "one sentence on the concept",
 "unit": "u",                         (what 1 is in ratios and grids)
 "let": {"u": 10, "R": "5u"},         (numbers, reused everywhere; tune by changing these)
 "colors": {"ink": "#101820", "sun": "#f2b705"},   (the client reads these names on the colour slide)
 "shapes": { name: shape, ... },
 "mark": [{"id": "body", "area": "a + b - c", "fill": "sun"}],   (painted in order)
 "word": {"text": "Nordwind", "font": "Inter", "weight": 600, "tracking": -10, "height": "mark.h * 0.4", "gap": "3u", "place": "right"|"below", "align": "center"|"base"|"top", "fill": "ink"},
 "small": "nordwind-small"            (optional: another logo drawn here, a simpler version with fewer parts and wider gaps; it stands in below 40 px in slides, mockups, favicon and files)
}
Coordinates: x right, y DOWN, any size; centring the mark on [0, 0] makes mirroring easy. Angles in degrees, 0 = right, clockwise.
Numbers can be formulas: "3u", "R - u/2", "ear.r * 2", "a.x + a.r", "R / phi", sqrt sin cos tan min max abs. Shapes expose x y r w h left right top bottom.

Shapes (each has exactly one of these keys; optional "label" for presentations: the slides name circles and the straight shapes whose edges stay visible):
 {"circle": [x, y], "r": 5}            a point may also be a shape name: its centre
 {"tangent": ["in a", "out b"], "r": 13, "near": [x, y]}   circle that touches others exactly: "in" = a lies inside it (or it inside a), "out" (default) = side by side; also touches axes "x=0", points [x, y]. Without r give 3 touches
 {"outline": ["a", "-dip", "b", "side"]}   contour that runs clockwise from circle to circle, changing where they touch or cross; "-name" runs a circle backwards (a hollow curve); put [x, y] after a name to choose the crossing; axes "y=4" give straight edges. Best way to a smooth silhouette
 {"rect": [x, y, w, h], "round": 4}    round may be 4 numbers, from top left clockwise
 {"poly": [[x, y], [x, y, r], ...], "round": 0}   corner radius per point
 {"ngon": [x, y], "r": 10, "n": 6, "turn": 0, "round": 0}   first corner up
 {"star": [x, y], "r": 10, "inner": 5, "n": 5}
 {"ellipse": [x, y], "rx": 8, "ry": 5}
 {"line": [[x, y], ...], "width": 6, "bend": 4, "cap": "butt|round|square", "join": "miter|round", "closed": false}   stroke with rounded bends
 {"band": [x, y], "r": 20, "width": 6, "from": -90, "to": 90, "cap": "round"}   arc stroke; whole ring without from/to
 {"path": "M0 0C...Z", "at": [x, y], "scale": 1}   free curves, last resort
 {"text": "R", "font": "Inter", "weight": 700, "size": 100, "at": [x, y], "align": "middle", "tracking": 0}   letters as shapes, at = baseline
 {"axis": "x=0"} or {"axis": [[x, y], [x, y]]}   guide line
 {"copy": "a", "move": [x, y], "turn": 30, "about": [x, y], "scale": 2, "flip": "x"}
 {"mirror": "a", "across": "x=0"}      default across x=0
 {"repeat": "a", "n": 8, "about": [x, y], "turn": 45}   or "step": [x, y]; full turn by default
 {"grow": "a", "by": 3}                even offset, for gaps: "b - halo". It follows the finished outline of a, also of an area; for a gap on one side grow only the shape on that side. Not round a part with sharp tips: for a joint, "ring + nose" against "part - socket", socket = {"circle": "nose", "r": "nose.r + gap"}
 {"area": "a + b - c"}                 a combination with a name
Areas: + joins, - cuts, & keeps the overlap and binds first, parentheses work.
Fill: a colour, a name from colors, {"angle": 180, "stops": ["#a", "#b"]}, or none for ink that follows the background. "round" on a fill rounds the corners that cutting made: 2, or [{"at": [x, y], "r": 2}].
Fonts: bundled and free for logos: Inter 400-700, EB Garamond 400/600, Playfair Display 400/700, Barlow Condensed 500/600, IBM Plex Mono 400/500. Installed fonts work by name; check their licence.`;

const nameSchema = { type: "string", description: "Short file name, such as north-a" } as const;
const object = (properties: Record<string, object>, required: string[] = []) => ({
  type: "object" as const,
  properties,
  required,
  additionalProperties: false,
});

export const logoTools: readonly Tool[] = [
  {
    name: "draw",
    description: formatGuide,
    inputSchema: object(
      {
        name: nameSchema,
        logo: { type: "object", description: "The whole description" },
        change: { type: "object", description: "Merge patch on the saved description" },
        from: { type: "string", description: "Start from this logo instead, for a variant" },
        zoom: {
          ...object({ at: { type: "array", items: { type: "number" } }, r: { type: "number" } }, [
            "at",
            "r",
          ]),
          description: "Picture only this place, to check a joint",
        },
      },
      ["name"],
    ),
  },
  {
    name: "sketch",
    description:
      "Many rough ideas in one call, before any is refined: 16 to 24 marks as { name: logo }, each a full description as for draw (shapes and mark are enough). Returns one sheet of bare black marks of the same visual size, each with a number only, and the list of numbers. Show the sheet to the person who decides and ask for the numbers worth pursuing. Ideas that do not draw are named and leave the rest alone. Send names instead to show saved ones again.",
    inputSchema: object({
      logos: { type: "object", description: "{ name: description, ... }, in the order to number" },
      names: { type: "array", items: { type: "string" } },
    }),
  },
  {
    name: "sheet",
    description:
      "Set logos side by side in black, at three sizes, to choose between variants. Without names: every logo in the folder. With word: a board of finalists, each as mark, with its name, and small.",
    inputSchema: object({
      names: { type: "array", items: { type: "string" } },
      word: { type: "boolean", description: "Show with their wordmarks" },
      color: { type: "boolean", description: "Show in their own colours" },
    }),
  },
  {
    name: "read",
    description:
      'The saved description of a logo, or the list of logos without a name. With fonts: the installed font families whose name contains that text ("" for all).',
    inputSchema: object({ name: nameSchema, fonts: { type: "string" } }),
  },
  {
    name: "measure",
    description:
      "Read an existing mark (SVG file in the working folder, or SVG text) as exact lines and circles with centres and radii, scaled to 100 and centred on [0, 0]. Use it before a redraw or refresh.",
    inputSchema: object({
      file: { type: "string" },
      svg: { type: "string" },
      tolerance: {
        type: "number",
        description: "How far a curve may stray from a circle, default 0.12 of 100",
      },
    }),
  },
  {
    name: "compare",
    description:
      'Lay a logo over a reference SVG and give the overlap in percent and the worst places. With tune, first move the plain numbers in "let" (all, or the ones named) until the outline fits, and save them. Draw in the coordinates `measure` gives.',
    inputSchema: object(
      {
        name: nameSchema,
        file: { type: "string" },
        svg: { type: "string" },
        tune: { anyOf: [{ type: "boolean" }, { type: "array", items: { type: "string" } }] },
      },
      ["name"],
    ),
  },
  {
    name: "present",
    description: `Client presentation as slides (SVG, PNG and one PDF), all numbers taken from the geometry. Slides: ${slideNames.join(", ")}. A slide with nothing true to show is left out: the ratio slide shows the golden ratio or a number series only when the radii have it (radii of circle, tangent, band and line bends count). Shapes with a label are named on the slides. Replaces the slides of the last run. All choices stay with the logo: after a change to it, call again with only the name; slides [] means all. Returns an overview picture; look at it.`,
    inputSchema: object(
      {
        name: nameSchema,
        like: {
          type: "string",
          description: "Start from the choices saved for this other logo of the same client",
        },
        look: {
          type: "string",
          enum: ["gallery", "ink", "paper", "blueprint"],
          description: "gallery: white and calm; ink: dark; paper: warm; blueprint: technical",
        },
        slides: { type: "array", items: { type: "string", enum: [...slideNames] } },
        client: { type: "string", description: "Client name for the cover" },
        language: {
          type: "string",
          enum: ["en", "de"],
          description: "Words on the slides; default en",
        },
        accent: { type: "string", description: "Colour of the construction lines, #rrggbb" },
        words: {
          type: "object",
          description:
            'Your own text per slide: {"cover": {"title": "...", "text": "..."}}; one or two short sentences fit. Write what this logo means; the defaults only name what is seen. "spacing" also takes names: a list with one name per measure, in the order shown',
        },
        font: {
          type: "string",
          description: "Bundled family for the titles, to fit the brand; default: that of the look",
        },
        show: {
          type: "string",
          enum: [...slideNames],
          description: "Only a large picture of this slide; writes nothing",
        },
      },
      ["name"],
    ),
  },
  {
    name: "mockups",
    description: `Flat mockups, drawn as vectors in the logo's colours (SVG and PNG). Scenes: ${mockupNames.join(", ")}. All by default; choose those this client uses. Choices stay with the logo, as for present; scenes left out are removed from the folder. Returns an overview; name one scene in show for a large picture only.`,
    inputSchema: object(
      {
        name: nameSchema,
        like: {
          type: "string",
          description: "Start from the choices saved for this other logo of the same client",
        },
        scenes: { type: "array", items: { type: "string", enum: [...mockupNames] } },
        base: {
          type: "string",
          description: "Main colour of the objects, #rrggbb; default: the strongest logo colour",
        },
        texts: {
          type: "object",
          description:
            "Real words for the objects: person, role, address, phone, web, claim, menu (three words with commas), report (title of a printed report)",
          additionalProperties: { type: "string" },
        },
        language: {
          type: "string",
          enum: ["en", "de"],
          description: "Words on the objects; default: the language of the slides",
        },
        show: { type: "string", enum: [...mockupNames] },
      },
      ["name"],
    ),
  },
  {
    name: "export",
    description:
      "Write the delivery kit (replaces the last one; slides in the project stay): mark, wordmark, lockup and the other lockup (stacked or in a row) as SVG and PNG in colour, black and white, app icon, favicon, and the .lshape.json project for Lupinum Shape Studio.",
    inputSchema: object({ name: nameSchema }, ["name"]),
  },
];

type Arguments = Record<string, unknown>;
type Content = CallToolResult["content"];
const text = (value: string) => ({ type: "text" as const, text: value });
const image = (png: Uint8Array) => ({
  type: "image" as const,
  mimeType: "image/png",
  data: Buffer.from(png).toString("base64"),
});

export async function callLogoTool(
  workspace: Workspace,
  name: string,
  input: Arguments,
): Promise<CallToolResult> {
  try {
    const tool = logoTools.find((entry) => entry.name === name);
    if (!tool)
      throw new LogoError(
        `No tool "${name}".${nearest(
          name,
          logoTools.map((entry) => entry.name),
        )}`,
      );
    checkInput(tool, input);
    return { content: await run(workspace, name, input) };
  } catch (error) {
    const said = error instanceof Error ? error.message : JSON.stringify(error);
    if (error instanceof LogoError || error instanceof SyntaxError)
      return { isError: true, content: [text(said)] };
    // Many clients show nothing for a protocol error; the agent must see that this is no mistake
    // of its own.
    console.error(error);
    return {
      isError: true,
      content: [
        text(
          `Fault in the tool, not in your input: ${said}\nTry another way (another font, shape or radius) and report this call.`,
        ),
      ],
    };
  }
}

function checkInput(tool: Tool, input: Arguments) {
  const known = Object.keys(tool.inputSchema.properties ?? {});
  for (const key of Object.keys(input))
    if (!known.includes(key))
      throw new LogoError(`${tool.name} has no "${key}"; it takes ${known.join(", ")}`);
  for (const key of tool.inputSchema.required ?? [])
    if (input[key] === undefined) throw new LogoError(`${tool.name} needs "${key}"`);
}

const optionalText = (value: unknown, key: string) => {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new LogoError(`"${key}" must be text`);
  return value;
};
const optionalNames = (value: unknown, key: string, known?: readonly string[]) => {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string"))
    throw new LogoError(`"${key}" must be a list of names`);
  for (const entry of value as string[])
    if (known && !known.includes(entry))
      throw new LogoError(
        `"${key}" has no "${entry}"; there are ${known.join(", ")}.${nearest(entry, known)}`,
      );
  return value as string[];
};
/** An object some clients send as JSON text. */
const optionalObject = (value: unknown, key: string) => {
  const read: unknown = typeof value === "string" ? JSON.parse(value) : value;
  if (read === undefined) return undefined;
  if (typeof read !== "object" || read === null || Array.isArray(read))
    throw new LogoError(`"${key}" must be an object`);
  return read as Record<string, unknown>;
};

async function run(workspace: Workspace, tool: string, input: Arguments): Promise<Content> {
  const name = optionalText(input.name, "name") ?? "";
  const reference = async () => {
    const file = optionalText(input.file, "file");
    const svg =
      optionalText(input.svg, "svg") ?? (file ? await workspace.readText(file) : undefined);
    if (!svg) throw new LogoError('Give the reference as "file" or "svg"');
    return traceSvg(svg, typeof input.tolerance === "number" ? input.tolerance : undefined);
  };
  const language = () => {
    const value = optionalText(input.language, "language");
    if (value !== undefined && value !== "de" && value !== "en")
      throw new LogoError(`"language" is de or en, not "${value}"`);
    return value;
  };
  switch (tool) {
    case "draw": {
      const from = optionalText(input.from, "from");
      const logo = await workspace.draw({
        name,
        logo: optionalObject(input.logo, "logo"),
        change: optionalObject(input.change, "change"),
        ...(from ? { from } : {}),
      });
      const zoom = optionalObject(input.zoom, "zoom") as
        | { at: [number, number]; r: number }
        | undefined;
      return [
        image(
          await toPng(workSvg(logo, zoom && { at: { x: zoom.at[0], y: zoom.at[1] }, r: zoom.r })),
        ),
        text(facts(logo)),
      ];
    }
    case "sketch": {
      const given = optionalObject(input.logos, "logos");
      const names = given ? Object.keys(given) : optionalNames(input.names, "names");
      if (!names?.length)
        throw new LogoError('Give the ideas as "logos", or saved ones as "names"');
      const { logos, missing } = await gather(names, (entry) =>
        given ? workspace.draw({ name: entry, logo: given[entry] }) : workspace.load(entry),
      );
      return [
        image(await toPng(sketchSvg(logos))),
        text([...logos.map((entry, i) => `${i + 1} ${entry.name}`), ...missing].join("\n")),
      ];
    }
    case "sheet": {
      const names = optionalNames(input.names, "names") ?? (await workspace.names());
      if (!names.length) throw new LogoError("There is no logo yet");
      const { logos, missing } = await gather(names, (entry) => workspace.load(entry));
      const color = input.color === true;
      return [
        image(
          await toPng(input.word === true ? boardSvg(logos, color) : sheetSvg(logos, { color })),
        ),
        text(
          [
            ...logos.map(({ name: id, logo }) => `${id}: ${logo.spec.idea ?? logo.spec.title}`),
            ...missing,
          ].join("\n"),
        ),
      ];
    }
    case "read": {
      const fonts = optionalText(input.fonts, "fonts");
      if (fonts !== undefined) return [text(fontList(fonts))];
      if (!name) return [text((await workspace.names()).join("\n") || "No logos yet")];
      return [text(JSON.stringify(await workspace.read(name)))];
    }
    case "measure":
      return [text(describeTrace(await reference()))];
    case "compare": {
      const trace = await reference();
      let logo = await workspace.load(name);
      const said: string[] = [];
      if (input.tune) {
        const names = input.tune === true ? undefined : optionalNames(input.tune, "tune");
        const tuned = await tuneToReference(logo.spec, trace, names);
        logo = await workspace.draw({ name, logo: readSpec(tuned.spec) });
        said.push(
          `Tuned: mean distance ${show(tuned.before)} to ${show(tuned.after)}; let ${JSON.stringify(tuned.spec.let)}`,
        );
      }
      const comparison = compareWithTrace(logo, trace);
      return [
        image(await toPng(comparison.svg, 700)),
        text([...said, describeComparison(comparison)].join("\n")),
      ];
    }
    case "present": {
      const words = optionalObject(input.words, "words");
      checkWords(words);
      const { own, save } = await workspace.remember(
        name,
        "present",
        {
          look: optionalText(input.look, "look"),
          slides: optionalNames(input.slides, "slides", slideNames),
          client: optionalText(input.client, "client"),
          language: language(),
          accent: optionalText(input.accent, "accent"),
          words,
          font: optionalText(input.font, "font"),
        },
        optionalText(input.like, "like"),
      );
      const made = await present(workspace, name, await workspace.load(name), {
        look: optionalText(own.look, "look"),
        slides: optionalNames(own.slides, "slides", slideNames),
        client: optionalText(own.client, "client"),
        language: optionalText(own.language, "language"),
        accent: optionalText(own.accent, "accent"),
        words: optionalObject(own.words, "words"),
        font: optionalText(own.font, "font"),
        show: optionalText(input.show, "show"),
      });
      await save();
      return result(made);
    }
    case "mockups": {
      const texts = optionalObject(input.texts, "texts");
      optionalNames(texts && Object.keys(texts), "texts", textKeys);
      const {
        own,
        save,
        language: speaks,
      } = await workspace.remember(
        name,
        "mockups",
        {
          scenes: optionalNames(input.scenes, "scenes", mockupNames),
          base: optionalText(input.base, "base"),
          texts,
          language: language(),
        },
        optionalText(input.like, "like"),
      );
      const made = await mockups(workspace, name, await workspace.load(name), {
        scenes: optionalNames(own.scenes, "scenes", mockupNames),
        base: optionalText(own.base, "base"),
        texts: optionalObject(own.texts, "texts"),
        language: speaks,
        show: optionalText(input.show, "show"),
      });
      await save();
      return result(made);
    }
    default:
      return result(await exportKit(workspace, name, await workspace.load(name)));
  }
}

/** One idea that does not draw must not hide the others. */
async function gather(names: readonly string[], make: (name: string) => Promise<Logo>) {
  const logos: { name: string; logo: Logo }[] = [];
  const missing: string[] = [];
  for (const name of names)
    try {
      logos.push({ name, logo: await make(name) });
    } catch (error) {
      if (!(error instanceof LogoError)) throw error;
      missing.push(`${name} is not shown: ${error.message}`);
    }
  if (!logos.length) throw new LogoError(missing.join("\n"));
  return { logos, missing };
}

const result = ({ png, lines }: { png: Uint8Array; lines: readonly string[] }): Content => [
  image(png),
  text(lines.join("\n")),
];

export function facts(logo: Logo): string {
  const { lines, findings } = inspectLogo(logo);
  // The same finding in many places is one finding.
  const groups = new Map<string, { text: string; places: string[] }>();
  for (const { text: words, at } of findings) {
    const key = words.replace(/[\d.]+/g, "#");
    const group = groups.get(key) ?? { text: words, places: [] };
    if (at) group.places.push(`[${show(at.x)}, ${show(at.y)}]`);
    groups.set(key, group);
  }
  return [
    ...lines,
    ...[...groups.values()]
      .slice(0, 8)
      .map(
        ({ text: words, places }) =>
          `Check: ${words}${places.length ? ` at ${places.slice(0, 4).join(", ")}` : ""}${places.length > 4 ? ` and ${places.length - 4} more places` : ""}`,
      ),
    ...logo.notes.map((note) => `Note: ${note}`),
  ].join("\n");
}
