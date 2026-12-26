import { describe, expect, it } from "vitest";
import { paintCount } from "./reference";

describe("reference colours", () => {
  it.each([
    ['<path fill="#111"/><path fill="#111"/>', 1],
    ['<path fill="#EA4335"/><path fill="#fbbc05"/><path style="fill:#34a853"/>', 3],
    [
      '<linearGradient><stop stop-color="#00b2ff"/><stop stop-color="#006aff"/></linearGradient><path fill="url(#a)"/>',
      2,
    ],
    ['<path d="M0 0"/>', 0],
  ])("counts the colours painted in %s", (svg, count) => {
    expect(paintCount(svg)).toBe(count);
  });
});
