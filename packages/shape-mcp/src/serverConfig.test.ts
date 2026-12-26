import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseServerConfig } from "./serverConfig";

describe("server options", () => {
  it.each([
    {
      args: [],
      config: { mode: "logo", fileRoot: path.resolve("logos"), allowedOrigins: [] },
    },
    {
      args: ["--file-root", "./marks"],
      config: { mode: "logo", fileRoot: path.resolve("marks"), allowedOrigins: [] },
    },
    {
      args: ["--mode", "drawing", "--project", "./work/mark.lshape.json"],
      config: {
        mode: "drawing",
        fileRoot: path.resolve("work"),
        project: path.resolve("work/mark.lshape.json"),
      },
    },
    {
      args: ["--mode", "studio"],
      config: { mode: "studio", allowedOrigins: ["https://shape.lupinum.com"] },
    },
    {
      args: [
        "--mode",
        "studio",
        "--no-copy-pairing",
        "--allow-origin",
        "http://localhost:5173",
        "--allow-origin",
        "http://127.0.0.1:5173",
      ],
      config: {
        mode: "studio",
        copyPairingToClipboard: false,
        allowedOrigins: ["http://127.0.0.1:5173", "http://localhost:5173"],
      },
    },
  ])("reads $args", ({ args, config }) => {
    expect(parseServerConfig(args)).toMatchObject(config);
  });

  it.each([
    { args: ["--mode", "automatic"], says: /expected logo, drawing, studio/ },
    { args: ["--mode", "studio", "--project", "mark.json"], says: /needs --mode drawing/ },
    { args: ["--allow-origin", "http://localhost:5173"], says: /needs --mode studio/ },
    { args: ["--file-root"], says: /requires a value/ },
    { args: ["--file-root", "--mode"], says: /requires a value/ },
    { args: ["--unknown"], says: /Unknown option/ },
  ])("refuses $args", ({ args, says }) => {
    expect(() => parseServerConfig(args)).toThrow(says);
  });
});
