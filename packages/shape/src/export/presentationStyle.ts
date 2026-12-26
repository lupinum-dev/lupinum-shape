import type { Presentation } from "../schema/shapeDocument";

export type ResolvedPresentationStyle = {
  preset: PresetName;
  sheet: {
    background: string;
    margin: number;
    frame: Required<NonNullable<NonNullable<Presentation["sheet"]>["frame"]>>;
  };
  mark: Required<Omit<NonNullable<Presentation["mark"]>, "color">> &
    Pick<NonNullable<Presentation["mark"]>, "color">;
  guides: Required<NonNullable<Presentation["guides"]>>;
  dimensions: Required<NonNullable<Presentation["dimensions"]>>;
  circleLabels: NonNullable<Presentation["circleLabels"]>;
};

// All lengths are sheet units; guide overshoot is a fraction of the content's larger side.
type PresetName = NonNullable<Presentation["preset"]>;

const presets: Record<PresetName, ResolvedPresentationStyle> = {
  construction: preset(
    "construction",
    "#f3f0ec",
    80,
    "none",
    "solid",
    "#111111",
    1.5,
    {
      color: "#d7262e",
      width: 1.2,
      dash: "solid",
      overshoot: 0.08,
      centers: true,
      centerlines: true,
      outlines: true,
      handles: true,
    },
    {
      strokeWidths: true,
      overall: false,
      arcAngles: false,
      color: "#d7262e",
      width: 1,
      textColor: "#d7262e",
      textSize: 16,
      font: "sans",
      terminator: "tick",
      terminatorSize: 8,
      extensionGap: 4,
      precision: 1,
      label: "value",
    },
    "none",
  ),
  technical: preset(
    "technical",
    "#ffffff",
    100,
    "title",
    "ghost",
    "#111111",
    1.5,
    {
      color: "#111111",
      width: 0.8,
      dash: "dashed",
      overshoot: 0.05,
      centers: true,
      centerlines: true,
      outlines: true,
      handles: true,
    },
    {
      strokeWidths: true,
      overall: true,
      arcAngles: true,
      color: "#111111",
      width: 0.8,
      textColor: "#111111",
      textSize: 14,
      font: "mono",
      terminator: "arrow",
      terminatorSize: 10,
      extensionGap: 4,
      precision: 0,
      label: "nameValue",
    },
    "radius",
  ),
  minimal: preset(
    "minimal",
    "#f6f6f6",
    90,
    "none",
    "solid",
    "#111111",
    1.5,
    {
      color: "#9a9a9a",
      width: 1,
      dash: "dashed",
      overshoot: 0.12,
      centers: false,
      centerlines: false,
      outlines: false,
      handles: false,
    },
    {
      strokeWidths: false,
      overall: false,
      arcAngles: false,
      color: "#6b6b6b",
      width: 1,
      textColor: "#6b6b6b",
      textSize: 15,
      font: "sans",
      terminator: "tick",
      terminatorSize: 7,
      extensionGap: 5,
      precision: 0,
      label: "value",
    },
    "none",
  ),
  night: preset(
    "night",
    "#2b2b2d",
    90,
    "none",
    "solid",
    "#ffffff",
    1.5,
    {
      color: "#8d8d8f",
      width: 1,
      dash: "solid",
      overshoot: 0.1,
      centers: false,
      centerlines: false,
      outlines: false,
      handles: false,
    },
    {
      strokeWidths: false,
      overall: false,
      arcAngles: false,
      color: "#bdbdbd",
      width: 1,
      textColor: "#e6e6e6",
      textSize: 15,
      font: "sans",
      terminator: "dot",
      terminatorSize: 5,
      extensionGap: 4,
      precision: 0,
      label: "value",
    },
    "ratio",
  ),
};

function preset(
  name: PresetName,
  background: string,
  margin: number,
  frame: ResolvedPresentationStyle["sheet"]["frame"]["kind"],
  mode: ResolvedPresentationStyle["mark"]["mode"],
  outlineColor: string,
  outlineWidth: number,
  guides: ResolvedPresentationStyle["guides"],
  dimensions: Omit<ResolvedPresentationStyle["dimensions"], "unit" | "extensionOvershoot">,
  circleLabels: ResolvedPresentationStyle["circleLabels"],
): ResolvedPresentationStyle {
  return {
    preset: name,
    sheet: {
      background,
      margin,
      frame: { kind: frame, title: "", subtitle: "", author: "", date: "" },
    },
    mark: {
      mode,
      ghostOpacity: 0.18,
      outlineColor,
      outlineWidth,
      ...(name === "night" ? { color: "#ffffff" } : {}),
    },
    guides,
    dimensions: { ...dimensions, extensionOvershoot: 6, unit: "" },
    circleLabels,
  };
}

export function resolvePresentationStyle(presentation?: Presentation): ResolvedPresentationStyle {
  const defaults = presets[presentation?.preset ?? "construction"];
  return {
    preset: defaults.preset,
    sheet: {
      ...defaults.sheet,
      ...presentation?.sheet,
      frame: { ...defaults.sheet.frame, ...presentation?.sheet?.frame },
    },
    mark: { ...defaults.mark, ...presentation?.mark },
    guides: { ...defaults.guides, ...presentation?.guides },
    dimensions: { ...defaults.dimensions, ...presentation?.dimensions },
    circleLabels: presentation?.circleLabels ?? defaults.circleLabels,
  };
}
