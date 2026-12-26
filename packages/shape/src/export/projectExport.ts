import {
  exportSketchSvg,
  summarizeSketchExport,
  type SvgExportOptions,
  type SvgExportResult,
  type SvgExportSummary,
} from "./svgExport";
import {
  createShapeDocument,
  serializeShapeDocument,
  type ExportSettings,
  type ShapeDocument,
} from "../model/shapeDocument";
import type { EntityId } from "../model/ids";
import type { SketchState } from "../model/sketch";

export { exportOutputLabel } from "./svgExport";

export type ProjectExportInput = {
  exportSettings: ExportSettings;
  selectedEntityIds: readonly EntityId[];
  state: SketchState;
  title: string;
};

export function currentSvgExport(input: ProjectExportInput): SvgExportResult {
  return exportSketchSvg(input.state, {
    ...input.exportSettings,
    title: input.title,
  });
}

export function currentExportSummary(
  input: ProjectExportInput,
  options: SvgExportOptions = {},
): SvgExportSummary {
  return summarizeSketchExport(input.state, {
    ...input.exportSettings,
    ...options,
  });
}

export function projectJson(input: ProjectExportInput) {
  return serializeShapeDocument(
    createShapeDocument(input.state, input.exportSettings, input.title),
  );
}

export function projectExportInputFromDocument(
  document: ShapeDocument,
  selectedEntityIds: readonly EntityId[] = [],
): ProjectExportInput {
  return {
    exportSettings: document.exportSettings,
    selectedEntityIds: [...selectedEntityIds],
    state: document.sketch,
    title: document.title,
  };
}

export function projectJsonFromDocument(document: ShapeDocument) {
  return serializeShapeDocument(document);
}
