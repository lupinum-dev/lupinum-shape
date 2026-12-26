import { renderPng } from "../state/files";
import type { ZipEntry } from "./zip";

/** What a delivery can hold; each is one choice in the Deliver dialog. */
export type DeliverChoice = "svg" | "png" | "favicon" | "variants" | "slides" | "project";

export type DeliverInput = {
  readonly slug: string;
  /** The mark as it exports: shapes and strokes, no construction. */
  readonly markSvg: string;
  /** The slides, named inside their own folder; made only when they are chosen. */
  readonly slides: () => Promise<readonly ZipEntry[]>;
  readonly projectJson: string;
};

/** Longest side of each PNG, in pixels. */
export const pngSizes = [512, 256, 128];

/** One-colour versions: black for light pages, white for dark ones. */
const variants: [string, string][] = [
  ["black", "#000000"],
  ["white", "#ffffff"],
];

/** The browser tab, the iPhone home screen, and app stores and manifests. */
const icons: [string, number][] = [
  ["favicon-32.png", 32],
  ["apple-touch-icon.png", 180],
  ["icon-512.png", 512],
];

/** The files of a delivery, named the way a brand folder is: `mark/`, `png/`, `favicon/`, `slides/`. */
export async function deliverables(
  input: DeliverInput,
  choices: ReadonlySet<DeliverChoice>,
): Promise<ZipEntry[]> {
  const text = (value: string) => new TextEncoder().encode(value);
  const bytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
  const { slug, markSvg } = input;
  const [width, height] = viewBoxSize(markSvg);
  const files: ZipEntry[] = [];
  if (choices.has("svg")) files.push({ name: `${slug}/${slug}.svg`, data: text(markSvg) });
  if (choices.has("variants"))
    for (const [name, colour] of variants)
      files.push({ name: `${slug}/${slug}-${name}.svg`, data: text(monochrome(markSvg, colour)) });
  if (choices.has("png"))
    for (const size of pngSizes) {
      const scale = size / Math.max(width, height);
      files.push({
        name: `${slug}/png/${slug}-${size}.png`,
        data: await bytes(await renderPng(markSvg, width * scale, height * scale)),
      });
    }
  if (choices.has("favicon")) {
    const square = squared(markSvg, width, height);
    files.push({ name: `${slug}/favicon/favicon.svg`, data: text(square) });
    for (const [name, size] of icons)
      files.push({
        name: `${slug}/favicon/${name}`,
        data: await bytes(await renderPng(square, size, size)),
      });
  }
  if (choices.has("slides"))
    for (const slide of await input.slides())
      files.push({ ...slide, name: `${slug}/slides/${slide.name}` });
  if (choices.has("project"))
    files.push({ name: `${slug}/${slug}.lshape.json`, data: text(input.projectJson) });
  return files;
}

/** Every paint becomes one colour: the mark in black for light pages, white for dark ones. */
export function monochrome(svg: string, colour: string) {
  return svg
    .replace(/\b(fill|stroke|stop-color)="(?!none")[^"]*"/g, `$1="${colour}"`)
    .replace(/\b(fill|stroke):\s*(?!none\b)[^;"]+/g, `$1:${colour}`);
}

/** The mark centred on a square with a small margin, as icons need. */
function squared(svg: string, width: number, height: number) {
  const side = Math.max(width, height) * 1.12;
  const [minX, minY] = viewBoxOrigin(svg);
  const x = minX - (side - width) / 2;
  const y = minY - (side - height) / 2;
  // Only the root's own size: a shape may carry a width or a stroke-width of its own.
  return svg.replace(/<svg\b[^>]*>/, (root) =>
    root
      .replace(/\sviewBox="[^"]*"/, ` viewBox="${x} ${y} ${side} ${side}"`)
      .replace(/\swidth="[^"]*"/, ` width="${side}"`)
      .replace(/\sheight="[^"]*"/, ` height="${side}"`),
  );
}

function viewBoxNumbers(svg: string) {
  const match = svg.match(/viewBox="([^"]+)"/);
  const numbers = (match?.[1] ?? "0 0 100 100").split(/[\s,]+/).map(Number);
  return numbers.length === 4 && numbers.every(Number.isFinite) ? numbers : [0, 0, 100, 100];
}

function viewBoxSize(svg: string): [number, number] {
  const [, , width = 100, height = 100] = viewBoxNumbers(svg);
  return [width || 1, height || 1];
}

function viewBoxOrigin(svg: string): [number, number] {
  const [x = 0, y = 0] = viewBoxNumbers(svg);
  return [x, y];
}
