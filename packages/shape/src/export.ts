export type * from "./export/exportScene";
export { buildExportScene } from "./export/exportScene";
export type * from "./export/projectExport";
export {
  currentExportSummary,
  currentSvgExport,
  projectExportInputFromDocument,
  projectJson,
  projectJsonFromDocument,
} from "./export/projectExport";
export type * from "./export/svgExport";
export { exportSketchSvg, linearGradientVector, solidPaint } from "./export/svgExport";
export type * from "./export/svgImport";
export { importSupportedSvg, importSupportedSvgEffect } from "./export/svgImport";
export { exportPresentationSvg } from "./export/presentationExport";
export type { PresentationSvgResult } from "./export/presentationExport";
export { resolvePresentationStyle } from "./export/presentationStyle";
export type { ResolvedPresentationStyle } from "./export/presentationStyle";
export type { Presentation } from "./schema/shapeDocument";
export { renderDeck, renderDecks } from "./export/deck/deckRender";
export type { DeckIssue, RenderedDeck, RenderedSlide } from "./export/deck/deckRender";
export { applyLook, looks } from "./export/deck/looks";
export type { Look, LookColor, LookStyle } from "./export/deck/looks";
export { presentedDecks, starterDeck } from "./export/deck/recipes";
export { embedSlideFonts, resolveFontFace } from "./export/deck/fonts/embed";
export { fontCatalog, type CatalogFace } from "./export/deck/fonts/catalog";
export type { SlideFontIssue } from "./export/deck/fonts/embed";
export type {
  Deck,
  DeckAnchor,
  DeckElement,
  DeckLine,
  DeckPaint,
  DeckSlide,
  DeckTextStyle,
} from "./schema/deckSchema";
export { goldenPairs, goldenRatio, goldenRun, manySizes, ratioTier } from "./analysis/ratios";
export { documentFacts, type Fact } from "./analysis/factBook";
export {
  analyzeConstruction,
  type CircleClass,
  type ConstructionAnalysis,
  type GapBand,
  type Provenance,
  type Relation,
  type Tier,
} from "./analysis/analyzeConstruction";
export {
  applyProposals,
  confidentProposals,
  makeExact,
  proposeExact,
  type ApplyProposalsResult,
  type Proposal,
  type ProposalKind,
} from "./fit/proposeExact";
export { type CurveFit } from "./fit/fitCurve";

export { detectModuleGrid, type GridAxis } from "./export/deck/moduleGrid";
