import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { create, type Font, type FontCollection } from "fontkit";
import { untangle } from "./untangle";
import { fontCatalog, resolveFontFace } from "@lupinum/shape/export";
import { LogoError, nearest } from "./errors";
import { contains, sample, signedArea, type Loop, type Piece, type Point } from "./outline";
import { quadratic } from "./svgPath";

/** Open-licence families that ship with Shape; safe for logos and for files we hand over. */
const bundled = [...new Set(fontCatalog.map((face) => face.family))];

const systemFolders = [
  path.join(homedir(), "Library/Fonts"),
  "/Library/Fonts",
  "/System/Library/Fonts",
  "/System/Library/Fonts/Supplemental",
  "/usr/share/fonts",
];
const fontFile = /\.(ttf|otf|ttc|woff2?)$/i;

export type LoadedFont = {
  readonly font: Font;
  readonly family: string;
  /** Licence for logo use is known. */
  readonly open: boolean;
};

const loaded = new Map<string, LoadedFont>();
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

export async function loadFont(
  name: string,
  weight: number,
  italic: boolean,
  where: string,
): Promise<LoadedFont> {
  const key = `${name}|${weight}|${italic}`;
  const known = loaded.get(key);
  if (known) return known;
  const result = (await loadBundled(name, weight, italic)) ?? loadInstalled(name, weight, italic);
  if (!result) {
    const installed = installedFiles().map((file) => path.basename(file).replace(fontFile, ""));
    throw new LogoError(
      `${where}: no font "${name}". Bundled: ${bundled.join(", ")}. Or name an installed family or a font file.${nearest(name, [...bundled, ...installed])}`,
    );
  }
  loaded.set(key, result);
  return result;
}

async function loadBundled(name: string, weight: number, italic: boolean) {
  const family = bundled.find((candidate) => slug(candidate) === slug(name));
  if (!family) return null;
  const face = resolveFontFace({ family, weight, style: italic ? "italic" : "normal" });
  if (!face) return null;
  const { default: base64 } = await face.load();
  return { font: single(create(Buffer.from(base64, "base64"))), family, open: true };
}

let files: string[] | null = null;
function installedFiles() {
  files ??= systemFolders
    .filter((folder) => existsSync(folder))
    .flatMap((folder) =>
      readdirSync(folder, { recursive: true, encoding: "utf8" })
        .filter((file) => fontFile.test(file))
        .map((file) => path.join(folder, file)),
    );
  return files;
}

/** Families by file name: enough to choose one and to load it by that name. */
export function fontList(part: string): string {
  const names = installedFiles().map((file) =>
    path
      .basename(file)
      .replace(fontFile, "")
      .replace(/[-_ ]?(\[.*\]|variablefont.*)$/i, "")
      .replace(
        /[-_ ]?((extra|ultra|semi|demi)?-?(thin|hairline|light|bold|black|heavy)|regular|medium|roman|book|italic|oblique|it)+$/i,
        "",
      )
      .replace(/([a-z])([A-Z])/g, "$1 $2"),
  );
  const trial = (name: string) => /trial|demo/i.test(name);
  const installed = names.filter((name) => !bundled.includes(name));
  const matching = (list: readonly string[]) =>
    [...new Set(list)]
      .filter((name) => slug(name).includes(slug(part)))
      .sort((a, b) => a.localeCompare(b))
      .join(", ") || "none";
  return `Bundled, free for logos and slides: ${matching(bundled)}\nInstalled, check the licence: ${matching(installed.filter((name) => !trial(name)))}\nTrial versions, for drafts only: ${matching(installed.filter(trial))}`;
}

const weightNames: readonly (readonly [RegExp, number])[] = [
  [/thin|hairline/i, 100],
  [/extra-?light|ultra-?light/i, 200],
  [/semi-?bold|demi/i, 600],
  [/extra-?bold|ultra-?bold/i, 800],
  [/light/i, 300],
  [/medium/i, 500],
  [/bold/i, 700],
  [/black|heavy/i, 900],
];

function loadInstalled(name: string, weight: number, italic: boolean): LoadedFont | null {
  if (path.isAbsolute(name) && existsSync(name)) {
    const font = pick(create(readFileSync(name)), weight, italic);
    return { font, family: font.familyName ?? name, open: false };
  }
  const matches = installedFiles()
    .map((file) => {
      const base = path.basename(file).replace(fontFile, "");
      const rest = slug(base).startsWith(slug(name)) ? slug(base).slice(slug(name).length) : null;
      if (rest === null) return null;
      const own = weightNames.find(([pattern]) => pattern.test(rest))?.[1] ?? 400;
      const slanted = /italic|oblique/.test(rest);
      const extra = rest.replace(
        /italic|oblique|regular|variable(font)?|roman|book|thin|extra|ultra|semi|demi|light|medium|bold|black|heavy|wght|opsz|vf/g,
        "",
      ).length;
      return {
        file,
        score: Math.abs(own - weight) + (slanted === italic ? 0 : 1000) + extra * 200,
      };
    })
    .filter((match) => match !== null)
    .sort((a, b) => a.score - b.score || a.file.localeCompare(b.file));
  const file = matches[0]?.file;
  if (!file) return null;
  const font = pick(create(readFileSync(file)), weight, italic);
  return { font, family: font.familyName ?? name, open: false };
}

function single(font: Font | FontCollection): Font {
  return "fonts" in font ? font.fonts[0]! : font;
}

/** The right cut: a member of a collection, or the weight axis of a variable font. */
function pick(file: Font | FontCollection, weight: number, italic: boolean): Font {
  if ("fonts" in file) {
    const score = (font: Font) => {
      const style = font.subfamilyName ?? "";
      const own = weightNames.find(([pattern]) => pattern.test(style))?.[1] ?? 400;
      return Math.abs(own - weight) + (/italic|oblique/i.test(style) === italic ? 0 : 1000);
    };
    return [...file.fonts].sort((a, b) => score(a) - score(b))[0]!;
  }
  const axis = file.variationAxes?.wght;
  if (!axis) return file;
  return file.getVariation({ wght: Math.max(axis.min, Math.min(axis.max, weight)) });
}

export type Glyph = {
  readonly text: string;
  readonly loops: readonly { readonly loop: Loop; readonly inside: number | null }[];
};
export type SetText = {
  readonly glyphs: readonly Glyph[];
  readonly width: number;
  readonly capHeight: number;
  readonly xHeight: number;
};

/**
 * The characters a font cannot draw. Trial fonts lack some, or draw an accented letter exactly like
 * the plain one, so that "Ü" prints as "U".
 */
export const missingIn = ({ font }: LoadedFont, text: string) => {
  const drawing = (c: string) => JSON.stringify(font.layout(c).glyphs[0]?.path.commands);
  return [...new Set(Array.from(text.normalize("NFC")))].filter((c) => {
    if (/\s/.test(c)) return false;
    if (!font.hasGlyphForCodePoint(c.codePointAt(0)!)) return true;
    const plain = c.normalize("NFD")[0]!;
    return plain !== c && drawing(plain) === drawing(c);
  });
};

/** Words as outlines, baseline at y = 0, starting at x = 0. `tracking` is thousandths of an em. */
export function setText(face: LoadedFont, text: string, size: number, tracking: number): SetText {
  const { font, family } = face;
  const missing = missingIn(face, text);
  if (missing.length)
    throw new LogoError(
      `"${family}" has no ${missing.join(" ")} for "${text}"; choose another font`,
    );
  const k = size / font.unitsPerEm;
  const run = font.layout(text);
  let x = 0;
  const glyphs = run.glyphs.map((glyph, index): Glyph => {
    const place = run.positions[index]!;
    const at = (gx: number, gy: number): Point => ({
      x: x + (gx + place.xOffset) * k,
      y: -(gy + place.yOffset) * k,
    });
    const loops = nested(letterLoops(glyph).map((loop) => onSheet(loop, at)));
    x += place.xAdvance * k + (tracking / 1000) * size;
    return { text: String.fromCodePoint(...glyph.codePoints), loops };
  });
  return {
    glyphs,
    width: x - (tracking / 1000) * size,
    capHeight: (font.capHeight || font.ascent * 0.7) * k,
    xHeight: (font.xHeight || font.ascent * 0.5) * k,
  };
}

type Command = { readonly command: string; readonly args: readonly number[] };

function glyphLoops(commands: readonly Command[]): Loop[] {
  const loops: Loop[] = [];
  let pieces: Piece[] = [];
  let here: Point = { x: 0, y: 0 };
  let first = here;
  const same = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-6;
  const close = () => {
    if (!pieces.length) return;
    if (!same(here, first)) pieces.push({ kind: "line", a: here, b: first });
    loops.push({ kind: "pieces", pieces });
    pieces = [];
  };
  for (const { command, args } of commands) {
    const p = (i: number): Point => ({ x: args[i]!, y: args[i + 1]! });
    if (command === "moveTo") {
      close();
      here = p(0);
      first = here;
    } else if (command === "lineTo") {
      const b = p(0);
      if (!same(here, b)) pieces.push({ kind: "line", a: here, b });
      here = b;
    } else if (command === "quadraticCurveTo") {
      const b = p(2);
      if (!same(here, b)) pieces.push(quadratic(here, p(0), b));
      here = b;
    } else if (command === "bezierCurveTo") {
      const b = p(4);
      if (!same(here, b)) pieces.push({ kind: "cubic", a: here, c1: p(0), c2: p(2), b });
      here = b;
    } else close();
  }
  close();
  return loops;
}

const clean = new WeakMap<object, readonly Loop[]>();
/** The outline of a letter in font units, without overlaps. */
function letterLoops(glyph: { readonly path: { readonly commands: readonly Command[] } }) {
  const known = clean.get(glyph);
  if (known) return known;
  // Cuts can leave edges with no length, even whole loops of them; they are no part of a letter.
  const seen = (piece: Piece) =>
    piece.kind === "arc" ||
    [piece.b, ...(piece.kind === "cubic" ? [piece.c1, piece.c2] : [])].some(
      (p) => Math.hypot(p.x - piece.a.x, p.y - piece.a.y) > 0.01,
    );
  const loops = untangle(glyphLoops(glyph.path.commands)).flatMap((loop): Loop[] => {
    if (loop.kind !== "pieces") return [loop];
    const pieces = loop.pieces.filter(seen);
    return pieces.length ? [{ kind: "pieces", pieces }] : [];
  });
  clean.set(glyph, loops);
  return loops;
}

function onSheet(loop: Loop, at: (x: number, y: number) => Point): Loop {
  if (loop.kind !== "pieces") return loop;
  const p = (point: Point) => at(point.x, point.y);
  return {
    kind: "pieces",
    pieces: loop.pieces.map((piece) =>
      piece.kind === "line"
        ? { kind: "line", a: p(piece.a), b: p(piece.b) }
        : piece.kind === "cubic"
          ? { kind: "cubic", a: p(piece.a), c1: p(piece.c1), c2: p(piece.c2), b: p(piece.b) }
          : piece,
    ),
  };
}

function nested(loops: readonly Loop[]) {
  // A counter lies inside another loop and runs the other way; an overlap runs the same way.
  const points = loops.map((loop) => sample(loop, 8));
  const areas = points.map(signedArea);
  return loops.map((loop, i) => {
    let inside: number | null = null;
    points.forEach((outer, j) => {
      if (i === j || Math.sign(areas[i]!) === Math.sign(areas[j]!)) return;
      if (Math.abs(areas[j]!) <= Math.abs(areas[i]!) || !contains(outer, points[i]![0]!)) return;
      if (inside === null || Math.abs(areas[j]!) < Math.abs(areas[inside]!)) inside = j;
    });
    return { loop, inside };
  });
}

/** Bundled faces as files, for the PNG renderer, which reads no embedded web fonts. */
export async function rendererFonts(): Promise<string[]> {
  const folder = path.join(tmpdir(), "lupinum-shape-fonts-2");
  mkdirSync(folder, { recursive: true });
  const { decompress } = await import("wawoff2");
  const files: string[] = [];
  // One after the other: the decoder keeps one buffer for all calls.
  for (const face of fontCatalog) {
    const file = path.join(folder, `${slug(face.family)}-${face.weight}-${face.style}.ttf`);
    if (!existsSync(file)) {
      const { default: base64 } = await face.load();
      writeFileSync(file, await decompress(Buffer.from(base64, "base64")));
    }
    files.push(file);
  }
  return files;
}
