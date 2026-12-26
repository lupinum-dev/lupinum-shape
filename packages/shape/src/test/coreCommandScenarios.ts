import { Schema } from "effect";
import {
  sketchFixture,
  type FixtureResolvedCircleEntity,
  type FixtureResolvedLineEntity,
  type FixtureResolvedSketchEntity,
} from "./sketchFixture";
import { CoreCommandSchema } from "../schema/coreCommand";
import {
  defaultExportSettings,
  shapeDocumentVersion,
  type ShapeDocument,
} from "../model/shapeDocument";
import type { SketchConstraint } from "../model/constraint";
import type { EntityExportRole, NodeKind } from "../model/entity";
import type { SketchPoint } from "../model/point";
import type { SelectionRef } from "../model/selection";
import type { SketchDimension } from "../model/dimension";
import {
  unsafeBrandDimensionalConstraintId,
  unsafeBrandDimensionId,
  unsafeBrandEntityId,
  unsafeBrandPointId,
  unsafeBrandRegionId,
  unsafeBrandStrokeId,
  unsafeBrandAnnotationId,
} from "../model/ids";

const pointId = unsafeBrandPointId;
const decodeRegionId = unsafeBrandRegionId;

type CoreCommandInput = Schema.Codec.Encoded<typeof CoreCommandSchema>;

type ScenarioFor<Type extends CoreCommandInput["type"]> = {
  readonly command: () => Extract<CoreCommandInput, { readonly type: Type }>;
  readonly document: () => ShapeDocument;
  readonly name: Type;
};

type Scenario = {
  readonly [Type in CoreCommandInput["type"]]: ScenarioFor<Type>;
}[CoreCommandInput["type"]];

function strokeDocument(): ShapeDocument {
  const document = doc([line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })]);
  return {
    ...document,
    sketch: {
      ...document.sketch,
      strokes: [
        {
          id: unsafeBrandStrokeId("s1"),
          seedEntityId: unsafeBrandEntityId("e1"),
          width: 2,
          cap: "round",
          join: "round",
          paint: "currentColor",
        },
      ],
    },
  };
}

function annotationDocument(): ShapeDocument {
  const document = doc([line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })]);
  return {
    ...document,
    sketch: {
      ...document.sketch,
      annotations: [
        {
          id: unsafeBrandAnnotationId("a1"),
          target: pointId("e1:0:start"),
          text: "Note",
          at: { x: 30, y: -20 },
        },
      ],
    },
  };
}

export const coreCommandScenarios = [
  {
    name: "replaceCurve",
    document: () =>
      doc([bezier("e1", { x: 0, y: 0 }, { x: 4, y: 0 }, { x: 8, y: 0 }, { x: 12, y: 0 })]),
    command: () => ({
      type: "replaceCurve",
      payload: { entityId: unsafeBrandEntityId("e1"), with: { kind: "line" } },
    }),
  },
  {
    name: "createAnnotation",
    document: () => doc([line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })]),
    command: () => ({
      type: "createAnnotation",
      payload: { target: "e1:0:start", text: "Note", at: { x: 30, y: -20 } },
    }),
  },
  {
    name: "setAnnotation",
    document: annotationDocument,
    command: () => ({
      type: "setAnnotation",
      payload: { annotationId: "a1", text: "Changed", at: { x: -40, y: 50 } },
    }),
  },
  {
    name: "deleteAnnotation",
    document: annotationDocument,
    command: () => ({ type: "deleteAnnotation", payload: { annotationId: "a1" } }),
  },
  {
    name: "mergePoints",
    document: () => ({
      ...blankDocument(),
      sketch: {
        ...blankDocument().sketch,
        points: [
          { id: pointId("merge-keep"), x: 0, y: 0 },
          { id: pointId("merge-remove"), x: 0, y: 0 },
        ],
      },
    }),
    command: () => ({
      type: "mergePoints",
      payload: { keep: "merge-keep", remove: "merge-remove" },
    }),
  },
  {
    name: "createStroke",
    document: () => doc([line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })]),
    command: () => ({ type: "createStroke", payload: { seedEntityId: "e1", width: 2 } }),
  },
  {
    name: "setStroke",
    document: strokeDocument,
    command: () => ({ type: "setStroke", payload: { strokeId: "s1", width: 4 } }),
  },
  {
    name: "deleteStroke",
    document: strokeDocument,
    command: () => ({ type: "deleteStroke", payload: { strokeId: "s1" } }),
  },
  {
    name: "setPresentation",
    document: () => blankDocument(),
    command: () => ({
      type: "setPresentation",
      payload: { presentation: { preset: "construction" } },
    }),
  },
  {
    name: "setDimensionSheet",
    document: () => lineDimensionDocument(),
    command: () => ({
      type: "setDimensionSheet",
      payload: { dimensionId: "d1", offset: 30, hidden: true },
    }),
  },
  {
    name: "createArc",
    document: () => blankDocument(),
    command: () => ({
      type: "createArc",
      payload: {
        center: { kind: "new", point: { x: 0, y: 0 } },
        construction: false,
        end: { kind: "new", point: { x: 0, y: 12 } },
        start: { kind: "new", point: { x: 12, y: 0 } },
        sweepDirection: "positive",
      },
    }),
  },
  {
    name: "createBezier",
    document: () => blankDocument(),
    command: () => ({
      type: "createBezier",
      payload: {
        construction: false,
        control1: { kind: "new", point: { x: 4, y: 0 } },
        control2: { kind: "new", point: { x: 8, y: 0 } },
        end: { kind: "new", point: { x: 12, y: 0 } },
        start: { kind: "new", point: { x: 0, y: 0 } },
      },
    }),
  },
  {
    name: "createCircle",
    document: () => blankDocument(),
    command: () => ({
      type: "createCircle",
      payload: {
        center: { kind: "new", point: { x: 0, y: 0 } },
        construction: false,
        radius: 10,
      },
    }),
  },
  {
    name: "createLine",
    document: () => blankDocument(),
    command: () => ({
      type: "createLine",
      payload: {
        construction: false,
        end: { kind: "new", point: { x: 10, y: 0 } },
        start: { kind: "new", point: { x: 0, y: 0 } },
      },
    }),
  },
  {
    name: "createGoldenLayout",
    document: blankDocument,
    command: () => ({
      type: "createGoldenLayout",
      payload: { corner: { x: 10, y: 20 }, width: 300, toward: { x: 1, y: 1 }, levels: 6 },
    }),
  },
  {
    name: "createRectangle",
    document: () => blankDocument(),
    command: () => ({
      type: "createRectangle",
      payload: {
        construction: false,
        first: { kind: "new", point: { x: 0, y: 0 } },
        second: { kind: "new", point: { x: 10, y: 8 } },
      },
    }),
  },
  {
    name: "addAngleDimension",
    document: () =>
      doc([
        line("e1", { x: 0, y: 0 }, { x: 10, y: 0 }),
        line("e2", { x: 0, y: 0 }, { x: 0, y: 10 }),
      ]),
    command: () => ({
      type: "addAngleDimension",
      payload: { firstLineId: "e1", role: "driving", secondLineId: "e2" },
    }),
  },
  {
    name: "addDimensions",
    document: () => doc([line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })]),
    command: () => ({
      type: "addDimensions",
      payload: {
        additions: [
          {
            constraint: {
              id: "c10",
              targets: [commandPoint("e1:0:start"), commandPoint("e1:0:end")],
              mode: "driving",
              type: "distance",
              value: 12,
            },
            dimensionId: "d10",
          },
        ],
        message: "Dimension added",
      },
    }),
  },
  {
    name: "addLineDimensions",
    document: () => doc([line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })]),
    command: () => ({
      type: "addLineDimensions",
      payload: { dimensions: [{ lineId: "e1", mode: "horizontal" }], role: "driving" },
    }),
  },
  {
    name: "addGeometricConstraints",
    document: () =>
      doc([
        line("e1", { x: 0, y: 0 }, { x: 10, y: 3 }),
        line("e2", { x: 20, y: 8 }, { x: 30, y: 12 }),
      ]),
    command: () => ({
      type: "addGeometricConstraints",
      payload: {
        additions: [
          { targets: [commandEntity("e1")], type: "horizontal" },
          {
            targets: [commandPoint("e1:0:start"), commandPoint("e2:1:start")],
            type: "alignHorizontal",
          },
          { targets: [commandPoint("e1:0:end"), commandPoint("e2:1:end")], type: "alignVertical" },
        ],
        message: "Horizontal constraint applied",
      },
    }),
  },
  {
    name: "applyFixedConstraint",
    document: () => doc([line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })]),
    command: () => ({ type: "applyFixedConstraint", payload: { entityIds: ["e1"] } }),
  },
  {
    name: "addLinearDimension",
    document: () => doc([line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })]),
    command: () => ({
      type: "addLinearDimension",
      payload: {
        first: commandPoint("e1:0:start"),
        mode: "aligned",
        role: "driving",
        second: commandPoint("e1:0:end"),
      },
    }),
  },
  {
    name: "addRadialDimension",
    document: () => doc([circle("e1", { x: 0, y: 0 }, 10)]),
    command: () => ({
      type: "addRadialDimension",
      payload: { entityId: "e1", role: "driving" },
    }),
  },
  {
    name: "applyCoincidentConstraint",
    document: () =>
      doc([
        line("e1", { x: 0, y: 0 }, { x: 10, y: 0 }),
        line("e2", { x: 16, y: 0 }, { x: 24, y: 0 }),
      ]),
    command: () => ({
      type: "applyCoincidentConstraint",
      payload: { first: commandPoint("e1:0:end"), second: commandPoint("e2:1:start") },
    }),
  },
  {
    name: "applySymmetricConstraint",
    document: () =>
      doc([
        line("e1", { x: 2, y: 3 }, { x: 6, y: 8 }),
        line("axis", { x: 0, y: 0 }, { x: 0, y: 10 }),
      ]),
    command: () => ({
      type: "applySymmetricConstraint",
      payload: {
        first: commandPoint("e1:0:start"),
        second: commandPoint("e1:0:end"),
        axis: { kind: "entity", entityId: "axis" },
      },
    }),
  },
  {
    name: "applyConcentricConstraint",
    document: () => doc([circle("e1", { x: 0, y: 0 }, 10), circle("e2", { x: 20, y: 8 }, 6)]),
    command: () => ({ type: "applyConcentricConstraint", payload: { entityIds: ["e1", "e2"] } }),
  },
  {
    name: "applyContinuityConstraint",
    document: () =>
      doc([
        bezier("e1", { x: 0, y: 0 }, { x: 4, y: 0 }, { x: 8, y: 0 }, { x: 12, y: 0 }),
        bezier("e2", { x: 20, y: 6 }, { x: 24, y: 6 }, { x: 28, y: 6 }, { x: 32, y: 6 }),
      ]),
    command: () => ({
      type: "applyContinuityConstraint",
      payload: {
        continuity: "smooth",
        first: commandNode("e1", "end"),
        second: commandNode("e2", "start"),
      },
    }),
  },
  {
    name: "applyEqualLineConstraint",
    document: () =>
      doc([
        line("e1", { x: 0, y: 0 }, { x: 10, y: 0 }),
        line("e2", { x: 0, y: 8 }, { x: 4, y: 8 }),
      ]),
    command: () => ({
      type: "applyEqualLineConstraint",
      payload: { firstLineId: "e1", secondLineId: "e2" },
    }),
  },
  {
    name: "applyEqualRadiusConstraint",
    document: () => doc([circle("e1", { x: 0, y: 0 }, 10), circle("e2", { x: 20, y: 0 }, 4)]),
    command: () => ({
      type: "applyEqualRadiusConstraint",
      payload: { firstEntityId: "e1", secondEntityId: "e2" },
    }),
  },
  {
    name: "applyLineAxisConstraint",
    document: () => doc([line("e1", { x: 0, y: 0 }, { x: 10, y: 2 })]),
    command: () => ({
      type: "applyLineAxisConstraint",
      payload: { axis: "horizontal", entityIds: ["e1"] },
    }),
  },
  {
    name: "applyLineAxisConstraints",
    document: () =>
      doc([
        line("e1", { x: 0, y: 0 }, { x: 10, y: 2 }),
        line("e2", { x: 20, y: 0 }, { x: 23, y: 10 }),
      ]),
    command: () => ({
      type: "applyLineAxisConstraints",
      payload: {
        constraints: [
          { axis: "horizontal", entityId: "e1" },
          { axis: "vertical", entityId: "e2" },
        ],
      },
    }),
  },
  {
    name: "applyLineRelationConstraint",
    document: () =>
      doc([
        line("e1", { x: 0, y: 0 }, { x: 10, y: 0 }),
        line("e2", { x: 0, y: 8 }, { x: 6, y: 12 }),
      ]),
    command: () => ({
      type: "applyLineRelationConstraint",
      payload: { firstLineId: "e1", relation: "parallel", secondLineId: "e2" },
    }),
  },
  {
    name: "deleteSelection",
    document: () => doc([line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })]),
    command: () => ({
      type: "deleteSelection",
      payload: { selection: [commandEntitySelection("e1")] },
    }),
  },
  {
    name: "copyEntities",
    document: () => doc([line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })]),
    command: () => ({
      type: "copyEntities",
      payload: {
        basePoint: { x: 0, y: 0 },
        entityIds: ["e1"],
        targetPoint: { x: 4, y: 4 },
      },
    }),
  },
  {
    name: "editDimension",
    document: () => lineDimensionDocument(),
    command: () => ({
      type: "editDimension",
      payload: { dimensionId: "d1", value: 16 },
    }),
  },
  {
    name: "setDimensionParameter",
    document: () => lineDimensionDocument(),
    command: () => ({
      type: "setDimensionParameter",
      payload: { dimensionId: "d1", expression: "12", name: "gap" },
    }),
  },
  {
    name: "setParameter",
    document: () => lineDimensionDocument(),
    command: () => ({
      type: "setParameter",
      payload: { expression: "8", name: "corner" },
    }),
  },
  {
    name: "setCorners",
    document: () => filletDocument(),
    command: () => ({
      type: "setCorners",
      payload: { expression: "4", pointIds: [pointId("fillet-first:0:start")] },
    }),
  },
  {
    name: "mirrorEntities",
    document: () =>
      doc([
        line("e1", { x: -10, y: 0 }, { x: -4, y: 4 }),
        line("e2", { x: 0, y: -10 }, { x: 0, y: 10 }),
      ]),
    command: () => ({
      type: "mirrorEntities",
      payload: { axisEntityId: "e2", sourceEntityIds: ["e1"] },
    }),
  },
  {
    name: "moveSelection",
    document: () => doc([line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })]),
    command: () => ({
      type: "moveSelection",
      payload: {
        basePoint: { x: 0, y: 0 },
        selection: [commandEntitySelection("e1")],
        targetPoint: { x: 5, y: 2 },
      },
    }),
  },
  {
    name: "rotateEntities",
    document: () => doc([line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })]),
    command: () => ({
      type: "rotateEntities",
      payload: {
        angleRadians: Math.PI / 2,
        basePoint: { x: 0, y: 0 },
        entityIds: ["e1"],
      },
    }),
  },
  {
    name: "scaleEntities",
    document: () => doc([line("e1", { x: 2, y: 0 }, { x: 10, y: 0 })]),
    command: () => ({
      type: "scaleEntities",
      payload: { basePoint: { x: 0, y: 0 }, entityIds: ["e1"], factor: 2 },
    }),
  },
  {
    name: "renameEntity",
    document: () => doc([line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })]),
    command: () => ({ type: "renameEntity", payload: { entityId: "e1", label: "Primary" } }),
  },
  {
    name: "setEntityConstruction",
    document: () => doc([line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })]),
    command: () => ({
      type: "setEntityConstruction",
      payload: { construction: true, entityIds: ["e1"] },
    }),
  },
  {
    name: "setPointLocked",
    document: () => doc([line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })]),
    command: () => ({
      type: "setPointLocked",
      payload: { locked: true, pointIds: [pointId("e1:0:start")] },
    }),
  },
  {
    name: "splitEdge",
    document: () => doc([line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })]),
    command: () => ({ type: "splitEdge", payload: { entityId: "e1", parameter: 0.4 } }),
  },
  {
    name: "joinEndpoints",
    document: () =>
      doc([
        line("join-first", { x: 0, y: 0 }, { x: 5, y: 0 }),
        line("join-second", { x: 5, y: 0 }, { x: 10, y: 0 }),
      ]),
    command: () => ({
      type: "joinEndpoints",
      payload: {
        first: { entityId: "join-first", kind: "node", node: "end" },
        second: { entityId: "join-second", kind: "node", node: "start" },
      },
    }),
  },
  {
    name: "offsetContour",
    document: () => doc([line("offset-source", { x: 0, y: 0 }, { x: 10, y: 0 })]),
    command: () => ({
      type: "offsetContour",
      payload: { distance: 2, seedEntityId: "offset-source", side: "left" },
    }),
  },
  {
    name: "modifyLine",
    document: () =>
      doc([
        line("e1", { x: 0, y: 0 }, { x: 10, y: 0 }),
        line("boundary", { x: 4, y: -2 }, { x: 4, y: 2 }),
      ]),
    command: () => ({
      type: "modifyLine",
      payload: { operation: "trim", pickParameter: 0.2, targetEntityId: "e1" },
    }),
  },
  {
    name: "renameDocument",
    document: () => blankDocument(),
    command: () => ({ type: "renameDocument", payload: { title: "Renamed matrix document" } }),
  },
  {
    name: "replaceDocument",
    document: () => blankDocument(),
    command: () => ({
      type: "replaceDocument",
      payload: {
        document: {
          ...doc([line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })]),
          title: "Replacement matrix document",
        },
      },
    }),
  },
  {
    name: "createRegion",
    document: () => doc([circle("region-circle", { x: 0, y: 0 }, 5)]),
    command: () => ({
      type: "createRegion",
      payload: { fillRule: "nonzero", holeSeedEntityIds: [], outerSeedEntityId: "region-circle" },
    }),
  },
  {
    name: "setRegionIntent",
    document: regionDocument,
    command: () => ({
      type: "setRegionIntent",
      payload: {
        fillRule: "evenodd",
        holeSeedEntityIds: [],
        outerSeedEntityId: "region-circle",
        regionId: "region-existing",
      },
    }),
  },
  {
    name: "deleteRegion",
    document: regionDocument,
    command: () => ({ type: "deleteRegion", payload: { regionId: "region-existing" } }),
  },
] as const satisfies readonly Scenario[];

type MissingCommandScenario = Exclude<
  CoreCommandInput["type"],
  (typeof coreCommandScenarios)[number]["name"]
>;

// This generic constraint turns a newly added command into a compile error
// until the history matrix includes a matching, correctly typed scenario.
function assertNoMissingCommandScenarios<_Missing extends never>() {}
assertNoMissingCommandScenarios<MissingCommandScenario>();

export function blankDocument(): ShapeDocument {
  return doc([]);
}

function filletDocument(): ShapeDocument {
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({
      constraints: [],
      dimensions: [],
      entities: [
        line("fillet-first", { x: 0, y: 0 }, { x: 10, y: 0 }),
        line("fillet-second", { x: 0, y: 0 }, { x: 0, y: 10 }),
      ],
      weldByCoordinate: true,
    }),
    title: "Fillet history matrix",
    version: shapeDocumentVersion,
  };
}

function regionDocument(): ShapeDocument {
  const document = doc([circle("region-circle", { x: 0, y: 0 }, 5)]);
  return {
    ...document,
    sketch: {
      ...document.sketch,
      regions: [
        {
          fill: "currentColor",
          fillRule: "nonzero",
          holeSeedEntityIds: [],
          id: decodeRegionId("region-existing"),
          outerSeedEntityId: unsafeBrandEntityId("region-circle"),
        },
      ],
    },
  };
}

function doc(
  entities: readonly FixtureResolvedSketchEntity[],
  constraints: readonly SketchConstraint[] = [],
  dimensions: readonly SketchDimension[] = [],
): ShapeDocument {
  return {
    exportSettings: { ...defaultExportSettings },
    sketch: sketchFixture({
      constraints: [...constraints],
      dimensions: dimensions.map((dimension) => ({ ...dimension })),
      entities: entities.map((entity) => ({ ...entity })),
    }),
    title: "History matrix",
    version: shapeDocumentVersion,
  };
}

function line(
  id: string,
  start: SketchPoint,
  end: SketchPoint,
  options: {
    readonly construction?: boolean;
    readonly exportRole?: EntityExportRole;
    readonly hidden?: boolean;
    readonly label?: string;
    readonly locked?: boolean;
  } = {},
): FixtureResolvedLineEntity {
  return {
    id: unsafeBrandEntityId(id),
    kind: "line",
    construction: options.construction ?? false,
    end,
    start,
    ...(options.exportRole ? { exportRole: options.exportRole } : {}),
    ...(options.hidden === undefined ? {} : { hidden: options.hidden }),
    ...(options.label ? { label: options.label } : {}),
    ...(options.locked === undefined ? {} : { locked: options.locked }),
  };
}

function circle(id: string, center: SketchPoint, radius: number): FixtureResolvedCircleEntity {
  return {
    id: unsafeBrandEntityId(id),
    kind: "circle",
    center,
    construction: false,
    radius,
  };
}

function bezier(
  id: string,
  start: SketchPoint,
  control1: SketchPoint,
  control2: SketchPoint,
  end: SketchPoint,
): FixtureResolvedSketchEntity {
  return {
    id: unsafeBrandEntityId(id),
    kind: "bezier",
    construction: false,
    control1,
    control2,
    end,
    start,
  };
}

function lineDimensionDocument(): ShapeDocument {
  return doc(
    [line("e1", { x: 0, y: 0 }, { x: 10, y: 0 })],
    [
      {
        id: unsafeBrandDimensionalConstraintId("c1"),
        targets: [
          { kind: "point", pointId: pointId("e1:0:start") },
          { kind: "point", pointId: pointId("e1:0:end") },
        ],
        mode: "driving",
        type: "distance",
        value: 10,
      },
    ],
    [{ constraintId: unsafeBrandDimensionalConstraintId("c1"), id: unsafeBrandDimensionId("d1") }],
  );
}

function commandNode(
  entityId: string,
  nodeKind: NodeKind,
): { readonly kind: "node"; readonly entityId: string; readonly node: NodeKind } {
  return { kind: "node", entityId, node: nodeKind };
}

function commandEntity(entityId: string): { readonly kind: "entity"; readonly entityId: string } {
  return { kind: "entity", entityId };
}

function commandPoint(pointId: string): { readonly kind: "point"; readonly pointId: string } {
  return { kind: "point", pointId };
}

function commandEntitySelection(entityId: string): {
  readonly kind: "entity";
  readonly entityId: string;
} {
  return { kind: "entity", entityId };
}

export function beforeSelectionFor(name: string): readonly SelectionRef[] {
  if (name === "moveSelection" || name === "deleteSelection") {
    return [{ kind: "entity", entityId: unsafeBrandEntityId("e1") }];
  }
  return [];
}
