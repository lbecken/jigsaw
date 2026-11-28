import { BezierPath, Point } from '../src/engine/geometry';
import { PuzzleEngine, SnapTolerance } from '../src/engine/engine';
import { PieceGeometry, PuzzleGeometry } from '../src/engine/puzzleGeometry';

PuzzleEngine.validateAfterEachMutation = true;

export function geometry(rows = 4, columns = 5, seed = 7, aspect?: number): PuzzleGeometry {
  return new PuzzleGeometry({ grid: { rows, columns }, seed, geometryVersion: 1, imageAspectRatio: aspect ?? columns / rows });
}

export function engine(rows = 4, columns = 5, seed = 7): PuzzleEngine {
  return PuzzleEngine.newGame(geometry(rows, columns, seed), 99);
}

export const TOL: SnapTolerance = { lock: 15, connect: 15 };
export const NO_SNAP: SnapTolerance = { lock: 0, connect: 0 };

export function place(e: PuzzleEngine, piece: number, at: Point): number {
  const r = e.drop({ kind: 'tray', piece }, at, NO_SNAP)!;
  return r.groupID!;
}

export function sides(piece: PieceGeometry): BezierPath[] {
  const out: BezierPath[] = [];
  let index = 0;
  let start = piece.outline.start;
  for (const kind of piece.edges) {
    const count = kind === 'flat' ? 1 : 6;
    const segments = piece.outline.segments.slice(index, index + count);
    out.push({ start, segments });
    start = segments[segments.length - 1].to;
    index += count;
  }
  if (index !== piece.outline.segments.length) throw new Error('segment count mismatch');
  return out;
}

export function segmentsIntersect(p1: Point, p2: Point, p3: Point, p4: Point): boolean {
  const cross = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const d1 = cross(p3, p4, p1), d2 = cross(p3, p4, p2), d3 = cross(p1, p2, p3), d4 = cross(p1, p2, p4);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Stable fingerprint of a geometry, used to cross-check against the Swift engine. */
export function fingerprint(g: PuzzleGeometry): string {
  let acc = 0;
  for (const p of g.pieces) {
    for (const s of p.outline.segments) {
      acc += s.to.x * 1.000001 + s.to.y * 0.999999;
      if (s.kind === 'cubic') acc += s.c1.x - s.c1.y + s.c2.x * 0.5 - s.c2.y * 0.25;
    }
  }
  return acc.toFixed(6);
}
