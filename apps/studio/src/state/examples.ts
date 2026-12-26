import { exportSketchSvg } from "@lupinum/shape/export";
import crescent from "../../../../examples/studio/crescent.lshape.json?raw";
import isometric from "../../../../examples/studio/isometric.lshape.json?raw";
import lupinum from "../../../../examples/studio/lupinum-mark.lshape.json?raw";
import reuleaux from "../../../../examples/studio/reuleaux.lshape.json?raw";
import vesica from "../../../../examples/studio/vesica.lshape.json?raw";
import { decodeProjectJson } from "./projectFile";

/** A mark to start from: how it is built shows in Build, its deck in Present. */
export type Example = {
  readonly id: string;
  readonly name: string;
  /** How it is built, in a few words. */
  readonly hint: string;
  readonly json: string;
};

export const examples: readonly Example[] = [
  { id: "reuleaux", name: "Reuleaux triangle", hint: "Three circles", json: reuleaux },
  { id: "vesica", name: "Vesica", hint: "Two circles", json: vesica },
  { id: "crescent", name: "Crescent", hint: "A circle minus a circle", json: crescent },
  { id: "isometric", name: "Hex C", hint: "Lines at 0°, 60° and 120°", json: isometric },
  { id: "lupinum", name: "Lupinum mark", hint: "A module, a gap and corners", json: lupinum },
];

/** The example's mark as SVG in `currentColor`, for a thumbnail; null if the file is broken. */
export function exampleSvg(example: Example) {
  const decoded = decodeProjectJson(example.json);
  if (!decoded.ok) return null;
  return exportSketchSvg(decoded.document.sketch, { title: decoded.document.title }).svg;
}
