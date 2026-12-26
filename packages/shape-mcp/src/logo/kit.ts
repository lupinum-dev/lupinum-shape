import { buildLogo, type Logo } from "./build";
import type { Box } from "./bounds";
import { luminance } from "./color";
import { readsInColour, fullBox, markSvg, num, placed, toPng } from "./picture";
import { mainColour, overview } from "./present";
import type { Workspace } from "./workspace";

/** The same mark and word arranged the other way, with the word sized for that place. */
const turnedLockup = ({ spec, box, word: own }: Logo) => {
  const { height: _height, gap: _gap, align: _align, ...word } = spec.word!;
  if (word.place === "below") return buildLogo({ ...spec, word: { ...word, place: "right" } });
  // Below the mark, the name is a third wider than the mark.
  const high = box.maxY - box.minY;
  const wide = (own!.box.maxX - own!.box.minX) / own!.capHeight;
  const cap = Math.min(0.42 * high, Math.max(0.24 * high, (1.35 * (box.maxX - box.minX)) / wide));
  return buildLogo({ ...spec, word: { ...word, place: "below", height: cap } });
};

/** Everything a client needs to use the logo, in folders that say what is inside. */
export async function exportKit(workspace: Workspace, name: string, logo: Logo) {
  // A change of the name or its place must not leave an older logo among the files.
  for (const folder of ["mark", "wordmark", "lockup", "icon"])
    await workspace.clear(
      name,
      `kit/${folder}`,
      /^(mark|wordmark|lockup|app-icon|favicon)(-[a-z]+)*(-\d+)?\.(svg|png)$/,
    );
  const files: string[] = [];
  const base = mainColour(logo) ?? "#111111";
  const on = luminance(base) > 0.4 ? "#111111" : "#ffffff";
  const save = async (path: string, svg: string, widths: readonly number[]) => {
    files.push(await workspace.write(name, `kit/${path}.svg`, svg));
    for (const width of widths)
      files.push(await workspace.write(name, `kit/${path}-${width}.png`, await toPng(svg, width)));
  };
  const inks = [
    { id: "colour", ink: "#111111" },
    { id: "black", ink: "#000000", mono: "#000000" },
    { id: "white", ink: "#ffffff", mono: "#ffffff" },
    // The accent stays in colour on dark grounds, where the mark allows it.
    ...(readsInColour(logo, "#111111")
      ? [{ id: "colour-on-dark", ink: "#ffffff", ground: "#111111" }]
      : []),
  ];
  const other = logo.word?.place === "below" ? "row" : "stacked";
  const turned = logo.word && (await turnedLockup(logo));
  for (const { id, ink, ...paint } of inks) {
    await save(
      `mark/mark-${id}`,
      page(logo.box, markSvg(logo, ink, { ...paint, word: false })),
      [512, 2048],
    );
    if (logo.word) {
      await save(
        `wordmark/wordmark-${id}`,
        page(logo.word.box, markSvg(logo, ink, { ...paint, mark: false })),
        [1024, 3000],
      );
      await save(
        `lockup/lockup-${id}`,
        page(fullBox(logo), markSvg(logo, ink, paint)),
        [1024, 3000],
      );
      await save(
        `lockup/lockup-${other}-${id}`,
        page(fullBox(turned!), markSvg(turned!, ink, paint)),
        [1024, 3000],
      );
    }
  }
  if (logo.small)
    for (const { id, ink, ...paint } of inks)
      await save(
        `mark/mark-small-${id}`,
        page(logo.small.box, markSvg(logo.small, ink, { ...paint, word: false })),
        [16, 32, 64],
      );
  const icon = (size: number, round: number, share: number, mark = logo) => {
    const inset = (size * (1 - share)) / 2;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" rx="${size * round}" fill="${base}"/>${placed(mark, { x: inset, y: inset, w: size * share, h: size * share }, on, { ...(luminance(base) < 0.4 ? { ground: base } : { mono: on }), word: false })}</svg>`;
  };
  // Stores round the corners themselves; the square file is what they ask for.
  await save("icon/app-icon", icon(1024, 0, 0.58), [1024, 512, 180]);
  // Three quarters: 12 of 16 px and 24 of 32 px, so a mark drawn on that grid stays sharp.
  await save("icon/favicon", icon(64, 0.2, 0.75, logo.small), [32, 16]);
  const project = await workspace.writeProject(name, logo.document);
  files.push(project.path);
  const card = (svg: string, fill: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="${fill}"/>${svg}</svg>`;
  const frame = { x: 110, y: 100, w: 380, h: 200 };
  const pages = [
    card(placed(logo, frame, "#111111"), "#ffffff"),
    ...(turned ? [card(placed(turned, frame, "#111111"), "#ffffff")] : []),
    card(placed(logo, frame, "#000000", { mono: "#000000" }), "#ffffff"),
    card(placed(logo, frame, "#ffffff", { mono: "#ffffff" }), "#111111"),
    card(
      `<g transform="translate(200 100) scale(0.1953125)">${icon(1024, 0.22, 0.58)}</g>`,
      "#eceef1",
    ),
  ];
  return {
    png: await overview(pages, pages.length, 2 / 3),
    lines: [
      `${files.length} files in ${name}/; every SVG also as PNG in the usual sizes`,
      ...files.filter((file) => /\.svg$|json$/.test(file)),
      ...(project.current
        ? []
        : ["Check: the slides show an earlier version of this logo; call present again"]),
      ...logo.notes.map((note) => `Note: ${note}`),
    ],
  };
}

function page(box: Box, content: string) {
  const w = box.maxX - box.minX;
  const h = box.maxY - box.minY;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${num(box.minX)} ${num(box.minY)} ${num(w)} ${num(h)}" width="${num(w)}" height="${num(h)}">${content}</svg>`;
}
