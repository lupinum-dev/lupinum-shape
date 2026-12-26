import { describe, expect, it, vi } from "vitest";
import { deliverables, monochrome } from "./deliver";

vi.mock("../state/files", () => ({ renderPng: async () => new Blob(["png"]) }));

describe("monochrome", () => {
  it("turns every paint into one colour and leaves no paint where there was none", () => {
    const svg =
      '<svg><defs><linearGradient><stop offset="0" stop-color="#0866ff"/></linearGradient></defs><path d="M0 0" fill="#e0a526"/><path d="M0 0" fill="none" stroke="currentColor"/><path style="fill:#123456;stroke:none"/></svg>';
    expect(monochrome(svg, "#ffffff")).toBe(
      '<svg><defs><linearGradient><stop offset="0" stop-color="#ffffff"/></linearGradient></defs><path d="M0 0" fill="#ffffff"/><path d="M0 0" fill="none" stroke="#ffffff"/><path style="fill:#ffffff;stroke:none"/></svg>',
    );
  });
});

it("squares the favicon without touching the strokes of the mark", async () => {
  const markSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40" viewBox="0 0 80 40"><path d="M0 0" stroke-width="6"/></svg>';
  const files = await deliverables(
    { slug: "m", markSvg, slides: () => Promise.resolve([]), projectJson: "{}" },
    new Set(["favicon"]),
  );
  const favicon = new TextDecoder().decode(files[0]!.data);
  expect(favicon).toContain('stroke-width="6"');
  expect(favicon).toMatch(/viewBox="-4\.\d+ -24\.\d+ 89\.\d+ 89\.\d+"/);
});
