// Geometry primitives for the puzzle engine.
//
// Coordinate spaces used throughout the app:
// - Puzzle world: the solved puzzle occupies (0, 0, puzzleWidth, puzzleHeight); one cell is
//   ~100 units tall. All persistent positions (group offsets) are stored in this space.
// - Board view: CSS pixels of the board viewport (world × zoom + pan translation).
// - Screen: CSS pixels of the game root element (used by the drag overlay and the tray).
// - Piece-local / texture: world − piece.bounds origin, multiplied by the texture scale.
// y grows downwards in every space.

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const ZERO: Point = Object.freeze({ x: 0, y: 0 });

export const pt = (x: number, y: number): Point => ({ x, y });
export const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
export const mul = (a: Point, k: number): Point => ({ x: a.x * k, y: a.y * k });
export const len = (a: Point): number => Math.sqrt(a.x * a.x + a.y * a.y);
export const dist = (a: Point, b: Point): number => len(sub(a, b));
export const lerp = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const pointsEqual = (a: Point, b: Point): boolean => a.x === b.x && a.y === b.y;

// MARK: Rects

export const NULL_RECT: Rect = Object.freeze({ x: Infinity, y: Infinity, width: 0, height: 0 });
export const isNullRect = (r: Rect): boolean => !Number.isFinite(r.x) || !Number.isFinite(r.y);
export const rect = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
export const maxX = (r: Rect) => r.x + r.width;
export const maxY = (r: Rect) => r.y + r.height;
export const rectCenter = (r: Rect): Point => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
export const offsetRect = (r: Rect, p: Point): Rect => ({ x: r.x + p.x, y: r.y + p.y, width: r.width, height: r.height });
export const insetRect = (r: Rect, dx: number, dy: number): Rect =>
  ({ x: r.x + dx, y: r.y + dy, width: r.width - 2 * dx, height: r.height - 2 * dy });
export const rectContains = (r: Rect, p: Point): boolean =>
  p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
export const rectsIntersect = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

export function unionRect(a: Rect, b: Rect): Rect {
  if (isNullRect(a)) return { ...b };
  if (isNullRect(b)) return { ...a };
  const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.width, b.x + b.width), y1 = Math.max(a.y + a.height, b.y + b.height);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export function unionRects(rects: Iterable<Rect>): Rect {
  let result: Rect = NULL_RECT;
  for (const r of rects) result = unionRect(result, r);
  return result;
}

// MARK: Bézier paths

export type PathSegment =
  | { kind: 'line'; to: Point }
  | { kind: 'cubic'; to: Point; c1: Point; c2: Point };

/** An open or closed path made of straight lines and cubic Bézier segments. */
export interface BezierPath {
  start: Point;
  segments: PathSegment[];
}

export const pathEnd = (p: BezierPath): Point => (p.segments.length ? p.segments[p.segments.length - 1].to : p.start);

/**
 * The same curve traversed backwards. Reversal is exact (identical control points), which is
 * what guarantees that neighbouring pieces share precisely the same boundary.
 */
export function reversePath(path: BezierPath): BezierPath {
  const points: Point[] = [path.start, ...path.segments.map((s) => s.to)];
  const segments: PathSegment[] = [];
  for (let i = path.segments.length - 1; i >= 0; i--) {
    const target = points[i];
    const s = path.segments[i];
    segments.push(s.kind === 'line' ? { kind: 'line', to: target } : { kind: 'cubic', to: target, c1: s.c2, c2: s.c1 });
  }
  return { start: pathEnd(path), segments };
}

export function translatePath(path: BezierPath, d: Point): BezierPath {
  return {
    start: add(path.start, d),
    segments: path.segments.map((s) =>
      s.kind === 'line' ? { kind: 'line', to: add(s.to, d) } : { kind: 'cubic', to: add(s.to, d), c1: add(s.c1, d), c2: add(s.c2, d) },
    ),
  };
}

export function cubicPoint(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const mt = 1 - t;
  const a = mt * mt * mt, b = 3 * mt * mt * t, c = 3 * mt * t * t, d = t * t * t;
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y };
}

/** Parameters in (0, 1) where a 1-D cubic Bézier has zero derivative. */
export function extremaParameters(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;
  const roots: number[] = [];
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) roots.push(-c / b);
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const s = Math.sqrt(disc);
      roots.push((-b + s) / (2 * a), (-b - s) / (2 * a));
    }
  }
  return roots.filter((t) => t > 0 && t < 1);
}

/** Exact bounding box of the curve (not of its control polygon). */
export function pathBounds(path: BezierPath): Rect {
  let x0 = path.start.x, x1 = path.start.x, y0 = path.start.y, y1 = path.start.y;
  const include = (p: Point) => {
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.y > y1) y1 = p.y;
  };
  let current = path.start;
  for (const s of path.segments) {
    include(s.to);
    if (s.kind === 'cubic') {
      for (const t of extremaParameters(current.x, s.c1.x, s.c2.x, s.to.x)) include(cubicPoint(current, s.c1, s.c2, s.to, t));
      for (const t of extremaParameters(current.y, s.c1.y, s.c2.y, s.to.y)) include(cubicPoint(current, s.c1, s.c2, s.to, t));
    }
    current = s.to;
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Polyline approximation; cubic segments are subdivided uniformly. */
export function flattenPath(path: BezierPath, stepsPerCurve = 12): Point[] {
  const out: Point[] = [path.start];
  let current = path.start;
  for (const s of path.segments) {
    if (s.kind === 'line') {
      out.push(s.to);
    } else {
      for (let i = 1; i <= stepsPerCurve; i++) out.push(cubicPoint(current, s.c1, s.c2, s.to, i / stepsPerCurve));
    }
    current = s.to;
  }
  return out;
}

/** Traces a path into any CanvasPath-compatible context (Canvas2D, Path2D, Pixi Graphics). */
export function tracePath(
  ctx: { moveTo(x: number, y: number): unknown; lineTo(x: number, y: number): unknown; bezierCurveTo(a: number, b: number, c: number, d: number, e: number, f: number): unknown },
  path: BezierPath,
  offsetX = 0,
  offsetY = 0,
  scale = 1,
): void {
  const X = (v: number) => (v + offsetX) * scale;
  const Y = (v: number) => (v + offsetY) * scale;
  ctx.moveTo(X(path.start.x), Y(path.start.y));
  for (const s of path.segments) {
    if (s.kind === 'line') ctx.lineTo(X(s.to.x), Y(s.to.y));
    else ctx.bezierCurveTo(X(s.c1.x), Y(s.c1.y), X(s.c2.x), Y(s.c2.y), X(s.to.x), Y(s.to.y));
  }
}

// MARK: Polygons

/** Even-odd point-in-polygon test (polygon implicitly closed). */
export function polygonContains(poly: Point[], p: Point): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const pi = poly[i], pj = poly[j];
    if (pi.y > p.y !== pj.y > p.y) {
      const xCross = ((pj.x - pi.x) * (p.y - pi.y)) / (pj.y - pi.y) + pi.x;
      if (p.x < xCross) inside = !inside;
    }
  }
  return inside;
}

function segmentDistance(p: Point, a: Point, b: Point): number {
  const abx = b.x - a.x, aby = b.y - a.y;
  const l2 = abx * abx + aby * aby;
  if (l2 === 0) return dist(p, a);
  let t = ((p.x - a.x) * abx + (p.y - a.y) * aby) / l2;
  t = Math.min(Math.max(t, 0), 1);
  return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t));
}

export function polygonDistanceToBoundary(poly: Point[], p: Point): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) best = Math.min(best, segmentDistance(p, poly[j], poly[i]));
  return best;
}

/** Signed area; positive for clockwise polygons in a y-down space. */
export function polygonSignedArea(poly: Point[]): number {
  if (poly.length < 3) return 0;
  let area = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) area += poly[j].x * poly[i].y - poly[i].x * poly[j].y;
  return area / 2;
}

// MARK: View transform

/** Maps world coordinates to a view space: view = world × scale + translation. */
export class ViewTransform {
  constructor(public readonly scale: number, public readonly tx: number, public readonly ty: number) {
    if (!(scale > 0)) throw new Error('ViewTransform scale must be positive');
  }
  static readonly identity = new ViewTransform(1, 0, 0);
  toView(p: Point): Point {
    return { x: p.x * this.scale + this.tx, y: p.y * this.scale + this.ty };
  }
  toWorld(p: Point): Point {
    return { x: (p.x - this.tx) / this.scale, y: (p.y - this.ty) / this.scale };
  }
  toViewRect(r: Rect): Rect {
    return { x: r.x * this.scale + this.tx, y: r.y * this.scale + this.ty, width: r.width * this.scale, height: r.height * this.scale };
  }
  toWorldRect(r: Rect): Rect {
    return { x: (r.x - this.tx) / this.scale, y: (r.y - this.ty) / this.scale, width: r.width / this.scale, height: r.height / this.scale };
  }
  /** Returns the transform after zooming by `factor` around a fixed view-space point. */
  zoomed(factor: number, anchor: Point): ViewTransform {
    const s = this.scale * factor;
    return new ViewTransform(s, anchor.x - (anchor.x - this.tx) * factor, anchor.y - (anchor.y - this.ty) * factor);
  }
}
