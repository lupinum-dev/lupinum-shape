import { svgSolidColour } from "./svgPaint";
import {
  multiplySvgMatrices,
  parseSvgTransform,
  svgIdentityMatrix,
  svgMatrixDeterminant,
  type SvgAffineMatrix,
} from "./svgPathData";
import type { SupportedSvgLoss, SupportedSvgNotice } from "./svgImportTypes";

type PresentationValue = {
  readonly explicit: boolean;
  readonly source: "default" | "inherited" | "path";
  readonly value: string;
};

export type SvgPresentationContext = {
  readonly fill: PresentationValue;
  readonly fillRule: PresentationValue;
  readonly stroke: PresentationValue;
  readonly strokeLinecap: PresentationValue;
  readonly strokeLinejoin: PresentationValue;
  readonly strokeWidth: PresentationValue;
};

export type SvgPathInput = {
  readonly name: string;
  readonly viewport: { width: number; height: number } | null;
  readonly attributes: Readonly<Record<string, string>>;
  readonly presentation: SvgPresentationContext;
  readonly transform: SvgAffineMatrix;
};

type ElementContext = {
  readonly name: string;
  readonly presentation: SvgPresentationContext;
  readonly transform: SvgAffineMatrix;
};

const DefaultPresentation: SvgPresentationContext = {
  fill: presentationValue("black", "default", false),
  fillRule: presentationValue("nonzero", "default", false),
  stroke: presentationValue("none", "default", false),
  strokeLinecap: presentationValue("butt", "default", false),
  strokeLinejoin: presentationValue("miter", "default", false),
  strokeWidth: presentationValue("1", "default", false),
};

const PresentationAttributes: readonly string[] = [
  "fill",
  "fill-rule",
  "stroke",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-width",
];

export function scanSvgPaths(svg: string, losses: SupportedSvgLoss[]): SvgPathInput[] {
  const tags = scanMarkupTags(svg);
  if (!tags) {
    losses.push({
      code: "malformed-path",
      detail: "SVG markup is unterminated or contains unsupported character content",
    });
    return [];
  }

  const paths: SvgPathInput[] = [];
  const stack: ElementContext[] = [];
  let viewport: SvgPathInput["viewport"] = null;
  let rootSeen = false;
  let rootClosed = false;
  let rootViewBox: readonly number[] = [];

  for (const source of tags) {
    // The XML declaration and a plain DOCTYPE (as Illustrator writes them) carry nothing to
    // import. A DOCTYPE with an internal subset can define entities, so it stays refused.
    if (/^<\?xml\s[^]*\?>$/.test(source) || /^<!DOCTYPE\s[^[]*>$/i.test(source)) continue;
    if (/^<\s*[!?]/.test(source)) {
      losses.push({
        code: "unsupported-element",
        detail: "SVG processing instructions and DOCTYPE subsets are unsupported",
      });
      continue;
    }
    const match = /^<\s*(\/?)\s*([A-Za-z][\w:-]*)\b([\s\S]*?)(\/?)\s*>$/.exec(source);
    if (!match) {
      losses.push({ code: "malformed-path", detail: "SVG contains malformed element markup" });
      continue;
    }
    const closing = match[1] === "/";
    const name = (match[2] ?? "").toLowerCase();
    const selfClosing = match[4] === "/";

    if (closing) {
      if (
        ["path", "circle", "ellipse", "rect", "line", "polyline", "polygon", "stop"].includes(name)
      )
        continue;
      const current = stack.at(-1);
      if (!current || current.name !== name) {
        losses.push({ code: "malformed-path", detail: `SVG closing element ${name} is unmatched` });
        continue;
      }
      stack.pop();
      if (name === "svg" && stack.length === 0) rootClosed = true;
      continue;
    }

    if (
      ![
        "svg",
        "g",
        "path",
        "circle",
        "ellipse",
        "rect",
        "line",
        "polyline",
        "polygon",
        "defs",
        "lineargradient",
        "stop",
      ].includes(name)
    ) {
      losses.push({
        code: "unsupported-element",
        detail: `SVG element ${name} is unsupported; convert to outlines or a flat colour first`,
      });
      if (!selfClosing)
        stack.push({ name, presentation: DefaultPresentation, transform: svgIdentityMatrix });
      continue;
    }

    if (name === "stop") continue;
    if (name === "lineargradient" || name === "defs") {
      if (!selfClosing)
        stack.push({
          name,
          presentation: stack.at(-1)?.presentation ?? DefaultPresentation,
          transform: stack.at(-1)?.transform ?? svgIdentityMatrix,
        });
      continue;
    }
    const contextName =
      name === "svg" ? "SVG root" : name === "g" ? "Group" : name === "path" ? "Path" : "Title";
    const values = attributes(match[3] ?? "", losses, contextName);
    applyInlinePresentationStyle(values, losses, contextName, name === "svg" && !rootSeen);

    if (name === "svg") {
      const nested = rootSeen && stack.length === 1 && stack[0]?.name === "svg" && !rootClosed;
      const box = (values.viewBox ?? "")
        .trim()
        .split(/[\s,]+/)
        .map(Number);
      // Only the documented identity viewport wrapper is safe to flatten.
      const identityViewport =
        nested &&
        rootViewBox.length === 4 &&
        box.length === 4 &&
        box[0] === 0 &&
        box[1] === 0 &&
        values.transform === undefined &&
        box.every((value, index) => value === rootViewBox[index]) &&
        ["x", "y"].every((key) => values[key] === undefined || values[key] === "0") &&
        ["width", "height"].every((key) => values[key] === undefined || values[key] === "100%") &&
        (values.preserveAspectRatio === undefined ||
          values.preserveAspectRatio === "xMidYMid meet");
      if (rootClosed || (rootSeen && !identityViewport) || (!rootSeen && stack.length > 0)) {
        losses.push({ code: "malformed-path", detail: "SVG requires one explicit svg root" });
        continue;
      }
      if (!rootSeen) rootViewBox = box;
      rootSeen = true;
      if (identityViewport) delete values.preserveAspectRatio;
      if (values.focusable === "false") delete values.focusable;
      const width = box.length === 4 ? box[2] : Number(values.width);
      const height = box.length === 4 ? box[3] : Number(values.height);
      if (
        width !== undefined &&
        height !== undefined &&
        Number.isFinite(width) &&
        Number.isFinite(height) &&
        width > 0 &&
        height > 0
      )
        viewport = { width, height };
    } else if (stack.length === 0 || stack[0]?.name !== "svg") {
      losses.push({ code: "malformed-path", detail: `${contextName} must be inside the svg root` });
      continue;
    }

    const supported =
      name === "svg"
        ? [
            "aria-hidden",
            "aria-label",
            "height",
            "x",
            "y",
            "version",
            "xmlns:xlink",
            "role",
            "transform",
            "viewBox",
            "width",
            "xmlns",
            ...PresentationAttributes,
          ]
        : name === "g"
          ? ["transform", ...PresentationAttributes]
          : [
              "d",
              "cx",
              "cy",
              "r",
              "rx",
              "ry",
              "x",
              "y",
              "width",
              "height",
              "x1",
              "y1",
              "x2",
              "y2",
              "points",
              "transform",
              ...PresentationAttributes,
            ];
    reportUnsupportedAttributes(values, supported, contextName, losses);

    const parent = stack.at(-1);
    const presentation = mergePresentation(
      parent?.presentation ?? DefaultPresentation,
      values,
      name !== "svg" && name !== "g" ? "path" : "inherited",
    );
    const parsedTransform = parseSvgTransform(values.transform);
    if (!parsedTransform.ok)
      losses.push({
        code: "transform",
        detail: `${contextName} transform ${values.transform ?? ""} is malformed or unsupported`,
      });
    const localTransform = parsedTransform.ok ? parsedTransform.matrix : svgIdentityMatrix;
    const transform = multiplySvgMatrices(parent?.transform ?? svgIdentityMatrix, localTransform);
    if (svgMatrixDeterminant(transform) === 0)
      losses.push({ code: "transform", detail: `${contextName} transform must be invertible` });

    if (name !== "svg" && name !== "g") {
      if (!stack.some((context) => context.name === "defs" || context.name === "lineargradient"))
        paths.push({ name, viewport, attributes: values, presentation, transform });
    } else if (!selfClosing) stack.push({ name, presentation, transform });
    else if (name === "svg" && stack.length === 0) rootClosed = true;
  }

  if (!rootSeen || !rootClosed || stack.length > 0)
    losses.push({ code: "malformed-path", detail: "SVG requires one explicit svg root" });
  return paths;
}

export function normalizeSvgPaint(
  paint: SvgPresentationContext["fill"],
  property: "fill",
  notices: SupportedSvgNotice[],
  losses: SupportedSvgLoss[],
): string | null;
export function normalizeSvgPaint(
  paint: SvgPresentationContext["stroke"],
  property: "stroke",
  notices: SupportedSvgNotice[],
  losses: SupportedSvgLoss[],
): "currentColor" | "none" | null;
export function normalizeSvgPaint(
  paint: SvgPresentationContext["fill"],
  property: "fill" | "stroke",
  notices: SupportedSvgNotice[],
  losses: SupportedSvgLoss[],
): string | null {
  const value = paint.value.trim();
  const normalized = value.toLowerCase();
  if (normalized === "none") return "none";
  if (normalized === "currentcolor") return "currentColor";
  if (property === "fill" && paint.source !== "default") {
    const color = svgSolidColour(value);
    if (color) return color;
  }
  if (!isOpaqueSolidColor(value)) {
    losses.push({
      code: property === "fill" ? "unsupported-fill" : "unsupported-attribute",
      detail: `Path ${property} ${value} is not a supported opaque solid color`,
    });
    return null;
  }
  const origin =
    paint.source === "default" ? "Default" : paint.source === "inherited" ? "Inherited" : "Path";
  notices.push({
    code: "paint-normalized",
    detail: `${origin} SVG ${property} ${value} was normalized to currentColor`,
  });
  return "currentColor";
}

export function scanMarkupTags(source: string): string[] | null {
  const tags: string[] = [];
  let index = 0;
  const stack: { name: string; skipped: boolean; namespaces: Readonly<Record<string, string>> }[] =
    [];
  const metadataNamespaces = new Set([
    "http://www.inkscape.org/namespaces/inkscape",
    "http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd",
    "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
    "http://creativecommons.org/ns#",
    "http://purl.org/dc/elements/1.1/",
  ]);
  while (index < source.length) {
    const start = source.indexOf("<", index);
    const residue = source.slice(index, start < 0 ? source.length : start);
    const insideUnsupportedText = /^<\s*(?:text|style)(?:\s[^>]*)?>$/i.test(tags.at(-1) ?? "");
    if (residue.trim().length > 0 && !insideUnsupportedText && !stack.at(-1)?.skipped) return null;
    if (start < 0) break;
    // Comments carry no geometry; design tools write them into every export.
    if (source.startsWith("<!--", start)) {
      const close = source.indexOf("-->", start + 4);
      if (close < 0) return null;
      index = close + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", start) && stack.at(-1)?.skipped) {
      const close = source.indexOf("]]>", start + 9);
      if (close < 0) return null;
      index = close + 3;
      continue;
    }
    let quote: '"' | "'" | null = null;
    let end = start + 1;
    for (; end < source.length; end += 1) {
      const character = source[end];
      if ((character === '"' || character === "'") && quote === null) quote = character;
      else if (character === quote) quote = null;
      else if (character === ">" && quote === null) break;
    }
    if (end >= source.length) return null;
    const tag = source.slice(start, end + 1);
    const element = /^<\s*(\/?)\s*([A-Za-z][\w:-]*)\b([\s\S]*?)(\/?)\s*>$/.exec(tag);
    if (element) {
      const name = element[2] ?? "";
      if (element[1] === "/") {
        const current = stack.pop();
        if (!current || current.name !== name) return null;
        if (!current.skipped) tags.push(tag);
      } else {
        const namespaces = { ...stack.at(-1)?.namespaces };
        for (const declaration of (element[3] ?? "").matchAll(/([\w:-]+)\s*=\s*(["'])(.*?)\2/gs)) {
          const key = declaration[1] ?? "";
          if (key === "xmlns" || key.startsWith("xmlns:"))
            namespaces[key === "xmlns" ? "" : key.slice(6)] = declaration[3] ?? "";
        }
        const prefix = name.includes(":") ? (name.split(":")[0] ?? "") : "";
        const skipped =
          stack.at(-1)?.skipped === true ||
          ["metadata", "title", "desc", "sodipodi:namedview"].includes(name.toLowerCase()) ||
          metadataNamespaces.has(namespaces[prefix] ?? "");
        if (!skipped) tags.push(tag);
        if (element[4] !== "/") stack.push({ name, skipped, namespaces });
      }
    } else if (!stack.at(-1)?.skipped) tags.push(tag);
    index = end + 1;
  }
  return stack.length === 0 ? tags : null;
}

function mergePresentation(
  parent: SvgPresentationContext,
  values: Readonly<Record<string, string>>,
  source: PresentationValue["source"],
): SvgPresentationContext {
  return {
    fill: inheritedValue(parent.fill, values.fill, source),
    fillRule: inheritedValue(parent.fillRule, values["fill-rule"], source),
    stroke: inheritedValue(parent.stroke, values.stroke, source),
    strokeLinecap: inheritedValue(parent.strokeLinecap, values["stroke-linecap"], source),
    strokeLinejoin: inheritedValue(parent.strokeLinejoin, values["stroke-linejoin"], source),
    strokeWidth: inheritedValue(parent.strokeWidth, values["stroke-width"], source),
  };
}

function inheritedValue(
  parent: PresentationValue,
  value: string | undefined,
  source: PresentationValue["source"],
) {
  return value === undefined || value.trim().toLowerCase() === "inherit"
    ? parent
    : presentationValue(value.trim(), source, true);
}

function presentationValue(
  value: string,
  source: PresentationValue["source"],
  explicit: boolean,
): PresentationValue {
  return { explicit, source, value };
}

function isOpaqueSolidColor(value: string) {
  return svgSolidColour(value) !== null || opaqueFunctionalColor(value.trim().toLowerCase(), "hsl");
}

function opaqueFunctionalColor(value: string, name: "hsl" | "rgb") {
  const match = new RegExp(`^${name}a?\\((.*)\\)$`).exec(value);
  if (!match) return false;
  const body = match[1] ?? "";
  if (/\b(?:calc|var)\s*\(/.test(body)) return false;
  const slash = body.split("/");
  if (slash.length > 2 || (slash.length === 2 && !opaqueAlpha(slash[1] ?? ""))) return false;
  const commaParts = body.split(",").map((part) => part.trim());
  if (commaParts.length === 4 && !opaqueAlpha(commaParts[3] ?? "")) return false;
  if (commaParts.length !== 1 && commaParts.length !== 3 && commaParts.length !== 4) return false;
  const channels =
    commaParts.length === 1 ? (slash[0] ?? "").trim().split(/\s+/) : commaParts.slice(0, 3);
  return (
    channels.length === 3 &&
    channels.every((channel) => /^[-+]?(?:\d*\.)?\d+(?:deg|grad|rad|turn|%)?$/.test(channel))
  );
}

function opaqueAlpha(value: string) {
  const alpha = value.trim();
  return alpha === "1" || alpha === "1.0" || alpha === "100%";
}

export function attributes(source: string, losses: SupportedSvgLoss[], context: string) {
  const values: Record<string, string> = {};
  const pattern = /([\w:-]+)\s*=\s*["']([^"']*)["']/g;
  let residue = source;
  for (const match of source.matchAll(pattern)) {
    const name = match[1] ?? "";
    if (Object.hasOwn(values, name))
      losses.push({
        code: "unsupported-attribute",
        detail: `${context} attribute ${name} is duplicated`,
      });
    values[name] = match[2] ?? "";
    residue = residue.replace(match[0], "");
  }
  if (residue.replace(/\/\s*$/, "").trim())
    losses.push({
      code: "unsupported-attribute",
      detail: `${context} contains malformed or unquoted attributes`,
    });
  return values;
}

function applyInlinePresentationStyle(
  values: Record<string, string>,
  losses: SupportedSvgLoss[],
  context: string,
  outerSvg = false,
) {
  const style = values.style;
  if (style === undefined) return;
  delete values.style;
  const declared = new Set<string>();
  for (const declaration of style.split(";")) {
    if (!declaration.trim()) continue;
    const separator = declaration.indexOf(":");
    if (separator <= 0) {
      losses.push({
        code: "unsupported-attribute",
        detail: `${context} style contains a malformed declaration`,
      });
      continue;
    }
    const property = declaration.slice(0, separator).trim().toLowerCase();
    const value = declaration.slice(separator + 1).trim();
    if (
      ignoredPresentation(property, value) ||
      (outerSvg &&
        ((property === "display" && value === "block") ||
          (["width", "height"].includes(property) && value === "100%")))
    )
      continue;
    if (!PresentationAttributes.some((candidate) => candidate === property)) {
      losses.push({
        code: "unsupported-attribute",
        detail: `${context} style property ${property} is unsupported`,
      });
      continue;
    }
    if (!value || value.includes("!important") || declared.has(property)) {
      losses.push({
        code: "unsupported-attribute",
        detail: `${context} style property ${property} is malformed or duplicated`,
      });
      continue;
    }
    declared.add(property);
    values[property] = value;
  }
}

function ignoredPresentation(property: string, value: string) {
  if (["enable-background", "pointer-events", "cursor", "user-select"].includes(property))
    return true;
  if (property === "isolation") return value.trim() === "auto";
  if (property === "mix-blend-mode") return value.trim() === "normal";
  if (!["opacity", "fill-opacity", "stroke-opacity"].includes(property)) return false;
  const numeric = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)(%)?$/.exec(value.trim());
  return numeric !== null && Number(numeric[1]) === (numeric[2] ? 100 : 1);
}

function reportUnsupportedAttributes(
  values: Readonly<Record<string, string>>,
  supported: readonly string[],
  context: string,
  losses: SupportedSvgLoss[],
) {
  for (const key of Object.keys(values))
    if (
      !supported.includes(key) &&
      !ignoredPresentation(key, values[key] ?? "") &&
      !/^(?:id$|class$|data-|aria-|sodipodi:|inkscape:|xml:space$|xmlns:)/.test(key)
    )
      losses.push({
        code: "unsupported-attribute",
        detail: `${context} attribute ${key} is unsupported`,
      });
}
