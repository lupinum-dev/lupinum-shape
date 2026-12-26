import { download } from "./files";

declare global {
  interface FileSystemFileHandle {
    queryPermission(descriptor: { mode: "readwrite" }): Promise<PermissionState>;
    requestPermission(descriptor: { mode: "readwrite" }): Promise<PermissionState>;
  }
  interface Window {
    showOpenFilePicker?: (options: {
      multiple: boolean;
      types: { description: string; accept: Record<string, string[]> }[];
    }) => Promise<FileSystemFileHandle[]>;
    showSaveFilePicker?: (options: {
      suggestedName: string;
      types: { description: string; accept: Record<string, string[]> }[];
    }) => Promise<FileSystemFileHandle>;
  }
}

export type ProjectFile = { name: string; handle: FileSystemFileHandle | null };
export type SavedProjectFile = ProjectFile & { json: string };

function cancelled(error: unknown) {
  return error instanceof DOMException && error.name === "AbortError";
}

export async function pickProjectFile(): Promise<
  (ProjectFile & { text: string; type: string }) | null
> {
  if (window.showOpenFilePicker) {
    try {
      const [handle] = await window.showOpenFilePicker({
        multiple: false,
        types: [
          {
            description: "Shape projects and SVG",
            accept: {
              "application/json": [".json", ".lshape.json"],
              "image/svg+xml": [".svg"],
            },
          },
        ],
      });
      if (!handle) return null;
      const file = await handle.getFile();
      return { name: file.name, text: await file.text(), type: file.type, handle };
    } catch (error) {
      if (cancelled(error)) return null;
      throw error;
    }
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,.lshape.json,.svg,application/json,image/svg+xml";
    input.hidden = true;
    const cleanup = () => input.remove();
    input.addEventListener(
      "cancel",
      () => {
        cleanup();
        resolve(null);
      },
      { once: true },
    );
    input.addEventListener(
      "change",
      () => {
        const file = input.files?.[0];
        cleanup();
        if (!file) {
          resolve(null);
          return;
        }
        file
          .text()
          .then(
            (text) => resolve({ name: file.name, text, type: file.type, handle: null }),
            reject,
          );
      },
      { once: true },
    );
    document.body.append(input);
    input.click();
  });
}

export async function writeProjectFile(
  target: ProjectFile,
  text: string,
  mode: "save" | "saveAs",
): Promise<ProjectFile | null> {
  try {
    let handle = mode === "save" ? target.handle : null;
    if (handle) {
      const descriptor: { mode: "readwrite" } = { mode: "readwrite" };
      if (
        (await handle.queryPermission(descriptor)) !== "granted" &&
        (await handle.requestPermission(descriptor)) !== "granted"
      )
        return null;
    } else if (window.showSaveFilePicker) {
      handle = await window.showSaveFilePicker({
        suggestedName: target.name,
        types: [
          {
            description: "Shape project",
            accept: { "application/json": [".lshape.json", ".json"] },
          },
        ],
      });
    }
    if (!handle) {
      download(target.name, text, "application/json");
      return { name: target.name, handle: null };
    }
    const writable = await handle.createWritable();
    try {
      await writable.write(text);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => undefined);
      throw error;
    }
    return { name: handle.name, handle };
  } catch (error) {
    if (cancelled(error)) return null;
    throw error;
  }
}

/** Storage is optional. Serialize transactions so New cannot be undone by an older save. */
let storageWork: Promise<unknown> = Promise.resolve();
function withFiles<T>(
  work: (store: IDBObjectStore, finish: (value: T) => void) => void,
  fallback: T,
): Promise<T> {
  const next = storageWork.then(
    () =>
      new Promise<T>((resolve) => {
        if (typeof indexedDB === "undefined") {
          resolve(fallback);
          return;
        }
        try {
          let abandoned = false;
          const request = indexedDB.open("lupinum-studio", 1);
          request.onupgradeneeded = () => {
            if (!request.result.objectStoreNames.contains("files"))
              request.result.createObjectStore("files");
          };
          request.onerror = () => resolve(fallback);
          request.onblocked = () => {
            abandoned = true;
            resolve(fallback);
          };
          request.onsuccess = () => {
            const database = request.result;
            if (abandoned) {
              database.close();
              return;
            }
            try {
              const transaction = database.transaction("files", "readwrite");
              let result: T = fallback;
              transaction.oncomplete = () => {
                database.close();
                resolve(result);
              };
              transaction.onabort = () => {
                database.close();
                resolve(fallback);
              };
              transaction.onerror = () => {
                database.close();
                resolve(fallback);
              };
              work(transaction.objectStore("files"), (value) => {
                result = value;
              });
            } catch {
              database.close();
              resolve(fallback);
            }
          };
        } catch {
          resolve(fallback);
        }
      }),
  );
  storageWork = next;
  return next;
}

export function rememberProjectFile(file: SavedProjectFile | null): Promise<void> {
  return withFiles((store) => {
    if (file) store.put(file, "current");
    else store.delete("current");
  }, undefined);
}

export function restoreProjectFile(): Promise<SavedProjectFile | null> {
  return withFiles<SavedProjectFile | null>((store, finish) => {
    const request = store.get("current");
    request.onsuccess = () => {
      const value: unknown = request.result;
      if (
        typeof value !== "object" ||
        value === null ||
        !("name" in value) ||
        typeof value.name !== "string" ||
        !("json" in value) ||
        typeof value.json !== "string" ||
        !("handle" in value)
      )
        return;
      if (
        typeof FileSystemFileHandle !== "undefined" &&
        value.handle instanceof FileSystemFileHandle
      )
        finish({ name: value.name, json: value.json, handle: value.handle });
    };
  }, null);
}
