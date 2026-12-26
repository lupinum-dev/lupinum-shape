import { signedBoundaryCrossings } from "../geometry/arrangementGeometry";
import { crossingsFill } from "../geometry/pathLoops";
import type { Outline, Point } from "./outline";

/**
 * Closed shapes in the white space of a mark that two or more of its pieces form together: the
 * arrow between two letters, a figure between two hands. A letter's own counter is one piece's
 * hole and a ring around a dot holds a piece; neither is a figure the pieces draw together.
 * The shape is found on a fine grid, so its outline is as exact as one cell.
 */
export type Space = {
  /** The pieces around it, by index into the outline's pieces. */
  readonly pieces: readonly number[];
  /** Area in model units². */
  readonly area: number;
  readonly center: Point;
  readonly bounds: {
    readonly minX: number;
    readonly minY: number;
    readonly maxX: number;
    readonly maxY: number;
  };
};

/** Cells across the mark's diagonal: fine enough to draw the shape, small enough to be quick. */
const cellsAcross = 600;

export function negativeSpaces(outline: Outline): Space[] {
  const { frame, pieces } = outline;
  if (pieces.length < 2) return [];
  const cell = frame.size / cellsAcross;
  const { minX, minY, maxX, maxY } = frame.bounds;
  // One empty cell all round, so the white space outside the mark is one connected area.
  const left = minX - cell;
  const top = minY - cell;
  const columns = Math.ceil((maxX - minX) / cell) + 3;
  const rows = Math.ceil((maxY - minY) / cell) + 3;
  // Which piece fills each cell (its index + 1), or 0 for white space.
  const owner = new Int32Array(columns * rows);
  for (let row = 0; row < rows; row += 1) {
    const y = top + (row + 0.5) * cell;
    pieces.forEach((piece, index) => {
      if (y < piece.extent.minY || y > piece.extent.maxY) return;
      const crossings = signedBoundaryCrossings(piece.loops.flat(), y);
      for (let column = 0; column < columns; column += 1) {
        const x = left + (column + 0.5) * cell;
        if (
          x >= piece.extent.minX &&
          x <= piece.extent.maxX &&
          crossingsFill(crossings, piece.rule, x)
        )
          owner[row * columns + column] = index + 1;
      }
    });
  }
  // Every white area, flooded from cell to cell; the first one touches the frame: outside.
  const area = new Int32Array(columns * rows).fill(-1);
  const spaces: Space[] = [];
  let count = 0;
  for (let start = 0; start < owner.length; start += 1) {
    if (owner[start] !== 0 || area[start] !== -1) continue;
    const id = count;
    count += 1;
    const cells: number[] = [];
    const around = new Set<number>();
    let open = false;
    const stack = [start];
    area[start] = id;
    while (stack.length) {
      const at = stack.pop()!;
      cells.push(at);
      const row = Math.floor(at / columns);
      const column = at % columns;
      if (row === 0 || column === 0 || row === rows - 1 || column === columns - 1) open = true;
      for (const next of [at - 1, at + 1, at - columns, at + columns]) {
        if (next < 0 || next >= owner.length) continue;
        if (Math.abs((next % columns) - column) > 1) continue;
        const piece = owner[next]!;
        if (piece !== 0) around.add(piece - 1);
        else if (area[next] === -1) {
          area[next] = id;
          stack.push(next);
        }
      }
    }
    if (open || around.size < 2) continue;
    const contour = boundaryOf(cells, area, id, columns, left, top, cell);
    // A piece inside it (a dot in a ring) gives the space a second boundary: not one shape.
    if (!contour) continue;
    const xs = contour.map((point) => point.x);
    const ys = contour.map((point) => point.y);
    const sum = cells.reduce(
      (total, index) => ({
        x: total.x + (index % columns),
        y: total.y + Math.floor(index / columns),
      }),
      { x: 0, y: 0 },
    );
    spaces.push({
      pieces: [...around].sort((a, b) => a - b),
      area: cells.length * cell * cell,
      center: {
        x: left + (sum.x / cells.length + 0.5) * cell,
        y: top + (sum.y / cells.length + 0.5) * cell,
      },
      bounds: {
        minX: Math.min(...xs),
        minY: Math.min(...ys),
        maxX: Math.max(...xs),
        maxY: Math.max(...ys),
      },
    });
  }
  // Specks between touching pieces are where they meet, not shapes: at least 0.1 % of the box.
  const box = (maxX - minX) * (maxY - minY);
  return spaces.filter((space) => space.area >= box * 1e-3);
}

/**
 * The outline of one flooded area as a polygon along cell edges, or null when the area has more
 * than one boundary (a hole in it).
 */
function boundaryOf(
  cells: readonly number[],
  area: Int32Array,
  id: number,
  columns: number,
  left: number,
  top: number,
  cell: number,
): Point[] | null {
  const inside = (column: number, row: number) =>
    column >= 0 && column < columns && row >= 0 && area[row * columns + column] === id;
  // Directed cell edges with the area on their left; each corner then starts exactly one edge
  // of each boundary loop.
  const next = new Map<string, string>();
  const key = (x: number, y: number) => `${x},${y}`;
  for (const index of cells) {
    const column = index % columns;
    const row = Math.floor(index / columns);
    if (!inside(column, row - 1)) next.set(key(column + 1, row), key(column, row));
    if (!inside(column, row + 1)) next.set(key(column, row + 1), key(column + 1, row + 1));
    if (!inside(column - 1, row)) next.set(key(column, row), key(column, row + 1));
    if (!inside(column + 1, row)) next.set(key(column + 1, row + 1), key(column + 1, row));
  }
  const [first] = next.keys();
  if (first === undefined) return null;
  const loop: string[] = [];
  let at: string | undefined = first;
  while (at !== undefined && (loop.length === 0 || at !== first)) {
    loop.push(at);
    at = next.get(at);
    if (loop.length > next.size) return null;
  }
  if (loop.length !== next.size) return null;
  const points = loop.map((entry) => {
    const [x, y] = entry.split(",").map(Number);
    return { x: left + x! * cell, y: top + y! * cell };
  });
  // Keep the corners only: runs along one cell edge add points, not shape.
  return points.filter((point, index) => {
    const before = points[(index - 1 + points.length) % points.length]!;
    const after = points[(index + 1) % points.length]!;
    return (
      (point.x - before.x) * (after.y - point.y) - (point.y - before.y) * (after.x - point.x) !== 0
    );
  });
}
