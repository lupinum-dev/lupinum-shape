/**
 * A reference image under the canvas: the logo being rebuilt. It belongs to
 * the viewer, not the project, so it lives in browser storage and never
 * exports.
 */
export type Reference = {
  readonly src: string;
  readonly name: string;
  /** Model position and size; SVG units map 1:1 to model units. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly opacity: number;
  /** Keep it visible behind the preview to compare the result. */
  readonly compare: boolean;
  /** Show its own colors instead of one tint, to see where colored parts meet. */
  readonly originalColors?: boolean;
};

const storageKey = "lupinum-studio:reference";

export function loadReference(): Reference | null {
  try {
    const raw = localStorage.getItem(storageKey);
    return raw ? (JSON.parse(raw) as Reference) : null;
  } catch {
    return null;
  }
}

export function saveReference(reference: Reference | null): boolean {
  try {
    if (reference) localStorage.setItem(storageKey, JSON.stringify(reference));
    else localStorage.removeItem(storageKey);
    return true;
  } catch {
    // Large images can exceed storage; the reference still works for this session.
    return false;
  }
}

function readAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    // readAsDataURL always yields a string.
    reader.onload = () =>
      typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Unreadable"));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/**
 * How many different colours an SVG paints with. A reference with several is
 * shown in its own colours, so a designer sees where coloured parts meet.
 */
export function paintCount(svg: string) {
  const colors = svg.matchAll(
    /(?:fill|stop-color|stroke)\s*[=:]\s*["']?\s*(#[0-9a-f]{3,8}|rgba?\([^)]*\))/gi,
  );
  return new Set([...colors].map((match) => match[1]!.toLowerCase())).size;
}

/** Reads an SVG (sized by its viewBox) or a raster image (sized in pixels). */
export async function readReferenceFile(file: File): Promise<Reference | null> {
  const base = { compare: false, name: file.name, opacity: 0.35 };
  if (file.type === "image/svg+xml" || file.name.toLowerCase().endsWith(".svg")) {
    const text = await file.text();
    const svg = new DOMParser().parseFromString(text, "image/svg+xml").documentElement;
    if (svg.nodeName.toLowerCase() !== "svg") return null;
    const box = (svg.getAttribute("viewBox") ?? "")
      .split(/[\s,]+/)
      .map(Number)
      .filter(Number.isFinite);
    const width = box[2] ?? Number.parseFloat(svg.getAttribute("width") ?? "");
    const height = box[3] ?? Number.parseFloat(svg.getAttribute("height") ?? "");
    if (!(width > 0) || !(height > 0)) return null;
    const src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(text)))}`;
    return {
      ...base,
      height,
      originalColors: paintCount(text) > 1,
      src,
      width,
      x: box[0] ?? 0,
      y: box[1] ?? 0,
    };
  }
  if (!file.type.startsWith("image/")) return null;
  const src = await readAsDataUrl(file);
  const image = new Image();
  image.src = src;
  await image.decode();
  return { ...base, height: image.naturalHeight, src, width: image.naturalWidth, x: 0, y: 0 };
}
