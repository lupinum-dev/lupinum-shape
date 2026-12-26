import { goldenLayout, type GoldenLayout } from "@lupinum/shape/geometry";
import type { SketchPoint } from "@lupinum/shape/model";
import { dist, formatNumber } from "../geometry";
import { placedFromSnap, placedTyped, type Placed } from "./drawTools";
import { Tool, type HudField, type Overlay, type Pointer } from "./types";

/**
 * Golden rectangle: pick a corner, then the far end of the long side (or type
 * its length). One construction, sized by one named dimension; never exported.
 */
export class GoldenTool extends Tool {
  readonly id = "golden" as const;
  readonly title = "Golden rectangle";
  private corner: Placed | null = null;
  private pointerAt: SketchPoint | null = null;
  private typedWidth: number | null = null;

  prompt() {
    return this.corner
      ? "Pick the far end of the long side, or type its length"
      : "Pick a corner of the golden rectangle, or type X,Y";
  }

  anchor() {
    return this.corner?.point;
  }

  private layout(): GoldenLayout | null {
    if (!this.corner) return null;
    const pointer = this.pointerAt ?? this.corner.point;
    const dx = pointer.x - this.corner.point.x;
    const dy = pointer.y - this.corner.point.y;
    const width = this.typedWidth ?? Math.abs(dx);
    if (width < 1e-6) return null;
    return goldenLayout(this.corner.point, width, { x: dx < 0 ? -1 : 1, y: dy < 0 ? -1 : 1 });
  }

  fields(): HudField[] {
    if (!this.corner) return [];
    const layout = this.layout();
    const width = layout ? dist(layout.lines[0]![0], layout.lines[0]![1]) : null;
    return [
      {
        key: "width",
        label: "Length",
        locked: this.typedWidth !== null,
        unit: "",
        value: width === null ? null : Number(formatNumber(width)),
      },
    ];
  }

  setField(_key: string, value: number | null) {
    this.typedWidth = value === null ? null : Math.abs(value);
  }

  move(pointer: Pointer) {
    this.pointerAt = pointer.snap.point;
  }

  down(pointer: Pointer) {
    if (!this.corner) this.corner = placedFromSnap(pointer.snap);
    else this.place();
  }

  typePoint(point: SketchPoint) {
    if (!this.corner) this.corner = placedTyped(this.host, point);
    else {
      this.pointerAt = point;
      this.place();
    }
    return true;
  }

  commit() {
    if (!this.corner || this.typedWidth === null) return false;
    this.place();
    return true;
  }

  escape() {
    if (!this.corner) return false;
    this.corner = null;
    this.typedWidth = null;
    return true;
  }

  /** `golden`, or `golden2` when a golden rectangle already has that name. */
  private freeName() {
    const taken = new Set(
      this.host
        .scene()
        .dimensions.flatMap((entry) => (entry.dimension.name ? [entry.dimension.name] : [])),
    );
    let name = "golden";
    for (let index = 2; taken.has(name); index += 1) name = `golden${index}`;
    return name;
  }

  private place() {
    const layout = this.layout();
    if (!layout) {
      this.host.say("The golden rectangle needs a length", "warn");
      return;
    }
    const name = this.freeName();
    const width = dist(layout.lines[0]![0], layout.lines[0]![1]);
    const pointer = this.pointerAt ?? this.corner!.point;
    const result = this.host.run(
      {
        payload: {
          corner: this.corner!.point,
          name,
          toward: {
            x: pointer.x < this.corner!.point.x ? -1 : 1,
            y: pointer.y < this.corner!.point.y ? -1 : 1,
          },
          width,
        },
        type: "createGoldenLayout",
      },
      "Golden rectangle",
    );
    if (result.status === "committed")
      this.host.say(
        `Golden rectangle drawn as construction. Its size is ${name} = ${formatNumber(width)}; change it and every square follows.`,
        "success",
      );
    this.corner = null;
    this.typedWidth = null;
  }

  overlay(): Overlay {
    const layout = this.layout();
    if (!layout)
      return this.corner ? { markers: [{ at: this.corner.point, style: "accent" }] } : {};
    return {
      lines: layout.lines.map(([a, b]) => ({ a, b, style: "helper" as const })),
      paths: layout.arcs.map((arc) => {
        const radius = dist(arc.center, arc.start);
        const sweepFlag = arc.sweep === "positive" ? 1 : 0;
        return {
          d: `M ${arc.start.x} ${arc.start.y} A ${radius} ${radius} 0 0 ${sweepFlag} ${arc.end.x} ${arc.end.y}`,
          style: "preview" as const,
        };
      }),
    };
  }
}
