export type SvgAffineMatrix = {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
};

export const svgIdentityMatrix: SvgAffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

export type SvgTransformParseResult =
  | { readonly ok: false }
  | { readonly matrix: SvgAffineMatrix; readonly ok: true };

export type SvgPathPoint = { readonly x: number; readonly y: number };

export type SvgPathSegment =
  | {
      readonly end: SvgPathPoint;
      readonly kind: "line";
    }
  | {
      readonly control1: SvgPathPoint;
      readonly control2: SvgPathPoint;
      readonly end: SvgPathPoint;
      readonly kind: "bezier";
    }
  | {
      readonly center: SvgPathPoint;
      readonly end: SvgPathPoint;
      readonly kind: "arc";
      readonly sweepDirection: "negative" | "positive";
    };

export type SvgPathSubpath = {
  readonly closed: boolean;
  readonly segments: readonly SvgPathSegment[];
  readonly start: SvgPathPoint;
};

export type SvgPathParseLoss = {
  readonly code: "invalid-arc" | "malformed-path" | "transform" | "unsupported-command";
  readonly detail: string;
};

export type SvgPathParseResult =
  | { readonly loss: SvgPathParseLoss; readonly ok: false }
  | { readonly ok: true; readonly subpaths: readonly SvgPathSubpath[] };

export function parseSupportedSvgPath(
  source: string,
  transform: SvgAffineMatrix,
): SvgPathParseResult {
  const tokens = tokenizeSvgPathData(source);
  if (!tokens) return pathLoss("malformed-path", "Path data contains invalid tokens or separators");
  const unsupported = tokens.find(
    (token) => /^[A-Za-z]$/.test(token) && !/^[MLHVCSQTAZmlhvcsqtaz]$/.test(token),
  );
  if (unsupported)
    return pathLoss(
      "unsupported-command",
      `Path command ${unsupported} is outside the M/L/H/V/C/S/Q/T/A/Z subset`,
    );

  const subpaths: SvgPathSubpath[] = [];
  let index = 0;
  let activeCommand: string | null = null;
  let current: SvgPathPoint | null = null;
  let currentStart: SvgPathPoint | null = null;
  let currentSegments: SvgPathSegment[] = [];
  let cubicControl: SvgPathPoint | null = null;
  let quadraticControl: SvgPathPoint | null = null;
  const number = () => {
    const token = tokens[index];
    index += 1;
    if (token === undefined || !Number.isFinite(Number(token))) throw new Error("number");
    return Number(token);
  };
  const finishSubpath = (closed: boolean) => {
    if (!currentStart) return;
    subpaths.push({
      closed,
      segments: currentSegments,
      start: transformSvgPoint(transform, currentStart.x, currentStart.y),
    });
    currentSegments = [];
    currentStart = null;
  };

  try {
    while (index < tokens.length) {
      const next = tokens[index];
      if (next && /^[A-Za-z]$/.test(next)) {
        activeCommand = next;
        index += 1;
      }
      const command: string | null = activeCommand;
      if (!command || !/^[MLHVCSQTAZmlhvcsqtaz]$/.test(command)) throw new Error("command");
      const absolute: boolean = command === command.toUpperCase();
      const kind = command.toUpperCase();
      if (kind !== "C" && kind !== "S") cubicControl = null;
      if (kind !== "Q" && kind !== "T") quadraticControl = null;
      if (kind === "M") {
        finishSubpath(false);
        const origin: SvgPathPoint = absolute || !current ? { x: 0, y: 0 } : current;
        current = { x: origin.x + number(), y: origin.y + number() };
        currentStart = current;
        activeCommand = absolute ? "L" : "l";
        continue;
      }
      if (!current || !currentStart) throw new Error("move");
      if (kind === "Z") {
        const closedStart = currentStart;
        finishSubpath(true);
        current = closedStart;
        activeCommand = null;
        continue;
      }
      if (kind === "L" || kind === "H" || kind === "V") {
        const x: number =
          kind === "L" || kind === "H" ? (absolute ? 0 : current.x) + number() : current.x;
        const y: number =
          kind === "L"
            ? (absolute ? 0 : current.y) + number()
            : kind === "V"
              ? (absolute ? 0 : current.y) + number()
              : current.y;
        current = { x, y };
        currentSegments.push({ end: transformSvgPoint(transform, x, y), kind: "line" });
        continue;
      }
      if (kind === "C" || kind === "S" || kind === "Q" || kind === "T") {
        const offsetX: number = absolute ? 0 : current.x;
        const offsetY: number = absolute ? 0 : current.y;
        const first: SvgPathPoint =
          kind === "S"
            ? reflect(cubicControl, current)
            : kind === "T"
              ? reflect(quadraticControl, current)
              : { x: offsetX + number(), y: offsetY + number() };
        const second =
          kind === "C" || kind === "S" ? { x: offsetX + number(), y: offsetY + number() } : null;
        const end: SvgPathPoint = { x: offsetX + number(), y: offsetY + number() };
        const control1 = second ? first : quadraticCubicControl(current, first);
        const control2 = second ?? quadraticCubicControl(end, first);
        cubicControl = second;
        quadraticControl = second ? null : first;
        currentSegments.push({
          control1: transformSvgPoint(transform, control1.x, control1.y),
          control2: transformSvgPoint(transform, control2.x, control2.y),
          end: transformSvgPoint(transform, end.x, end.y),
          kind: "bezier",
        });
        current = end;
        continue;
      }

      const radiusX = number();
      const radiusY = number();
      const rotation = number();
      const largeArc = number();
      const sweep = number();
      const end: SvgPathPoint = {
        x: (absolute ? 0 : current.x) + number(),
        y: (absolute ? 0 : current.y) + number(),
      };
      if (!arcFlag(largeArc) || !arcFlag(sweep))
        return pathLoss("invalid-arc", "Arc flags must be binary");
      if (current.x === end.x && current.y === end.y) continue;
      if (radiusX === 0 || radiusY === 0) {
        currentSegments.push({ end: transformSvgPoint(transform, end.x, end.y), kind: "line" });
      } else {
        const arc = svgArcParameters(
          current,
          end,
          radiusX,
          radiusY,
          rotation,
          largeArc === 1,
          sweep === 1,
        );
        if (arc.rx === arc.ry && rotation % 360 === 0 && svgSimilarityScale(transform)) {
          currentSegments.push({
            center: transformSvgPoint(transform, arc.cx, arc.cy),
            end: transformSvgPoint(transform, end.x, end.y),
            kind: "arc",
            sweepDirection:
              (sweep === 1) === svgMatrixDeterminant(transform) > 0 ? "positive" : "negative",
          });
        } else {
          const pieces = Math.ceil(Math.abs(arc.delta) / (Math.PI / 2));
          for (let piece = 0; piece < pieces; piece++) {
            const t0 = arc.theta + (arc.delta * piece) / pieces;
            const t1 = arc.theta + (arc.delta * (piece + 1)) / pieces;
            const k = (4 / 3) * Math.tan((t1 - t0) / 4);
            const p0 = arcPoint(arc, t0);
            const p1 = arcPoint(arc, t1);
            const v0 = arcDerivative(arc, t0);
            const v1 = arcDerivative(arc, t1);
            currentSegments.push({
              kind: "bezier",
              control1: transformSvgPoint(transform, p0.x + k * v0.x, p0.y + k * v0.y),
              control2: transformSvgPoint(transform, p1.x - k * v1.x, p1.y - k * v1.y),
              end:
                piece === pieces - 1
                  ? transformSvgPoint(transform, end.x, end.y)
                  : transformSvgPoint(transform, p1.x, p1.y),
            });
          }
        }
      }
      current = end;
    }
    finishSubpath(false);
  } catch {
    return pathLoss("malformed-path", "Path arguments do not match the supported command grammar");
  }
  return { ok: true, subpaths };
}

export function tokenizeSvgPathData(source: string): string[] | null {
  const tokens: string[] = [];
  const token = /[A-Za-z]|[-+]?(?:\d*\.?\d+)(?:[eE][-+]?\d+)?/y;
  let index = 0;
  let command = "";
  let argument = 0;

  while (index < source.length) {
    const separator = /^[\s,]+/.exec(source.slice(index))?.[0] ?? "";
    if (separator) {
      if (
        separator.includes(",") &&
        (tokens.length === 0 ||
          /^[A-Za-z]$/.test(tokens[tokens.length - 1] ?? "") ||
          /,,/.test(separator))
      )
        return null;
      index += separator.length;
      if (index === source.length) return separator.includes(",") ? null : tokens;
    }

    // Arc flags occupy one character each, even beside another flag or coordinate.
    if (command === "A" && (argument % 7 === 3 || argument % 7 === 4)) {
      const flag = source[index];
      if (!flag || !/^[0-9]$/.test(flag)) return null;
      tokens.push(flag);
      argument += 1;
      index += 1;
      continue;
    }
    token.lastIndex = index;
    const match = token.exec(source);
    if (!match) return null;
    tokens.push(match[0]);
    if (/^[A-Za-z]$/.test(match[0])) {
      command = match[0].toUpperCase();
      argument = 0;
    } else argument += 1;
    index = token.lastIndex;
  }

  return tokens;
}

export function parseSvgTransform(source: string | undefined): SvgTransformParseResult {
  if (source === undefined || source.trim() === "") return { matrix: svgIdentityMatrix, ok: true };
  const pattern = /([A-Za-z]+)\s*\(([^()]*)\)/gy;
  let index = 0;
  let result = svgIdentityMatrix;
  while (index < source.length) {
    const separator = /^[\s,]+/.exec(source.slice(index))?.[0] ?? "";
    index += separator.length;
    if (index === source.length) break;
    pattern.lastIndex = index;
    const match = pattern.exec(source);
    if (!match) return { ok: false };
    const values = transformNumbers(match[2] ?? "");
    const matrix = values ? transformFunction(match[1] ?? "", values) : null;
    if (!matrix) return { ok: false };
    result = multiplySvgMatrices(result, matrix);
    index = pattern.lastIndex;
  }
  return { matrix: result, ok: true };
}

export function multiplySvgMatrices(
  first: SvgAffineMatrix,
  second: SvgAffineMatrix,
): SvgAffineMatrix {
  return {
    a: first.a * second.a + first.c * second.b,
    b: first.b * second.a + first.d * second.b,
    c: first.a * second.c + first.c * second.d,
    d: first.b * second.c + first.d * second.d,
    e: first.a * second.e + first.c * second.f + first.e,
    f: first.b * second.e + first.d * second.f + first.f,
  };
}

export function svgMatrixDeterminant(matrix: SvgAffineMatrix) {
  return matrix.a * matrix.d - matrix.b * matrix.c;
}

export function svgSimilarityScale(matrix: SvgAffineMatrix): number | null {
  const firstLengthSquared = matrix.a * matrix.a + matrix.b * matrix.b;
  const secondLengthSquared = matrix.c * matrix.c + matrix.d * matrix.d;
  const scaleSquared = Math.max(firstLengthSquared, secondLengthSquared, 1);
  const tolerance = Number.EPSILON * 64 * scaleSquared;
  if (
    firstLengthSquared <= tolerance ||
    Math.abs(firstLengthSquared - secondLengthSquared) > tolerance ||
    Math.abs(matrix.a * matrix.c + matrix.b * matrix.d) > tolerance
  )
    return null;
  return Math.sqrt((firstLengthSquared + secondLengthSquared) / 2);
}

export function transformSvgPoint(matrix: SvgAffineMatrix, x: number, y: number) {
  return {
    x: matrix.a * x + matrix.c * y + matrix.e,
    y: matrix.b * x + matrix.d * y + matrix.f,
  };
}

function transformNumbers(source: string) {
  const tokens = tokenizeSvgPathData(source);
  if (!tokens || tokens.some((token) => /^[A-Za-z]$/.test(token))) return null;
  const values = tokens.map(Number);
  return values.every(Number.isFinite) ? values : null;
}

function transformFunction(name: string, values: readonly number[]): SvgAffineMatrix | null {
  if (name === "matrix" && values.length === 6) {
    const [a, b, c, d, e, f] = values;
    return a === undefined ||
      b === undefined ||
      c === undefined ||
      d === undefined ||
      e === undefined ||
      f === undefined
      ? null
      : { a, b, c, d, e, f };
  }
  if (name === "translate" && (values.length === 1 || values.length === 2))
    return { ...svgIdentityMatrix, e: values[0] ?? 0, f: values[1] ?? 0 };
  if (name === "scale" && (values.length === 1 || values.length === 2))
    return {
      ...svgIdentityMatrix,
      a: values[0] ?? 1,
      d: values[1] ?? values[0] ?? 1,
    };
  if (name === "rotate" && (values.length === 1 || values.length === 3)) {
    const radians = ((values[0] ?? 0) * Math.PI) / 180;
    const rotation = {
      a: Math.cos(radians),
      b: Math.sin(radians),
      c: -Math.sin(radians),
      d: Math.cos(radians),
      e: 0,
      f: 0,
    };
    if (values.length === 1) return rotation;
    const x = values[1] ?? 0;
    const y = values[2] ?? 0;
    return multiplySvgMatrices(
      multiplySvgMatrices({ ...svgIdentityMatrix, e: x, f: y }, rotation),
      { ...svgIdentityMatrix, e: -x, f: -y },
    );
  }
  if ((name === "skewX" || name === "skewY") && values.length === 1) {
    const tangent = Math.tan(((values[0] ?? 0) * Math.PI) / 180);
    if (!Number.isFinite(tangent)) return null;
    return name === "skewX"
      ? { ...svgIdentityMatrix, c: tangent }
      : { ...svgIdentityMatrix, b: tangent };
  }
  return null;
}

function pathLoss(
  code: SvgPathParseLoss["code"],
  detail: string,
): Extract<SvgPathParseResult, { ok: false }> {
  return { loss: { code, detail }, ok: false };
}

function arcFlag(value: number) {
  return value === 0 || value === 1;
}

function reflect(control: SvgPathPoint | null, current: SvgPathPoint): SvgPathPoint {
  return control ? { x: 2 * current.x - control.x, y: 2 * current.y - control.y } : current;
}

function quadraticCubicControl(end: SvgPathPoint, control: SvgPathPoint): SvgPathPoint {
  return { x: end.x + (2 / 3) * (control.x - end.x), y: end.y + (2 / 3) * (control.y - end.y) };
}

type ArcParameters = {
  rx: number;
  ry: number;
  phi: number;
  cx: number;
  cy: number;
  theta: number;
  delta: number;
};

// SVG endpoint-to-centre conversion and radii correction (SVG implementation notes B.2).
function svgArcParameters(
  start: SvgPathPoint,
  end: SvgPathPoint,
  radiusX: number,
  radiusY: number,
  rotation: number,
  large: boolean,
  sweep: boolean,
): ArcParameters {
  const phi = (rotation * Math.PI) / 180;
  const cos = Math.cos(phi),
    sin = Math.sin(phi);
  const dx = (start.x - end.x) / 2,
    dy = (start.y - end.y) / 2;
  const x = cos * dx + sin * dy,
    y = -sin * dx + cos * dy;
  let rx = Math.abs(radiusX),
    ry = Math.abs(radiusY);
  const scale = Math.sqrt(Math.max(1, (x * x) / (rx * rx) + (y * y) / (ry * ry)));
  rx *= scale;
  ry *= scale;
  const factor =
    (large === sweep ? -1 : 1) *
    Math.sqrt(
      Math.max(
        0,
        (rx * rx * ry * ry - rx * rx * y * y - ry * ry * x * x) /
          (rx * rx * y * y + ry * ry * x * x),
      ),
    );
  const cxp = (factor * rx * y) / ry,
    cyp = (-factor * ry * x) / rx;
  const ux = (x - cxp) / rx,
    uy = (y - cyp) / ry;
  const vx = (-x - cxp) / rx,
    vy = (-y - cyp) / ry;
  let delta = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  if (sweep && delta < 0) delta += 2 * Math.PI;
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  return {
    rx,
    ry,
    phi,
    cx: cos * cxp - sin * cyp + (start.x + end.x) / 2,
    cy: sin * cxp + cos * cyp + (start.y + end.y) / 2,
    theta: Math.atan2(uy, ux),
    delta,
  };
}

function arcPoint(arc: ArcParameters, theta: number): SvgPathPoint {
  return {
    x:
      arc.cx +
      arc.rx * Math.cos(theta) * Math.cos(arc.phi) -
      arc.ry * Math.sin(theta) * Math.sin(arc.phi),
    y:
      arc.cy +
      arc.rx * Math.cos(theta) * Math.sin(arc.phi) +
      arc.ry * Math.sin(theta) * Math.cos(arc.phi),
  };
}
function arcDerivative(arc: ArcParameters, theta: number): SvgPathPoint {
  return {
    x: -arc.rx * Math.sin(theta) * Math.cos(arc.phi) - arc.ry * Math.cos(theta) * Math.sin(arc.phi),
    y: -arc.rx * Math.sin(theta) * Math.sin(arc.phi) + arc.ry * Math.cos(theta) * Math.cos(arc.phi),
  };
}
