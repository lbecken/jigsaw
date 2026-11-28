import {
  BezierPath, Point, Rect, add, flattenPath, mul, pathBounds, pointsEqual, polygonContains,
  polygonDistanceToBoundary, reversePath, sub, unionRects, insetRect, rectContains,
} from './geometry';
import { GridDimensions } from './grid';
import { SeededRandom } from './random';

export type PieceID = number;
export type GroupID = number;

export const CURRENT_GEOMETRY_VERSION = 1;

/** Everything needed to regenerate a puzzle's geometry exactly. */
export interface PuzzleDescriptor {
  grid: GridDimensions;
  seed: number;              // 32-bit unsigned
  geometryVersion: number;
  imageAspectRatio: number;  // width / height of the cropped, orientation-normalised image
}

export type EdgeKind = 'flat' | 'tab' | 'socket';
export enum Side { Top = 0, Right = 1, Bottom = 2, Left = 3 }

/** Immutable geometry of one piece, in solved (world) coordinates. */
export interface PieceGeometry {
  id: PieceID;
  row: number;
  column: number;
  /** The rectangular grid cell (image region) of the piece. */
  cellRect: Rect;
  /** Closed clockwise outline. */
  outline: BezierPath;
  /** Exact bounds of the outline (includes tabs). */
  bounds: Rect;
  /** Flattened outline for hit testing. */
  polygon: Point[];
  /** Existing neighbours in top, right, bottom, left order. */
  neighbors: PieceID[];
  /** Edge kinds in Side order. */
  edges: EdgeKind[];
  isBorder: boolean;
  isCorner: boolean;
}

interface EdgeCurve {
  path: BezierPath;   // left→right (horizontal) or top→bottom (vertical)
  tabSign: number;    // +1 when the tab points towards +y / +x
}

export const CELL_HEIGHT = 100;

/**
 * Deterministic shape of a whole puzzle. World units: the puzzle is rows × 100 units tall.
 * Bit-identical to the Swift `PuzzleGeometry` for the same descriptor.
 */
export class PuzzleGeometry {
  readonly puzzleWidth: number;
  readonly puzzleHeight: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly pieces: PieceGeometry[];
  /** Interior edges, exposed for tests. */
  readonly horizontalEdges: EdgeCurve[][];
  readonly verticalEdges: EdgeCurve[][];

  constructor(readonly descriptor: PuzzleDescriptor) {
    const { rows, columns } = descriptor.grid;
    const height = rows * CELL_HEIGHT;
    const width = height * descriptor.imageAspectRatio;
    this.puzzleWidth = width;
    this.puzzleHeight = height;
    this.cellWidth = width / columns;
    this.cellHeight = CELL_HEIGHT;
    const cw = this.cellWidth, ch = this.cellHeight;

    const edges = generateEdges(descriptor.seed, rows, columns, cw, ch);
    this.horizontalEdges = edges.horizontal;
    this.verticalEdges = edges.vertical;

    const vertex = (r: number, c: number): Point => ({ x: c * cw, y: r * ch });
    const pieces: PieceGeometry[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
        const tl = vertex(r, c), tr = vertex(r, c + 1), br = vertex(r + 1, c + 1), bl = vertex(r + 1, c);
        const path: BezierPath = { start: tl, segments: [] };
        const kinds: EdgeKind[] = [];
        if (r === 0) { path.segments.push({ kind: 'line', to: tr }); kinds.push('flat'); }
        else { const e = edges.horizontal[r - 1][c]; path.segments.push(...e.path.segments); kinds.push(e.tabSign > 0 ? 'socket' : 'tab'); }
        if (c === columns - 1) { path.segments.push({ kind: 'line', to: br }); kinds.push('flat'); }
        else { const e = edges.vertical[c][r]; path.segments.push(...e.path.segments); kinds.push(e.tabSign > 0 ? 'tab' : 'socket'); }
        if (r === rows - 1) { path.segments.push({ kind: 'line', to: bl }); kinds.push('flat'); }
        else { const e = edges.horizontal[r][c]; path.segments.push(...reversePath(e.path).segments); kinds.push(e.tabSign > 0 ? 'tab' : 'socket'); }
        if (c === 0) { path.segments.push({ kind: 'line', to: tl }); kinds.push('flat'); }
        else { const e = edges.vertical[c - 1][r]; path.segments.push(...reversePath(e.path).segments); kinds.push(e.tabSign > 0 ? 'socket' : 'tab'); }

        const neighbors: PieceID[] = [];
        if (r > 0) neighbors.push((r - 1) * columns + c);
        if (c < columns - 1) neighbors.push(r * columns + c + 1);
        if (r < rows - 1) neighbors.push((r + 1) * columns + c);
        if (c > 0) neighbors.push(r * columns + c - 1);

        const polygon = flattenPath(path, 10);
        if (polygon.length > 1 && pointsEqual(polygon[0], polygon[polygon.length - 1])) polygon.pop();
        const flats = kinds.filter((k) => k === 'flat').length;
        pieces.push({
          id: r * columns + c, row: r, column: c,
          cellRect: { x: tl.x, y: tl.y, width: tr.x - tl.x, height: bl.y - tl.y },
          outline: path, bounds: pathBounds(path), polygon, neighbors, edges: kinds,
          isBorder: flats > 0, isCorner: flats >= 2,
        });
      }
    }
    this.pieces = pieces;
  }

  get grid(): GridDimensions { return this.descriptor.grid; }
  get pieceCount(): number { return this.pieces.length; }
  get puzzleRect(): Rect { return { x: 0, y: 0, width: this.puzzleWidth, height: this.puzzleHeight }; }
  /** Shorter cell side; scales tabs and tolerances. */
  get pieceScale(): number { return Math.min(this.cellWidth, this.cellHeight); }

  pieceID(row: number, column: number): PieceID | null {
    const { rows, columns } = this.grid;
    if (row < 0 || column < 0 || row >= rows || column >= columns) return null;
    return row * columns + column;
  }

  areNeighbors(a: PieceID, b: PieceID): boolean { return this.pieces[a].neighbors.includes(b); }

  boundsOf(ids: Iterable<PieceID>): Rect {
    const rects: Rect[] = [];
    for (const id of ids) rects.push(this.pieces[id].bounds);
    return unionRects(rects);
  }

  /** Piece whose outline contains `p`, else the closest outline within `tolerance`. */
  hitTest(p: Point, among: Iterable<PieceID>, tolerance: number): PieceID | null {
    let closest: PieceID | null = null;
    let closestDistance = Infinity;
    for (const id of among) {
      const piece = this.pieces[id];
      if (!rectContains(insetRect(piece.bounds, -tolerance, -tolerance), p)) continue;
      if (polygonContains(piece.polygon, p)) return id;
      if (tolerance > 0) {
        const d = polygonDistanceToBoundary(piece.polygon, p);
        if (d <= tolerance && d < closestDistance) { closest = id; closestDistance = d; }
      }
    }
    return closest;
  }
}

// MARK: Edge generation
//
// Each interior edge is six cubic segments in an edge-local frame (u along, v towards the tab):
// shoulder → neck → head side → head top → head side → neck → shoulder. The head is made of
// quarter-circle arcs on a pinched neck (the classic knob); every join is G1-continuous.
// Per-edge jitter varies knob position, size, roundness and lean and the wave of the flat
// parts. Consecutive edges on one cut line share tangents at the grid vertex, so each cut
// reads as one continuous flowing line, like a real die-cut puzzle.

const STYLE = {
  centerJitter: 0.040,
  headRadius: 0.130,
  headRadiusJitter: 0.010,
  headRoundnessJitter: 0.08,
  headCenterHeight: 0.150,
  headHeightJitter: 0.012,
  headLeanJitter: 0.015,
  neckBase: 0.110,
  neckBaseJitter: 0.010,
  neckPinch: 0.045,
  neckPinchJitter: 0.008,
  shoulderHandle: 1.25,
  waveAmplitude: 0.030,
};

function generateEdges(seed: number, rows: number, columns: number, cw: number, ch: number) {
  const rng = new SeededRandom(BigInt.asUintN(64, BigInt(seed >>> 0) * 0x2545f4914f6cdd1dn + 0x12345678n));
  const scale = Math.min(cw, ch);
  const horizontal: EdgeCurve[][] = [];
  for (let r = 1; r < Math.max(rows, 1); r++) {
    const line: EdgeCurve[] = [];
    let previousEndWave: number | null = null;
    let previousSign = 1;
    for (let c = 0; c < columns; c++) {
      const e = makeEdge({ x: c * cw, y: r * ch }, { x: (c + 1) * cw, y: r * ch }, { x: 0, y: 1 }, scale, rng, previousEndWave, previousSign);
      previousEndWave = e.endWave;
      previousSign = e.sign;
      line.push(e.curve);
    }
    horizontal.push(line);
  }
  const vertical: EdgeCurve[][] = [];
  for (let c = 1; c < Math.max(columns, 1); c++) {
    const line: EdgeCurve[] = [];
    let previousEndWave: number | null = null;
    let previousSign = 1;
    for (let r = 0; r < rows; r++) {
      const e = makeEdge({ x: c * cw, y: r * ch }, { x: c * cw, y: (r + 1) * ch }, { x: 1, y: 0 }, scale, rng, previousEndWave, previousSign);
      previousEndWave = e.endWave;
      previousSign = e.sign;
      line.push(e.curve);
    }
    vertical.push(line);
  }
  return { horizontal, vertical };
}

function makeEdge(a: Point, b: Point, normal: Point, scale: number, rng: SeededRandom,
                  previousEndWave: number | null, previousSign: number) {
  // Same number of random values per edge, in the same order as the Swift engine.
  const sign = rng.nextBool() ? 1 : -1;
  const center = 0.5 + rng.jitter(STYLE.centerJitter);
  const radius = STYLE.headRadius + rng.jitter(STYLE.headRadiusJitter);
  const roundness = 1 + rng.jitter(STYLE.headRoundnessJitter);
  const headHeight = STYLE.headCenterHeight + rng.jitter(STYLE.headHeightJitter);
  const lean = rng.jitter(STYLE.headLeanJitter);
  const neckBase = STYLE.neckBase + rng.jitter(STYLE.neckBaseJitter);
  const neckPinch = STYLE.neckPinch + rng.jitter(STYLE.neckPinchJitter);
  const freshStartWave = rng.jitter(STYLE.waveAmplitude);
  const endWave = rng.jitter(STYLE.waveAmplitude);
  const startWave = previousEndWave !== null ? -previousEndWave * previousSign * sign : freshStartWave;

  const d = sub(b, a);
  const length = Math.sqrt(d.x * d.x + d.y * d.y);
  const s = scale;
  const along = { x: d.x / length, y: d.y / length };
  const perpendicular = mul(normal, sign);
  const p = (u: number, v: number): Point => add(add(a, mul(along, u)), mul(perpendicular, v));

  const k = 0.5523;
  const cx = length * center;
  const hx = cx + s * lean;
  const hy = s * headHeight;
  const rx = s * radius * roundness;
  const ry = (s * radius) / roundness;
  const nb = s * neckBase, np = s * neckPinch;
  const baseV = s * 0.010;
  const neckLeft = { u: cx - nb, v: baseV };
  const neckRight = { u: cx + nb, v: baseV };
  const pinchLeft = { u: cx - np, v: s * 0.050 };
  const pinchRight = { u: cx + np, v: s * 0.050 };
  const shoulderLeft = {
    u: neckLeft.u - (pinchLeft.u - neckLeft.u) * STYLE.shoulderHandle,
    v: neckLeft.v - (pinchLeft.v - neckLeft.v) * STYLE.shoulderHandle,
  };
  const shoulderRight = {
    u: neckRight.u - (pinchRight.u - neckRight.u) * STYLE.shoulderHandle,
    v: neckRight.v - (pinchRight.v - neckRight.v) * STYLE.shoulderHandle,
  };
  const wa = s * startWave, we = s * endWave;
  const path: BezierPath = {
    start: a,
    segments: [
      { kind: 'cubic', to: p(neckLeft.u, neckLeft.v), c1: p(length * 0.22, wa), c2: p(shoulderLeft.u, shoulderLeft.v) },
      { kind: 'cubic', to: p(hx - rx, hy), c1: p(pinchLeft.u, pinchLeft.v), c2: p(hx - rx, hy - ry * 0.65) },
      { kind: 'cubic', to: p(hx, hy + ry), c1: p(hx - rx, hy + ry * k), c2: p(hx - rx * k, hy + ry) },
      { kind: 'cubic', to: p(hx + rx, hy), c1: p(hx + rx * k, hy + ry), c2: p(hx + rx, hy + ry * k) },
      { kind: 'cubic', to: p(neckRight.u, neckRight.v), c1: p(hx + rx, hy - ry * 0.65), c2: p(pinchRight.u, pinchRight.v) },
      { kind: 'cubic', to: b, c1: p(shoulderRight.u, shoulderRight.v), c2: p(length * 0.78, we) },
    ],
  };
  return { curve: { path, tabSign: sign } as EdgeCurve, endWave, sign };
}
