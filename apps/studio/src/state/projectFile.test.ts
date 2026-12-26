import { expect, it } from "vitest";
import { shapeDocumentVersion } from "@lupinum/shape/model";
import { decodeProjectJson } from "./projectFile";

it("explains newer versions and invalid JSON separately", () => {
  expect(decodeProjectJson(JSON.stringify({ version: shapeDocumentVersion + 1 }))).toEqual({
    ok: false,
    reason: "newer",
  });
  expect(decodeProjectJson("garbage")).toEqual({ ok: false, reason: "invalid" });
});
