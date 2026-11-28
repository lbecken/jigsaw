import { describe, expect, it } from 'vitest';
import { PuzzleEngine } from '../src/engine/engine';
import { len } from '../src/engine/geometry';
import { makeSavedGame, restoreEngine, SaveLoadError } from '../src/engine/savedGame';
import { DEFAULT_TUNING, classifyTrayMovement, fitScale, snapTolerance, tableBounds } from '../src/engine/tuning';
import { SeededRandom } from '../src/engine/random';
import { NO_SNAP, TOL, engine, geometry, place } from './helpers';

// Grid used below (4 rows × 5 columns): piece id = row * 5 + column.
//  0  1  2  3  4
//  5  6  7  8  9
// 10 11 12 13 14
// 15 16 17 18 19

describe('new game & tray', () => {
  it('starts with every piece in the tray in a deterministic random order', () => {
    const e = engine();
    expect([...e.state.tray].sort((a, b) => a - b)).toEqual([...Array(20).keys()]);
    expect(e.state.tray).toEqual(engine().state.tray);
    expect(e.state.tray).not.toEqual([...Array(20).keys()]);
    expect(e.validate()).toEqual([]);
  });

  it('preserves tray order when pieces are removed and inserts returned pieces where dropped', () => {
    const e = engine();
    const original = [...e.state.tray];
    const taken = original[3];
    const g = place(e, taken, { x: 400, y: 300 });
    expect(e.state.tray).toEqual(original.filter((p) => p !== taken));
    expect(e.returnToTray(g, 1)).toBe(true);
    const expected = original.filter((p) => p !== taken);
    expected.splice(1, 0, taken);
    expect(e.state.tray).toEqual(expected);
    expect(e.location(taken)).toEqual({ kind: 'tray' });
  });

  it('never returns a connected group to the tray', () => {
    const e = engine();
    const a = place(e, 0, { x: 300, y: 300 });
    e.drop({ kind: 'tray', piece: 1 }, { x: 303, y: 298 }, TOL);
    expect(e.group(a)!.pieces).toEqual([0, 1]);
    expect(e.returnToTray(a, 0)).toBe(false);
    expect(e.group(a)!.pieces).toEqual([0, 1]);
  });

  it('maps filtered tray positions back to the full tray', () => {
    const e = engine();
    expect(e.trayInsertionIndex(e.state.tray[4])).toBe(4);
    expect(e.trayInsertionIndex(null)).toBe(e.state.tray.length);
  });
});

describe('final-position snapping', () => {
  it('locks a piece dropped near its correct position', () => {
    const e = engine();
    const r = e.drop({ kind: 'tray', piece: 7 }, { x: 8, y: -6 }, TOL)!;
    expect(r.kind).toBe('locked');
    expect(r.finalOffset).toEqual({ x: 0, y: 0 });
    expect(e.location(7)).toEqual({ kind: 'locked' });
    expect(e.lockedCount).toBe(1);
  });

  it('leaves an incorrectly placed piece exactly where it was released', () => {
    const e = engine();
    // Piece 0 dropped right on top of where piece 12 belongs.
    const target = e.geometry.pieces[12].cellRect;
    const r = e.drop({ kind: 'tray', piece: 0 }, { x: target.x, y: target.y }, TOL)!;
    expect(r.kind).toBe('placed');
    expect(e.group(r.groupID!)!.offset).toEqual({ x: target.x, y: target.y });
    expect(e.lockedCount).toBe(0);
  });

  it('does not lock beyond the tolerance', () => {
    const e = engine();
    expect(e.drop({ kind: 'tray', piece: 7 }, { x: 16, y: 0 }, TOL)!.kind).toBe('placed');
  });

  it('locks a whole group dropped near its final position', () => {
    const e = engine();
    const g = place(e, 6, { x: 500, y: 200 });
    e.drop({ kind: 'tray', piece: 7 }, { x: 502, y: 201 }, TOL);
    e.drop({ kind: 'tray', piece: 11 }, { x: 499, y: 198 }, TOL);
    expect(e.group(g)!.pieces).toEqual([6, 7, 11]);
    const r = e.drop({ kind: 'group', group: g }, { x: -9, y: 7 }, TOL)!;
    expect(r.kind).toBe('locked');
    expect(r.newlyLocked).toEqual([6, 7, 11]);
    expect(e.state.groups.size).toBe(0);
  });

  it('locks a loose piece that connects to a locked neighbour, using the connect tolerance', () => {
    const e = engine();
    e.drop({ kind: 'tray', piece: 7 }, { x: 0, y: 0 }, TOL);
    // 14 > lock tolerance 10 but ≤ connect tolerance 15, and piece 8 neighbours the locked 7.
    const r = e.drop({ kind: 'tray', piece: 8 }, { x: 14, y: 0 }, { lock: 10, connect: 15 })!;
    expect(r.kind).toBe('locked');
    expect(r.connectionCount).toBe(1);
  });

  it('locks a group that connects to a locked piece', () => {
    const e = engine();
    e.drop({ kind: 'tray', piece: 0 }, { x: 0, y: 0 }, TOL);
    const g = place(e, 1, { x: 600, y: 600 });
    e.drop({ kind: 'tray', piece: 2 }, { x: 601, y: 600 }, TOL);
    const r = e.drop({ kind: 'group', group: g }, { x: 13, y: -2 }, { lock: 10, connect: 15 })!;
    expect(r.kind).toBe('locked');
    expect([...e.state.locked].sort((a, b) => a - b)).toEqual([0, 1, 2]);
  });
});

describe('connecting pieces', () => {
  it('connects two genuine neighbours anywhere on the board, moving only the dragged piece', () => {
    const e = engine();
    const a = place(e, 6, { x: 700, y: 400 });
    const r = e.drop({ kind: 'tray', piece: 7 }, { x: 707, y: 395 }, TOL)!;
    expect(r.kind).toBe('connected');
    expect(r.groupID).toBe(a);
    expect(r.finalOffset).toEqual({ x: 700, y: 400 });
    expect(e.group(a)!.offset).toEqual({ x: 700, y: 400 }); // stationary group untouched
    expect(e.group(a)!.pieces).toEqual([6, 7]);
  });

  it('never connects pieces that only look adjacent', () => {
    const e = engine();
    place(e, 6, { x: 700, y: 400 });
    // Piece 8 is not a neighbour of 6, even if dropped with the same offset.
    const r = e.drop({ kind: 'tray', piece: 8 }, { x: 700, y: 400 }, TOL)!;
    expect(r.kind).toBe('placed');
    expect(e.state.groups.size).toBe(2);
  });

  it('rejects neighbours that are misaligned beyond tolerance', () => {
    const e = engine();
    place(e, 6, { x: 700, y: 400 });
    expect(e.drop({ kind: 'tray', piece: 7 }, { x: 720, y: 400 }, TOL)!.kind).toBe('placed');
  });

  it('connects a piece to a group, a group to a piece and a group to a group', () => {
    const e = engine();
    const g1 = place(e, 0, { x: 400, y: 400 });
    e.drop({ kind: 'tray', piece: 1 }, { x: 401, y: 401 }, TOL);          // piece → piece
    const g2 = place(e, 2, { x: 800, y: 100 });
    // group (0,1) → piece 2
    let r = e.drop({ kind: 'group', group: g1 }, { x: 803, y: 97 }, TOL)!;
    expect(r.kind).toBe('connected');
    expect(r.finalOffset).toEqual({ x: 800, y: 100 });
    const merged = r.groupID!;
    expect(e.group(merged)!.pieces).toEqual([0, 1, 2]);
    expect([g1, g2]).toContain(merged);
    // piece → group
    r = e.drop({ kind: 'tray', piece: 5 }, { x: 798, y: 104 }, TOL)!;
    expect(e.group(merged)!.pieces).toEqual([0, 1, 2, 5]);
    // group → group
    const g3 = place(e, 10, { x: 200, y: 900 });
    e.drop({ kind: 'tray', piece: 15 }, { x: 201, y: 899 }, TOL);
    r = e.drop({ kind: 'group', group: g3 }, { x: 806, y: 95 }, TOL)!;
    expect(r.kind).toBe('connected');
    expect(e.group(r.groupID!)!.pieces).toEqual([0, 1, 2, 5, 10, 15]);
    expect(e.group(r.groupID!)!.offset).toEqual({ x: 800, y: 100 });
    expect(e.state.groups.size).toBe(1);
  });

  it('makes several connections in one drop and plays them as one event', () => {
    const e = engine();
    const left = place(e, 5, { x: 300, y: 300 });
    const right = place(e, 7, { x: 304, y: 302 }); // slightly off from `left`, within tolerance
    const r = e.drop({ kind: 'tray', piece: 6 }, { x: 301, y: 299 }, TOL)!;
    expect(r.kind).toBe('connected');
    expect(r.connectionCount).toBe(2);
    expect(r.finalOffset).toEqual({ x: 300, y: 300 }); // closest target wins
    expect(r.absorbedGroups.get(right)).toEqual({ x: 304, y: 302 });
    expect(e.group(r.groupID!)!.pieces).toEqual([5, 6, 7]);
    expect(e.group(r.groupID!)!.offset).toEqual({ x: 300, y: 300 });
    expect([left, right]).toContain(r.groupID);
  });

  it('resolves ambiguous targets deterministically, preferring the correct board position', () => {
    const e = engine();
    place(e, 6, { x: 5, y: 5 });                  // loose but near its solution
    const r = e.drop({ kind: 'tray', piece: 7 }, { x: 3, y: 3 }, TOL)!;
    expect(r.kind).toBe('locked');                // board placement beats the neighbour
    expect([...e.state.locked].sort((a, b) => a - b)).toEqual([6, 7]); // and the aligned neighbour locks too
  });

  it('keeps exact alignment when moving a large group', () => {
    const e = engine(10, 10, 3);
    const g = place(e, 0, { x: 2000, y: 2000 });
    for (let id = 1; id < 100; id++) e.drop({ kind: 'tray', piece: id }, { x: 2000 + (id % 3), y: 2000 - (id % 2) }, TOL);
    expect(e.state.groups.size).toBe(1);
    const big = e.groupIDOf(0)!;
    expect(big === g || e.group(big)!.pieces.length === 100).toBe(true);
    for (let i = 0; i < 25; i++) {
      e.drop({ kind: 'group', group: big }, { x: 1500 + i * 13.7, y: 1800 - i * 9.1 }, NO_SNAP);
    }
    const group = e.group(big)!;
    expect(group.pieces.length).toBe(100);
    expect(group.offset).toEqual({ x: 1500 + 24 * 13.7, y: 1800 - 24 * 9.1 });
    const r = e.drop({ kind: 'group', group: big }, { x: 4, y: -4 }, TOL)!;
    expect(r.kind).toBe('locked');
    expect(r.completedPuzzle).toBe(true);
    expect(e.isComplete).toBe(true);
  });
});

describe('completion', () => {
  it('detects completion exactly once', () => {
    const e = engine(2, 3);
    const order = [...e.state.tray];
    order.forEach((piece, i) => {
      const r = e.drop({ kind: 'tray', piece }, { x: 1, y: -1 }, TOL)!;
      expect(r.completedPuzzle).toBe(i === order.length - 1);
    });
    expect(e.isComplete).toBe(true);
    expect(e.progress).toBe(1);
    expect(e.state.tray.length).toBe(0);
  });
});

describe('cancelled drags', () => {
  it('leave the state untouched because drags never mutate the engine', () => {
    const e = engine();
    const g = place(e, 3, { x: 900, y: 120 });
    const before = makeSavedGame(e);
    // A drag that is cancelled simply never calls drop(); invalid drops are rejected as no-ops.
    expect(e.drop({ kind: 'group', group: 999 }, { x: 0, y: 0 }, TOL)).toBeNull();
    expect(e.drop({ kind: 'tray', piece: 3 }, { x: 0, y: 0 }, TOL)).toBeNull(); // already on the board
    expect(e.drop({ kind: 'group', group: g }, { x: NaN, y: 0 }, TOL)).toBeNull();
    expect(makeSavedGame(e)).toEqual(before);
  });
});

describe('save & restore', () => {
  it('round-trips the complete logical state through JSON', () => {
    const e = engine(6, 8, 11);
    const rng = new SeededRandom(4);
    for (let i = 0; i < 120; i++) randomMove(e, rng);
    const saved = makeSavedGame(e, { viewport: { zoomRelativeToFit: 1.7, centerX: 120, centerY: 330 }, trayFirstVisiblePiece: e.state.tray[0], edgesOnly: true });
    const json = JSON.stringify(saved);
    const restored = restoreEngine(JSON.parse(json));
    expect(makeSavedGame(restored, { viewport: saved.viewport, trayFirstVisiblePiece: saved.trayFirstVisiblePiece, edgesOnly: true })).toEqual(saved);
    expect(restored.state.tray).toEqual(e.state.tray);
    expect([...restored.state.groups.values()]).toEqual([...e.state.groups.values()].sort((a, b) => a.id - b.id));
  });

  it('rejects unknown future versions and corrupted saves', () => {
    const e = engine();
    const saved = makeSavedGame(e);
    expect(() => restoreEngine({ ...saved, formatVersion: 99 })).toThrow(SaveLoadError);
    expect(() => restoreEngine({ ...saved, descriptor: { ...saved.descriptor, geometryVersion: 99 } })).toThrow(SaveLoadError);
    expect(() => restoreEngine({ ...saved, tray: [...saved.tray, saved.tray[0]] })).toThrow(SaveLoadError);
    expect(() => restoreEngine({ ...saved, tray: saved.tray.slice(1) })).toThrow(SaveLoadError);
    expect(() => restoreEngine({ ...saved, tray: saved.tray.filter((p) => p !== 0 && p !== 2), nextGroupID: 2,
      groups: [{ id: 1, pieces: [0, 2], x: 0, y: 0, z: 0 }] })).toThrow(/not a connected set/);
  });
});

describe('invariants under random play', () => {
  it('hold after thousands of random operations', () => {
    for (const seed of [1, 2, 3]) {
      const e = engine(7, 9, seed);
      const rng = new SeededRandom(seed * 31);
      for (let i = 0; i < 1500; i++) {
        randomMove(e, rng);
        if (i % 50 === 0) expect(e.validate()).toEqual([]);
      }
      expect(e.validate()).toEqual([]);
      const total = e.state.tray.length + e.state.locked.size + [...e.state.groups.values()].reduce((a, g) => a + g.pieces.length, 0);
      expect(total).toBe(63);
      for (const g of e.state.groups.values()) expect(len(g.offset)).toBeGreaterThan(0);
    }
  });
});

describe('tuning', () => {
  it('scales snap tolerance with zoom, within min/max screen limits and the hard cap', () => {
    const t = DEFAULT_TUNING;
    const mid = snapTolerance(t, 1, 100, 1);
    expect(mid.lock).toBeCloseTo(22, 9);           // 0.22 × 100 at zoom 1 → 22pt on screen, within [14, 46]
    const zoomedIn = snapTolerance(t, 4, 100, 1);  // 88pt on screen → clamped to 46pt → 11.5 world
    expect(zoomedIn.lock).toBeCloseTo(46 / 4, 9);
    const zoomedOut = snapTolerance(t, 0.2, 100, 1); // 4.4pt → raised to 14pt → 70 world → capped at 42
    expect(zoomedOut.lock).toBeCloseTo(42, 9);
    expect(snapTolerance(t, 1, 100, 5).connect).toBeGreaterThan(snapTolerance(t, 1, 100, 1).connect);
  });

  it('classifies tray gestures by direction once past the threshold', () => {
    const t = DEFAULT_TUNING;
    expect(classifyTrayMovement(t, 2, -3)).toBeNull();
    expect(classifyTrayMovement(t, 0, -10)).toBe('drag');
    expect(classifyTrayMovement(t, 6, -8)).toBe('drag');   // diagonal up
    expect(classifyTrayMovement(t, 10, -3)).toBe('scroll');
    expect(classifyTrayMovement(t, -12, 0)).toBe('scroll');
    expect(classifyTrayMovement(t, 0, 10)).toBe('scroll'); // downwards never drags
  });

  it('builds a table matching the viewport aspect that contains the puzzle and loose pieces', () => {
    const g = geometry(6, 8, 1);
    const loose = { x: -900, y: 50, width: 120, height: 120 };
    const table = tableBounds(g.puzzleRect, g.pieceScale, 1180, 640, { x: Infinity, y: Infinity, width: 0, height: 0 });
    expect(table.width / table.height).toBeCloseTo(1180 / 640, 9);
    expect(table.x).toBeLessThan(0);
    expect(table.x + table.width).toBeGreaterThan(g.puzzleWidth);
    const withLoose = tableBounds(g.puzzleRect, g.pieceScale, 1180, 640, loose);
    expect(withLoose.x).toBeLessThanOrEqual(-900);
    expect(fitScale(table, 1180, 640)).toBeCloseTo(1180 / table.width, 9);
  });

  it('clamps offsets so pieces stay on the table', () => {
    const e = engine();
    const table = { x: -100, y: -100, width: 700, height: 600 };
    const o = e.clampedOffset([0], { x: -5000, y: 9000 }, table);
    const b = e.geometry.pieces[0].bounds;
    expect(b.x + o.x).toBeCloseTo(-100, 9);
    expect(b.y + b.height + o.y).toBeCloseTo(500, 9);
  });
});

describe('hit testing loose pieces', () => {
  it('returns the topmost piece and respects z order', () => {
    const e = engine();
    const a = place(e, 0, { x: 300, y: 300 });
    const b = place(e, 12, { x: 300 - 200, y: 300 - 200 }); // 12's cell (200,200) moved onto 0's spot
    const center = { x: 300 + 50, y: 300 + 50 };
    expect(e.hitTestLoose(center, 0)).toEqual({ group: b, piece: 12 });
    e.drop({ kind: 'group', group: a }, { x: 300, y: 300 }, NO_SNAP); // re-dropping raises z
    expect(e.hitTestLoose(center, 0)).toEqual({ group: a, piece: 0 });
    expect(e.hitTestLoose({ x: -5000, y: 0 }, 10)).toBeNull();
  });
});

function randomMove(e: PuzzleEngine, rng: SeededRandom) {
  const tolerance = { lock: rng.uniform(5, 25), connect: rng.uniform(5, 25) };
  const near = () => ({ x: rng.uniform(-30, 30), y: rng.uniform(-30, 30) });
  const roll = rng.nextUnit();
  const groups = [...e.state.groups.values()];
  if (e.state.tray.length && (roll < 0.45 || !groups.length)) {
    const piece = e.state.tray[rng.nextInt(e.state.tray.length)];
    const offset = rng.nextBool() ? near() : { x: rng.uniform(-500, 1500), y: rng.uniform(-500, 1000) };
    e.drop({ kind: 'tray', piece }, offset, tolerance);
  } else if (groups.length && roll < 0.9) {
    const g = groups[rng.nextInt(groups.length)];
    // Either near the solution, near a random neighbour group's offset, or anywhere.
    const choice = rng.nextInt(3);
    const other = groups[rng.nextInt(groups.length)];
    const offset = choice === 0 ? near() : choice === 1 ? { x: other.offset.x + rng.uniform(-20, 20), y: other.offset.y + rng.uniform(-20, 20) }
      : { x: rng.uniform(-500, 1500), y: rng.uniform(-500, 1000) };
    e.drop({ kind: 'group', group: g.id }, offset, tolerance);
  } else if (groups.length) {
    const g = groups[rng.nextInt(groups.length)];
    e.returnToTray(g.id, rng.nextInt(e.state.tray.length + 1));
  }
}
