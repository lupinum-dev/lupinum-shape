import { afterEach, expect, it, vi } from "vitest";
import { createDocument } from "@lupinum/shape";
import { projectJsonFromDocument } from "@lupinum/shape/export";
import { createStudio } from "./studio";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("Save after open writes the opened handle without a save picker or download", async () => {
  const write = vi.fn(async (_text: string) => undefined);
  const close = vi.fn(async () => undefined);
  const requestPermission = vi.fn(async (): Promise<PermissionState> => "granted");
  const handle = {
    name: "original.lshape.json",
    getFile: async () =>
      new File(
        [projectJsonFromDocument(createDocument({ title: "Original" }))],
        "original.lshape.json",
      ),
    queryPermission: async (): Promise<PermissionState> => "prompt",
    requestPermission,
    createWritable: async () => ({ write, close, abort: async () => undefined }),
  };
  const showSaveFilePicker = vi.fn();
  vi.stubGlobal("window", { showOpenFilePicker: async () => [handle], showSaveFilePicker });
  const studio = createStudio();
  await studio.open();
  expect(studio.file.value?.handle).toBe(handle);
  expect(studio.dirty.value).toBe(false);
  studio.setTitle("Edited");
  expect(studio.dirty.value).toBe(true);
  const json = studio.projectJson();
  await studio.save();
  expect(requestPermission).toHaveBeenCalledWith({ mode: "readwrite" });
  expect(write).toHaveBeenCalledExactlyOnceWith(json);
  expect(close).toHaveBeenCalledOnce();
  expect(showSaveFilePicker).not.toHaveBeenCalled();
  expect(studio.dirty.value).toBe(false);
  expect(studio.messages.value.at(-1)?.text).toBe("Saved original.lshape.json");
});

it("Save As cancellation keeps the dirty document and suggests its slug name", async () => {
  const studio = createStudio();
  studio.newDocument();
  studio.setTitle("Changed");
  const showSaveFilePicker = vi.fn(async () => {
    throw new DOMException("Cancelled", "AbortError");
  });
  vi.stubGlobal("window", { showSaveFilePicker });
  await studio.saveAs();
  expect(showSaveFilePicker).toHaveBeenCalledWith(
    expect.objectContaining({
      suggestedName: "changed.lshape.json",
    }),
  );
  expect(studio.file.value).toBeNull();
  expect(studio.dirty.value).toBe(true);
});

it("an edit during a disk write stays dirty after that save completes", async () => {
  let started = () => {};
  const writing = new Promise<void>((resolve) => {
    started = resolve;
  });
  let finish = () => {};
  const release = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const handle = {
    name: "original.lshape.json",
    getFile: async () =>
      new File(
        [projectJsonFromDocument(createDocument({ title: "Original" }))],
        "original.lshape.json",
      ),
    queryPermission: async (): Promise<PermissionState> => "granted",
    createWritable: async () => ({
      write: async () => {
        started();
        await release;
      },
      close: async () => undefined,
      abort: async () => undefined,
    }),
  };
  vi.stubGlobal("window", { showOpenFilePicker: async () => [handle] });
  const studio = createStudio();
  await studio.open();
  studio.setTitle("First edit");
  const save = studio.save();
  await writing;
  studio.setTitle("Second edit");
  finish();
  await save;
  expect(studio.dirty.value).toBe(true);
  expect(studio.doc.value.title).toBe("Second edit");
});
