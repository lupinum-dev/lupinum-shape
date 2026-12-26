import type { ShapeDocument } from "../../model/shapeDocument";
import { resolveEntities } from "../../model/resolveEntity";

export type GridAxis = { origin: number; pitch: number; cell: number };

/**
 * Find a module grid from non-construction coordinates, in model units. A plain grid has cell 0;
 * otherwise pitch - cell is its gutter. More than 400 distinct values on either axis returns
 * null: such geometry is not treated as a grid mark. To reject coincidental fits, each axis needs
 * at least four distinct values, every occurring residue class needs at least two values, and
 * non-construction circles/arcs must have radius <= twice the larger detected pitch (allowing
 * small corner arcs). Unsupported curve types also return null.
 */
export function detectModuleGrid(document: ShapeDocument): { x: GridAxis; y: GridAxis } | null {
  const xs: number[] = [];
  const ys: number[] = [];
  let maxRadius = 0;
  const add = (point: { x: number; y: number }) => {
    xs.push(point.x);
    ys.push(point.y);
  };
  for (const entity of resolveEntities(document.sketch)) {
    if (entity.construction) continue;
    switch (entity.kind) {
      case "line":
        add(entity.start);
        add(entity.end);
        break;
      case "arc":
        maxRadius = Math.max(maxRadius, entity.radius);
        add(entity.start);
        add(entity.end);
        add(entity.center);
        break;
      case "circle":
        maxRadius = Math.max(maxRadius, entity.radius);
        add({ x: entity.center.x - entity.radius, y: entity.center.y - entity.radius });
        add({ x: entity.center.x + entity.radius, y: entity.center.y + entity.radius });
        break;
      default:
        return null;
    }
  }
  if (!xs.length) return null;
  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);
  const size = Math.max(xs.at(-1)! - xs[0]!, ys.at(-1)! - ys[0]!);
  if (!(size > 0)) return null;
  const x = detectAxis(xs, size);
  const y = detectAxis(ys, size);
  return x && y && maxRadius <= 2 * Math.max(x.pitch, y.pitch) ? { x, y } : null;
}

function detectAxis(coordinates: number[], size: number): GridAxis | null {
  const values: number[] = [];
  for (const value of coordinates) {
    if (!values.length || value - values.at(-1)! >= size * 1e-6) values.push(value);
  }
  if (values.length < 4 || values.length > 400) return null;
  const origin = values[0]!;
  const candidates = new Set<number>();
  for (let i = 0; i < values.length; i++) {
    for (let j = i + 1; j < values.length; j++) {
      const pitch = values[j]! - values[i]!;
      if (pitch >= size / 64) candidates.add(pitch);
    }
  }
  for (const pitch of [...candidates].sort((a, b) => b - a)) {
    const tolerance = pitch * 0.005;
    let cell = 0;
    let zeroCount = 0;
    let cellCount = 0;
    const steps = new Set<number>();
    let fits = true;
    for (const value of values) {
      const offset = value - origin;
      const remainder = offset % pitch;
      const residue = remainder <= tolerance || pitch - remainder <= tolerance ? 0 : remainder;
      if (residue !== 0) {
        cellCount++;
        if (cell === 0) cell = residue;
        else if (Math.abs(residue - cell) > size * 1e-6) {
          fits = false;
          break;
        }
      }
      if (residue === 0) zeroCount++;
      steps.add(Math.round((offset - residue) / pitch));
    }
    if (fits && steps.size >= 3 && zeroCount >= 2 && (cell === 0 || cellCount >= 2)) {
      return { origin, pitch, cell };
    }
  }
  return null;
}
