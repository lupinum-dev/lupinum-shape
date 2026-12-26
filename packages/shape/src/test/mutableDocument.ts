import { shapeDocumentVersion, type ShapeDocument } from "../model/shapeDocument";
import { createMutableSketchDraft, type MutableSketchState } from "../model/mutableSketch";

export type MutableShapeDocument = {
  exportSettings: {
    includeConstruction: boolean;
    includeSource: boolean;
    padding: number;
    precision: number;
  };
  sketch: MutableSketchState;
  title: string;
  version: typeof shapeDocumentVersion;
};

export function mutableShapeDocument(document: ShapeDocument): MutableShapeDocument {
  return {
    exportSettings: { ...document.exportSettings },
    sketch: createMutableSketchDraft(document.sketch),
    title: document.title,
    version: document.version,
  };
}
