/** A problem in a logo description, worded so the agent can fix it. */
export class LogoError extends Error {
  override readonly name = "LogoError";
}

/** `did you mean` for a name that does not exist. */
export function nearest(name: string, known: Iterable<string>): string {
  let best: string | null = null;
  let score = Math.max(2, Math.floor(name.length / 3)) + 1;
  for (const candidate of known) {
    const distance = editDistance(name.toLowerCase(), candidate.toLowerCase());
    if (distance < score) {
      score = distance;
      best = candidate;
    }
  }
  return best === null ? "" : ` Did you mean "${best}"?`;
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1)
      next.push(
        Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)),
      );
    row = next;
  }
  return row[b.length]!;
}
