import { describe, expect, it } from "vitest";
import { compareSvg, compareSvgSameFrame } from "./compareSvg";

const square =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100"/></svg>';

it.each([
  {
    name: "ignores canvas size and position",
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect x="150" y="100" width="100" height="100"/></svg>',
    iou: 1,
    colourIou: 1,
    precision: 10,
  },
  {
    name: "retains geometry differences",
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="50"/></svg>',
    iou: 0.7853981634,
    colourIou: 0.7853981634,
    precision: 2,
  },
  {
    name: "retains colour differences",
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="red"/></svg>',
    iou: 1,
    colourIou: 0,
    precision: 10,
  },
])("$name", ({ svg, iou, colourIou, precision }) => {
  const score = compareSvg(square, svg);
  expect(score.iou).toBeCloseTo(iou, precision);
  expect(score.colourIou).toBeCloseTo(colourIou, precision);
});

describe("compareSvgSameFrame", () => {
  const square = (fill: string, viewBox: string, x = 10) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"><path d="M${x} 10h40v40H${x}z" fill="${fill}"/></svg>`;

  it("scores one drawing in two view boxes as identical, where cropping shifted it", () => {
    expect(
      compareSvgSameFrame(square("#111", "0 0 60 60"), square("#111", "10 10 40 40")).iou,
    ).toBe(1);
  });

  it("measures a white mark, which a white page would hide", () => {
    expect(compareSvgSameFrame(square("#fff", "0 0 60 60"), square("#fff", "0 0 60 60")).iou).toBe(
      1,
    );
  });

  it("sees a shift that cropping would remove", () => {
    expect(
      compareSvgSameFrame(square("#111", "0 0 60 60"), square("#111", "0 0 60 60", 12)).iou,
    ).toBeLessThan(0.95);
  });
});
