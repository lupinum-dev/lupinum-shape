/**
 * How well the mark covers its reference: both are drawn
 * large, cropped to what is painted, and fitted into the same square, so only shape counts, not
 * where the mark sits. White counts as background. Returns the overlap (IoU) from 0 to 1.
 */
export async function fitScore(markSvg: string, referenceSrc: string, size = 240): Promise<number> {
  const [mark, reference] = await Promise.all([
    painted(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(markSvg)}`, size),
    painted(referenceSrc, size),
  ]);
  let both = 0;
  let either = 0;
  for (let index = 0; index < mark.length; index += 1) {
    if (mark[index] && reference[index]) both += 1;
    if (mark[index] || reference[index]) either += 1;
  }
  return either ? both / either : 0;
}

/** Which pixels of a square of `size` are painted, after cropping the image to its ink. */
async function painted(src: string, size: number): Promise<boolean[]> {
  const image = await load(src);
  const large = 1200;
  const ratio = (image.naturalWidth || 1) / (image.naturalHeight || 1);
  const width = ratio >= 1 ? large : Math.round(large * ratio);
  const height = ratio >= 1 ? Math.round(large / ratio) : large;
  const big = context(width, height);
  big.drawImage(image, 0, 0, width, height);
  const pixels = big.getImageData(0, 0, width, height).data;
  const ink = (offset: number) =>
    pixels[offset + 3]! > 127 &&
    !(pixels[offset]! > 240 && pixels[offset + 1]! > 240 && pixels[offset + 2]! > 240);
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1)
      if (ink((y * width + x) * 4)) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
  if (maxX < 0) return Array.from({ length: size * size }, () => false);
  const boxWidth = maxX - minX + 1;
  const boxHeight = maxY - minY + 1;
  const scale = (size - 8) / Math.max(boxWidth, boxHeight);
  const small = context(size, size);
  small.drawImage(
    big.canvas,
    minX,
    minY,
    boxWidth,
    boxHeight,
    (size - boxWidth * scale) / 2,
    (size - boxHeight * scale) / 2,
    boxWidth * scale,
    boxHeight * scale,
  );
  const out = small.getImageData(0, 0, size, size).data;
  return Array.from(
    { length: size * size },
    (_, index) =>
      out[index * 4 + 3]! > 127 &&
      !(out[index * 4]! > 240 && out[index * 4 + 1]! > 240 && out[index * 4 + 2]! > 240),
  );
}

function load(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The image could not be read"));
    image.src = src;
  });
}

function context(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const result = canvas.getContext("2d", { willReadFrequently: true });
  if (!result) throw new Error("No 2D canvas");
  return result;
}
