import type { Logo } from "./build";
import { escapeXml, placed } from "./picture";

type Entry = { readonly name: string; readonly logo: Logo };
const page = (w: number, h: number, cells: readonly string[]) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#fff"/>${cells.join("")}</svg>`;

/** Rough ideas as bare black marks of one visual size, with nothing but a number to say about them. */
export function sketchSvg(logos: readonly Entry[]): string {
  const columns = Math.min(6, Math.max(3, Math.ceil(Math.sqrt(logos.length * 1.5))));
  const w = 320;
  const cells = logos.map(({ logo }, i) => {
    const x = (i % columns) * w;
    const y = Math.floor(i / columns) * w;
    const wide = logo.box.maxX - logo.box.minX;
    const high = logo.box.maxY - logo.box.minY;
    // A long mark and a square one weigh the same when their areas match.
    const k = w * Math.min(0.58 / Math.max(wide, high), 0.5 / Math.sqrt(wide * high));
    const frame = {
      x: x + (w - wide * k) / 2,
      y: y + (w - high * k) / 2,
      w: wide * k,
      h: high * k,
    };
    return [
      `<rect x="${x}" y="${y}" width="${w}" height="${w}" fill="none" stroke="#e5e7eb"/>`,
      `<text x="${x + 18}" y="${y + 32}" font-family="Inter" font-size="19" fill="#6b7280">${i + 1}</text>`,
      placed(logo, frame, "#111111", { mono: "#111111", word: false }),
    ].join("");
  });
  return page(columns * w, Math.ceil(logos.length / columns) * w, cells);
}

/** The finalists with their names, as a client would compare them. */
export function boardSvg(logos: readonly Entry[], color: boolean): string {
  const w = 720;
  const h = 380;
  const cells = logos.map(({ name, logo }, i) => {
    const x = (i % 2) * w;
    const y = Math.floor(i / 2) * h;
    const all = color ? {} : { mono: "#111111" };
    const bare = { ...all, word: false };
    return [
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="#e5e7eb"/>`,
      `<text x="${x + 28}" y="${y + 36}" font-family="Inter" font-size="15" fill="#6b7280">${escapeXml(name)}</text>`,
      placed(logo, { x: x + 50, y: y + 85, w: 220, h: 220 }, "#111111", bare),
      placed(logo, { x: x + 350, y: y + 120, w: 320, h: 80 }, "#111111", all),
      placed(logo, { x: x + 350, y: y + 265, w: 32, h: 32 }, "#111111", bare),
      placed(logo, { x: x + 410, y: y + 273, w: 16, h: 16 }, "#111111", bare),
    ].join("");
  });
  return page(Math.min(2, logos.length) * w, Math.ceil(logos.length / 2) * h, cells);
}

/** Variants side by side: large, then small and reversed, so weak ones show at once. */
export function sheetSvg(logos: readonly Entry[], options: { color: boolean }): string {
  const columns = logos.length <= 4 ? Math.min(2, logos.length) : logos.length <= 9 ? 3 : 4;
  const w = 400;
  const h = 330;
  const rows = Math.ceil(logos.length / columns);
  const cells = logos.map(({ name, logo }, i) => {
    const x = (i % columns) * w;
    const y = Math.floor(i / columns) * h;
    const mono = options.color ? {} : { mono: "#111111" };
    const white = { ...(options.color ? { ground: "#111111" } : { mono: "#ffffff" }), word: false };
    return [
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#fff" stroke="#e5e7eb"/>`,
      placed(logo, { x: x + 60, y: y + 34, w: w - 120, h: 170 }, "#111111", {
        ...mono,
        word: false,
      }),
      `<text x="${x + 20}" y="${y + h - 38}" font-family="Inter" font-weight="600" font-size="15" fill="#111">${escapeXml(name)}</text>`,
      `<text x="${x + 20}" y="${y + h - 19}" font-family="Inter" font-size="11" fill="#6b7280">${escapeXml(clip(logo.spec.title, 30))}</text>`,
      placed(logo, { x: x + 216, y: y + h - 56, w: 32, h: 32 }, "#111111", {
        ...mono,
        word: false,
      }),
      placed(logo, { x: x + 268, y: y + h - 48, w: 16, h: 16 }, "#111111", {
        ...mono,
        word: false,
      }),
      `<rect x="${x + 312}" y="${y + h - 72}" width="64" height="56" rx="6" fill="#111"/>`,
      placed(logo, { x: x + 326, y: y + h - 62, w: 36, h: 36 }, "#ffffff", white),
    ].join("");
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${columns * w}" height="${rows * h}">${cells.join("")}</svg>`;
}
const clip = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;
