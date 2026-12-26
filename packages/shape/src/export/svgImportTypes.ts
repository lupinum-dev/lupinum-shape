export type SupportedSvgLoss = {
  readonly code:
    | "invalid-arc"
    | "invalid-topology"
    | "malformed-path"
    | "transform"
    | "unsupported-attribute"
    | "unsupported-command"
    | "unsupported-element"
    | "unsupported-fill";
  readonly detail: string;
};

export type SupportedSvgNotice =
  | { readonly code: "paint-normalized"; readonly detail: string }
  | { readonly code: "geometry-repaired"; readonly detail: string; readonly count: number };
