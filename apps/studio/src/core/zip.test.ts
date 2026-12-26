import { describe, expect, it } from "vitest";
import { crc32, zip } from "./zip";

describe("zip", () => {
  it("computes the standard CRC-32 a ZIP reader checks", () => {
    // The check value of CRC-32/ISO-HDLC.
    expect(crc32(new TextEncoder().encode("123456789")).toString(16)).toBe("cbf43926");
  });

  it("writes stored entries with a directory a reader can find", async () => {
    const data = new TextEncoder().encode("<svg/>");
    const bytes = new Uint8Array(
      await zip([{ name: "mark/mark.svg", data }], new Date(2026, 9, 1)).arrayBuffer(),
    );
    const view = new DataView(bytes.buffer);
    // Local header, then the end record pointing at the central directory.
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    const end = bytes.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    const directory = view.getUint32(end + 16, true);
    expect(view.getUint32(directory, true)).toBe(0x02014b50);
    expect(new TextDecoder().decode(bytes.slice(30, 30 + 13))).toBe("mark/mark.svg");
    expect(new TextDecoder().decode(bytes.slice(43, 49))).toBe("<svg/>");
  });
});
