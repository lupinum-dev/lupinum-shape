import { Resvg, type ResvgRenderOptions } from "@resvg/resvg-js";

// Covers any picture and paints nothing.
const cover = '<path d="M-1e5 -1e5H1e5V1e5H-1e5Z" fill="#000" fill-opacity="0" stroke="none"/>';

/**
 * The renderer aborts the whole process when something with its own layer (opacity, a clip path)
 * lies outside the picture. Shapes therefore carry their opacity in their paint, and groups get a part
 * that always touches the picture.
 */
const keepInPicture = (svg: string) =>
  svg
    .replace(/<(path|circle|ellipse|rect|line|polygon|polyline|text)\b[^>]*>/g, (tag) =>
      /\s(?:fill|stroke)-opacity=/.test(tag)
        ? tag
        : tag.replace(/\sopacity=("[^"]*"|'[^']*')/, " fill-opacity=$1 stroke-opacity=$1"),
    )
    .replace(/<g\b[^>]*\s(?:opacity|clip-path|mask)=[^>]*[^/]>/g, (tag) => tag + cover);

/** The one way to the renderer. */
export const pictureOf = (svg: string, options?: ResvgRenderOptions) =>
  new Resvg(keepInPicture(svg), options);
