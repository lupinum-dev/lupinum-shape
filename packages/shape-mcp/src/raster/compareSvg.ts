import { pictureOf } from "./rasterize";

/**
 * Compare two drawings of one mark in the same coordinates (an imported SVG and its export):
 * both are rendered into the union of their view boxes, with no cropping or resampling, and a
 * pixel counts as ink by its coverage, so white marks count too. Use `compareSvg` when the two
 * marks were drawn in different coordinates.
 */
export function compareSvgSameFrame(
  a: string,
  b: string,
  size = 1024,
): { iou: number; colourIou: number } {
  const boxA = viewBoxOf(a);
  const boxB = viewBoxOf(b);
  const box = {
    minX: Math.min(boxA.minX, boxB.minX),
    minY: Math.min(boxA.minY, boxB.minY),
    maxX: Math.max(boxA.minX + boxA.width, boxB.minX + boxB.width),
    maxY: Math.max(boxA.minY + boxA.height, boxB.minY + boxB.height),
  };
  const render = (svg: string) =>
    straightRgba(
      pictureOf(reframe(svg, box), {
        fitTo: { mode: "width", value: size },
        font: { loadSystemFonts: false },
      }).render().pixels,
    );
  const first = render(a);
  const second = render(b);
  let both = 0,
    either = 0,
    colourMatch = 0;
  for (let offset = 0; offset < first.length; offset += 4) {
    const inA = first[offset + 3]! > 127,
      inB = second[offset + 3]! > 127;
    if (inA || inB) either++;
    if (inA && inB) {
      both++;
      if (
        Math.hypot(
          first[offset]! - second[offset]!,
          first[offset + 1]! - second[offset + 1]!,
          first[offset + 2]! - second[offset + 2]!,
        ) < 48
      )
        colourMatch++;
    }
  }
  if (!either) throw new Error("Image is empty");
  return { iou: both / either, colourIou: colourMatch / either };
}

function viewBoxOf(svg: string) {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? "";
  const values = /\bviewBox\s*=\s*["']([^"']+)["']/i
    .exec(root)?.[1]
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (values?.length === 4 && values.every(Number.isFinite) && values[2]! > 0 && values[3]! > 0)
    return { minX: values[0]!, minY: values[1]!, width: values[2]!, height: values[3]! };
  const length = (name: string) =>
    Number.parseFloat(new RegExp(`\\b${name}\\s*=\\s*["']([\\d.]+)`, "i").exec(root)?.[1] ?? "");
  const width = length("width");
  const height = length("height");
  if (width > 0 && height > 0) return { minX: 0, minY: 0, width, height };
  throw new Error("SVG has no view box or size to compare in");
}

/** The same SVG with its root showing exactly `box`, at the box's own aspect. */
function reframe(svg: string, box: { minX: number; minY: number; maxX: number; maxY: number }) {
  const width = box.maxX - box.minX;
  const height = box.maxY - box.minY;
  return svg.replace(/<svg\b[^>]*>/i, (root) => {
    const kept = root
      .replace(/\s(viewBox|width|height|preserveAspectRatio|x|y)\s*=\s*("[^"]*"|'[^']*')/gi, "")
      .replace(/\s*\/?>$/, "");
    return `${kept} viewBox="${box.minX} ${box.minY} ${width} ${height}" width="${width}" height="${height}" preserveAspectRatio="none">`;
  });
}

/** Compare independently cropped, aspect-preserving marks on a white page. */
export function compareSvg(a: string, b: string, size = 512): { iou: number; colourIou: number } {
  if (!Number.isInteger(size) || size <= 20)
    throw new Error("Comparison size must be an integer greater than 20");
  const first = normalize(a, size),
    second = normalize(b, size);
  let both = 0,
    either = 0,
    colourMatch = 0;
  for (let offset = 0; offset < first.length; offset += 4) {
    const inA = ink(first, offset),
      inB = ink(second, offset);
    if (inA || inB) either++;
    if (inA && inB) {
      both++;
      if (
        Math.hypot(
          first[offset]! - second[offset]!,
          first[offset + 1]! - second[offset + 1]!,
          first[offset + 2]! - second[offset + 2]!,
        ) < 48
      )
        colourMatch++;
    }
  }
  return { iou: either ? both / either : 0, colourIou: either ? colourMatch / either : 0 };
}

function ink(pixels: Uint8Array, offset: number) {
  return (
    pixels[offset + 3]! > 127 &&
    !(pixels[offset]! > 240 && pixels[offset + 1]! > 240 && pixels[offset + 2]! > 240)
  );
}
function normalize(svg: string, size: number) {
  const initial = pictureOf(svg, { font: { loadSystemFonts: false } });
  const large = pictureOf(svg, {
    fitTo: { mode: "zoom", value: 2000 / Math.max(initial.width, initial.height) },
    font: { loadSystemFonts: false },
  }).render();
  const { width, height } = large;
  const pixels = straightRgba(large.pixels);
  let minX = width,
    minY = height,
    maxX = -1,
    maxY = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (ink(pixels, (y * width + x) * 4)) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
  if (maxX < 0) throw new Error("Image is empty");
  const boxWidth = maxX - minX + 1,
    boxHeight = maxY - minY + 1;
  const scale = (size - 20) / Math.max(boxWidth, boxHeight);
  const x = (size - boxWidth * scale) / 2 - minX * scale;
  const y = (size - boxHeight * scale) / 2 - minY * scale;
  const png = large.asPng().toString("base64");
  const normalized = pictureOf(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><image href="data:image/png;base64,${png}" x="${x}" y="${y}" width="${width * scale}" height="${height * scale}"/></svg>`,
    { font: { loadSystemFonts: false } },
  ).render().pixels;
  return straightRgba(normalized);
}

// resvg exposes premultiplied RGBA; browser canvas getImageData (the scoring reference)
// uses straight RGB. Undo premultiplication before identifying white or comparing colours.
function straightRgba(pixels: Uint8Array) {
  const result = new Uint8Array(pixels.length);
  for (let offset = 0; offset < pixels.length; offset += 4) {
    const alpha = pixels[offset + 3]!;
    result[offset + 3] = alpha;
    for (let channel = 0; channel < 3; channel++)
      result[offset + channel] = alpha
        ? Math.min(255, Math.round((pixels[offset + channel]! * 255) / alpha))
        : 0;
  }
  return result;
}

/** Both grey, reference only magenta, current mark only cyan, on the scoring frame. */
export function referenceDiffPng(reference: string, mark: string, size = 512) {
  const first = normalize(reference, size),
    second = normalize(mark, size);
  const rows: string[] = [];
  for (let y = 0; y < size; y++) {
    let start = 0;
    let previous = "";
    for (let x = 0; x <= size; x++) {
      const offset = (y * size + x) * 4;
      const a = x < size && ink(first, offset),
        b = x < size && ink(second, offset);
      const color = a && b ? "#888888" : a ? "#ff00ff" : b ? "#00ffff" : "";
      if (color !== previous || x === size) {
        if (previous)
          rows.push(
            `<rect x="${start}" y="${y}" width="${x - start}" height="1" fill="${previous}"/>`,
          );
        start = x;
        previous = color;
      }
    }
  }
  return pictureOf(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="100%" height="100%" fill="white"/>${rows.join("")}</svg>`,
  )
    .render()
    .asPng();
}
