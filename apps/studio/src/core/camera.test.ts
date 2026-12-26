import { describe, expect, it } from "vitest";
import { screenToWorld, worldToScreen } from "./camera";

describe("camera", () => {
  it("shows model space like the exported SVG: larger y is lower on screen", () => {
    const camera = { center: { x: 0, y: 0 }, height: 400, scale: 2, width: 600 };
    expect(worldToScreen(camera, { x: 10, y: 20 })).toEqual({ x: 320, y: 240 });
    expect(screenToWorld(camera, { x: 320, y: 240 })).toEqual({ x: 10, y: 20 });
  });
});
