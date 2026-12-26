export { executeCommand } from "./commands/executeCommand";
export type { ExecuteCommandOptions } from "./commands/executeCommand";
export type { CoreCommand, CommandOf, CommandPayload } from "./commands/commandHandler";
export type { CoreResult, CoreTransaction } from "./commands/coreResult";
export {
  createDocument,
  createDocumentEffect,
  createShapeDocument,
  serializeShapeDocument,
  serializeShapeDocumentEffect,
  shapeDocumentVersion,
} from "./model/shapeDocument";
export type { CreateDocumentOptions, ShapeDocument } from "./model/shapeDocument";
export { DocumentDecodeError, DocumentEncodeError } from "./schema/documentErrors";
export { validateDocument } from "./schema/shapeDocumentValidation";
export type { DocumentValidationResult } from "./schema/shapeDocumentValidation";
export { exportSketchSvg } from "./export/svgExport";
export { exportPresentationSvg } from "./export/presentationExport";
export { resolvePresentationStyle } from "./export/presentationStyle";
export type { Presentation } from "./schema/shapeDocument";
export { strokePath } from "./geometry/strokePath";
export type { StrokePath, StrokePathResult } from "./geometry/strokePath";
export type {
  ArrangementFace,
  ArrangementPiece,
  ArrangementDiagnostic,
  ArrangementResult,
} from "./geometry/arrangement";

export { renderDeck, renderDecks } from "./export/deck/deckRender";
export type { DeckIssue, RenderedDeck, RenderedSlide } from "./export/deck/deckRender";
export { embedSlideFonts } from "./export/deck/fonts/embed";
export type { SlideFontIssue } from "./export/deck/fonts/embed";
