import { Effect } from "effect";
import type { ShapeDocument } from "@lupinum/shape/model";
import type { AttachedPermissionName } from "../attached/attachedProtocol";
import type { AgentProtocolError } from "../protocol";
import type { DrawingSession } from "./session";

type WidenSessionMethod<Method> = Method extends (
  ...args: infer Arguments
) => Effect.Effect<infer Success, unknown, infer Requirements>
  ? (...args: Arguments) => Effect.Effect<Success, AgentProtocolError, Requirements>
  : never;

type AsyncSessionMethods = {
  readonly [
    Key in Exclude<keyof DrawingSession, "currentDocument" | "inspect">
  ]: WidenSessionMethod<DrawingSession[Key]>;
};

export type AgentSessionAuthority = AsyncSessionMethods & {
  readonly authorize: (input: {
    readonly action: string;
    readonly continuation: "markSaved" | "none" | "replaceDocument";
    readonly expectedGeneration: number;
    readonly expectedRevision: string;
    readonly permissions: ReadonlyArray<AttachedPermissionName>;
    readonly resource: string;
  }) => Effect.Effect<AgentAuthorizedState, AgentProtocolError>;
  readonly currentDocument: () => Effect.Effect<
    ReturnType<DrawingSession["currentDocument"]>,
    AgentProtocolError
  >;
  readonly inspect: () => Effect.Effect<ReturnType<DrawingSession["inspect"]>, AgentProtocolError>;
};

export type AgentAuthorizedState = {
  readonly authorizationId?: string;
  readonly document: ShapeDocument;
  readonly revision: string;
  readonly sessionGeneration: number;
};

export function drawingSessionAuthority(session: DrawingSession): AgentSessionAuthority {
  return {
    ...session,
    authorize: (input) =>
      session.captureState({
        expectedGeneration: input.expectedGeneration,
        expectedRevision: input.expectedRevision,
      }),
    currentDocument: () => Effect.sync(session.currentDocument),
    inspect: () => Effect.sync(session.inspect),
  };
}
