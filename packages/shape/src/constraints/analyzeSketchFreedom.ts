import { entityPointIds } from "../model/entity";
import type { EntityId, PointId } from "../model/ids";
import type { SketchPoint } from "../model/point";
import type { SketchState } from "../model/sketch";
import { isSolverParameterFixed, type SolverParameter } from "./solverMapping";
import { evaluateSolverSystem, solverRankRelativeTolerance } from "./solver/evaluatedSystem";
import { solveSketchConstraints } from "./solver/solveSketchConstraints";

export type PointFreedom = {
  /** 0 = fully defined, 1 = can slide along `direction`, 2 = can move freely. */
  readonly freeAxes: 0 | 1 | 2;
  /** Unit direction of the remaining motion when exactly one axis is free. */
  readonly direction?: SketchPoint;
};

export type SketchFreedomAnalysis =
  | {
      readonly status: "solved";
      readonly points: ReadonlyMap<PointId, PointFreedom>;
      /** Free entity scalars such as an undimensioned circle radius. */
      readonly freeScalars: ReadonlyMap<EntityId, number>;
      /** Entities whose every point and scalar is fully defined. */
      readonly definedEntityIds: ReadonlySet<EntityId>;
    }
  | { readonly status: "unavailable" };

const nullRowTolerance = 1e-7;

/**
 * Projects the canonical solver Jacobian onto each point and entity scalar to
 * report which geometry is still free. A parameter is defined exactly when it
 * has no component in the Jacobian null space. Recompute on document
 * revisions, not pointer movement.
 */
export function analyzeSketchFreedom(state: SketchState): SketchFreedomAnalysis {
  const solved = solveSketchConstraints(state);
  if (solved.status !== "solved") return { status: "unavailable" };

  const motion = new Map<SolverParameter["id"], readonly number[]>();
  const determined = new Set<SolverParameter["id"]>();
  for (const component of solved.components) {
    const evaluated = evaluateSolverSystem(component.parameters, component.equations);
    if (!evaluated.ok) return { status: "unavailable" };
    const { freeParameters, jacobian } = evaluated.system;
    for (const parameter of component.parameters) {
      if (isSolverParameterFixed(parameter)) determined.add(parameter.id);
    }
    const basis = nullSpaceBasis(jacobian, freeParameters.length);
    freeParameters.forEach((parameter, index) => {
      const row = basis.map((vector) => vector[index] ?? 0);
      if (row.every((value) => Math.abs(value) <= nullRowTolerance)) determined.add(parameter.id);
      else motion.set(parameter.id, row);
    });
  }

  const points = new Map<PointId, PointFreedom>();
  for (const point of state.points) {
    const xId = `point:${point.id}:x` as const;
    const yId = `point:${point.id}:y` as const;
    points.set(point.id, pointFreedom(xId, yId, motion, determined, point.locked === true));
  }

  const freeScalars = new Map<EntityId, number>();
  for (const [id, row] of motion) {
    if (!id.startsWith("entity:") || row.length === 0) continue;
    const entityId = id.slice("entity:".length, id.lastIndexOf(":")) as EntityId;
    freeScalars.set(entityId, (freeScalars.get(entityId) ?? 0) + 1);
  }

  const definedEntityIds = new Set<EntityId>();
  for (const entity of state.entities) {
    const pointsDefined = entityPointIds(entity).every(
      (pointId) => points.get(pointId)?.freeAxes === 0,
    );
    if (pointsDefined && !freeScalars.has(entity.id)) definedEntityIds.add(entity.id);
  }

  return { definedEntityIds, freeScalars, points, status: "solved" };
}

function pointFreedom(
  xId: SolverParameter["id"],
  yId: SolverParameter["id"],
  motion: ReadonlyMap<SolverParameter["id"], readonly number[]>,
  determined: ReadonlySet<SolverParameter["id"]>,
  locked: boolean,
): PointFreedom {
  if (locked) return { freeAxes: 0 };
  const xRow = motion.get(xId);
  const yRow = motion.get(yId);
  // A point that appears in no solver component carries no equations at all.
  if (!xRow && !yRow) {
    return determined.has(xId) && determined.has(yId) ? { freeAxes: 0 } : { freeAxes: 2 };
  }
  const xs = xRow ?? [];
  const ys = yRow ?? [];
  const columns = Math.max(xs.length, ys.length);
  let best: SketchPoint | undefined;
  let bestLength = 0;
  for (let column = 0; column < columns; column += 1) {
    const x = xs[column] ?? 0;
    const y = ys[column] ?? 0;
    const length = Math.hypot(x, y);
    if (length > bestLength) {
      bestLength = length;
      best = { x: x / length, y: y / length };
    }
  }
  if (!best) return { freeAxes: 0 };
  // Two independent motion columns mean the point moves in the plane.
  const direction = best;
  const independent = Array.from({ length: columns }, (_, column) => {
    const x = xs[column] ?? 0;
    const y = ys[column] ?? 0;
    return Math.abs(direction.x * y - direction.y * x) / Math.max(bestLength, 1e-12);
  }).some((cross) => cross > nullRowTolerance);
  return independent ? { freeAxes: 2 } : { direction, freeAxes: 1 };
}

/**
 * Returns an orthogonal-free basis of the Jacobian null space via row-normalized
 * reduced row echelon form, using the same pivot tolerance as solver rank.
 */
function nullSpaceBasis(
  jacobian: readonly (readonly number[])[],
  columns: number,
): readonly (readonly number[])[] {
  const matrix = jacobian.map((row) => {
    const scale = Math.max(0, ...row.map((value) => Math.abs(value)));
    return scale === 0 ? [...row] : row.map((value) => value / scale);
  });
  const pivotColumns: number[] = [];
  let pivotRow = 0;
  for (let column = 0; column < columns && pivotRow < matrix.length; column += 1) {
    let selected = pivotRow;
    for (let row = pivotRow + 1; row < matrix.length; row += 1) {
      if (Math.abs(matrix[row]![column] ?? 0) > Math.abs(matrix[selected]![column] ?? 0))
        selected = row;
    }
    if (Math.abs(matrix[selected]![column] ?? 0) <= solverRankRelativeTolerance) continue;
    [matrix[pivotRow], matrix[selected]] = [matrix[selected]!, matrix[pivotRow]!];
    const pivot = matrix[pivotRow]!;
    const pivotValue = pivot[column]!;
    for (let next = 0; next < columns; next += 1) pivot[next] = (pivot[next] ?? 0) / pivotValue;
    for (let row = 0; row < matrix.length; row += 1) {
      if (row === pivotRow) continue;
      const target = matrix[row]!;
      const factor = target[column] ?? 0;
      if (factor === 0) continue;
      for (let next = 0; next < columns; next += 1)
        target[next] = (target[next] ?? 0) - factor * (pivot[next] ?? 0);
    }
    pivotColumns.push(column);
    pivotRow += 1;
  }
  const pivotSet = new Set(pivotColumns);
  const basis: number[][] = [];
  for (let free = 0; free < columns; free += 1) {
    if (pivotSet.has(free)) continue;
    const vector = Array.from({ length: columns }, () => 0);
    vector[free] = 1;
    pivotColumns.forEach((pivotColumn, row) => {
      vector[pivotColumn] = -(matrix[row]![free] ?? 0);
    });
    basis.push(vector);
  }
  return basis;
}
