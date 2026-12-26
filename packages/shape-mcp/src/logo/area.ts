import { LogoError, nearest } from "./errors";

/**
 * What a fill covers, as a sum of clauses: inside all of `inside`, outside all of `outside`. This
 * is the engine's own area model, so a fill stays live: move a circle in Studio and it follows.
 */
export type Clause = { readonly inside: readonly string[]; readonly outside: readonly string[] };
export type Area = readonly Clause[];

const maximumClauses = 400;

export function loopArea(id: string): Area {
  return [{ inside: [id], outside: [] }];
}

export function unite(a: Area, b: Area): Area {
  return tidy([...a, ...b]);
}

export function intersect(a: Area, b: Area): Area {
  return tidy(
    a.flatMap((first) =>
      b.map((second) => ({
        inside: [...first.inside, ...second.inside],
        outside: [...first.outside, ...second.outside],
      })),
    ),
  );
}

export function subtract(a: Area, b: Area): Area {
  let rest = a;
  for (const clause of b) {
    // Not (i1 and i2 and not o1) = not i1, or not i2, or o1.
    rest = tidy(
      rest.flatMap((kept) => [
        ...clause.inside.map((id) => ({ inside: kept.inside, outside: [...kept.outside, id] })),
        ...clause.outside.map((id) => ({ inside: [...kept.inside, id], outside: kept.outside })),
      ]),
    );
  }
  return rest;
}

function tidy(area: Area): Area {
  const seen = new Map<string, Clause>();
  for (const clause of area) {
    const inside = [...new Set(clause.inside)].sort();
    const outside = [...new Set(clause.outside)].sort();
    if (inside.some((id) => outside.includes(id))) continue;
    seen.set(`${inside.join(" ")}|${outside.join(" ")}`, { inside, outside });
  }
  // A clause that asks for more than another one adds nothing to the sum.
  const all = [...seen.values()];
  const kept = all.filter(
    (clause) =>
      !all.some(
        (other) =>
          other !== clause &&
          other.inside.every((id) => clause.inside.includes(id)) &&
          other.outside.every((id) => clause.outside.includes(id)),
      ),
  );
  if (kept.length > maximumClauses)
    throw new LogoError("An area gets too complex; split it into several fills");
  return kept;
}

/** `(a + b - c) & d`. `&` binds first, then `+` and `-` from left to right. */
export function parseArea(
  text: string,
  shape: (name: string) => Area | undefined,
  where: string,
  names: Iterable<string>,
): Area {
  const tokens = text.match(/[A-Za-z_]\w*(?:\.\w+)*|[-+&()]|\S/g) ?? [];
  let at = 0;
  const fail = (detail: string): never => {
    throw new LogoError(`${where}: "${text}" ${detail}`);
  };
  const sum = (): Area => {
    let area = both();
    for (;;) {
      if (tokens[at] === "+") {
        at += 1;
        area = unite(area, both());
      } else if (tokens[at] === "-") {
        at += 1;
        area = subtract(area, both());
      } else return area;
    }
  };
  const both = (): Area => {
    let area = atom();
    while (tokens[at] === "&") {
      at += 1;
      area = intersect(area, atom());
    }
    return area;
  };
  const atom = (): Area => {
    const token = tokens[at];
    at += 1;
    if (token === undefined) return fail("ends too early");
    if (token === "(") {
      const area = sum();
      if (tokens[at] !== ")") fail('misses ")"');
      at += 1;
      return area;
    }
    if (!/^[A-Za-z_]/.test(token)) return fail(`has an unexpected "${token}"`);
    return shape(token) ?? fail(`names "${token}", which is no shape.${nearest(token, names)}`);
  };
  const area = sum();
  if (at < tokens.length) fail(`has an unexpected "${tokens[at]}"`);
  if (!area.length) fail("covers nothing");
  return area;
}
