import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { serializeShapeDocument } from "@lupinum/shape/model";
import type { ShapeDocument } from "@lupinum/shape/model";
import { buildLogo, type Logo } from "./build";
import { LogoError, nearest } from "./errors";
import { changeSpec, readSpec, type LogoSpec } from "./spec";

const extension = ".logo.json";
const draftExtension = ".draft.json";
const namePattern = /^[a-z0-9][a-z0-9-]{0,60}$/i;

/** The folder an agent works in: one description per logo, and a folder of results for each. */
export function createWorkspace(root: string) {
  const file = (name: string) => {
    if (!namePattern.test(name))
      throw new LogoError(`"${name}" is no logo name; use letters, digits and "-"`);
    return path.join(root, `${name}${extension}`);
  };
  const names = async () =>
    existsSync(root)
      ? (await readdir(root))
          .filter((entry) => entry.endsWith(extension))
          .map((entry) => entry.slice(0, -extension.length))
          .sort()
      : [];
  const read = async (name: string): Promise<LogoSpec> => {
    const source = file(name);
    if (!existsSync(source)) {
      const known = await names();
      throw new LogoError(
        `No logo "${name}" here.${known.length ? ` There are: ${known.join(", ")}.${nearest(name, known)}` : " Draw one first."}`,
      );
    }
    return readSpec(JSON.parse(await readFile(source, "utf8")));
  };
  const build = async (spec: LogoSpec): Promise<Logo> => {
    const logo = await buildLogo(spec);
    return spec.small === undefined
      ? logo
      : { ...logo, small: await buildLogo(await read(spec.small)) };
  };
  const write = async (name: string, relative: string, content: string | Uint8Array) => {
    file(name);
    const target = path.join(root, name, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
    return path.join(name, relative);
  };
  return {
    root,
    names,
    read,
    load: async (name: string): Promise<Logo> => build(await read(name)),
    /** Build first, save after: a description that does not draw never replaces one that does. */
    draw: async (input: {
      name: string;
      logo?: unknown;
      change?: unknown;
      from?: string;
    }): Promise<Logo> => {
      const target = file(input.name);
      let spec: unknown = input.logo;
      const draft = (name: string) => file(name).replace(extension, draftExtension);
      const source = input.from ?? input.name;
      if (spec === undefined)
        spec =
          !existsSync(file(source)) && existsSync(draft(source))
            ? JSON.parse(await readFile(draft(source), "utf8"))
            : await read(source);
      if (input.change !== undefined) spec = changeSpec(spec, input.change);
      await mkdir(root, { recursive: true });
      // A variant goes to the same client: it starts with the same slides, words and mockups.
      const settings = (name: string) => path.join(root, name, "settings.json");
      if (input.from && existsSync(settings(input.from)) && !existsSync(settings(input.name))) {
        file(input.from);
        await mkdir(path.join(root, input.name), { recursive: true });
        await copyFile(settings(input.from), settings(input.name));
      }
      let logo: Logo;
      try {
        logo = await build(readSpec(spec));
      } catch (error) {
        if (!(error instanceof LogoError) || existsSync(target)) throw error;
        await writeFile(draft(input.name), JSON.stringify(spec));
        throw new LogoError(
          `${error.message}\nNothing is drawn yet, but the description is kept: send draw with name "${input.name}" and only the change`,
        );
      }
      await rm(draft(input.name), { force: true });
      await writeFile(target, `${layout(logo.spec)}\n`);
      return logo;
    },
    /** A file the person names, inside the working folder. */
    readText: async (name: string): Promise<string> => {
      const target = path.resolve(root, name);
      if (!existsSync(target)) throw new LogoError(`No file "${name}" in ${root}`);
      const real = await realpath(target);
      const inside = path.relative(await realpath(root), real);
      if (inside.startsWith("..") || path.isAbsolute(inside))
        throw new LogoError(`"${name}" lies outside the working folder ${root}`);
      return readFile(real, "utf8");
    },
    /** Choices for slides and mockups stay with the logo, so a changed logo needs one short call. */
    remember: async (
      name: string,
      tool: "present" | "mockups",
      given: Record<string, unknown>,
      like?: string,
    ) => {
      file(name);
      const target = path.join(root, name, "settings.json");
      type Saved = Record<string, Record<string, unknown> | undefined>;
      const load = async (source: string) =>
        (existsSync(source) ? JSON.parse(await readFile(source, "utf8")) : {}) as Saved;
      const all = await load(target);
      const own = { ...all[tool] };
      if (like !== undefined) {
        file(like);
        const other = (await load(path.join(root, like, "settings.json")))[tool];
        if (!other) throw new LogoError(`"${like}" has no choices for ${tool} yet`);
        Object.assign(own, other);
      }
      for (const [key, value] of Object.entries(given)) {
        if (value === undefined) continue;
        own[key] =
          typeof value === "object" && !Array.isArray(value)
            ? { ...(own[key] as object | undefined), ...value }
            : value;
      }
      return {
        own,
        /** The language of the slides, which the mockups of the same logo follow. */
        language: (own.language ?? all.present?.language) as string | undefined,
        save: async () => {
          await mkdir(path.dirname(target), { recursive: true });
          await writeFile(target, `${JSON.stringify({ ...all, [tool]: own }, null, 2)}\n`);
        },
      };
    },
    /** Remove files an earlier run of the same tool wrote; anything else in the folder stays. */
    clear: async (name: string, folder: string, ours: RegExp) => {
      file(name);
      const target = path.join(root, name, folder);
      if (!existsSync(target)) return;
      for (const entry of await readdir(target))
        if (ours.test(entry)) await rm(path.join(target, entry));
    },
    write,
    /**
     * The project for Studio. Without new slides it keeps the ones it holds; `current` says
     * whether those still show this drawing.
     */
    writeProject: async (name: string, document: ShapeDocument, deck?: ProjectDeck) => {
      file(name);
      const relative = `${name}.lshape.json`;
      const target = path.join(root, name, relative);
      const saved =
        !deck && existsSync(target)
          ? (JSON.parse(await readFile(target, "utf8")) as Partial<ShapeDocument>)
          : undefined;
      const decks = deck ? [deck] : saved?.presentation?.decks;
      const project = serializeShapeDocument(
        decks ? { ...document, presentation: { ...document.presentation, decks } } : document,
      );
      const drawn = (JSON.parse(project) as ShapeDocument).sketch;
      return {
        path: await write(name, relative, project),
        current: !saved?.presentation?.decks || isDeepStrictEqual(saved.sketch, drawn),
      };
    },
  };
}
type ProjectDeck = NonNullable<NonNullable<ShapeDocument["presentation"]>["decks"]>[number];
export type Workspace = ReturnType<typeof createWorkspace>;

/** One shape per line: short to read and to compare. */
export function layout(spec: LogoSpec): string {
  const entries = Object.entries(spec).map(([key, value]) => {
    const name = JSON.stringify(key);
    if (key === "shapes")
      return `${name}: {\n${Object.entries(value as object)
        .map(([id, shape]) => `    ${JSON.stringify(id)}: ${JSON.stringify(shape)}`)
        .join(",\n")}\n  }`;
    if (key === "mark")
      return `${name}: [\n${(value as unknown[]).map((fill) => `    ${JSON.stringify(fill)}`).join(",\n")}\n  ]`;
    return `${name}: ${JSON.stringify(value)}`;
  });
  return `{\n  ${entries.join(",\n  ")}\n}`;
}
