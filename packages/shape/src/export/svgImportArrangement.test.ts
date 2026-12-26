import { describe, expect, it } from "vitest";
import { exportSketchSvg } from "./svgExport";
import { importSupportedSvg } from "./svgImport";
import { rebuildRegions, classifyPointInRegion } from "../geometry/regions";
import type { SketchState } from "../model/sketch";

function imported(body: string): SketchState {
  const result = importSupportedSvg(`<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`);
  expect(result.ok, JSON.stringify(result)).toBe(true);
  if (!result.ok) throw new Error(JSON.stringify(result.losses));
  expect(rebuildRegions(result.sketch).diagnostics).toEqual([]);
  return result.sketch;
}

function paintsAt(state: SketchState, x: number, y: number) {
  return state.regions
    .filter((region) => classifyPointInRegion(state, region.id, { x, y }).membership === "inside")
    .map((region) => region.fill);
}

const first = '<rect x="0" y="0" width="10" height="10" fill="#ff0000"/>';

describe("SVG arrangement import", () => {
  it("reports a painted path with no representable face instead of silently dropping it", () => {
    const result = importSupportedSvg(`<svg>${first}<path d="M0 0H10Z" fill="#0000ff"/></svg>`);
    expect(result).toEqual({
      ok: false,
      losses: [
        {
          code: "invalid-topology",
          detail: "path 2: Source paint has no representable arrangement face",
        },
      ],
    });
  });

  it("preserves an open stroke alongside arranged overlapping paints", () => {
    const state = imported(
      `${first}<rect x="5" y="2" width="10" height="6" fill="#0000ff"/><path d="M20 0L25 5" fill="none" stroke="#000000"/>`,
    );
    expect(state.strokes).toHaveLength(1);
    expect(exportSketchSvg(state).svg).toContain('stroke="#000000"');
  });

  it("exports both paints when a triangle covers a rounded cubic rectangle", () => {
    // Zero endpoint derivatives reproduce the graph self-loops that lost the red face.
    const state = imported(
      '<path d="M10.1731 2.01746C9.969638 0.806984 9.359252 0.201746 8.13848 0.100873 7.528094 0.0000002 5.08655 0 5.08655 0 5.08655 0 2.645006 0.0000002 2.03462 0.100873 0.813848 0.201746 0.203462 0.806984 0.101731 2.01746 0.0000002 2.622698 0 5.04365 0 5.04365 0 5.04365 0.0000002 7.464602 0.101731 8.06984 0.203462 9.280316 0.813848 9.885554 2.03462 9.986427 2.645006 10.0873 5.08655 10.0873 5.08655 10.0873 5.08655 10.0873 7.528094 10.0873 8.13848 9.986427 9.359252 9.885554 9.969638 9.280316 10.071369 8.06984 10.1731 7.464602 10.1731 5.04365 10.1731 5.04365 10.1731 5.04365 10.1723879 2.622698 10.1731 2.01746Z" fill="#ff0000"/><path d="M4.06924 3.0261899999999997L7.121169999999999 5.0436499999999995L4.06924 7.061109999999999Z" fill="#ffffff"/>',
    );
    expect(paintsAt(state, 2, 5)).toEqual(["#ff0000"]);
    expect(paintsAt(state, 5, 5)).toEqual(["#ffffff"]);
    const exported = exportSketchSvg(state);
    expect(exported.pathCount).toBe(2);
    expect(exported.svg).toContain('fill="#ff0000"');
    expect(exported.svg).toContain('fill="#ffffff"');
  });

  it("paints an overlap with the later path's colour", () => {
    const state = imported(`${first}<rect x="5" y="2" width="10" height="6" fill="#0000ff"/>`);
    expect(paintsAt(state, 2, 5)).toEqual(["#ff0000"]);
    expect(paintsAt(state, 7, 5)).toEqual(["#0000ff"]);
    expect(paintsAt(state, 13, 5)).toEqual(["#0000ff"]);
    expect(paintsAt(state, 13, 1)).toEqual([]);
    const reversed = imported(`<rect x="5" y="2" width="10" height="6" fill="#0000ff"/>${first}`);
    expect(paintsAt(reversed, 7, 5)).toEqual(["#ff0000"]);
  });

  it("unions adjacent equal paint into one region without an interior seam", () => {
    const state = imported(`${first}<rect x="5" y="2" width="10" height="6" fill="#ff0000"/>`);
    expect(state.regions).toHaveLength(1);
    expect(paintsAt(state, 2, 5)).toEqual(["#ff0000"]);
    expect(paintsAt(state, 7, 5)).toEqual(["#ff0000"]);
    expect(paintsAt(state, 13, 5)).toEqual(["#ff0000"]);
    const derived = rebuildRegions(state).regions[0]!;
    // The covered left edge of the second rectangle must not remain in the fill boundary.
    expect(derived.entityIds).not.toContain(state.entities[7]!.id);
  });

  it("welds a reversed shared edge and its points into one editable entity", () => {
    const state = imported(`${first}<rect x="10" y="0" width="10" height="10" fill="#0000ff"/>`);
    expect(state.points).toHaveLength(6);
    expect(state.entities).toHaveLength(7);
    expect(paintsAt(state, 5, 5)).toEqual(["#ff0000"]);
    expect(paintsAt(state, 15, 5)).toEqual(["#0000ff"]);
  });

  it.each([
    {
      name: "reversed cubic controls",
      paths:
        '<path d="M0 0C2 3 8 3 10 0L10 -10H0Z" fill="#ff0000"/><path d="M10 0C8 3 2 3 0 0V10H10Z" fill="#0000ff"/>',
      kind: "bezier",
    },
    {
      name: "reversed circular arc",
      paths:
        '<path d="M0 0A5 5 0 0 1 10 0V10H0Z" fill="#ff0000"/><path d="M10 0A5 5 0 0 0 0 0V-10H10Z" fill="#0000ff"/>',
      kind: "arc",
    },
  ])("welds $name", ({ paths, kind }) => {
    const state = imported(paths);
    expect(state.entities).toHaveLength(7);
    expect(state.entities.filter((entity) => entity.kind === kind)).toHaveLength(1);
    expect(paintsAt(state, 5, -8)).toEqual([kind === "bezier" ? "#ff0000" : "#0000ff"]);
    expect(paintsAt(state, 5, 8)).toEqual([kind === "bezier" ? "#0000ff" : "#ff0000"]);
  });

  it("welds shared endpoints within the model coordinate tolerance", () => {
    const state = imported(
      `${first}<rect x="10.0000000005" y="0" width="10" height="10" fill="#0000ff"/>`,
    );
    expect(state.points).toHaveLength(6);
    expect(state.entities).toHaveLength(7);
  });

  it("joins every coincident centre when paths share semicircles", () => {
    const state = imported(
      '<path d="M0 0A5 5 0 0 1 10 0A5 5 0 0 1 0 0Z" fill="#ff0000"/><path d="M0 0A5 5 0 0 0 10 0A5 5 0 0 0 0 0Z" fill="#0000ff"/>',
    );
    expect(state.points).toHaveLength(3);
    expect(state.entities).toHaveLength(2);
    expect(paintsAt(state, 5, 1)).toEqual(["#0000ff"]);
    expect(paintsAt(state, 5, -1)).toEqual(["#0000ff"]);
  });

  it("keeps area paint tied to loops when geometry moves", () => {
    const state = imported(
      '<circle cx="0" cy="0" r="10" fill="#ff0000"/><circle cx="8" cy="0" r="10" fill="#0000ff"/>',
    );
    const second = state.entities[1]!;
    if (second.kind !== "circle") throw new Error("Expected a circle");
    const moved = {
      ...state,
      points: state.points.map((point) =>
        point.id === second.centerPointId ? { ...point, x: 12 } : point,
      ),
    };
    expect(rebuildRegions(moved).diagnostics).toEqual([]);
    expect(paintsAt(moved, 1, 1)).toEqual(["#ff0000"]);
    expect(paintsAt(moved, 5, 1)).toEqual(["#0000ff"]);
    expect(paintsAt(moved, 20, 1)).toEqual(["#0000ff"]);
  });

  it.each(["evenodd", "nonzero"])("respects %s in overlapping compound paths", (rule) => {
    const state = imported(
      `<path d="M0 0H20V20H0Z M5 5H15V15H5Z" fill="#ff0000" fill-rule="${rule}"/><rect x="18" y="2" width="5" height="5" fill="#0000ff"/>`,
    );
    expect(paintsAt(state, 10, 10)).toEqual(rule === "evenodd" ? [] : ["#ff0000"]);
    expect(paintsAt(state, 19, 3)).toEqual(["#0000ff"]);
  });

  it("names the source path when disconnected faces cannot be expressed", () => {
    const result = importSupportedSvg(
      '<svg><path d="M0 0L10 10L0 10L10 0Z" fill="#ff0000"/><rect x="4" y="1" width="2" height="8" fill="#0000ff"/></svg>',
    );
    expect(result).toEqual({
      ok: false,
      losses: [
        {
          code: "invalid-topology",
          detail: "path 1: Disconnected painted faces cannot be distinguished by closed loop seeds",
        },
      ],
    });
  });

  it("keeps classic seeds and geometry for separate non-overlapping paths", () => {
    const state = imported(`${first}<rect x="20" y="0" width="10" height="10" fill="#0000ff"/>`);
    expect(state.entities.map((entity) => entity.id)).toEqual([
      "svg-e1",
      "svg-e2",
      "svg-e3",
      "svg-e4",
      "svg-e5",
      "svg-e6",
      "svg-e7",
      "svg-e8",
    ]);
    expect(state.points).toHaveLength(8);
    expect(state.regions).toEqual([
      {
        id: "svg-r1",
        fill: "#ff0000",
        fillRule: "nonzero",
        outerSeedEntityId: "svg-e1",
        holeSeedEntityIds: [],
      },
      {
        id: "svg-r2",
        fill: "#0000ff",
        fillRule: "nonzero",
        outerSeedEntityId: "svg-e5",
        holeSeedEntityIds: [],
      },
    ]);
  });

  it("keeps disconnected groups of equal paint separate", () => {
    const state = imported(
      `${first}<rect x="10" y="0" width="10" height="10" fill="#ff0000"/><rect x="30" y="0" width="10" height="10" fill="#ff0000"/>`,
    );
    expect(state.regions).toHaveLength(2);
  });
});
