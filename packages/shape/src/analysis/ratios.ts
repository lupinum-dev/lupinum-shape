import type { Tier } from "./analyzeConstruction";
import { looseShare, tightShare } from "./outline";

export const goldenRatio = (1 + Math.sqrt(5)) / 2;

/** More sizes than this are a gradation: some pair always comes close, and that is chance. */
export const manySizes = 8;

/**
 * How well a ratio of two sizes meets an ideal one, or null when it does not. Only `exact` and
 * `tight` may be named to a client; `loose` is a hint to the designer to make it exact.
 */
export function ratioTier(value: number, ideal: number): Tier | null {
  const off = Math.abs(value / ideal - 1);
  if (off <= 1e-6) return "exact";
  if (off <= tightShare) return "tight";
  return off <= looseShare ? "loose" : null;
}

export type GoldenPair = {
  readonly small: number;
  readonly large: number;
  /** Signed departure from the golden ratio, as a share of it. */
  readonly off: number;
  readonly tier: Tier;
};

/** Pairs of sizes that stand in the golden ratio or nearly do; the closest first. */
export function goldenPairs(sizes: readonly number[]): GoldenPair[] {
  if (sizes.length > manySizes) return [];
  return sizes
    .flatMap((small) =>
      sizes.flatMap((large) => {
        const tier = ratioTier(large / small, goldenRatio);
        return tier ? [{ small, large, off: large / small / goldenRatio - 1, tier }] : [];
      }),
    )
    .sort((a, b) => Math.abs(a.off) - Math.abs(b.off));
}

/** The longest run of sizes that each grow by the golden ratio, smallest first; empty when none. */
export function goldenRun(sizes: readonly number[]): number[] {
  const steps = goldenPairs(sizes).filter(({ tier }) => tier !== "loose");
  const from = (small: number): number[] => {
    const step = steps.find((pair) => pair.small === small);
    return step ? [small, ...from(step.large)] : [small];
  };
  const [longest] = steps.map(({ small }) => from(small)).sort((a, b) => b.length - a.length);
  return longest ?? [];
}
