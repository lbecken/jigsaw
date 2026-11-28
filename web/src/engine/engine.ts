import {
  Point, Rect, ZERO, isNullRect, len, offsetRect, polygonDistanceToBoundary, sub, unionRects, insetRect, rectContains,
} from './geometry';
import { GroupID, PieceID, PuzzleGeometry } from './puzzleGeometry';
import { SeededRandom } from './random';

/**
 * A set of connected pieces that move together. Rotation is disabled, so every member shares
 * one translation (`offset`) from its solved position: a piece is drawn at
 * `cellRect + offset`. Neighbours are perfectly aligned exactly when their groups have the
 * same offset, so alignment can never drift.
 */
export interface PieceGroup {
  readonly id: GroupID;
  /** Sorted ascending. */
  readonly pieces: readonly PieceID[];
  readonly offset: Point;
  /** Drawing order among loose groups (higher draws on top). */
  readonly z: number;
}

/** The complete logical game state — the single source of truth for gameplay. */
export interface PuzzleState {
  readonly tray: readonly PieceID[];
  readonly locked: ReadonlySet<PieceID>;
  readonly groups: ReadonlyMap<GroupID, PieceGroup>;
  readonly nextGroupID: GroupID;
  readonly nextZ: number;
}

export type PieceLocation = { kind: 'tray' } | { kind: 'board'; group: GroupID } | { kind: 'locked' };

/** Snap distances in world units for one drop. */
export interface SnapTolerance {
  /** Max distance from the correct final position that locks pieces in place. */
  lock: number;
  /** Max misalignment between genuine neighbours that connects them. */
  connect: number;
}

export type DragSource = { kind: 'tray'; piece: PieceID } | { kind: 'group'; group: GroupID };

export type DropKind = 'placed' | 'connected' | 'locked';

/** Everything a drop changed, so the renderer can animate it. */
export interface DropResult {
  kind: DropKind;
  movedPieces: PieceID[];
  /** Surviving loose group (null when everything locked). */
  groupID: GroupID | null;
  finalOffset: Point;
  /** Groups that no longer exist (merged or locked). */
  removedGroups: GroupID[];
  /** Stationary groups that joined, with the offset they had before the drop. */
  absorbedGroups: Map<GroupID, Point>;
  newlyLocked: PieceID[];
  connectionCount: number;
  completedPuzzle: boolean;
}

export class InvariantViolation extends Error {}

export function newGameState(pieceCount: number, shuffleSeed: number | bigint): PuzzleState {
  const rng = new SeededRandom(shuffleSeed);
  const ids = Array.from({ length: pieceCount }, (_, i) => i);
  return { tray: rng.shuffled(ids), locked: new Set(), groups: new Map(), nextGroupID: 1, nextZ: 1 };
}

/**
 * Gameplay rules: placing, moving, connecting, locking and returning pieces.
 *
 * Every mutating operation computes its full outcome first and then replaces `state` in a
 * single assignment, so snapping and merging are atomic. Drags never mutate the engine — the
 * UI shows a provisional position and commits on release, so cancelled gestures are safe.
 */
export class PuzzleEngine {
  private _state: PuzzleState;
  private groupOfPiece: (GroupID | null)[];
  /** When true, every mutation re-validates all invariants (tests and dev builds). */
  static validateAfterEachMutation = false;

  constructor(readonly geometry: PuzzleGeometry, state: PuzzleState) {
    this._state = state;
    this.groupOfPiece = PuzzleEngine.buildIndex(state, geometry.pieceCount);
    const problems = this.validate();
    if (problems.length) throw new InvariantViolation(problems[0]);
  }

  static newGame(geometry: PuzzleGeometry, shuffleSeed: number | bigint): PuzzleEngine {
    return new PuzzleEngine(geometry, newGameState(geometry.pieceCount, shuffleSeed));
  }

  private static buildIndex(state: PuzzleState, n: number): (GroupID | null)[] {
    const index: (GroupID | null)[] = new Array(n).fill(null);
    for (const g of state.groups.values()) for (const p of g.pieces) if (p >= 0 && p < n) index[p] = g.id;
    return index;
  }

  get state(): PuzzleState { return this._state; }

  private commit(next: PuzzleState) {
    this._state = next;
    this.groupOfPiece = PuzzleEngine.buildIndex(next, this.geometry.pieceCount);
    if (PuzzleEngine.validateAfterEachMutation) {
      const problems = this.validate();
      if (problems.length) throw new InvariantViolation(`Puzzle invariants violated: ${problems.join('; ')}`);
    }
  }

  // MARK: Queries

  get pieceCount(): number { return this.geometry.pieceCount; }
  get lockedCount(): number { return this._state.locked.size; }
  get isComplete(): boolean { return this._state.locked.size === this.geometry.pieceCount; }
  get progress(): number { return this.pieceCount === 0 ? 0 : this.lockedCount / this.pieceCount; }

  location(piece: PieceID): PieceLocation {
    const g = this.groupOfPiece[piece];
    if (g !== null) return { kind: 'board', group: g };
    if (this._state.locked.has(piece)) return { kind: 'locked' };
    return { kind: 'tray' };
  }

  groupIDOf(piece: PieceID): GroupID | null { return this.groupOfPiece[piece]; }
  group(id: GroupID): PieceGroup | undefined { return this._state.groups.get(id); }

  /** Loose groups in drawing order (bottom first). */
  groupsByZ(): PieceGroup[] {
    return [...this._state.groups.values()].sort((a, b) => (a.z === b.z ? a.id - b.id : a.z - b.z));
  }

  piecesOf(source: DragSource): readonly PieceID[] {
    if (source.kind === 'tray') return this._state.tray.includes(source.piece) ? [source.piece] : [];
    return this._state.groups.get(source.group)?.pieces ?? [];
  }

  currentBounds(id: GroupID): Rect | null {
    const g = this._state.groups.get(id);
    return g ? offsetRect(this.geometry.boundsOf(g.pieces), g.offset) : null;
  }

  /** Union of all loose groups' current bounds (null rect when none). */
  looseBounds(): Rect {
    const rects: Rect[] = [];
    for (const id of this._state.groups.keys()) rects.push(this.currentBounds(id)!);
    return unionRects(rects);
  }

  /**
   * Topmost loose piece under a world point. Outline containment wins; otherwise the closest
   * outline within `tolerance` (so small pieces are easy to grab without rectangular hit boxes).
   */
  hitTestLoose(p: Point, tolerance: number): { group: GroupID; piece: PieceID } | null {
    const ordered = this.groupsByZ().reverse();
    for (const g of ordered) {
      const hit = this.geometry.hitTest(sub(p, g.offset), g.pieces, 0);
      if (hit !== null) return { group: g.id, piece: hit };
    }
    if (tolerance <= 0) return null;
    let best: { group: GroupID; piece: PieceID } | null = null;
    let bestDistance = Infinity;
    for (const g of ordered) {
      const local = sub(p, g.offset);
      for (const id of g.pieces) {
        const piece = this.geometry.pieces[id];
        if (!rectContains(insetRect(piece.bounds, -tolerance, -tolerance), local)) continue;
        const d = polygonDistanceToBoundary(piece.polygon, local);
        if (d <= tolerance && d < bestDistance) { best = { group: g.id, piece: id }; bestDistance = d; }
      }
    }
    return best;
  }

  /** Adjusts `proposed` so the pieces' bounds stay inside `table`. */
  clampedOffset(pieces: readonly PieceID[], proposed: Point, table: Rect): Point {
    if (!pieces.length || isNullRect(table) || table.width <= 0 || table.height <= 0) return proposed;
    const solved = this.geometry.boundsOf(pieces);
    const axis = (value: number, minEdge: number, length: number, tableMin: number, tableLength: number) => {
      if (length >= tableLength) return tableMin + (tableLength - length) / 2 - minEdge;
      return Math.min(Math.max(value, tableMin - minEdge), tableMin + tableLength - length - minEdge);
    };
    return {
      x: axis(proposed.x, solved.x, solved.width, table.x, table.width),
      y: axis(proposed.y, solved.y, solved.height, table.y, table.height),
    };
  }

  /** Full-tray index that places a piece just before `piece` (end when null). */
  trayInsertionIndex(before: PieceID | null): number {
    if (before === null) return this._state.tray.length;
    const i = this._state.tray.indexOf(before);
    return i < 0 ? this._state.tray.length : i;
  }

  // MARK: Snapping

  /**
   * Drops pieces at a proposed offset and resolves snapping atomically, deterministically:
   * 1. Final position — within `tolerance.lock` of the solution, or touching a locked
   *    neighbour within `tolerance.connect`: lock in place.
   * 2. Closest neighbour — otherwise the adjacent group with the smallest misalignment
   *    (≤ connect, ties by id) is the target; the dropped pieces move to its offset, so the
   *    stationary group never moves.
   * 3. Additional connections — every other adjacent group (transitively) within connect
   *    tolerance of the final offset joins too. A merge that lands on the solution locks.
   * Only genuine grid neighbours are ever considered.
   */
  drop(source: DragSource, proposed: Point, tolerance: SnapTolerance): DropResult | null {
    const state = this._state;
    let moving: readonly PieceID[];
    let sourceGroup: GroupID | null;
    if (source.kind === 'tray') {
      if (!state.tray.includes(source.piece)) return null;
      moving = [source.piece];
      sourceGroup = null;
    } else {
      const g = state.groups.get(source.group);
      if (!g) return null;
      moving = g.pieces;
      sourceGroup = g.id;
    }
    if (!Number.isFinite(proposed.x) || !Number.isFinite(proposed.y)) return null;
    const movingSet = new Set(moving);

    let touchesLocked = false;
    const candidates = new Map<GroupID, number>();
    for (const piece of moving) {
      for (const n of this.geometry.pieces[piece].neighbors) {
        if (movingSet.has(n)) continue;
        if (state.locked.has(n)) { touchesLocked = true; continue; }
        const g = this.groupOfPiece[n];
        if (g !== null && g !== sourceGroup) candidates.set(g, len(sub(proposed, state.groups.get(g)!.offset)));
      }
    }

    let kind: DropKind = 'placed';
    let finalOffset: Point = proposed;
    const toSolution = len(proposed);
    if (toSolution <= tolerance.lock || (touchesLocked && toSolution <= tolerance.connect)) {
      kind = 'locked';
      finalOffset = ZERO;
    } else {
      let target: GroupID | null = null;
      let targetError = Infinity;
      for (const [g, error] of candidates) {
        if (error > tolerance.connect) continue;
        if (error < targetError || (error === targetError && target !== null && g < target)) { target = g; targetError = error; }
      }
      if (target !== null) {
        kind = 'connected';
        finalOffset = state.groups.get(target)!.offset;
      }
    }

    let absorbed = new Map<GroupID, Point>();
    let included = movingSet;
    if (kind !== 'placed') {
      let result = this.collectConnections(moving, sourceGroup, finalOffset, tolerance.connect);
      if (kind === 'connected' &&
          (len(finalOffset) <= tolerance.lock || (result.touchesLocked && len(finalOffset) <= tolerance.connect))) {
        kind = 'locked';
        finalOffset = ZERO;
        result = this.collectConnections(moving, sourceGroup, ZERO, tolerance.connect);
      }
      absorbed = result.absorbed;
      included = result.included;
    }

    // Build the next state, then commit it in one step.
    const tray = source.kind === 'tray' ? state.tray.filter((p) => p !== source.piece) : state.tray.slice();
    const groups = new Map(state.groups);
    const locked = new Set(state.locked);
    let nextGroupID = state.nextGroupID;
    let nextZ = state.nextZ;
    const removed: GroupID[] = [];
    let survivor: GroupID | null = null;
    let newlyLocked: PieceID[] = [];
    const allPieces = [...included].sort((a, b) => a - b);
    const absorbedIDs = [...absorbed.keys()].sort((a, b) => a - b);

    if (kind === 'locked') {
      if (sourceGroup !== null) { groups.delete(sourceGroup); removed.push(sourceGroup); }
      for (const g of absorbedIDs) { groups.delete(g); removed.push(g); }
      for (const p of allPieces) locked.add(p);
      newlyLocked = allPieces;
    } else {
      const contenders = [...(sourceGroup !== null ? [sourceGroup] : []), ...absorbedIDs];
      let chosen: GroupID | null = null;
      for (const g of contenders) {
        if (chosen === null) { chosen = g; continue; }
        const a = state.groups.get(g)!.pieces.length, b = state.groups.get(chosen)!.pieces.length;
        if (a > b || (a === b && g < chosen)) chosen = g;
      }
      const id = chosen ?? nextGroupID++;
      for (const g of contenders) if (g !== id) { groups.delete(g); removed.push(g); }
      groups.set(id, { id, pieces: allPieces, offset: { x: finalOffset.x, y: finalOffset.y }, z: nextZ++ });
      survivor = id;
    }

    const wasComplete = this.isComplete;
    this.commit({ tray, locked, groups, nextGroupID, nextZ });
    return {
      kind, movedPieces: [...moving].sort((a, b) => a - b), groupID: survivor, finalOffset,
      removedGroups: removed, absorbedGroups: absorbed, newlyLocked,
      connectionCount: absorbed.size + (kind === 'locked' && touchesLocked ? 1 : 0),
      completedPuzzle: !wasComplete && this.isComplete,
    };
  }

  private collectConnections(moving: readonly PieceID[], sourceGroup: GroupID | null, offset: Point, tolerance: number) {
    const state = this._state;
    const absorbed = new Map<GroupID, Point>();
    const included = new Set(moving);
    const queue = [...moving];
    let touchesLocked = false;
    while (queue.length) {
      const piece = queue.pop()!;
      for (const n of this.geometry.pieces[piece].neighbors) {
        if (included.has(n)) continue;
        if (state.locked.has(n)) { touchesLocked = true; continue; }
        const g = this.groupOfPiece[n];
        if (g === null || g === sourceGroup || absorbed.has(g)) continue;
        const group = state.groups.get(g)!;
        if (len(sub(group.offset, offset)) <= tolerance) {
          absorbed.set(g, group.offset);
          for (const m of group.pieces) if (!included.has(m)) { included.add(m); queue.push(m); }
        }
      }
    }
    return { absorbed, included, touchesLocked };
  }

  // MARK: Tray

  /** Returns a single loose piece to the tray at `index`. Groups are never broken apart. */
  returnToTray(groupID: GroupID, index: number): boolean {
    const g = this._state.groups.get(groupID);
    if (!g || g.pieces.length !== 1) return false;
    const tray = this._state.tray.slice();
    tray.splice(Math.min(Math.max(index, 0), tray.length), 0, g.pieces[0]);
    const groups = new Map(this._state.groups);
    groups.delete(groupID);
    this.commit({ ...this._state, tray, groups });
    return true;
  }

  restart(shuffleSeed: number | bigint): void {
    this.commit(newGameState(this.pieceCount, shuffleSeed));
  }

  // MARK: Invariants

  /** Checks every game-state invariant; empty when valid. */
  validate(): string[] {
    const problems: string[] = [];
    const n = this.geometry.pieceCount;
    const state = this._state;
    const seen = new Array<number>(n).fill(0);
    const mark = (p: PieceID, where: string) => {
      if (!Number.isInteger(p) || p < 0 || p >= n) { problems.push(`${where} contains unknown piece ${p}`); return; }
      seen[p]++;
    };
    state.tray.forEach((p) => mark(p, 'tray'));
    state.locked.forEach((p) => mark(p, 'locked set'));
    for (const [key, g] of state.groups) {
      if (key !== g.id) problems.push(`group key ${key} does not match id ${g.id}`);
      if (!g.pieces.length) problems.push(`group ${g.id} is empty`);
      for (let i = 1; i < g.pieces.length; i++) {
        if (!(g.pieces[i - 1] < g.pieces[i])) { problems.push(`group ${g.id} members are not unique and sorted`); break; }
      }
      if (g.id >= state.nextGroupID) problems.push(`group id ${g.id} ≥ nextGroupID`);
      if (g.z >= state.nextZ) problems.push(`group ${g.id} z ≥ nextZ`);
      if (!Number.isFinite(g.offset.x) || !Number.isFinite(g.offset.y)) problems.push(`group ${g.id} has a non-finite offset`);
      g.pieces.forEach((p) => mark(p, `group ${g.id}`));
      if (g.pieces.length && g.pieces.every((p) => p >= 0 && p < n)) {
        const members = new Set(g.pieces);
        const reached = new Set([g.pieces[0]]);
        const stack = [g.pieces[0]];
        while (stack.length) {
          const p = stack.pop()!;
          for (const q of this.geometry.pieces[p].neighbors) if (members.has(q) && !reached.has(q)) { reached.add(q); stack.push(q); }
        }
        if (reached.size !== members.size) problems.push(`group ${g.id} is not a connected set of neighbours`);
      }
    }
    for (let p = 0; p < n; p++) if (seen[p] !== 1) problems.push(`piece ${p} is accounted for ${seen[p]} times`);
    const index = PuzzleEngine.buildIndex(state, n);
    if (index.some((g, i) => g !== this.groupOfPiece[i])) problems.push('group index is out of sync with state');
    return problems;
  }
}
