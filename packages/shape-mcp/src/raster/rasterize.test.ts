import { describe, expect, it } from "@effect/vitest";
import { pictureOf } from "./rasterize";

const picture = (content: string) =>
  pictureOf(
    `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#fff"/>${content}</svg>`,
  ).render();
const pixel = (content: string, x: number, y: number) => [
  ...picture(content).pixels.subarray((y * 20 + x) * 4, (y * 20 + x) * 4 + 3),
];

// Wrong behaviour: one see-through shape outside the picture ends the MCP server. Without the guard this
// file does not fail, it takes the test process with it.
describe("renderer", () => {
  it.each([
    ["a path with opacity", '<path d="M50 50H60V60Z" opacity="0.5"/>'],
    ["a group with opacity", '<g opacity="0.5"><rect x="50" y="50" width="9" height="9"/></g>'],
    [
      "a clipped group",
      '<clipPath id="c"><rect width="9" height="9"/></clipPath><g clip-path="url(#c)"><rect x="50" y="50" width="9" height="9"/></g>',
    ],
  ])("draws a picture that %s misses", (_name, content) => {
    expect(pixel(content, 10, 10)).toEqual([255, 255, 255]);
  });

  it("keeps opacity and clipping inside the picture", () => {
    expect(pixel('<rect width="20" height="20" opacity="0.5"/>', 5, 5)[0]).toBeCloseTo(127, -1);
    const clipped =
      '<clipPath id="c"><rect width="9" height="20"/></clipPath><g opacity="0.5" clip-path="url(#c)"><rect width="20" height="20"/></g>';
    expect(pixel(clipped, 5, 5)[0]).toBeCloseTo(127, -1);
    expect(pixel(clipped, 15, 5)).toEqual([255, 255, 255]);
  });
});
