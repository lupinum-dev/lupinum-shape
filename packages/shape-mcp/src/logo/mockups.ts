import { embedSlideFonts } from "@lupinum/shape/export";
import type { Logo } from "./build";
import { readColor } from "./build";
import { LogoError } from "./errors";
import { loadFont, missingIn, setText } from "./fonts";
import { writePath } from "./svgPath";
import { escapeXml, fullBox, num, placed, toPng, type Frame } from "./picture";
import { luminance, mixed } from "./color";
import { mainColour, overview } from "./present";
import type { Workspace } from "./workspace";

export const mockupNames = [
  "cards",
  "letterhead",
  "app",
  "website",
  "sign",
  "van",
  "poster",
  "tote",
  "social",
  "plate",
  "report",
  "site",
  "package",
] as const;
type MockupName = (typeof mockupNames)[number];

/** Words a client would take for real; the result names those still invented. */
const invented = ["person", "role", "address", "phone", "web", "claim"];
export const textKeys = [...invented, "menu", "report"];

const W = 1600;
const H = 1000;

type Kit = {
  readonly logo: Logo;
  readonly base: string;
  /** Ink that reads on the base colour. */
  readonly on: string;
  readonly tint: string;
  /** The word on an object, in the language of the client. */
  readonly t: (german: string, english: string) => string;
  readonly say: (key: string, fallback: string) => string;
  /** Headlines in the brand's own typeface, as outlines; all lines shrink together to fit. */
  readonly head: (
    x: number,
    y: number,
    lines: readonly string[],
    size: number,
    fill: string,
    most: number,
  ) => string;
};

export async function mockups(
  workspace: Workspace,
  name: string,
  logo: Logo,
  options: {
    readonly scenes: readonly string[] | undefined;
    readonly base: string | undefined;
    readonly texts: Record<string, unknown> | undefined;
    readonly show: string | undefined;
    readonly language: string | undefined;
  },
) {
  const base = options.base
    ? readColor(options.base, logo.spec, '"base"')
    : (mainColour(logo) ?? "#111111");
  const web = `${logo.spec.title.toLowerCase().replace(/[^a-z0-9]+/g, "") || "name"}.com`;
  const { word } = logo.spec;
  const font = await loadFont(
    word?.font ?? "Inter",
    word?.weight ?? 600,
    word?.italic ?? false,
    '"word"',
  );
  const plain = await loadFont("Inter", 600, false, "Headline");
  const missing = new Set<string>();
  const kit: Kit = {
    logo,
    base,
    on: luminance(base) > 0.4 ? "#111111" : "#ffffff",
    tint: mixed(base, "#ffffff", 0.9),
    t: (german, english) => (options.language === "de" ? german : english),
    say: (key, fallback) => {
      if (options.texts?.[key] == null && invented.includes(key)) missing.add(key);
      const own = options.texts?.[key] ?? (key === "web" ? web : fallback);
      if (typeof own !== "string") throw new LogoError(`"texts" ${key} must be text`);
      return own;
    },
    head: (x, y, lines, size, fill, most) => {
      // A headline the brand's font cannot spell is set in the plain one, never misspelt.
      const face = missingIn(font, lines.join("")).length ? plain : font;
      const widest = Math.max(...lines.map((line) => setText(face, line, size, 0).width));
      const own = size * Math.min(1, most / widest);
      return lines
        .map((line, i) => {
          const { glyphs } = setText(face, line, own, 0);
          const d = writePath(glyphs.flatMap((glyph) => glyph.loops.map(({ loop }) => loop)));
          return `<path transform="translate(${num(x)} ${num(y + i * own * 1.14)})" d="${d}" fill="${fill}" fill-rule="evenodd"/>`;
        })
        .join("");
    },
  };
  const chosen = mockupNames.filter((scene) =>
    options.show
      ? scene === options.show
      : !options.scenes?.length || options.scenes.includes(scene),
  );
  const pages: string[] = [];
  const ours = new RegExp(`^(${mockupNames.join("|")})\\.(svg|png)$`);
  if (!options.show) await workspace.clear(name, "mockups", ours);
  for (const scene of chosen) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${scenes[scene](kit)}</svg>`;
    if (scene === options.show)
      return {
        png: await toPng(svg, 1200),
        lines: [`Scene ${scene}, only as this picture; no file was written`],
      };
    await workspace.write(name, `mockups/${scene}.svg`, await withFonts(scene, svg));
    await workspace.write(name, `mockups/${scene}.png`, await toPng(svg, W));
    pages.push(svg);
  }
  return {
    png: await overview(pages, chosen.length > 4 ? 3 : 2, H / W),
    lines: [
      `${chosen.length} mockups in ${name}/mockups: ${chosen.join(", ")}. Main colour ${base}`,
      ...(missing.size
        ? [
            `Check: placeholders in use for ${[...missing].join(", ")}; give the real words in texts`,
          ]
        : []),
    ],
  };
}

/** The faces `say` uses travel in the file; a viewer without Inter would show another font. */
async function withFonts(id: string, svg: string) {
  const weights = new Set([...svg.matchAll(/<text\b[^>]* font-weight="(\d+)"/g)].map((m) => m[1]));
  const fonts = [...weights].map((weight) => ({
    family: "Inter",
    weight: Number(weight),
    style: "normal" as const,
  }));
  return (await embedSlideFonts({ id, svg, width: W, height: H, fonts })).svg;
}

type Box = { x: number; y: number; w: number; h: number; r?: number; fill: string; more?: string };
const box = ({ x, y, w, h, r = 0, fill, more = "" }: Box) =>
  `<rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" rx="${num(r)}" fill="${fill}" ${more}/>`;
const say = (
  x: number,
  y: number,
  text: string,
  size: number,
  fill: string,
  { weight = 400, anchor = "start" }: { weight?: number; anchor?: string } = {},
) =>
  `<text x="${num(x)}" y="${num(y)}" font-family="Inter" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${escapeXml(text)}</text>`;
/** Two quiet offset layers instead of a blur: flat, and the same in every program. */
const lifted = (own: Box) =>
  [
    box({ ...own, x: own.x + 0, y: own.y + 14, fill: "#000000", more: 'fill-opacity="0.05"' }),
    box({ ...own, y: own.y + 5, fill: "#000000", more: 'fill-opacity="0.06"' }),
    box(own),
  ].join("");
const lines = (
  x: number,
  y: number,
  widths: readonly number[],
  step: number,
  fill: string,
  h = 7,
) => widths.map((w, i) => box({ x, y: y + i * step, w, h, r: h / 2, fill })).join("");

/** The logo in its own colours on a light ground, in one ink where the ground is coloured. */
const own = (kit: Kit, frame: Frame, word = true) =>
  placed(kit.logo, frame, "#111111", { word: word && kit.logo.word !== null });
const mono = (kit: Kit, frame: Frame, ink: string, word = true) =>
  placed(kit.logo, frame, ink, {
    ...(ink === kit.on && luminance(kit.base) < 0.4 ? { ground: kit.base } : { mono: ink }),
    word: word && kit.logo.word !== null,
  });
/** Left-aligned at a height, whatever the logo's proportions. */
const atLeft = (kit: Kit, x: number, y: number, h: number, ink?: string, word = true) => {
  const b = word && kit.logo.word ? fullBox(kit.logo) : kit.logo.box;
  const w = ((b.maxX - b.minX) / (b.maxY - b.minY)) * h;
  const frame = { x, y, w, h };
  return { svg: ink ? mono(kit, frame, ink, word) : own(kit, frame, word), w };
};
/** Height that gives stacked and wide lockups about the same presence. */
const presence = (kit: Kit, h: number) => (kit.logo.word?.place === "below" ? h * 1.7 : h);

const grey = "#8b9099";
const pale = "#dfe2e6";

const scenes: Record<MockupName, (kit: Kit) => string> = {
  cards: (kit) => {
    const w = 680;
    const h = 440;
    const front = { x: 170, y: 170, w, h, r: 10, fill: kit.base };
    const back = { x: 750, y: 390, w, h, r: 10, fill: "#ffffff" };
    const x = back.x + 52;
    const lockup = atLeft(kit, x, back.y + 50, presence(kit, 50));
    return [
      box({ x: 0, y: 0, w: W, h: H, fill: mixed(kit.base, "#f1f2f3", 0.88) }),
      lifted(front),
      mono(kit, { x: front.x + 200, y: front.y + 110, w: w - 400, h: h - 220 }, kit.on, false),
      lifted(back),
      lockup.svg,
      say(x, back.y + 236, kit.say("person", "Anna Berger"), 27, "#111", { weight: 600 }),
      say(
        x,
        back.y + 268,
        kit.say("role", kit.t("Geschäftsführung", "Managing director")),
        19,
        "#6b7078",
      ),
      say(x, back.y + 330, kit.say("phone", "+43 000 00 00 00"), 19, "#111"),
      say(x, back.y + 358, kit.say("web", ""), 19, "#111"),
      say(x, back.y + 386, kit.say("address", ""), 19, "#6b7078"),
    ].join("");
  },
  letterhead: (kit) => {
    const sheet = { x: 220, y: 60, w: 620, h: 877, fill: "#ffffff" };
    const envelope = { x: 940, y: 330, w: 500, h: 250, fill: "#ffffff" };
    const rest = { x: 940, y: 620, w: 500, h: 250, fill: kit.base };
    return [
      box({ x: 0, y: 0, w: W, h: H, fill: "#e9ebee" }),
      lifted(sheet),
      atLeft(kit, sheet.x + 64, sheet.y + 60, presence(kit, 42)).svg,
      lines(sheet.x + 64, sheet.y + 210, [150, 170, 120], 20, pale),
      say(
        sheet.x + sheet.w - 64,
        sheet.y + 217,
        new Date().toLocaleDateString(kit.t("de-AT", "en-GB")),
        13,
        grey,
        {
          anchor: "end",
        },
      ),
      box({ x: sheet.x + 64, y: sheet.y + 330, w: 230, h: 10, r: 5, fill: "#3b3f45" }),
      lines(sheet.x + 64, sheet.y + 372, [492, 478, 485, 460, 300], 24, pale),
      lines(sheet.x + 64, sheet.y + 516, [485, 492, 450, 210], 24, pale),
      lines(sheet.x + 64, sheet.y + 650, [140, 100], 24, pale),
      box({ x: sheet.x + 64, y: sheet.y + 800, w: 492, h: 1, fill: pale }),
      say(sheet.x + 64, sheet.y + 828, kit.say("web", ""), 12, grey),
      say(
        sheet.x + sheet.w - 64,
        sheet.y + 828,
        kit.say("address", "Musterstraße 1, 1010 Wien"),
        12,
        grey,
        { anchor: "end" },
      ),
      lifted(envelope),
      atLeft(kit, envelope.x + 34, envelope.y + 32, presence(kit, 26)).svg,
      lines(envelope.x + 270, envelope.y + 150, [150, 130, 90], 20, pale),
      lifted(rest),
      `<path d="M${rest.x} ${rest.y}L${rest.x + rest.w / 2} ${rest.y + 140}L${rest.x + rest.w} ${rest.y}" fill="none" stroke="${kit.on}" stroke-opacity="0.25" stroke-width="2"/>`,
      mono(kit, { x: rest.x + rest.w / 2 - 26, y: rest.y + 168, w: 52, h: 52 }, kit.on, false),
    ].join("");
  },
  app: (kit) => {
    const icon = (x: number, y: number, s: number) =>
      box({ x, y, w: s, h: s, r: s * 0.225, fill: kit.base }) +
      mono(kit, { x: x + s * 0.21, y: y + s * 0.21, w: s * 0.58, h: s * 0.58 }, kit.on, false);
    const phone = { x: 990, y: 90, w: 400, h: 830, r: 62, fill: "#15171a" };
    const cells = Array.from({ length: 20 }, (_, i) => {
      const x = phone.x + 40 + (i % 4) * 84;
      const y = phone.y + 100 + Math.floor(i / 4) * 106;
      const ownIcon = i === 9;
      return (
        (ownIcon
          ? icon(x, y, 66)
          : box({
              x,
              y,
              w: 66,
              h: 66,
              r: 15,
              fill: "#ffffff",
              more: `fill-opacity="${i % 3 ? 0.55 : 0.75}"`,
            })) +
        (ownIcon
          ? say(x + 33, y + 84, clip(kit.logo.spec.title, 11), 11, "#15171a", {
              anchor: "middle",
              weight: 500,
            })
          : box({
              x: x + 15,
              y: y + 77,
              w: 36,
              h: 6,
              r: 3,
              fill: "#15171a",
              more: 'fill-opacity="0.18"',
            }))
      );
    });
    return [
      box({ x: 0, y: 0, w: W, h: H, fill: "#f1f2f4" }),
      icon(210, 250, 420),
      [150, 90, 56, 32].reduce(
        (all, s, i) => ({
          x: all.x + s + 34,
          svg: all.svg + icon(all.x, 900 - s - 40, [150, 90, 56, 32][i]!),
        }),
        { x: 210, svg: "" },
      ).svg,
      box(phone),
      box({
        x: phone.x + 14,
        y: phone.y + 14,
        w: phone.w - 28,
        h: phone.h - 28,
        r: 50,
        fill: mixed(kit.base, "#ffffff", 0.78),
      }),
      say(phone.x + 52, phone.y + 58, "9:41", 17, "#15171a", { weight: 600 }),
      box({
        x: phone.x + phone.w / 2 - 52,
        y: phone.y + 34,
        w: 104,
        h: 30,
        r: 15,
        fill: "#15171a",
      }),
      ...cells,
      box({
        x: phone.x + 30,
        y: phone.y + phone.h - 128,
        w: phone.w - 60,
        h: 96,
        r: 32,
        fill: "#ffffff",
        more: 'fill-opacity="0.5"',
      }),
      ...[0, 1, 2, 3].map((i) =>
        box({
          x: phone.x + 46 + i * 80,
          y: phone.y + phone.h - 113,
          w: 66,
          h: 66,
          r: 15,
          fill: "#ffffff",
        }),
      ),
    ].join("");
  },
  website: (kit) => {
    const x = 130;
    const y = 90;
    const w = 1340;
    const h = 830;
    const top = y + 92;
    const claim = splitClaim(kit.say("claim", kit.logo.spec.title));
    const nav = atLeft(kit, x + 56, top + 34, presence(kit, 48));
    const size = claim.some((line) => line.length > 17) ? 50 : 64;
    return [
      box({ x: 0, y: 0, w: W, h: H, fill: mixed(kit.base, "#e7e9ec", 0.86) }),
      lifted({ x, y, w, h, r: 14, fill: "#ffffff" }),
      `<path d="M${x} ${y + 92}V${y + 14}Q${x} ${y} ${x + 14} ${y}H${x + w - 14}Q${x + w} ${y} ${x + w} ${y + 14}V${y + 92}Z" fill="#e4e6ea"/>`,
      ...[0, 1, 2].map(
        (i) => `<circle cx="${x + 28 + i * 22}" cy="${y + 24}" r="6.5" fill="#c3c7ce"/>`,
      ),
      `<path d="M${x + 104} ${y + 46}V${y + 22}Q${x + 104} ${y + 10} ${x + 116} ${y + 10}H${x + 330}Q${x + 342} ${y + 10} ${x + 342} ${y + 22}V${y + 46}Z" fill="#fff"/>`,
      own(kit, { x: x + 120, y: y + 20, w: 16, h: 16 }, false),
      say(x + 146, y + 33, clip(kit.logo.spec.title, 24), 13, "#333"),
      box({ x, y: y + 46, w, h: 46, fill: "#ffffff" }),
      box({ x: x + 96, y: y + 54, w: 760, h: 30, r: 15, fill: "#f0f1f3" }),
      say(x + 116, y + 74, kit.say("web", ""), 13, "#555"),
      nav.svg,
      say(
        x + w - 184,
        top + 58,
        kit
          .say("menu", kit.t("Leistungen, Projekte, Über uns", "Services, Projects, About"))
          .split(/, */)
          .slice(0, 4)
          .join("\u2003\u2003"),
        15,
        "#444",
        { anchor: "end" },
      ),
      box({ x: x + w - 150, y: top + 32, w: 94, h: 40, r: 20, fill: kit.base }),
      say(x + w - 103, top + 57, kit.t("Kontakt", "Contact"), 14, kit.on, {
        anchor: "middle",
        weight: 600,
      }),
      kit.head(x + 56, top + 300, claim, size, "#111111", 640),
      lines(x + 58, top + 300 + claim.length * size * 1.12 - 14, [430, 400, 260], 26, pale, 9),
      box({
        x: x + 56,
        y: top + 420 + claim.length * size * 1.12 - 14,
        w: 190,
        h: 54,
        r: 27,
        fill: kit.base,
      }),
      say(
        x + 151,
        top + 453 + claim.length * size * 1.12 - 14,
        kit.t("Mehr erfahren", "Learn more"),
        16,
        kit.on,
        {
          anchor: "middle",
          weight: 600,
        },
      ),
      `<clipPath id="hero"><path d="M${x + 760} ${top + 104}H${x + w}V${y + h - 14}Q${x + w} ${y + h} ${x + w - 14} ${y + h}H${x + 760}Z"/></clipPath>`,
      `<g clip-path="url(#hero)">${box({ x: x + 760, y: top + 104, w: 580, h: 640, fill: kit.base })}${mono(kit, { x: x + 860, y: top + 224, w: 380, h: 400 }, kit.on, false)}</g>`,
    ].join("");
  },
  sign: (kit) => {
    const wall = "#d9dbde";
    const glass = "#b9c3cc";
    const dark = "#2a2d32";
    const tall = kit.logo.word === null ? 130 : presence(kit, 104);
    return [
      box({ x: 0, y: 0, w: W, h: H, fill: wall }),
      ...[0, 1, 2, 3].map(
        (i) =>
          box({ x: 170 + i * 340, y: -20, w: 240, h: 150, fill: glass }) +
          box({ x: 170 + i * 340, y: 130, w: 240, h: 10, fill: "#c4c7cb" }),
      ),
      box({ x: 0, y: 900, w: W, h: 100, fill: "#a9adb3" }),
      box({ x: 0, y: 896, w: W, h: 8, fill: "#979ba1" }),
      box({ x: 110, y: 200, w: 1220, h: 190, fill: kit.base }),
      box({ x: 110, y: 390, w: 1220, h: 14, fill: "#000000", more: 'fill-opacity="0.14"' }),
      mono(kit, { x: 190, y: 200 + (190 - tall) / 2, w: 1060, h: tall }, kit.on),
      box({ x: 110, y: 404, w: 1220, h: 492, fill: dark }),
      box({ x: 134, y: 428, w: 370, h: 444, fill: glass }),
      box({ x: 528, y: 428, w: 370, h: 444, fill: glass }),
      box({ x: 922, y: 428, w: 180, h: 468, fill: glass }),
      box({ x: 1126, y: 428, w: 180, h: 444, fill: glass }),
      box({ x: 938, y: 640, w: 8, h: 90, r: 4, fill: dark }),
      `<path d="M134 872L374 428H454L214 872ZM528 872L768 428H804L564 872Z" fill="#fff" fill-opacity="0.18"/>`,
      box({ x: 1330, y: 292, w: 60, h: 9, fill: dark }),
      `<circle cx="1462" cy="306" r="82" fill="#000" fill-opacity="0.1"/><circle cx="1462" cy="297" r="82" fill="#fff"/>`,
      own(kit, { x: 1415, y: 250, w: 94, h: 94 }, false),
    ].join("");
  },
  van: (kit) => {
    const body =
      "M210 700V318Q210 270 258 270H1050Q1098 270 1128 306L1250 456Q1262 470 1282 475L1372 496Q1424 509 1427 562V700Q1427 724 1403 724H234Q210 724 210 700Z";
    const wheel = (x: number) =>
      `<circle cx="${x}" cy="726" r="92" fill="#1b1d20"/><circle cx="${x}" cy="726" r="50" fill="#cfd3d8"/><circle cx="${x}" cy="726" r="14" fill="#1b1d20"/>`;
    return [
      box({ x: 0, y: 0, w: W, h: 818, fill: mixed(kit.base, "#eceef1", 0.9) }),
      box({ x: 0, y: 818, w: W, h: 182, fill: "#c9cdd2" }),
      `<ellipse cx="818" cy="822" rx="640" ry="16" fill="#000" fill-opacity="0.12"/>`,
      `<clipPath id="van"><path d="${body}"/></clipPath>`,
      `<path d="${body}" fill="#ffffff"/>`,
      `<g clip-path="url(#van)">${box({ x: 210, y: 610, w: 1240, h: 130, fill: kit.base })}<path d="M210 270H1240V288H210Z" fill="#000" fill-opacity="0.04"/></g>`,
      `<path d="M1000 312H1046Q1072 312 1090 334L1186 456Q1194 468 1180 468H1000Q988 468 988 456V324Q988 312 1000 312Z" fill="#39424c"/>`,
      `<path d="M1000 312H1030L1094 468H1000Q988 468 988 456V324Q988 312 1000 312Z" fill="#fff" fill-opacity="0.08"/>`,
      `<path d="M960 292V712M1212 480V640" stroke="#000" stroke-opacity="0.13" stroke-width="3" fill="none"/>`,
      box({ x: 1000, y: 520, w: 58, h: 10, r: 5, fill: "#9aa0a8" }),
      `<path d="M1378 530L1424 545V590H1392Q1378 590 1378 576Z" fill="#f4e7b8"/>`,
      box({ x: 206, y: 520, w: 16, h: 70, r: 4, fill: "#c8453b" }),
      `<path d="M352 724A108 108 0 0 1 568 724ZM1082 724A108 108 0 0 1 1298 724Z" fill="#2b2e33"/>`,
      wheel(460),
      wheel(1190),
      own(kit, { x: 330, y: 355, w: 520, h: 170 }),
      say(640, 678, kit.say("web", ""), 30, kit.on, { weight: 600 }),
    ].join("");
  },
  poster: (kit) => {
    const sheet = (x: number, fill: string, id: string, art: string, foot: string) =>
      `<clipPath id="${id}"><rect x="${x}" y="100" width="560" height="792"/></clipPath>${lifted({ x, y: 100, w: 560, h: 792, fill })}<g clip-path="url(#${id})">${art}</g>${foot}`;
    const claim = splitClaim(kit.say("claim", kit.logo.spec.title));
    return [
      box({ x: 0, y: 0, w: W, h: H, fill: "#d5d8dc" }),
      sheet(
        190,
        kit.base,
        "poster-a",
        mono(kit, { x: 234, y: 440, w: 380, h: 380 }, kit.on, false),
        kit.head(234, 186, claim, 54, kit.on, 470),
      ),
      sheet(
        850,
        "#ffffff",
        "poster-b",
        kit.head(894, 176, claim, 34, "#111111", 470) +
          own(kit, { x: 970, y: 320, w: 320, h: 320 }, false),
        kit.logo.word
          ? atLeft(kit, 894, 830 - presence(kit, 48) + 20, presence(kit, 48)).svg +
              say(1366, 846, kit.say("web", ""), 20, "#6b7078", { anchor: "end" })
          : say(894, 846, kit.say("web", ""), 18, "#111", { weight: 600 }),
      ),
    ].join("");
  },
  tote: (kit) => {
    const bag = (x: number, fill: string, art: string) =>
      [
        `<path d="M${x + 130} 330V230Q${x + 130} 90 ${x + 250} 90T${x + 370} 230V330" fill="none" stroke="${mixed(fill, "#000000", 0.24)}" stroke-width="26"/>`,
        `<path d="M${x + 14} 320H${x + 486}L${x + 512} 900Q${x + 250} 920 ${x - 12} 900Z" fill="${fill}"/>`,
        `<path d="M${x + 14} 320H${x + 486}L${x + 487} 346H${x + 13}Z" fill="#000" fill-opacity="0.07"/>`,
        `<path d="M${x + 117} 320h26v48h-26zM${x + 357} 320h26v48h-26z" fill="${mixed(fill, "#000000", 0.16)}"/>`,
        art,
      ].join("");
    return [
      box({ x: 0, y: 0, w: W, h: H, fill: "#cfccc5" }),
      bag(230, "#f7f3ea", own(kit, { x: 340, y: 470, w: 280, h: 290 }, false)),
      bag(870, kit.base, mono(kit, { x: 950, y: 500, w: 340, h: 230 }, kit.on)),
    ].join("");
  },
  plate: (kit) => {
    const plate = { x: 860, y: 300, w: 460, h: 330, r: 6, fill: "#ffffff" };
    const upright = kit.logo.word?.place === "below" ? 150 : 74;
    return [
      box({ x: 0, y: 0, w: W, h: H, fill: mixed(kit.base, "#e9e8e5", 0.9) }),
      box({ x: 0, y: 900, w: W, h: 100, fill: "#bdbab4" }),
      box({ x: 250, y: 90, w: 460, h: 810, fill: "#c9c6c0" }),
      box({ x: 276, y: 116, w: 408, h: 784, fill: kit.base }),
      box({ x: 316, y: 160, w: 130, h: 560, r: 3, fill: "#c4ced5" }),
      `<path d="M316 520L446 300V400L316 620Z" fill="#fff" fill-opacity="0.25"/>`,
      box({ x: 634, y: 470, w: 14, h: 120, r: 7, fill: mixed(kit.on, kit.base, 0.35) }),
      lifted(plate),
      kit.logo.word
        ? own(kit, { x: plate.x + 40, y: plate.y + 48, w: plate.w - 80, h: upright + 40 })
        : own(kit, { x: plate.x + 40, y: plate.y + 40, w: plate.w - 80, h: 150 }, false),
      box({ x: plate.x + 40, y: plate.y + 238, w: plate.w - 80, h: 1.5, fill: pale }),
      say(plate.x + 40, plate.y + 278, kit.say("address", "Musterstraße 1, 1010 Wien"), 19, "#333"),
      say(plate.x + 40, plate.y + 304, kit.say("web", ""), 17, "#6b7078"),
      box({ x: 1360, y: 400, w: 84, h: 150, r: 10, fill: "#8d9094" }),
      `<circle cx="1402" cy="500" r="18" fill="#e7e8ea"/>`,
      ...[424, 436, 448].map((y) => box({ x: 1382, y, w: 40, h: 4, r: 2, fill: "#5f6266" })),
    ].join("");
  },
  report: (kit) => {
    const cover = { x: 300, y: 110, w: 550, h: 778, r: 3, fill: kit.base };
    const page = { x: 900, y: 150, w: 500, h: 707, r: 3, fill: "#ffffff" };
    const title = splitClaim(
      kit.say("report", kit.say("claim", kit.t("Jahresbericht", "Annual report"))),
    );
    const x = page.x + 50;
    return [
      box({ x: 0, y: 0, w: W, h: H, fill: "#e3e5e8" }),
      lifted(page),
      kit.head(x, page.y + 90, [kit.t("Überblick", "Overview")], 30, "#111111", page.w - 100),
      lines(x, page.y + 130, [400, 390, 396, 402, 388, 250], 22, pale),
      ...[0.42, 0.5, 0.47, 0.63, 0.74, 0.92].map((share, i) =>
        box({
          x: x + i * 68,
          y: page.y + 460 - 170 * share,
          w: 52,
          h: 170 * share,
          fill: i === 5 ? kit.base : pale,
        }),
      ),
      lines(x, page.y + 490, [396, 402, 388, 394, 210], 22, pale),
      atLeft(kit, x, page.y + page.h - 62, presence(kit, 26)).svg,
      lifted(cover),
      kit.head(cover.x + 50, cover.y + 100, title, 50, kit.on, cover.w - 100),
      mono(kit, { x: cover.x + 50, y: cover.y + 300, w: 340, h: 300 }, kit.on, false),
      atLeft(
        kit,
        cover.x + 50,
        cover.y + cover.h - 50 - presence(kit, 46),
        presence(kit, 46),
        kit.on,
      ).svg,
      box({
        x: cover.x,
        y: cover.y,
        w: 9,
        h: cover.h,
        fill: "#000000",
        more: 'fill-opacity="0.12"',
      }),
    ].join("");
  },
  site: (kit) => {
    const wide = kit.logo.word !== null;
    // A building in its scaffold, with the banner a passer-by reads.
    const bars = (x: number, y: number, w: number, h: number) =>
      box({ x, y, w, h, fill: "#a9aeb4" });
    return [
      box({ x: 0, y: 0, w: W, h: H, fill: "#e3e7ea" }),
      box({ x: 0, y: 880, w: W, h: 120, fill: "#b9b6b0" }),
      box({ x: 260, y: 120, w: 1080, h: 760, fill: "#cfd2d5" }),
      ...[0, 1, 2, 3].flatMap((row) =>
        [0, 1, 2, 3, 4, 5].map((col) =>
          box({ x: 310 + col * 170, y: 165 + row * 180, w: 120, h: 110, fill: "#b4bcc3" }),
        ),
      ),
      ...[0, 1, 2, 3, 4, 5, 6].map((i) => bars(226 + i * 190, 90, 8, 790)),
      ...[0, 1, 2, 3].map((i) => bars(210, 125 + i * 180, 1180, 8)),
      lifted({ x: 416, y: 215, w: 768, h: 400, fill: kit.base }),
      mono(kit, { x: 496, y: wide ? 290 : 275, w: 608, h: wide ? 210 : 280 }, kit.on),
      wide ? say(800, 570, kit.say("web", ""), 26, kit.on, { anchor: "middle" }) : "",
      ...[0, 1, 2, 3, 4].map((i) =>
        [
          box({ x: 80 + i * 292, y: 760, w: 284, h: 170, fill: i % 2 ? "#ffffff" : kit.base }),
          i % 2
            ? own(kit, { x: 120 + i * 292, y: 805, w: 204, h: 80 })
            : mono(kit, { x: 172 + i * 292, y: 795, w: 100, h: 100 }, kit.on, false),
        ].join(""),
      ),
    ].join("");
  },
  package: (kit) => {
    const pouch = (x: number, fill: string) =>
      [
        `<ellipse cx="${x + 210}" cy="872" rx="240" ry="16" fill="#000" fill-opacity="0.09"/>`,
        `<path d="M${x + 14} 210H${x + 406}Q${x + 400} 520 ${x + 424} 850Q${x + 210} 884 ${x - 4} 850Q${x + 20} 520 ${x + 14} 210Z" fill="${fill}"/>`,
        `<path d="M${x + 14} 210H${x + 406}L${x + 405} 262H${x + 15}Z" fill="#000" fill-opacity="0.09"/>`,
        `<path d="M${x + 15} 276H${x + 405}" stroke="#000" stroke-opacity="0.16" stroke-width="3"/>`,
      ].join("");
    return [
      box({ x: 0, y: 0, w: W, h: H, fill: mixed(kit.base, "#ecebe8", 0.88) }),
      pouch(240, kit.base),
      mono(kit, { x: 340, y: 350, w: 220, h: 230 }, kit.on, false),
      kit.logo.word ? mono(kit, { x: 330, y: 670, w: 240, h: 80 }, kit.on) : "",
      // A carton seen from its front corner.
      `<path d="M820 872H1400" stroke="#000" stroke-opacity="0.08" stroke-width="18"/>`,
      `<path d="M800 400L1180 400V870H800Z" fill="#ffffff"/>`,
      `<path d="M1180 400L1380 340V800L1180 870Z" fill="${kit.base}"/>`,
      `<path d="M800 400L1010 340H1380L1180 400Z" fill="#eceef0"/>`,
      own(kit, { x: 850, y: 490, w: 280, h: 200 }),
      say(850, 820, kit.say("web", ""), 18, "#6b7078"),
    ].join("");
  },
  social: (kit) => {
    const x = 250;
    const w = 1100;
    const avatar = (cx: number, cy: number, r: number) =>
      `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${kit.base}"/>${mono(kit, { x: cx - r * 0.56, y: cy - r * 0.56, w: r * 1.12, h: r * 1.12 }, kit.on, false)}`;
    const post = (px: number, fill: string, art: string) =>
      box({ x: px, y: 640, w: 320, h: 320, r: 10, fill }) + art;
    return [
      box({ x: 0, y: 0, w: W, h: H, fill: "#e9ebee" }),
      box({ x, y: 60, w, h: 940, fill: "#ffffff" }),
      box({ x, y: 60, w, h: 250, fill: kit.tint }),
      `<clipPath id="banner"><rect x="${x}" y="60" width="${w}" height="250"/></clipPath><g clip-path="url(#banner)" opacity="0.14">${mono(kit, { x: x + 740, y: 85, w: 300, h: 200 }, kit.base, false)}</g>`,
      `<circle cx="${x + 160}" cy="318" r="112" fill="#fff"/>`,
      avatar(x + 160, 318, 102),
      say(x + 58, 490, kit.logo.spec.title, 34, "#111", { weight: 700 }),
      say(x + 58, 526, kit.say("web", ""), 19, grey),
      box({ x: x + w - 200, y: 350, w: 140, h: 48, r: 24, fill: "#111111" }),
      say(x + w - 130, 381, kit.t("Folgen", "Follow"), 17, "#ffffff", {
        anchor: "middle",
        weight: 600,
      }),
      box({ x, y: 580, w, h: 1, fill: pale }),
      post(x + 58, kit.base, mono(kit, { x: x + 128, y: 710, w: 180, h: 180 }, kit.on, false)),
      post(x + 390, "#f3f4f6", own(kit, { x: x + 430, y: 720, w: 240, h: 160 })),
      post(x + 722, "#111111", mono(kit, { x: x + 792, y: 710, w: 180, h: 180 }, "#ffffff", false)),
    ].join("");
  },
};

const clip = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;
/** A claim in at most three lines, broken where the lines come out most even. */
function splitClaim(text: string): string[] {
  const words = text.split(" ");
  const longest = Math.max(...words.map((word) => word.length));
  const count = text.length <= Math.max(15, longest) ? 1 : text.length <= 44 ? 2 : 3;
  let best = [text];
  let least = Infinity;
  const visit = (from: number, lines: string[]) => {
    if (lines.length === count - 1) {
      const all = [...lines, words.slice(from).join(" ")];
      const widest = Math.max(...all.map((line) => line.length));
      // A sentence that ends with the line reads better than one that starts at its end.
      const stray = all.filter((line) => /[.!?] \S+$/.test(line)).length * 6;
      if (widest + stray < least) [least, best] = [widest + stray, all];
      return;
    }
    for (let to = from + 1; to < words.length; to += 1)
      visit(to, [...lines, words.slice(from, to).join(" ")]);
  };
  if (count > 1 && words.length >= count && words.length < 24) visit(0, []);
  return best;
}
