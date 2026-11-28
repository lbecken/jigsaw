import { describe, expect, it } from 'vitest';
import {
  ViewTransform, flattenPath, pathBounds, polygonContains, polygonDistanceToBoundary, polygonSignedArea,
  reversePath, unionRects,
} from '../src/engine/geometry';
import { bestGrid, pieceCountOf, PIECE_COUNT_OPTIONS } from '../src/engine/grid';
import { PuzzleGeometry, Side } from '../src/engine/puzzleGeometry';
import { SeededRandom } from '../src/engine/random';
import { fingerprint, geometry, segmentsIntersect, sides } from './helpers';

describe('seeded random', () => {
  it('matches the Swift SplitMix64 sequence', () => {
    // Same constant as native/JigsawEngine GeometryTests.testKnownSeedIsStableAcrossBuilds.
    expect(new SeededRandom(42).next()).toBe(13679457532755275413n);
  });
  it('shuffles deterministically and completely', () => {
    const a = new SeededRandom(5).shuffled([...Array(50).keys()]);
    const b = new SeededRandom(5).shuffled([...Array(50).keys()]);
    expect(a).toEqual(b);
    expect([...a].sort((x, y) => x - y)).toEqual([...Array(50).keys()]);
    expect(a).not.toEqual([...Array(50).keys()]);
  });
});

describe('grid', () => {
  it('keeps cells close to square for many aspect ratios', () => {
    for (const aspect of [0.4, 0.5625, 0.75, 1, 1.333, 1.5, 1.777, 2.5]) {
      for (const target of PIECE_COUNT_OPTIONS) {
        const g = bestGrid(target, aspect);
        const cellAspect = (aspect * g.rows) / g.columns;
        expect(cellAspect).toBeGreaterThan(0.72);
        expect(cellAspect).toBeLessThan(1.38);
        expect(Math.abs(pieceCountOf(g) - target) / target).toBeLessThan(0.3);
      }
    }
  });
  it('produces familiar grids', () => {
    expect(bestGrid(48, 4 / 3)).toEqual({ rows: 6, columns: 8 });
    expect(bestGrid(12, 4 / 3)).toEqual({ rows: 3, columns: 4 });
    expect(bestGrid(100, 1)).toEqual({ rows: 10, columns: 10 });
  });
});

describe('puzzle geometry', () => {
  it('is deterministic and seed-dependent', () => {
    expect(geometry(6, 8, 1234).pieces.map((p) => p.outline)).toEqual(geometry(6, 8, 1234).pieces.map((p) => p.outline));
    expect(fingerprint(geometry(6, 8, 1))).not.toEqual(fingerprint(geometry(6, 8, 2)));
  });

  it('neighbouring edges are exact complements (generated once, reused reversed)', () => {
    const g = geometry(5, 7, 99);
    for (const piece of g.pieces) {
      const s = sides(piece);
      const right = g.pieceID(piece.row, piece.column + 1);
      if (right !== null) {
        expect(s[Side.Right]).toEqual(reversePath(sides(g.pieces[right])[Side.Left]));
        expect(piece.edges[Side.Right]).not.toBe(g.pieces[right].edges[Side.Left]);
      }
      const below = g.pieceID(piece.row + 1, piece.column);
      if (below !== null) {
        expect(s[Side.Bottom]).toEqual(reversePath(sides(g.pieces[below])[Side.Top]));
        expect(piece.edges[Side.Bottom]).not.toBe(g.pieces[below].edges[Side.Top]);
      }
    }
  });

  it('outlines are closed and clockwise', () => {
    for (const p of geometry(4, 6, 5).pieces) {
      expect(p.outline.segments[p.outline.segments.length - 1].to).toEqual(p.outline.start);
      expect(polygonSignedArea(p.polygon)).toBeGreaterThan(0);
    }
  });

  it('border edges are flat and nothing protrudes beyond the frame', () => {
    const g = geometry(4, 6, 8);
    for (const p of g.pieces) {
      expect(p.edges[Side.Top] === 'flat').toBe(p.row === 0);
      expect(p.edges[Side.Bottom] === 'flat').toBe(p.row === 3);
      expect(p.edges[Side.Left] === 'flat').toBe(p.column === 0);
      expect(p.edges[Side.Right] === 'flat').toBe(p.column === 5);
      expect(p.bounds.x).toBeGreaterThanOrEqual(-1e-9);
      expect(p.bounds.y).toBeGreaterThanOrEqual(-1e-9);
      expect(p.bounds.x + p.bounds.width).toBeLessThanOrEqual(g.puzzleWidth + 1e-9);
      expect(p.bounds.y + p.bounds.height).toBeLessThanOrEqual(g.puzzleHeight + 1e-9);
    }
    expect(g.pieces.filter((p) => p.isCorner).length).toBe(4);
    expect(g.pieces.filter((p) => p.isBorder).length).toBe(16);
  });

  it('maps cells onto the image exactly, without distortion, for any aspect ratio', () => {
    for (const aspect of [0.5, 0.75, 1, 1.5, 2.4]) {
      const grid = bestGrid(48, aspect);
      const g = new PuzzleGeometry({ grid, seed: 3, geometryVersion: 1, imageAspectRatio: aspect });
      expect(g.puzzleWidth / g.puzzleHeight).toBeCloseTo(aspect, 9);
      const u = unionRects(g.pieces.map((p) => p.cellRect));
      expect(u.width).toBeCloseTo(g.puzzleWidth, 9);
      expect(u.height).toBeCloseTo(g.puzzleHeight, 9);
      const area = g.pieces.reduce((a, p) => a + p.cellRect.width * p.cellRect.height, 0);
      expect(area).toBeCloseTo(g.puzzleWidth * g.puzzleHeight, 6);
      for (const p of g.pieces) {
        expect(p.cellRect.x).toBeCloseTo(p.column * g.cellWidth, 9);
        expect(p.cellRect.y).toBeCloseTo(p.row * g.cellHeight, 9);
      }
    }
  });

  it('piece areas sum to the puzzle area (no gaps, no overlaps)', () => {
    const g = geometry(6, 9, 77);
    const total = g.pieces.reduce((a, p) => a + polygonSignedArea(flattenPath(p.outline, 60)), 0);
    expect(Math.abs(total - g.puzzleWidth * g.puzzleHeight) / (g.puzzleWidth * g.puzzleHeight)).toBeLessThan(1e-6);
  });

  it('pieces never self-intersect and diagonal neighbours never overlap', () => {
    const problems: string[] = [];
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const g = geometry(5, 5, seed);
      for (const piece of g.pieces) {
        if (piece.bounds.width >= piece.cellRect.width * 1.75) problems.push(`piece ${piece.id} too wide`);
        const poly = piece.polygon;
        for (let i = 0; i < poly.length; i++) {
          for (let j = i + 2; j < poly.length; j++) {
            if (i === 0 && j === poly.length - 1) continue;
            if (segmentsIntersect(poly[i], poly[(i + 1) % poly.length], poly[j], poly[(j + 1) % poly.length])) {
              problems.push(`seed ${seed} piece ${piece.id} self-intersects`);
            }
          }
        }
        for (const [dr, dc] of [[1, 1], [1, -1]]) {
          const other = g.pieceID(piece.row + dr, piece.column + dc);
          if (other === null) continue;
          for (const p of poly) {
            if (polygonContains(g.pieces[other].polygon, p) && polygonDistanceToBoundary(g.pieces[other].polygon, p) > 0.01) {
              problems.push(`seed ${seed}: pieces ${piece.id} and ${other} overlap`);
            }
          }
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('computes exact curve bounds', () => {
    const piece = geometry(4, 5, 4).pieces[7];
    const b = pathBounds(piece.outline);
    const sampled = flattenPath(piece.outline, 400);
    const xs = sampled.map((p) => p.x), ys = sampled.map((p) => p.y);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(b.width, 1);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(b.height, 1);
    expect(reversePath(reversePath(piece.outline))).toEqual(piece.outline);
  });

  it('hit tests the real outline with an optional tolerance', () => {
    const g = geometry(3, 3, 21, 1);
    expect(g.hitTest({ x: g.pieces[4].cellRect.x + 50, y: g.pieces[4].cellRect.y + 50 }, [4], 0)).toBe(4);
    const outside = { x: -3, y: g.pieces[0].cellRect.y + 50 };
    expect(g.hitTest(outside, [0], 0)).toBeNull();
    expect(g.hitTest(outside, [0], 5)).toBe(0);
    expect(g.hitTest(outside, [0], 1)).toBeNull();
  });
});

describe('view transform', () => {
  it('round-trips between world and view at many zoom levels', () => {
    for (const scale of [0.1, 0.37, 1, 2.5, 8]) {
      const t = new ViewTransform(scale, 123.5, -42);
      for (const p of [{ x: 0, y: 0 }, { x: 512.25, y: -80 }, { x: -1e4, y: 3e3 }]) {
        const back = t.toWorld(t.toView(p));
        expect(back.x).toBeCloseTo(p.x, 9);
        expect(back.y).toBeCloseTo(p.y, 9);
      }
      const r = t.toWorldRect(t.toViewRect({ x: 10, y: 20, width: 30, height: 40 }));
      expect(r.width).toBeCloseTo(30, 9);
      expect(r.height).toBeCloseTo(40, 9);
    }
  });
  it('zooms around a fixed anchor', () => {
    const t = new ViewTransform(0.5, 100, 50);
    const anchor = { x: 300, y: 200 };
    const worldUnderAnchor = t.toWorld(anchor);
    const z = t.zoomed(3, anchor);
    expect(z.scale).toBeCloseTo(1.5, 12);
    const after = z.toView(worldUnderAnchor);
    expect(after.x).toBeCloseTo(anchor.x, 9);
    expect(after.y).toBeCloseTo(anchor.y, 9);
  });
});
