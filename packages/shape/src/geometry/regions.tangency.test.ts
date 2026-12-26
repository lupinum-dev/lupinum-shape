import { expect, it } from "vitest";
import { sketchFixture } from "../test/sketchFixture";
import { entityId } from "../test/idHelpers";
import { unsafeBrandRegionId } from "../model/ids";
import { parseSupportedSvgPath, svgIdentityMatrix } from "../export/svgPathData";
import { svgSubpathBounds } from "../export/svgBasicElements";
import { rebuildRegions } from "./regions";

// Wrong behavior: a face beyond tangent contacts inherits the box's membership
// from a witness on a numerical sliver, leaking the fill out of the selected box.
it("keeps area fills inside their box across internal and external tangent contacts", () => {
  // Two internally tangent pairs enclose the unwanted face; the fifth circle
  // touches both inner circles externally at the two upper box corners.
  const outerX = Math.sqrt(100 - 6.6 ** 2) - 2.5;
  const contactY = Math.sqrt(16 - 2.5 ** 2);
  const corners = [
    { x: -0.625, y: contactY * 0.75 },
    { x: 0.625, y: contactY * 0.75 },
    { x: 0.625, y: 1 },
    { x: -0.625, y: 1 },
  ];
  for (const scale of [1, 10, 100]) {
    const at = (point: { x: number; y: number }) => ({ x: point.x * scale, y: point.y * scale });
    const state = sketchFixture({
      constraints: [],
      dimensions: [],
      weldByCoordinate: true,
      entities: [
        ...[
          { id: "outer-left", x: outerX, y: -6.6, radius: 13 },
          { id: "outer-right", x: -outerX, y: -6.6, radius: 13 },
          { id: "inner-left", x: -2.5, y: 0, radius: 3 },
          { id: "inner-right", x: 2.5, y: 0, radius: 3 },
          { id: "contact", x: 0, y: contactY, radius: 1 },
        ].map(
          (circle) =>
            ({
              id: entityId(circle.id),
              kind: "circle",
              center: at(circle),
              radius: circle.radius * scale,
              construction: false,
              appearance: { stroke: "none" },
            }) satisfies Parameters<typeof sketchFixture>[0]["entities"][number],
        ),
        ...corners.map(
          (start, index) =>
            ({
              id: entityId(`box-${index}`),
              kind: "line",
              start: at(start),
              end: at(corners[(index + 1) % corners.length]!),
              construction: false,
              appearance: { stroke: "none" },
            }) satisfies Parameters<typeof sketchFixture>[0]["entities"][number],
        ),
      ],
      regions: [
        {
          id: unsafeBrandRegionId("fill"),
          fill: "currentColor",
          fillRule: "nonzero",
          outerSeedEntityId: entityId("outer-left"),
          holeSeedEntityIds: [],
          area: {
            inside: [{ entityId: entityId("outer-left") }, { entityId: entityId("box-0") }],
            outside: ["inner-left", "inner-right", "contact"].map((id) => ({
              entityId: entityId(id),
            })),
          },
        },
      ],
    });
    const result = rebuildRegions(state);
    expect(result.diagnostics).toEqual([]);
    expect(result.regions).toHaveLength(1);
    const parsed = parseSupportedSvgPath(result.regions[0]!.d, svgIdentityMatrix);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error("Expected a supported region path");
    const bounds = svgSubpathBounds(parsed.subpaths);
    expect(bounds?.minX).toBeCloseTo(-0.625 * scale, 8);
    expect(bounds?.maxX).toBeCloseTo(0.625 * scale, 8);
    expect(bounds?.minY).toBeCloseTo(1.6583123951777 * scale, 8);
    expect(bounds?.maxY).toBeCloseTo(2.3418742493994 * scale, 8);
  }
});
