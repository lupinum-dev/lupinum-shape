import type {
  ConstraintId,
  DimensionId,
  EntityId,
  PointId,
  RegionId,
  StrokeId,
  AnnotationId,
} from "../model/ids";
import {
  createIdSerial,
  nextConstraintId,
  nextDimensionId,
  nextEntityId,
  nextPointId,
  nextRegionId,
  nextStrokeId,
  nextAnnotationId,
  type IdSerial,
} from "../model/ids";

/**
 * An execution-local id sequencer scoped to a single command. Generated ids
 * are deterministic given a starting counter, so replay can reproduce the
 * exact ids the original execution produced.
 */
export type IdSequencer = {
  readonly nextEntityId: () => EntityId;
  readonly nextPointId: () => PointId;
  readonly nextConstraintId: () => ConstraintId;
  readonly nextDimensionId: () => DimensionId;
  readonly nextRegionId: () => RegionId;
  readonly nextAnnotationId: () => AnnotationId;
  readonly nextStrokeId: () => StrokeId;
  readonly snapshot: () => IdSerial;
};

export function makeIdSequencer(initial: number): IdSequencer {
  const serial = createIdSerial(initial);
  return {
    nextEntityId: () => nextEntityId(serial),
    nextPointId: () => nextPointId(serial),
    nextConstraintId: () => nextConstraintId(serial),
    nextDimensionId: () => nextDimensionId(serial),
    nextRegionId: () => nextRegionId(serial),
    nextAnnotationId: () => nextAnnotationId(serial),
    nextStrokeId: () => nextStrokeId(serial),
    snapshot: () => ({ next: serial.next }),
  };
}
