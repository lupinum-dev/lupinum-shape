import { expect, it } from "vitest";
import {
  boundaryCrossings,
  boundaryWinding,
  strictlyContains,
  type PieceGeometry,
} from "./arrangementGeometry";

it("preserves winding multiplicity and orientation for nonzero fills", () => {
  const ring: PieceGeometry[] = [
    { kind: "arc", center: { x: 0, y: 0 }, radius: 10, startAngle: 0, sweep: 2 * Math.PI },
  ];
  const reverse: PieceGeometry[] = [
    { kind: "arc", center: { x: 0, y: 0 }, radius: 10, startAngle: 0, sweep: -2 * Math.PI },
  ];
  const point = { x: 0, y: 1 };
  expect(boundaryWinding(ring, point)).toBe(1);
  expect(boundaryWinding([...ring, ...ring], point)).toBe(2);
  expect(boundaryWinding([...ring, ...reverse], point)).toBe(0);
  expect(boundaryWinding(ring, { x: 20, y: 1 })).toBe(0);
  expect(boundaryWinding(ring, { x: 0, y: 10 })).toBe(0);
  expect(boundaryCrossings([...ring, ...reverse], 1)).toHaveLength(4);
});

it("contains a point level with the seam of a circle, whose two ends differ by rounding", () => {
  const half = { kind: "arc", center: { x: 0, y: 0 }, radius: 44, sweep: Math.PI } as const;
  const circle: PieceGeometry[] = [
    { ...half, startAngle: 0 },
    { ...half, startAngle: Math.PI },
  ];
  for (const y of [-1.7763568394002505e-15, 0, 1.7763568394002505e-15]) {
    expect(strictlyContains([circle], { x: 30, y })).toBe(true);
    expect(strictlyContains([circle], { x: 50, y })).toBe(false);
    expect(strictlyContains([circle], { x: -50, y })).toBe(false);
  }
});
