// Owns the engine for one open puzzle and persists it.
//
// Saves are written after every meaningful change (debounced so a burst of drops causes one
// write, never during continuous drags), immediately when the app is backgrounded, and in
// strict order (each write waits for the previous one), so the newest state always wins.

import { PuzzleEngine } from '../engine/engine';
import { PuzzleSummary, SavedViewport, makeSavedGame } from '../engine/savedGame';
import { PuzzleStore } from '../services/store';

export interface ViewStateProvider {
  viewport(): SavedViewport | undefined;
  trayFirstVisiblePiece(): number | undefined;
  edgesOnly(): boolean;
}

export class GameSession {
  private timer: number | null = null;
  private dirty = false;
  private writing: Promise<void> = Promise.resolve();
  private started: boolean;
  view: ViewStateProvider | null = null;

  constructor(readonly id: string, readonly engine: PuzzleEngine, private summary: PuzzleSummary) {
    this.started = summary.started;
  }

  get pieceCount(): number { return this.engine.pieceCount; }

  /** Game state changed (drop, merge, lock, return to tray): save soon. */
  stateChanged(): void {
    this.started = true;
    this.schedule(350);
  }

  /** Only the camera / tray scroll changed: save lazily. */
  viewChanged(): void {
    this.schedule(1500);
  }

  private deadline = Infinity;

  private schedule(delay: number) {
    this.dirty = true;
    const due = Date.now() + delay;
    if (this.timer !== null && due >= this.deadline) return; // an earlier save is already due
    if (this.timer !== null) clearTimeout(this.timer);
    this.deadline = due;
    this.timer = window.setTimeout(() => { this.timer = null; this.deadline = Infinity; void this.flush(); }, delay);
  }

  /** Writes now if anything changed. Safe to call repeatedly. */
  flush(): Promise<void> {
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; this.deadline = Infinity; }
    if (!this.dirty) return this.writing;
    this.dirty = false;
    const engine = this.engine;
    const now = Date.now();
    const complete = engine.isComplete;
    this.summary = {
      ...this.summary,
      lastPlayedAt: now,
      lockedCount: engine.lockedCount,
      completedAt: complete ? (this.summary.completedAt ?? now) : null,
      started: this.started,
    };
    const save = makeSavedGame(engine, {
      viewport: this.view?.viewport(),
      trayFirstVisiblePiece: this.view?.trayFirstVisiblePiece(),
      edgesOnly: this.view?.edgesOnly(),
    });
    const summary = this.summary;
    this.writing = this.writing
      .then(() => PuzzleStore.writeProgress(summary, save))
      .catch((error) => { console.error('Saving failed', error); this.dirty = true; });
    return this.writing;
  }

  /** Marks the puzzle as opened (updates "last played"). */
  touch(): void {
    this.schedule(2000);
  }
}
