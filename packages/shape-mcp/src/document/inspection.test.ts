import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { executeCommand, type CoreCommand } from "@lupinum/shape/commands";
import { createDocument, nextSketchSerial, type ShapeDocument } from "@lupinum/shape/model";
import { inspectObjects, queryGeometry } from "./inspection";

describe("agent inspection", () => {
  it.effect("rejects forged cursor revisions as typed malformed input", () =>
    Effect.gen(function* () {
      const document = documentWithTwoLines();
      const first = yield* inspectObjects(document, { limit: 1 });
      assert.isNotNull(first.nextCursor);
      const decoded = JSON.parse(Buffer.from(first.nextCursor ?? "", "base64url").toString("utf8"));
      Reflect.set(decoded, "revision", "forged-revision");
      const forged = Buffer.from(JSON.stringify(decoded), "utf8").toString("base64url");

      const error = yield* Effect.flip(inspectObjects(document, { cursor: forged, limit: 1 }));
      assert.strictEqual(error._tag, "AgentInputError");
    }),
  );

  it.effect("binds cursors to the normalized inspection filters", () =>
    Effect.gen(function* () {
      const document = documentWithTwoLines();
      const first = yield* inspectObjects(document, {
        entityIds: ["e1", "e4"],
        limit: 1,
      });
      assert.isNotNull(first.nextCursor);

      const error = yield* Effect.flip(
        inspectObjects(document, {
          cursor: first.nextCursor ?? undefined,
          entityIds: ["e1"],
          limit: 1,
        }),
      );
      assert.strictEqual(error._tag, "AgentInputError");
      assert.include(error.message, "filters");
    }),
  );

  it.effect("rejects oversized cursors before decoding", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        inspectObjects(createDocument(), {
          cursor: "a".repeat(2_049),
          limit: 1,
        }),
      );
      assert.strictEqual(error._tag, "AgentInputError");
    }),
  );

  it.effect("queries point-connected components and exact constraints", () =>
    Effect.gen(function* () {
      const first = commit(
        createDocument(),
        {
          type: "createLine",
          payload: {
            construction: false,
            end: { kind: "new", point: { x: 10, y: 0 } },
            inferredConstraintType: "horizontal",
            start: { kind: "new", point: { x: 0, y: 0 } },
          },
        },
        1,
      );
      const firstLine = first.sketch.entities[0];
      if (!firstLine || firstLine.kind !== "line") {
        return assert.fail("Expected first line");
      }
      const connected = commit(
        first,
        {
          type: "createLine",
          payload: {
            construction: false,
            end: { kind: "new", point: { x: 10, y: 10 } },
            start: { kind: "existing", pointId: firstLine.endPointId },
          },
        },
        nextSketchSerial(first.sketch),
      );
      const secondLine = connected.sketch.entities[1];
      const constraint = connected.sketch.constraints[0];
      if (!secondLine || !constraint) {
        return assert.fail("Expected connected line and constraint");
      }

      const component = yield* queryGeometry(connected, {
        query: { entityId: firstLine.id, kind: "connected" },
      });
      assert.deepStrictEqual(component.entityIds, [firstLine.id, secondLine.id].sort());

      const inspectedConstraint = yield* queryGeometry(connected, {
        query: { constraintId: constraint.id, kind: "constraint" },
      });
      if (inspectedConstraint.kind !== "constraint") {
        return assert.fail("Expected constraint query result");
      }
      assert.strictEqual(inspectedConstraint.constraint.id, constraint.id);
      assert.deepStrictEqual(inspectedConstraint.entityIds, [firstLine.id]);
    }),
  );

  it.effect("finds nearest and directional extreme entities deterministically", () =>
    Effect.gen(function* () {
      const document = documentWithTwoLines();
      const first = document.sketch.entities[0];
      const second = document.sketch.entities[1];
      if (!first || !second) return assert.fail("Expected two Lines");

      const nearest = yield* queryGeometry(document, {
        query: { kind: "nearest", point: { x: 4, y: 9 } },
      });
      if (nearest.kind !== "nearest") return assert.fail("Expected nearest query");
      assert.strictEqual(nearest.match?.entityId, second.id);
      assert.strictEqual(nearest.match?.distanceEstimate, 1);
      assert.strictEqual(nearest.match?.method, "exact");

      const leftmost = yield* queryGeometry(document, {
        query: { direction: "leftmost", kind: "extreme" },
      });
      const rightmost = yield* queryGeometry(document, {
        query: { direction: "rightmost", kind: "extreme" },
      });
      const topmost = yield* queryGeometry(document, {
        query: { direction: "topmost", kind: "extreme" },
      });
      const bottommost = yield* queryGeometry(document, {
        query: { direction: "bottommost", kind: "extreme" },
      });
      if (
        leftmost.kind !== "extreme" ||
        rightmost.kind !== "extreme" ||
        topmost.kind !== "extreme" ||
        bottommost.kind !== "extreme"
      ) {
        return assert.fail("Expected extreme queries");
      }
      assert.strictEqual(leftmost.match?.entityId, first.id);
      assert.strictEqual(leftmost.match?.coordinate, 0);
      assert.strictEqual(rightmost.match?.entityId, first.id);
      assert.strictEqual(rightmost.match?.coordinate, 10);
      assert.strictEqual(topmost.match?.entityId, first.id);
      assert.strictEqual(topmost.match?.coordinate, 0);
      assert.strictEqual(bottommost.match?.entityId, second.id);
      assert.strictEqual(bottommost.match?.coordinate, 10);
    }),
  );

  it.effect("returns durable and rebuilt region evidence together", () =>
    Effect.gen(function* () {
      const rectangle = commit(
        createDocument(),
        {
          type: "createRectangle",
          payload: {
            construction: false,
            first: { kind: "new", point: { x: -5, y: -5 } },
            second: { kind: "new", point: { x: 5, y: 5 } },
          },
        },
        1,
      );
      const seed = rectangle.sketch.entities[0];
      if (!seed) return assert.fail("Expected rectangle seed");
      const withRegion = commit(
        rectangle,
        {
          type: "createRegion",
          payload: {
            fillRule: "nonzero",
            holeSeedEntityIds: [],
            outerSeedEntityId: seed.id,
          },
        },
        nextSketchSerial(rectangle.sketch),
      );
      const region = withRegion.sketch.regions[0];
      if (!region) return assert.fail("Expected region");

      const queried = yield* queryGeometry(withRegion, {
        query: { kind: "region", regionId: region.id },
      });
      if (queried.kind !== "region") {
        return assert.fail("Expected region query result");
      }
      assert.strictEqual(queried.region.id, region.id);
      assert.strictEqual(queried.derived?.id, region.id);
      assert.deepStrictEqual(queried.diagnostics, []);
    }),
  );

  it.effect("classifies durable Region membership including holes and boundaries", () =>
    Effect.gen(function* () {
      const outer = commit(
        createDocument(),
        {
          type: "createRectangle",
          payload: {
            construction: false,
            first: { kind: "new", point: { x: -10, y: -10 } },
            second: { kind: "new", point: { x: 10, y: 10 } },
          },
        },
        1,
      );
      const inner = commit(
        outer,
        {
          type: "createRectangle",
          payload: {
            construction: false,
            first: { kind: "new", point: { x: -2, y: -2 } },
            second: { kind: "new", point: { x: 2, y: 2 } },
          },
        },
        nextSketchSerial(outer.sketch),
      );
      const outerSeed = inner.sketch.entities[0];
      const holeSeed = inner.sketch.entities[4];
      if (!outerSeed || !holeSeed) return assert.fail("Expected outer and hole seeds");
      const document = commit(
        inner,
        {
          type: "createRegion",
          payload: {
            fillRule: "evenodd",
            holeSeedEntityIds: [holeSeed.id],
            outerSeedEntityId: outerSeed.id,
          },
        },
        nextSketchSerial(inner.sketch),
      );
      const region = document.sketch.regions[0];
      if (!region) return assert.fail("Expected durable Region");

      const inside = yield* queryGeometry(document, {
        query: { kind: "regionMembership", point: { x: 5, y: 0 }, regionId: region.id },
      });
      const hole = yield* queryGeometry(document, {
        query: { kind: "regionMembership", point: { x: 0, y: 0 }, regionId: region.id },
      });
      const boundary = yield* queryGeometry(document, {
        query: { kind: "regionMembership", point: { x: -10, y: 0 }, regionId: region.id },
      });
      const outside = yield* queryGeometry(document, {
        query: { kind: "regionMembership", point: { x: 20, y: 0 }, regionId: region.id },
      });
      if (
        inside.kind !== "regionMembership" ||
        hole.kind !== "regionMembership" ||
        boundary.kind !== "regionMembership" ||
        outside.kind !== "regionMembership"
      ) {
        return assert.fail("Expected Region membership queries");
      }
      assert.strictEqual(inside.membership, "inside");
      assert.strictEqual(hole.membership, "outside");
      assert.strictEqual(boundary.membership, "boundary");
      assert.strictEqual(outside.membership, "outside");
      assert.deepStrictEqual(inside.diagnostics, []);
    }),
  );
});

function documentWithTwoLines() {
  const first = commit(
    createDocument(),
    {
      type: "createLine",
      payload: {
        construction: false,
        end: { kind: "new", point: { x: 10, y: 0 } },
        start: { kind: "new", point: { x: 0, y: 0 } },
      },
    },
    1,
  );
  return commit(
    first,
    {
      type: "createLine",
      payload: {
        construction: false,
        end: { kind: "new", point: { x: 10, y: 10 } },
        start: { kind: "new", point: { x: 0, y: 10 } },
      },
    },
    4,
  );
}

function commit(document: ShapeDocument, command: CoreCommand, idSerialInitial: number) {
  const result = executeCommand(document, command, {
    commandId: `inspection-${idSerialInitial}`,
    idSerialInitial,
  });
  if (result.status !== "committed") {
    throw new Error(`Expected ${command.type} to commit`);
  }
  return result.after;
}
