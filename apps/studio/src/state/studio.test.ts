import { describe, expect, it, vi } from "vitest";
import { projectJsonFromDocument } from "@lupinum/shape/export";
import { cornerPoints } from "../core/corners";
import { FillTool } from "../core/tools/pickTools";
import { runCommandLine } from "./commandLine";
import { operationForKey } from "./operations";
import { createStudio } from "./studio";
import { worldToScreen } from "../core/camera";

/** Types each entry in the command line, as a designer does. */
function type(studio: ReturnType<typeof createStudio>, ...entries: string[]) {
  for (const entry of entries) {
    const result = runCommandLine(studio, entry);
    if (!result.ok) throw new Error(`${entry}: ${result.message}`);
  }
}

function square(studio: ReturnType<typeof createStudio>, x: number, y: number, size: number) {
  type(studio, "line", `${x},${y}`, `@${size},0`, `@0,${size}`, `@${-size},0`, "close");
  studio.tool.value.escape();
}

describe("drawing closed outlines", () => {
  it.each([
    ["typing the start point again", `0,0`],
    ["the close command", "close"],
  ])("closes the chain with %s", (_, last) => {
    const studio = createStudio();
    studio.newDocument();
    type(studio, "line", "0,0", "@10,0", "@0,10", last);
    expect(studio.scene.value.loops).toHaveLength(1);
    expect(studio.doc.value.sketch.points).toHaveLength(3);
  });

  it("draws an arc from a typed sweep, the long way round when asked", () => {
    const studio = createStudio();
    studio.newDocument();
    // Counter-clockwise on screen is positive, as for every typed angle.
    type(studio, "arc", "0,0", "10,0", "-270");
    studio.tool.value.escape();

    const arc = studio.scene.value.entities.find((entity) => entity.kind === "arc");
    if (arc?.kind !== "arc") throw new Error("no arc");
    expect(Math.abs(arc.endAngle - arc.startAngle)).toBeCloseTo((3 * Math.PI) / 2, 9);
    // Clockwise on screen from 3 o'clock passes 6 o'clock first: model y grows.
    expect(arc.sweepDirection).toBe("positive");
  });

  // Catches the Radius field being shown after the center but ignored.
  it("draws an arc from a typed radius and sweep", () => {
    const studio = createStudio();
    studio.newDocument();
    type(studio, "arc", "0,0", "25", "90");
    studio.tool.value.escape();

    const arc = studio.scene.value.entities.find((entity) => entity.kind === "arc");
    if (arc?.kind !== "arc") throw new Error("no arc");
    expect(arc.radius).toBeCloseTo(25, 9);
    expect(Math.abs(arc.endAngle - arc.startAngle)).toBeCloseTo(Math.PI / 2, 9);
  });

  it("draws an arc from typed points, the shorter way round", () => {
    const studio = createStudio();
    studio.newDocument();
    type(studio, "arc", "50,50", "100,50", "50,0");
    type(studio, "line", "50,0", "50,50", "100,50");
    studio.tool.value.escape();

    // A quarter disc, not the three-quarter one.
    expect(studio.scene.value.loops).toHaveLength(1);
    expect(studio.scene.value.loops[0]!.area).toBeCloseTo((Math.PI * 50 ** 2) / 4, -1);
  });

  it("joins two open ends that lie on one spot", () => {
    const studio = createStudio();
    studio.newDocument();
    // A triangle whose last end lies on its first point without joining it.
    const at = (x: number, y: number) => ({ kind: "new" as const, point: { x, y } });
    const last = () => ({
      kind: "existing" as const,
      pointId: studio.doc.value.sketch.points.at(-1)!.id,
    });
    const line = (
      start: ReturnType<typeof at> | ReturnType<typeof last>,
      end: ReturnType<typeof at>,
    ) => studio.run({ payload: { construction: false, end, start }, type: "createLine" });
    line(at(0, 0), at(10, 0));
    line(last(), at(0, 10));
    line(last(), at(0, 1));
    // Drawing joins an end that lands on a point; a file saved before that did
    // not. Move the end onto the start in the file and open it.
    const saved = studio.doc.value;
    const end = saved.sketch.points.find((point) => point.x === 0 && point.y === 1)!;
    studio.openProject(
      projectJsonFromDocument({
        ...saved,
        sketch: {
          ...saved.sketch,
          points: saved.sketch.points.map((point) =>
            point.id === end.id ? { ...point, y: 0 } : point,
          ),
        },
      }),
    );
    expect(studio.scene.value.loops).toHaveLength(0);

    const overlapping = studio.doc.value.sketch.points.find(
      (point) => point.x === 0 && point.y === 0,
    )!;
    studio.selection.value = [{ kind: "point", pointId: overlapping.id }];
    studio.relation("coincident");

    expect(studio.scene.value.loops).toHaveLength(1);
  });

  it("makes a new outline inside a filled shape its hole, in one undo step", () => {
    const studio = createStudio();
    studio.newDocument();
    square(studio, 0, 0, 100);
    const loop = studio.scene.value.loops[0]!;
    studio.run({
      payload: {
        fill: "currentColor",
        fillRule: "evenodd",
        holeSeedEntityIds: [],
        outerSeedEntityId: loop.entityIds[0]!,
      },
      type: "createRegion",
    });

    square(studio, 30, 30, 40);

    expect(studio.scene.value.regions[0]!.holeContourIds).toHaveLength(1);
    studio.undo();
    expect(studio.scene.value.loops).toHaveLength(1);
    expect(studio.doc.value.sketch.regions[0]!.holeSeedEntityIds).toHaveLength(0);
  });
});

describe("filling faces", () => {
  it.each([
    {
      name: "a square",
      outline: (studio: ReturnType<typeof createStudio>) => square(studio, 0, 0, 100),
      cut: ["50,0", "50,100"],
    },
    {
      name: "a full circle, from one side to the other",
      outline: (studio: ReturnType<typeof createStudio>) => {
        type(studio, "circle", "50,50", "50");
        studio.tool.value.escape();
      },
      cut: ["0,50", "100,50"],
    },
    {
      name: "a half disc, ending on its arc",
      outline: (studio: ReturnType<typeof createStudio>) => {
        studio.run({
          payload: {
            center: { kind: "new", point: { x: 50, y: 50 } },
            construction: false,
            end: { kind: "new", point: { x: 0, y: 50 } },
            start: { kind: "new", point: { x: 100, y: 50 } },
            sweepDirection: "positive",
          },
          type: "createArc",
        });
        type(studio, "line", "0,50", "100,50");
        studio.tool.value.escape();
      },
      // On the arc to four decimals, as a designer types it.
      cut: ["30,50", "30,95.8258"],
    },
  ])("joins a cut typed across $name, so it parts into two faces", ({ outline, cut }) => {
    const studio = createStudio();
    studio.newDocument();
    outline(studio);
    expect(studio.scene.value.loops).toHaveLength(1);
    const edges = studio.scene.value.entities.length;

    type(studio, "line", ...cut);
    studio.tool.value.escape();

    expect(studio.scene.value.loops).toHaveLength(2);
    studio.undo();
    expect(studio.scene.value.loops).toHaveLength(1);
    expect(studio.scene.value.entities).toHaveLength(edges);
  });

  it("says where an outline is open when Fill finds no closed shape", () => {
    const studio = createStudio();
    studio.newDocument();
    // A curve left open: its control points are not open ends.
    studio.run({
      payload: {
        construction: false,
        control1: { kind: "new", point: { x: 0, y: 40 } },
        control2: { kind: "new", point: { x: 60, y: 40 } },
        end: { kind: "new", point: { x: 60, y: 0 } },
        start: { kind: "new", point: { x: 0, y: 0 } },
      },
      type: "createBezier",
    });
    type(studio, "line", "60,0", "30,-20");
    studio.tool.value.escape();

    const fill = new FillTool(studio.host);
    const at = { x: 30, y: 10 };
    fill.down({
      alt: false,
      hit: null,
      mod: false,
      screen: at,
      shift: false,
      snap: { guides: [], kind: "free", label: "", point: at },
      world: at,
    });

    expect(studio.messages.value.at(-1)?.text).toContain("2 open ends, one at 0, 0");
  });

  it("fills the lens where two circles overlap, bounded by their arcs", () => {
    const studio = createStudio();
    studio.newDocument();
    for (const center of ["75,70", "145,70"]) {
      type(studio, "circle", center, "60");
      studio.tool.value.escape();
    }

    const fill = new FillTool(studio.host);
    const at = { x: 110, y: 70 };
    fill.move({
      alt: false,
      hit: null,
      mod: false,
      screen: at,
      shift: false,
      snap: { guides: [], kind: "free", label: "", point: at },
      world: at,
    });
    fill.down({
      alt: false,
      hit: null,
      mod: false,
      screen: at,
      shift: false,
      snap: { guides: [], kind: "free", label: "", point: at },
      world: at,
    });

    const region = studio.scene.value.regions[0]!;
    expect(region.d.match(/A/g)).toHaveLength(2);
    // A new colour keeps the area: the lens stays a lens.
    studio.setRegionFill(region.id, "#f0612a");
    expect(studio.scene.value.regions[0]!.d).toBe(region.d);
  });

  it("grows a fill with Shift-click into one shape with one outline", () => {
    const studio = createStudio();
    studio.newDocument();
    for (const center of ["75,70", "145,70"]) {
      type(studio, "circle", center, "60");
      studio.tool.value.escape();
    }
    const fill = new FillTool(studio.host);
    for (const [x, shift] of [
      [40, false],
      [110, true],
      [180, true],
    ] as const) {
      const at = { x, y: 70 };
      fill.down({
        alt: false,
        hit: null,
        mod: false,
        screen: at,
        shift,
        snap: { guides: [], kind: "free", label: "", point: at },
        world: at,
      });
    }

    expect(studio.scene.value.regions).toHaveLength(1);
    // The union of two circles: two outer arcs, no lens edges inside.
    expect(studio.scene.value.regions[0]!.d.match(/A/g)).toHaveLength(2);
  });

  it("fills one part of a cut band without taking its neighbour as a hole", () => {
    const studio = createStudio();
    studio.newDocument();
    // A C-shaped band; a slanted cut parts it. The cut's outer end lies level
    // with the inner edge, which once made the lower part look inside the upper.
    type(studio, "line", "0,40", "0,100", "100,100", "100,85", "30,85", "30,50", "30,30");
    type(studio, "100,30", "100,0", "0,0", "close");
    studio.tool.value.escape();
    type(studio, "line", "0,40", "30,50");
    studio.tool.value.escape();

    const fill = new FillTool(studio.host);
    const at = { x: 50, y: 15 };
    fill.down({
      alt: false,
      hit: null,
      mod: false,
      screen: at,
      shift: false,
      snap: { guides: [], kind: "free", label: "", point: at },
      world: at,
    });

    expect(studio.scene.value.regions).toHaveLength(1);
    expect(studio.scene.value.regions[0]!.holeContourIds).toEqual([]);
  });

  it("fills each face of a frame that spokes cut into parts", () => {
    const studio = createStudio();
    studio.newDocument();
    // A picture frame with mitred corners: the centre face has no edge of
    // its own, every edge borders a frame part as well.
    square(studio, 0, 0, 100);
    square(studio, 30, 30, 40);
    for (const [from, to] of [
      ["0,0", "30,30"],
      ["100,0", "70,30"],
      ["100,100", "70,70"],
      ["0,100", "30,70"],
    ])
      type(studio, "line", from!, to!);
    studio.tool.value.escape();
    expect(studio.scene.value.loops).toHaveLength(5);

    const fill = new FillTool(studio.host);
    for (const [x, y] of [
      [50, 50],
      [50, 10],
      [90, 50],
      [50, 90],
      [10, 50],
    ] as const) {
      const at = { x, y };
      fill.down({
        alt: false,
        hit: null,
        mod: false,
        screen: at,
        shift: false,
        snap: { guides: [], kind: "free", label: "", point: at },
        world: at,
      });
    }

    const faces = studio.scene.value.regions.map((region) => region.outerContourId);
    expect(new Set(faces).size).toBe(5);
  });
});

describe("strokes", () => {
  it("strokes a selected path once, not once per edge", () => {
    const studio = createStudio();
    studio.newDocument();
    type(studio, "line", "0,0", "40,0", "40,30", "80,30");
    studio.tool.value.escape();

    studio.addStroke(studio.doc.value.sketch.entities.map((entity) => entity.id));

    expect(studio.doc.value.sketch.strokes).toHaveLength(1);
    expect(studio.scene.value.strokes[0]!.path.entityIds).toHaveLength(3);
  });
});

describe("picking", () => {
  it("steps to the next point under the pointer when the same spot is clicked again", () => {
    const studio = createStudio();
    studio.newDocument();
    // A curve whose first handle lies almost on its start point.
    studio.run({
      payload: {
        construction: false,
        control1: { kind: "new", point: { x: 1, y: 0 } },
        control2: { kind: "new", point: { x: 60, y: 40 } },
        end: { kind: "new", point: { x: 100, y: 40 } },
        start: { kind: "new", point: { x: 0, y: 0 } },
      },
      type: "createBezier",
    });
    const screen = worldToScreen(studio.camera.value, { x: 0.5, y: 0 });
    const event = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const click = () => {
      studio.pointerDown(screen, event, null);
      studio.pointerUp(screen, event, null);
      now += 1000;
      const ref = studio.selection.value[0];
      return ref?.kind === "point"
        ? studio.doc.value.sketch.points.find((p) => p.id === ref.pointId)
        : undefined;
    };
    const first = click();
    const second = click();
    expect([first?.x, second?.x].sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([0, 1]);
  });
});

describe("drawing symmetric", () => {
  it("mirrors each new edge across the axis, so half an outline closes into a whole", () => {
    const studio = createStudio();
    studio.newDocument();
    type(studio, "line", "0,-50", "0,200");
    studio.tool.value.escape();
    const axis = studio.doc.value.sketch.entities[0]!;
    studio.setSymmetryAxis(axis.id);

    type(studio, "line", "0,0", "60,20", "40,100", "0,120");
    studio.tool.value.escape();

    expect(studio.scene.value.loops).toHaveLength(1);
    expect(studio.scene.value.loops[0]!.entityIds).toHaveLength(6);
    // One undo removes an edge together with its mirror image.
    studio.undo();
    expect(studio.scene.value.entities.filter((entity) => !entity.construction)).toHaveLength(4);
  });
});

describe("lock layout", () => {
  it("ties circles down to their position: centres placed, radii kept", () => {
    const studio = createStudio();
    studio.newDocument();
    for (const [center, radius] of [
      ["75,70", "60"],
      ["145,70", "60"],
    ]) {
      type(studio, "circle", center!, radius!);
      studio.tool.value.escape();
    }

    studio.lockLayout();

    expect(studio.scene.value.analysis.degreesOfFreedom).toBe(2);
  });

  it("ties a closed curve shape down to its position, handles included", () => {
    const studio = createStudio();
    studio.newDocument();
    const at = (x: number, y: number) => ({ kind: "new" as const, point: { x, y } });
    studio.run({
      payload: {
        construction: false,
        control1: at(30, -10),
        control2: at(90, 20),
        end: at(100, 60),
        start: at(0, 0),
      },
      type: "createBezier",
    });
    const [start, end] = [
      studio.doc.value.sketch.points.find((point) => point.x === 0 && point.y === 0)!,
      studio.doc.value.sketch.points.find((point) => point.x === 100 && point.y === 60)!,
    ];
    studio.run({
      payload: {
        construction: false,
        control1: at(70, 110),
        control2: at(-20, 60),
        end: { kind: "existing", pointId: start.id },
        start: { kind: "existing", pointId: end.id },
      },
      type: "createBezier",
    });

    studio.lockLayout();

    expect(studio.scene.value.analysis.degreesOfFreedom).toBe(2);
  });

  // Several full solves on a 14-point outline: slow under a parallel suite.
  it("ties a hexagon with slanted edges and a hole down to its position", () => {
    const studio = createStudio();
    studio.newDocument();
    type(studio, "line", "272,256", "@392,-256", "@392,256", "@0,605", "@-272,0");
    type(studio, "@-392,256", "@-392,-256", "@0,-605", "close");
    type(studio, "330,861", "@274,-179", "@122,0", "@0,-426", "@-274,179", "@-122,0", "close");
    studio.tool.value.escape();

    studio.lockLayout();

    expect(studio.scene.value.positionOnly).toBe(true);
    expect(studio.scene.value.analysis.degreesOfFreedom).toBe(2);
  }, 20_000);
});

describe("corner radius", () => {
  it("offers the corners where a line meets an arc, and rounds them", () => {
    const studio = createStudio();
    studio.newDocument();
    // A quarter disc: two lines and a quarter arc.
    studio.run({
      payload: {
        center: { kind: "new", point: { x: 0, y: 0 } },
        construction: false,
        end: { kind: "new", point: { x: 0, y: 100 } },
        start: { kind: "new", point: { x: 100, y: 0 } },
        sweepDirection: "positive",
      },
      type: "createArc",
    });
    type(studio, "line", "0,100", "0,0", "100,0");
    studio.tool.value.escape();

    const corners = cornerPoints(studio.scene.value);
    expect(corners).toHaveLength(3);
    studio.setCorners(corners, "5");
    expect(studio.scene.value.roundings.size).toBe(3);
  });

  it("rounds every corner of a shape and links them to one name, in one undo step", () => {
    const studio = createStudio();
    studio.newDocument();
    square(studio, 0, 0, 100);
    const corners = cornerPoints(studio.scene.value);
    expect(corners).toHaveLength(4);

    studio.setCorners(corners, "corner = 8");

    const radii = () => corners.map((pointId) => studio.scene.value.roundings.get(pointId)?.radius);
    expect(radii()).toEqual([8, 8, 8, 8]);
    // The sketch keeps its sharp corners; only the outline rounds.
    expect(studio.doc.value.sketch.points).toHaveLength(4);
    expect(studio.scene.value.loops[0]!.d.match(/A 8 8/g)).toHaveLength(4);

    type(studio, "corner = 12");
    expect(radii()).toEqual([12, 12, 12, 12]);
    studio.undo();
    studio.undo();
    expect(studio.scene.value.roundings.size).toBe(0);
    expect(studio.tableParameter("corner")).toBeUndefined();
  });
});

describe("golden rectangle", () => {
  // Catches the golden construction landing as loose lines and arcs (about 90
  // free values) instead of one construction sized by one dimension.
  it("adds one construction that only its position leaves free, sized by golden", () => {
    const studio = createStudio();
    studio.newDocument();
    type(studio, "golden", "10,20", "310,200");

    expect(studio.scene.value.analysis.degreesOfFreedom).toBe(2);
    expect(studio.scene.value.entities.every((entity) => entity.construction)).toBe(true);
    type(studio, "golden = 500");
    const xs = studio.doc.value.sketch.points.map((point) => point.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(500, 6);
  });
});

describe("selection first", () => {
  // Catches Dimension ignoring what was selected before it started.
  it("measures the selected edge when Dimension starts", () => {
    const studio = createStudio();
    studio.newDocument();
    type(studio, "line", "0,0", "@40,0");
    studio.tool.value.escape();
    const line = studio.scene.value.entities.find((entity) => entity.kind === "line")!;
    studio.host.select([{ entityId: line.id, kind: "entity" }]);

    type(studio, "dimension");

    expect(studio.tool.value.prompt()).toMatch(/^Pick a second item/);
  });
});

describe("rotate and scale", () => {
  // Catches the angle's sign flipping: a typed 90 turns counter-clockwise on screen (up).
  it.each([
    ["rotate", "90", { x: 0, y: -40 }],
    ["scale", "1.5", { x: 60, y: 0 }],
  ])("%s %s about the start moves the end to %o", (command, amount, end) => {
    const studio = createStudio();
    studio.newDocument();
    type(studio, "line", "0,0", "@40,0");
    studio.tool.value.escape();
    const line = studio.scene.value.entities.find((entity) => entity.kind === "line")!;
    studio.host.select([{ entityId: line.id, kind: "entity" }]);

    type(studio, command, "0,0", amount);

    const moved = studio.scene.value.entities.find((entity) => entity.kind === "line");
    if (moved?.kind !== "line") throw new Error("no line");
    expect(moved.end.x).toBeCloseTo(end.x, 6);
    expect(moved.end.y).toBeCloseTo(end.y, 6);
  });
});

describe("keeping the designer's work", () => {
  it.each([
    ["New", (studio: ReturnType<typeof createStudio>) => studio.newDocument()],
    [
      "Open",
      (studio: ReturnType<typeof createStudio>) =>
        studio.openProject(projectJsonFromDocument(createStudio().doc.value)),
    ],
  ])("%s can be undone, and Save then asks for a file again", (_, replace) => {
    const studio = createStudio();
    square(studio, 0, 0, 10);
    replace(studio);
    studio.file.value = { name: "other.lshape.json", handle: null };
    expect(studio.scene.value.entities).toHaveLength(0);
    studio.undo();
    expect(studio.scene.value.entities).toHaveLength(4);
    expect(studio.file.value).toBeNull();
  });

  it("says once when the browser cannot keep changes, and puts aside a mark it cannot read", () => {
    const store = new Map([["lupinum-studio:project", '{"version":999,"title":"precious"}']]);
    let full = false;
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (full) throw new Error("QuotaExceededError");
        store.set(key, value);
      },
    });
    try {
      const studio = createStudio();
      studio.setTitle("Next");
      expect([...store.values()].some((value) => value.includes("precious"))).toBe(true);
      expect(
        studio.messages.value.filter(({ text }) => text.includes("cannot be read")),
      ).toHaveLength(1);
      full = true;
      studio.setTitle("Lost");
      studio.setTitle("Lost again");
      expect(studio.messages.value.filter(({ text }) => text.includes("cannot keep"))).toHaveLength(
        1,
      );
      expect(studio.autosaved.value).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("deletes with the key in Build only", () => {
    const plain = { mod: false, shift: false };
    expect(operationForKey("Backspace", plain, "build")?.id).toBe("delete");
    expect(operationForKey("Delete", plain, "present")).toBeUndefined();
  });
});

it("a typed length sets the length of a slanted line that has only a width", () => {
  const studio = createStudio();
  studio.newDocument();
  type(studio, "line", "0,0", "60,80");
  studio.tool.value.escape();
  const line = studio.scene.value.entities[0]!;
  if (line.kind !== "line") throw new Error("no line");
  studio.run({
    payload: {
      first: { kind: "point", pointId: line.startPointId },
      mode: "horizontal",
      role: "reference-if-redundant",
      second: { kind: "point", pointId: line.endPointId },
    },
    type: "addLinearDimension",
  });
  studio.setMeasure(line.id, "120");
  const drawn = studio.scene.value.entities[0]!;
  if (drawn.kind !== "line") throw new Error("no line");
  expect(Math.hypot(drawn.end.x - drawn.start.x, drawn.end.y - drawn.start.y)).toBeCloseTo(120, 6);
});
