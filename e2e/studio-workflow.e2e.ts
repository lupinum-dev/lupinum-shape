import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { collectRuntimeFailures } from "./helpers";

/** Read the Studio writer's stored ZIP entries through their central directory. */
function readStoredZip(bytes: Buffer) {
  const end = bytes.length - 22; // Studio writes no archive comment.
  expect(bytes.readUInt32LE(end)).toBe(0x06054b50);
  const count = bytes.readUInt16LE(end + 10);
  let offset = bytes.readUInt32LE(end + 16);
  const entries = new Map<string, Buffer>();
  for (let index = 0; index < count; index += 1) {
    expect(bytes.readUInt32LE(offset)).toBe(0x02014b50);
    expect(bytes.readUInt16LE(offset + 10)).toBe(0); // No compression.
    const size = bytes.readUInt32LE(offset + 24);
    expect(bytes.readUInt32LE(offset + 20)).toBe(size);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const name = bytes.toString("utf8", offset + 46, offset + 46 + nameLength);
    const local = bytes.readUInt32LE(offset + 42);
    expect(bytes.readUInt32LE(local)).toBe(0x04034b50);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    expect(start + size).toBeLessThanOrEqual(bytes.readUInt32LE(end + 16));
    expect(entries.has(name)).toBe(false);
    entries.set(name, bytes.subarray(start, start + size));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  expect(offset).toBe(end);
  return entries;
}

function constraintCount(json: string) {
  const project: unknown = JSON.parse(json);
  if (
    typeof project !== "object" ||
    project === null ||
    !("sketch" in project) ||
    typeof project.sketch !== "object" ||
    project.sketch === null ||
    !("constraints" in project.sketch) ||
    !Array.isArray(project.sketch.constraints)
  )
    throw new Error("Project JSON must contain sketch.constraints");
  return project.sketch.constraints.length;
}

for (const slug of ["mirror-house", "radial-petals"]) {
  test(`${slug}: open, make exact, undo/redo, present and deliver`, async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const failures = collectRuntimeFailures(page);
    // Without the file pickers Studio opens through a file input and saves as a download.
    await page.addInitScript(() => {
      Object.assign(globalThis, { showOpenFilePicker: undefined, showSaveFilePicker: undefined });
    });
    await page.goto("/");
    await page.getByRole("button", { name: "New", exact: true }).click();
    const choosing = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Open", exact: true }).click();
    // Without an extension, Studio must know the SVG by its MIME type.
    await (
      await choosing
    ).setFiles({
      name: slug,
      mimeType: "image/svg+xml",
      buffer: await readFile(path.resolve(`test/marks/${slug}.svg`)),
    });
    await expect(page.getByRole("banner").getByText(slug, { exact: true })).toBeVisible();
    const canvas = page.getByLabel("Drawing canvas", { exact: true });
    await expect(canvas.locator("path.geo").first()).toBeVisible();

    const saved = page.waitForEvent("download");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const imported = await saved;
    expect(imported.suggestedFilename()).toBe(`${slug}.lshape.json`);
    const importedPath = await imported.path();
    if (!importedPath) throw new Error("Imported project download has no local path");
    const importedConstraints = constraintCount(await readFile(importedPath, "utf8"));

    const makeExact = page.getByRole("button", { name: /^Make \d+ safe rules? exact$/ });
    await expect(makeExact).toBeVisible();
    const label = (await makeExact.innerText()).trim();
    const count = Number(label.match(/\d+/)?.[0]);
    expect(count).toBeGreaterThan(0);
    await makeExact.click();
    await expect(page.getByText(/^Made .*exact\./)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Undo Make exact/ })).toHaveAttribute(
      "title",
      /Make exact/,
    );

    await page.keyboard.press("ControlOrMeta+z");
    await expect(page.getByRole("button", { name: /^Redo Make exact/ })).toHaveAttribute(
      "title",
      /Make exact/,
    );
    await expect(makeExact).toHaveText(label);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect(page.getByRole("button", { name: /^Undo Make exact/ })).toBeEnabled();

    await page
      .getByRole("radiogroup", { name: "Mode" })
      .getByRole("radio", { name: "Present", exact: true })
      .click();
    await page.getByRole("list", { name: "Looks" }).getByRole("button").first().click();
    const slides = page.getByRole("listbox", { name: /^Slides of / });
    await expect(slides).toBeVisible();
    const slideCount = await slides.getByRole("option").count();
    expect(slideCount).toBeGreaterThanOrEqual(3);
    expect(failures).toEqual([]);

    await page.getByRole("button", { name: "Export ▾", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Deliver files…/ }).click();
    const dialog = page.getByRole("dialog", { name: "Deliver files", exact: true });
    await expect(dialog).toBeVisible();
    const downloading = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Download ZIP", exact: true }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe(`${slug}.zip`);
    const zipPath = await download.path();
    if (!zipPath) throw new Error("Delivery download has no local path");
    const entries = readStoredZip(await readFile(zipPath));
    const expected = [
      `${slug}/${slug}.svg`,
      `${slug}/${slug}-black.svg`,
      `${slug}/${slug}-white.svg`,
      ...[512, 256, 128].map((size) => `${slug}/png/${slug}-${size}.png`),
      `${slug}/favicon/favicon.svg`,
      `${slug}/favicon/favicon-32.png`,
      `${slug}/favicon/apple-touch-icon.png`,
      `${slug}/favicon/icon-512.png`,
      `${slug}/${slug}.lshape.json`,
    ];
    const slideEntries = [...entries.keys()].filter((name) => name.startsWith(`${slug}/slides/`));
    expect(slideEntries).toHaveLength(slideCount * 2);
    expect([...entries.keys()].filter((name) => !slideEntries.includes(name)).sort()).toEqual(
      expected.sort(),
    );
    const listing = [...entries.keys()].join("\n") + "\n";
    const listingPath = testInfo.outputPath("zip-entries.txt");
    await writeFile(listingPath, listing);
    await testInfo.attach("ZIP entries", { path: listingPath, contentType: "text/plain" });
    console.log(`ZIP entries (${slug}):\n${listing}`);
    for (const [name, bytes] of entries) {
      if (name.endsWith(".png"))
        expect(bytes.subarray(0, 8), name).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      if (name.endsWith(".svg")) expect(bytes.toString("utf8"), name).toContain("<svg");
    }
    const project = entries.get(`${slug}/${slug}.lshape.json`);
    if (!project) throw new Error("Delivery is missing its project JSON");
    expect(constraintCount(project.toString("utf8"))).toBeGreaterThan(importedConstraints);
    expect(failures).toEqual([]);
  });
}
