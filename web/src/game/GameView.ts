// The interactive puzzle surface: one GPU canvas containing the board, the tray and a drag
// layer above both, plus all touch handling.
//
// Interaction model (see GameplayTuning for every threshold):
// - Board, one finger on a loose piece: the drag starts on touch-down — no long press, no
//   movement threshold — and the piece follows the finger from the exact point it was grabbed.
// - Board, one finger on empty space: pans (with inertia). Two fingers: pinch-zoom + pan
//   around the gesture centre. A pinch that starts while a just-grabbed piece has barely
//   moved cancels that drag (restoring it) so zooming is never blocked by a piece.
// - Tray: a touch is classified once it moves past a small threshold — mostly upward starts a
//   piece drag, anything else scrolls — and the decision is locked until the finger lifts.
//   Holding still briefly also lifts the piece. The dragged piece lives in a layer above both
//   tray and board, so it never flickers when crossing between them, and its scale glides
//   between tray size and board size while staying anchored under the finger.
// - Nothing is committed to the engine until release; cancelled gestures simply animate back.

import { Application, Container, Ticker } from 'pixi.js';
import { DragSource, PuzzleEngine } from '../engine/engine';
import { Point, ViewTransform, dist, lerp, len, mul, sub } from '../engine/geometry';
import { PieceID } from '../engine/puzzleGeometry';
import { SavedViewport } from '../engine/savedGame';
import { GameplayTuning, classifyTrayMovement, snapTolerance } from '../engine/tuning';
import { PuzzleTextures } from '../render/PuzzleTextures';
import { Audio } from '../services/audio';
import { AppSettings, BOARD_BACKGROUNDS, Settings, TRAY_SIZE_FACTOR, Tuning } from '../services/settings';
import { prefersReducedMotion } from '../ui/dom';
import { BoardView, GroupNode } from './BoardView';
import { GameSession } from './GameSession';
import { TrayView } from './TrayView';
import { Tweens, easeInOutCubic, easeOutCubic } from './Tween';

interface ActiveDrag {
  pointerId: number;
  source: DragSource;
  pieces: readonly PieceID[];
  node: GroupNode;
  /** Solved-space point held under the finger. */
  grab: Point;
  /** Current display scale (pt per world unit), animated between tray and board scale. */
  scale: number;
  /** Lift progress 0…1 (shadow + slight scale-up). */
  lift: number;
  finger: Point;
  start: Point;
  /** Screen offset still being absorbed so the piece glides to the finger (no jump). */
  catchUp: Point;
  moved: number;
  overTray: boolean;
  /** For tray pieces: their display index when lifted. */
  trayIndex: number;
  /** Board groups: committed offset before the drag. */
  originalOffset: Point | null;
  /** Edge auto-scroll only arms once the finger has been well inside the board, so lifting a
   *  piece out of the tray (or grabbing one near an edge) never scrolls the board by itself. */
  autoScrollArmed: boolean;
  /** Tray display index currently previewed with an open gap (null when none). */
  gapIndex: number | null;
}

type Mode =
  | { kind: 'idle' }
  | { kind: 'trayPending'; pointerId: number; piece: PieceID; start: Point; startTime: number; holdTimer: number }
  | { kind: 'trayScroll'; pointerId: number }
  | { kind: 'drag'; drag: ActiveDrag }
  | { kind: 'pan'; pointerId: number; start: Point; startCamera: ViewTransform; samples: { p: Point; t: number }[] }
  | { kind: 'pinch'; ids: [number, number]; startDistance: number; anchorWorld: Point; startScale: number }
  | { kind: 'ignore' };

export interface GameViewEvents {
  onProgress(locked: number, total: number): void;
  onTrayChanged(info: { displayed: number; remaining: number; edgesOnly: boolean }): void;
  onCompleted(firstTime: boolean): void;
}

const TOOLBAR_CLEARANCE = 64;

export class GameView {
  private app!: Application;
  private board!: BoardView;
  private tray!: TrayView;
  private readonly dragLayer = new Container();
  private readonly tweens = new Tweens();
  private mode: Mode = { kind: 'idle' };
  private pointers = new Map<number, Point>();
  private rafId = 0;
  private lastFrame = 0;
  private panVelocity: Point = { x: 0, y: 0 };
  private edgesOnlyFilter = false;
  private completedShown = false;
  private width = 0;
  private height = 0;
  private resizeObserver: ResizeObserver | null = null;
  private unsubscribers: (() => void)[] = [];
  private destroyed = false;

  private constructor(
    private readonly container: HTMLElement,
    private readonly session: GameSession,
    private readonly textures: PuzzleTextures,
    private readonly events: GameViewEvents,
  ) {}

  static async create(container: HTMLElement, session: GameSession, textures: PuzzleTextures, events: GameViewEvents,
                      initial: { viewport?: SavedViewport; trayFirstVisiblePiece?: number; edgesOnly?: boolean }): Promise<GameView> {
    const view = new GameView(container, session, textures, events);
    await view.setup(initial);
    return view;
  }

  private get engine(): PuzzleEngine { return this.session.engine; }
  private get tuning(): GameplayTuning { return Tuning.get(); }

  private async setup(initial: { viewport?: SavedViewport; trayFirstVisiblePiece?: number; edgesOnly?: boolean }) {
    const settings = Settings.get();
    const theme = BOARD_BACKGROUNDS[settings.background];
    const rect = this.container.getBoundingClientRect();
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);
    this.app = new Application();
    await this.app.init({
      width: this.width,
      height: this.height,
      background: theme.board,
      antialias: false,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
      autoStart: false,
      sharedTicker: false,
      preference: 'webgl',
      powerPreference: 'high-performance',
      gcActive: false,
      hello: false,
      eventMode: 'none',
      eventFeatures: { move: false, globalMove: false, click: false, wheel: false },
    } as any);
    this.app.ticker?.stop();
    // Pixi's shared system ticker runs its own rAF loop (scheduler/event ticks); we render on
    // demand, so stop it to let the device idle between interactions.
    Ticker.system.autoStart = false;
    Ticker.system.stop();
    this.app.stage.eventMode = 'none';
    const canvas = this.app.canvas;
    canvas.classList.add('game-canvas');
    this.container.prepend(canvas);

    this.board = new BoardView(this.engine, this.textures, theme);
    this.tray = new TrayView(this.engine.geometry, this.textures);
    this.app.stage.addChild(this.board.layer, this.tray.layer, this.dragLayer);
    this.edgesOnlyFilter = initial.edgesOnly ?? false;
    this.applySettings(settings);

    this.layout();
    this.refreshTray(false);
    this.tray.scrollToPiece(initial.trayFirstVisiblePiece);
    this.restoreCamera(initial.viewport);

    if (this.engine.isComplete) {
      this.completedShown = true;
      this.tray.setHiddenProgress(1);
      this.layout();
      this.board.showCompleted(1);
      this.board.setCamera(this.board.cameraFitting(this.board.puzzleRect, 28));
    }

    this.session.view = {
      viewport: () => this.savedViewport(),
      trayFirstVisiblePiece: () => this.tray.firstVisiblePiece(),
      edgesOnly: () => this.edgesOnlyFilter,
    };

    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerCancel);
    canvas.addEventListener('lostpointercapture', this.onLostCapture);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('webglcontextrestored', () => this.requestFrame());
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('blur', this.onBlur);

    this.resizeObserver = new ResizeObserver(() => this.onResize());
    this.resizeObserver.observe(this.container);
    this.unsubscribers.push(Settings.subscribe((s) => { this.applySettings(s); this.layout(); this.refreshTray(true); this.requestFrame(); }));
    this.unsubscribers.push(Tuning.subscribe(() => { this.applySettings(Settings.get()); this.layout(); this.requestFrame(); }));

    this.emitProgress();
    this.requestFrame();
  }

  // MARK: Settings & layout

  private applySettings(s: AppSettings) {
    const theme = BOARD_BACKGROUNDS[s.background];
    this.app.renderer.background.color = theme.board;
    this.board.setTheme(theme);
    this.board.setShadows(s.shadows, this.tuning.pieceShadowOpacity);
    this.tray.setTheme(theme.tray, theme.dark);
    this.tray.decelerationRate = this.tuning.trayDecelerationRate;
    this.container.dataset.theme = theme.dark ? 'dark' : 'light';
  }

  private trayMetrics() {
    const t = this.tuning;
    const f = TRAY_SIZE_FACTOR[Settings.get().traySize];
    const probe = this.container.parentElement?.querySelector('.safe-probe');
    const safeBottom = probe ? parseFloat(getComputedStyle(probe).paddingBottom) || 0 : 0;
    return { height: t.trayHeight * f, pieceSize: t.trayPieceSize * f, spacing: t.trayPieceSpacing * f, bottom: Math.max(safeBottom, 6) };
  }

  private layout() {
    const m = this.trayMetrics();
    this.tray.layout(this.width, this.height, m.height, m.bottom, m.pieceSize, m.spacing);
    const trayTop = this.tray.visibleTop;
    this.board.viewport = { x: 0, y: TOOLBAR_CLEARANCE, width: this.width, height: Math.max(80, Math.min(trayTop, this.height) - TOOLBAR_CLEARANCE) };
    this.board.updateTable();
    this.container.style.setProperty('--tray-height', `${Math.max(0, this.height - trayTop)}px`);
  }

  private onResize() {
    const rect = this.container.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    if (Math.abs(rect.width - this.width) < 0.5 && Math.abs(rect.height - this.height) < 0.5) return;
    // A rotation or window resize mid-gesture: restore everything to a valid state.
    this.cancelGesture();
    const saved = this.savedViewport();
    this.width = rect.width;
    this.height = rect.height;
    this.app.renderer.resize(this.width, this.height);
    this.layout();
    if (this.completedShown) this.board.setCamera(this.board.cameraFitting(this.board.puzzleRect, 28));
    else this.restoreCamera(saved);
    // Resizing clears the drawing buffer; repaint in this same frame to avoid a blank flash.
    this.app.render();
    this.requestFrame();
  }

  private zoomLimits() {
    return this.board.zoomLimits(this.tuning.minZoomRelativeToFit, this.tuning.maxPieceSizeOnScreen);
  }

  private restoreCamera(v?: SavedViewport) {
    if (!v || !(v.zoomRelativeToFit > 0)) { this.board.setCamera(this.board.fitCamera()); return; }
    // Saved zoom is relative to the whole-table fit, so it is screen-size independent.
    const s = this.board.fitZoom * v.zoomRelativeToFit;
    const vp = this.board.viewport;
    const t = new ViewTransform(s, vp.x + vp.width / 2 - v.centerX * s, vp.y + vp.height / 2 - v.centerY * s);
    this.board.setCamera(this.board.clampCamera(t, this.zoomLimits()));
  }

  private savedViewport(): SavedViewport {
    const vp = this.board.viewport;
    const center = this.board.toWorld({ x: vp.x + vp.width / 2, y: vp.y + vp.height / 2 });
    return { zoomRelativeToFit: this.board.scale / this.board.fitZoom, centerX: center.x, centerY: center.y };
  }

  // MARK: Public controls

  fitToScreen() {
    this.cancelGesture();
    const from = this.board.transform;
    // Fit alternates between the puzzle filling the board and the whole table (all loose pieces).
    const puzzleView = this.board.fitCamera();
    const atPuzzleView = Math.abs(from.scale / puzzleView.scale - 1) < 0.02 && Math.hypot(from.tx - puzzleView.tx, from.ty - puzzleView.ty) < 4;
    const to = this.completedShown ? this.board.cameraFitting(this.board.puzzleRect, 28)
      : atPuzzleView ? this.board.clampCamera(this.board.tableCamera()) : puzzleView;
    this.animateCamera(from, to, 380);
    this.session.viewChanged();
  }

  get edgesOnly(): boolean { return this.edgesOnlyFilter; }

  setEdgesOnly(on: boolean) {
    if (on === this.edgesOnlyFilter) return;
    this.cancelGesture();
    this.edgesOnlyFilter = on;
    this.refreshTray(false);
    this.tray.scrollToPiece(undefined);
    this.session.viewChanged();
    this.requestFrame();
  }

  /** Flushes saves; call before leaving. */
  async flush() { this.cancelGesture(); await this.session.flush(); }

  // MARK: Tray

  private displayedTray(): PieceID[] {
    const tray = this.engine.state.tray;
    return this.edgesOnlyFilter ? tray.filter((p) => this.engine.geometry.pieces[p].isBorder) : [...tray];
  }

  private refreshTray(animate: boolean, hidden?: ReadonlySet<PieceID>) {
    const displayed = this.displayedTray();
    this.tray.setPieces(displayed, { animate, hidden });
    this.events.onTrayChanged({ displayed: displayed.length, remaining: this.engine.state.tray.length, edgesOnly: this.edgesOnlyFilter });
  }

  private displayIndexToTrayIndex(index: number): number {
    if (!this.edgesOnlyFilter) return index;
    const displayed = this.tray.pieces;
    if (index < displayed.length) return this.engine.trayInsertionIndex(displayed[index]);
    if (!displayed.length) return this.engine.state.tray.length;
    return this.engine.trayInsertionIndex(displayed[displayed.length - 1]) + 1;
  }

  // MARK: Frame loop

  requestFrame() {
    if (!this.rafId && !this.destroyed) this.rafId = requestAnimationFrame(this.frame);
  }

  private frame = (now: number) => {
    this.rafId = 0;
    if (this.destroyed) return;
    const dt = this.lastFrame ? Math.min(48, Math.max(1, now - this.lastFrame)) : 16.7;
    this.lastFrame = now;
    let active = false;
    if (this.tray.update(dt)) active = true;
    if (this.updatePanInertia(dt)) active = true;
    if (this.mode.kind === 'drag' && this.updateDrag(this.mode.drag, dt)) active = true;
    if (this.tweens.step(now)) active = true;
    this.app.render();
    if (active || this.pointers.size > 0) this.requestFrame();
    else this.lastFrame = 0;
  };

  // MARK: Pointer routing

  private localPoint(e: PointerEvent | WheelEvent): Point {
    const r = this.app.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    const p = this.localPoint(e);
    try { this.app.canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    this.pointers.set(e.pointerId, p);
    this.requestFrame();

    if (this.pointers.size === 1) {
      // A new gesture: settle anything still animating so state and visuals agree.
      this.tweens.finishAll();
      if (!this.pointers.has(e.pointerId)) return; // a finished animation reset the gesture
      this.panVelocity = { x: 0, y: 0 };
      this.beginSingle(e.pointerId, p, e.timeStamp);
      return;
    }
    this.onAdditionalPointer(e.pointerId);
  };

  private beginSingle(pointerId: number, p: Point, time: number) {
    if (this.tray.containsScreenPoint(p)) {
      this.tray.stopMomentum();
      const piece = this.tray.hitTest(p, this.tuning.boardHitTolerance * 0.8);
      if (piece === null) {
        this.tray.beginScroll(p.x, time);
        this.mode = { kind: 'trayScroll', pointerId };
        return;
      }
      const delay = this.tuning.trayHoldToLiftDelay;
      const holdTimer = delay > 0 ? window.setTimeout(() => this.onTrayHold(pointerId), delay * 1000) : 0;
      this.mode = { kind: 'trayPending', pointerId, piece, start: p, startTime: time, holdTimer };
      return;
    }
    if (!this.completedShown) {
      const s = this.board.scale;
      const hit = this.engine.hitTestLoose(this.board.toWorld(p), this.tuning.boardHitTolerance / s);
      if (hit) {
        this.beginBoardDrag(pointerId, hit.group, p);
        return;
      }
    }
    this.mode = { kind: 'pan', pointerId, start: p, startCamera: this.board.transform, samples: [{ p, t: time }] };
  }

  private onAdditionalPointer(pointerId: number) {
    const m = this.mode;
    const ids = [...this.pointers.keys()];
    if (m.kind === 'drag') {
      const drag = m.drag;
      if (drag.moved < this.tuning.pinchCancelsDragDistance && !drag.overTray && this.pointers.size === 2) {
        this.cancelDrag(drag);
        this.beginPinch(ids[0], ids[1]);
      }
      return; // otherwise the drag wins; extra fingers are ignored
    }
    if ((m.kind === 'pan' || m.kind === 'idle') && this.pointers.size === 2) {
      this.beginPinch(ids[0], ids[1]);
      return;
    }
    if (m.kind === 'trayPending') {
      clearTimeout(m.holdTimer);
      this.mode = { kind: 'ignore' };
    }
    void pointerId;
  }

  private onPointerMove = (e: PointerEvent) => {
    if (!this.pointers.has(e.pointerId)) return;
    const p = this.localPoint(e);
    this.pointers.set(e.pointerId, p);
    const m = this.mode;
    switch (m.kind) {
      case 'trayPending': {
        if (e.pointerId !== m.pointerId) return;
        const cls = classifyTrayMovement(this.tuning, p.x - m.start.x, p.y - m.start.y);
        if (cls === 'drag') {
          clearTimeout(m.holdTimer);
          this.beginTrayDrag(m.pointerId, m.piece, m.start, p);
        } else if (cls === 'scroll') {
          clearTimeout(m.holdTimer);
          this.tray.beginScroll(m.start.x, m.startTime);
          this.tray.moveScroll(p.x, e.timeStamp);
          this.mode = { kind: 'trayScroll', pointerId: m.pointerId };
        }
        break;
      }
      case 'trayScroll':
        if (e.pointerId === m.pointerId) this.tray.moveScroll(p.x, e.timeStamp);
        break;
      case 'drag':
        if (e.pointerId === m.drag.pointerId) {
          m.drag.finger = p;
          m.drag.moved = Math.max(m.drag.moved, dist(p, m.drag.start));
        }
        break;
      case 'pan': {
        if (e.pointerId !== m.pointerId) return;
        const t = m.startCamera;
        const moved = new ViewTransform(t.scale, t.tx + p.x - m.start.x, t.ty + p.y - m.start.y);
        this.board.setCamera(this.board.clampCamera(moved));
        m.samples.push({ p, t: e.timeStamp });
        while (m.samples.length > 2 && e.timeStamp - m.samples[0].t > 100) m.samples.shift();
        break;
      }
      case 'pinch':
        this.updatePinch(m);
        break;
    }
    this.requestFrame();
  };

  private onPointerUp = (e: PointerEvent) => this.endPointer(e, false);
  private onPointerCancel = (e: PointerEvent) => this.endPointer(e, true);
  private onLostCapture = (e: PointerEvent) => { if (this.pointers.has(e.pointerId)) this.endPointer(e, true); };

  private endPointer(e: PointerEvent, cancelled: boolean) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    const m = this.mode;
    switch (m.kind) {
      case 'trayPending':
        if (e.pointerId === m.pointerId) { clearTimeout(m.holdTimer); this.mode = { kind: 'idle' }; }
        break;
      case 'trayScroll':
        if (e.pointerId === m.pointerId) { this.tray.endScroll(e.timeStamp); this.mode = { kind: 'idle' }; this.session.viewChanged(); }
        break;
      case 'drag':
        if (e.pointerId === m.drag.pointerId) {
          if (cancelled) this.cancelDrag(m.drag); else this.dropDrag(m.drag);
        }
        break;
      case 'pan':
        if (e.pointerId === m.pointerId) {
          if (!cancelled) {
            const s = m.samples;
            const first = s.find((q) => e.timeStamp - q.t <= 100) ?? s[0];
            const last = s[s.length - 1];
            const dt = Math.max(1, last.t - first.t);
            this.panVelocity = e.timeStamp - last.t > 60 ? { x: 0, y: 0 } : { x: (last.p.x - first.p.x) / dt, y: (last.p.y - first.p.y) / dt };
          }
          this.mode = { kind: 'idle' };
          this.session.viewChanged();
        }
        break;
      case 'pinch': {
        if (!m.ids.includes(e.pointerId)) break; // a stray extra finger lifted
        // Continue as a one-finger pan with the remaining finger.
        const remaining = [...this.pointers.entries()].find(([id]) => m.ids.includes(id));
        if (remaining) {
          this.mode = { kind: 'pan', pointerId: remaining[0], start: remaining[1], startCamera: this.board.transform, samples: [{ p: remaining[1], t: e.timeStamp }] };
        } else this.mode = { kind: 'idle' };
        this.session.viewChanged();
        break;
      }
      case 'ignore':
        if (this.pointers.size === 0) this.mode = { kind: 'idle' };
        break;
    }
    if (this.pointers.size === 0 && this.mode.kind === 'ignore') this.mode = { kind: 'idle' };
    this.requestFrame();
  }

  private onWheel = (e: WheelEvent) => {
    // Trackpad / mouse support (useful on iPad with a Magic Keyboard, and on desktop).
    e.preventDefault();
    if (this.mode.kind !== 'idle') return;
    const p = this.localPoint(e);
    if (this.tray.containsScreenPoint(p)) {
      this.tray.stopMomentum();
      this.tray.beginScroll(0, e.timeStamp);
      this.tray.moveScroll(-(e.deltaX || e.deltaY), e.timeStamp);
      this.tray.endScroll(e.timeStamp + 1000);
    } else if (e.ctrlKey || e.metaKey) {
      const limits = this.zoomLimits();
      const factor = Math.exp(-e.deltaY * 0.01);
      const t = this.board.transform;
      const s = Math.min(Math.max(t.scale * factor, limits.min), limits.max);
      this.board.setCamera(this.board.clampCamera(t.zoomed(s / t.scale, p)));
    } else {
      const t = this.board.transform;
      this.board.setCamera(this.board.clampCamera(new ViewTransform(t.scale, t.tx - e.deltaX, t.ty - e.deltaY)));
    }
    this.session.viewChanged();
    this.requestFrame();
  };

  private onVisibility = () => {
    if (document.visibilityState === 'hidden') { this.cancelGesture(); void this.session.flush(); }
  };

  private onBlur = () => this.cancelGesture();

  /** Cancels whatever gesture is in progress, restoring a valid state. */
  cancelGesture() {
    const m = this.mode;
    if (m.kind === 'drag') this.cancelDrag(m.drag);
    if (m.kind === 'trayPending') clearTimeout(m.holdTimer);
    if (m.kind === 'trayScroll') this.tray.endScroll(performance.now() + 1000);
    for (const id of this.pointers.keys()) { try { this.app.canvas.releasePointerCapture(id); } catch { /* ignore */ } }
    this.pointers.clear();
    this.mode = { kind: 'idle' };
    this.requestFrame();
  }

  // MARK: Pinch & pan

  private beginPinch(a: number, b: number) {
    const pa = this.pointers.get(a)!, pb = this.pointers.get(b)!;
    const mid = lerp(pa, pb, 0.5);
    this.panVelocity = { x: 0, y: 0 };
    this.mode = {
      kind: 'pinch', ids: [a, b], startDistance: Math.max(1, dist(pa, pb)),
      anchorWorld: this.board.toWorld(mid), startScale: this.board.scale,
    };
  }

  private updatePinch(m: Extract<Mode, { kind: 'pinch' }>) {
    const pa = this.pointers.get(m.ids[0]), pb = this.pointers.get(m.ids[1]);
    if (!pa || !pb) return;
    const limits = this.zoomLimits();
    const mid = lerp(pa, pb, 0.5);
    const s = Math.min(Math.max(m.startScale * (dist(pa, pb) / m.startDistance), limits.min), limits.max);
    const t = new ViewTransform(s, mid.x - m.anchorWorld.x * s, mid.y - m.anchorWorld.y * s);
    this.board.setCamera(this.board.clampCamera(t));
  }

  private updatePanInertia(dt: number): boolean {
    const v = this.panVelocity;
    if (v.x === 0 && v.y === 0) return false;
    const t = this.board.transform;
    const next = this.board.clampCamera(new ViewTransform(t.scale, t.tx + v.x * dt, t.ty + v.y * dt));
    // Stop on the axis that hit the boundary.
    const vx = Math.abs(next.tx - (t.tx + v.x * dt)) > 0.01 ? 0 : v.x;
    const vy = Math.abs(next.ty - (t.ty + v.y * dt)) > 0.01 ? 0 : v.y;
    this.board.setCamera(next);
    const decay = Math.pow(this.tuning.boardDecelerationRate, dt);
    this.panVelocity = { x: vx * decay, y: vy * decay };
    if (len(this.panVelocity) < 0.01) { this.panVelocity = { x: 0, y: 0 }; this.session.viewChanged(); }
    return true;
  }

  private animateCamera(from: ViewTransform, to: ViewTransform, duration: number) {
    const d = prefersReducedMotion() ? 0 : duration;
    // Interpolate in log-scale around the screen-space path of the world centre.
    const vp = this.board.viewport;
    const c = { x: vp.x + vp.width / 2, y: vp.y + vp.height / 2 };
    const wFrom = from.toWorld(c), wTo = to.toWorld(c);
    this.tweens.add(d, easeInOutCubic, (k) => {
      const s = Math.exp(Math.log(from.scale) + (Math.log(to.scale) - Math.log(from.scale)) * k);
      const w = lerp(wFrom, wTo, k);
      this.board.setCamera(new ViewTransform(s, c.x - w.x * s, c.y - w.y * s));
    });
    this.requestFrame();
  }

  // MARK: Drag lifecycle

  private onTrayHold(pointerId: number) {
    const m = this.mode;
    if (m.kind !== 'trayPending' || m.pointerId !== pointerId) return;
    const p = this.pointers.get(pointerId) ?? m.start;
    this.beginTrayDrag(pointerId, m.piece, m.start, p);
    this.requestFrame();
  }

  private beginTrayDrag(pointerId: number, piece: PieceID, start: Point, finger: Point) {
    const origin = this.tray.pieceScreenOrigin(piece);
    if (!origin) { this.mode = { kind: 'idle' }; return; }
    const s = this.tray.scale;
    const node = this.board.makeTrayNode(piece);
    this.dragLayer.addChild(node);
    this.tray.setHidden(piece, true);
    const drag: ActiveDrag = {
      pointerId, source: { kind: 'tray', piece }, pieces: [piece], node,
      grab: mul(sub(start, origin), 1 / s), scale: s, lift: 0,
      finger, start, catchUp: sub(finger, start), moved: dist(finger, start), overTray: true,
      trayIndex: this.tray.pieces.indexOf(piece), originalOffset: null, autoScrollArmed: false, gapIndex: null,
    };
    this.styleDragNode(drag);
    this.mode = { kind: 'drag', drag };
  }

  private beginBoardDrag(pointerId: number, groupID: number, finger: Point) {
    const group = this.engine.group(groupID)!;
    const node = this.board.detach(groupID);
    if (!node) { this.mode = { kind: 'idle' }; return; }
    this.dragLayer.addChild(node);
    const drag: ActiveDrag = {
      pointerId, source: { kind: 'group', group: groupID }, pieces: group.pieces, node,
      grab: sub(this.board.toWorld(finger), group.offset), scale: this.board.scale, lift: 0,
      finger, start: finger, catchUp: { x: 0, y: 0 }, moved: 0, overTray: false,
      trayIndex: -1, originalOffset: group.offset, autoScrollArmed: false, gapIndex: null,
    };
    this.styleDragNode(drag);
    this.mode = { kind: 'drag', drag };
  }

  private styleDragNode(drag: ActiveDrag) {
    const t = this.tuning;
    const node = drag.node;
    const liftScale = 1 + (t.dragLiftScale - 1) * drag.lift;
    const s = drag.scale * liftScale;
    const anchor = sub(drag.finger, drag.catchUp);
    node.scale.set(s);
    node.position.set(anchor.x - drag.grab.x * s, anchor.y - drag.grab.y * s);
    node.shadows.visible = Settings.get().shadows;
    const rest = this.engine.geometry.pieceScale * 0.018;
    node.shadows.alpha = t.pieceShadowOpacity + (t.dragShadowOpacity - t.pieceShadowOpacity) * drag.lift;
    node.shadows.position.set(0, rest + (t.dragShadowOffset / s - rest) * drag.lift);
  }

  private updateDrag(drag: ActiveDrag, dt: number): boolean {
    const t = this.tuning;
    const overTray = this.tray.containsScreenPoint(drag.finger);
    drag.overTray = overTray;
    const single = drag.pieces.length === 1;
    const targetScale = overTray && single ? this.tray.scale : this.board.scale;
    const tau = Math.max(1, t.dragScaleTransitionDuration * 1000);
    const k = 1 - Math.exp(-dt / tau);
    let active = false;
    if (Math.abs(targetScale - drag.scale) > 1e-4 * targetScale) { drag.scale += (targetScale - drag.scale) * k; active = true; } else drag.scale = targetScale;
    if (drag.lift < 1) { drag.lift = Math.min(1, drag.lift + dt / 90); active = true; }
    if (len(drag.catchUp) > 0.2) { drag.catchUp = mul(drag.catchUp, Math.exp(-dt / 45)); active = true; } else drag.catchUp = { x: 0, y: 0 };

    // Preview where a single loose piece would land in the tray.
    // (Not for pieces hidden by the edges-only filter: they return to the tray unseen.)
    const showsInTray = !this.edgesOnlyFilter || this.engine.geometry.pieces[drag.pieces[0]].isBorder;
    if (overTray && single && drag.source.kind === 'group' && showsInTray) {
      const index = this.tray.insertionIndex(drag.finger.x);
      drag.gapIndex = index;
      this.tray.setGap({ index, width: this.tray.slotWidthFor(drag.pieces[0]) });
    } else {
      drag.gapIndex = null;
      this.tray.setGap(null);
    }

    if (!drag.autoScrollArmed) {
      const vp = this.board.viewport, m = t.edgeAutoScrollMargin * 1.5;
      const f = drag.finger;
      drag.autoScrollArmed = f.x > vp.x + m && f.x < vp.x + vp.width - m && f.y > vp.y + m && f.y < vp.y + vp.height - m;
    }
    if (!overTray && drag.autoScrollArmed && this.autoScroll(drag.finger, dt)) active = true;
    this.styleDragNode(drag);
    return active;
  }

  /** Scrolls a zoomed-in board when a dragged piece approaches the viewport edge. */
  private autoScroll(finger: Point, dt: number): boolean {
    const t = this.tuning;
    const vp = this.board.viewport;
    const margin = t.edgeAutoScrollMargin;
    const speed = t.edgeAutoScrollSpeed / 1000;
    const push = (d: number) => (d < margin ? (1 - Math.max(0, d) / margin) : 0);
    const dx = push(finger.x - vp.x) - push(vp.x + vp.width - finger.x);
    const dy = push(finger.y - vp.y) - push(vp.y + vp.height - finger.y);
    if (dx === 0 && dy === 0) return false;
    const cam = this.board.transform;
    const next = this.board.clampCamera(new ViewTransform(cam.scale, cam.tx + dx * speed * dt, cam.ty + dy * speed * dt));
    if (Math.abs(next.tx - cam.tx) < 0.01 && Math.abs(next.ty - cam.ty) < 0.01) return false;
    this.board.setCamera(next);
    return true;
  }

  private finishDragMode(drag: ActiveDrag) {
    if (this.mode.kind === 'drag' && this.mode.drag === drag) this.mode = { kind: 'idle' };
    this.tray.setGap(null);
  }

  /** Animates the dragged node to a screen transform, re-evaluated every frame so the target
   *  stays correct if the camera zooms, pans or rotates during the animation. */
  private animateNode(drag: ActiveDrag, target: () => { origin: Point; scale: number }, duration: number, done: () => void) {
    const node = drag.node;
    const fromPos = { x: node.position.x, y: node.position.y };
    const fromScale = node.scale.x;
    const fromLift = drag.lift;
    const t = this.tuning;
    const rest = this.engine.geometry.pieceScale * 0.018;
    this.tweens.add(prefersReducedMotion() ? 0 : duration, easeOutCubic, (k) => {
      const { origin: toOrigin, scale: toScale } = target();
      const s = fromScale + (toScale - fromScale) * k;
      node.scale.set(s);
      node.position.set(fromPos.x + (toOrigin.x - fromPos.x) * k, fromPos.y + (toOrigin.y - fromPos.y) * k);
      const lift = fromLift * (1 - k);
      node.shadows.alpha = t.pieceShadowOpacity + (t.dragShadowOpacity - t.pieceShadowOpacity) * lift;
      node.shadows.position.set(0, rest + (t.dragShadowOffset / s - rest) * lift);
    }, done);
    this.requestFrame();
  }

  private cancelDrag(drag: ActiveDrag) {
    this.finishDragMode(drag);
    const source = drag.source;
    if (source.kind === 'tray') {
      const finish = () => { drag.node.release(); this.tray.setHidden(source.piece, false); this.requestFrame(); };
      const start = this.tray.pieceScreenOrigin(source.piece);
      if (!start) { finish(); return; }
      let last = start;
      this.animateNode(drag, () => ({ origin: (last = this.tray.pieceScreenOrigin(source.piece) ?? last), scale: this.tray.scale }), 220, finish);
    } else {
      const offset = drag.originalOffset!;
      this.animateNode(drag, () => ({ origin: this.board.toScreen(offset), scale: this.board.scale }), 220, () => {
        this.dragLayer.removeChild(drag.node);
        this.board.reattach(drag.node, source.group);
        this.requestFrame();
      });
    }
  }

  private dropDrag(drag: ActiveDrag) {
    // Use exactly the slot the user saw previewed (read before the gap closes).
    const previewIndex = drag.gapIndex ?? this.tray.insertionIndex(drag.finger.x);
    this.finishDragMode(drag);
    const t = this.tuning;
    const source = drag.source;
    const overTray = this.tray.containsScreenPoint(drag.finger);

    if (overTray && drag.pieces.length === 1) {
      if (source.kind === 'tray') { this.cancelDrag(drag); return; }
      // Return a single loose piece to the tray where it was dropped.
      const piece = drag.pieces[0];
      const displayIndex = previewIndex;
      const ok = this.engine.returnToTray(source.group, this.displayIndexToTrayIndex(displayIndex));
      if (!ok) { this.cancelDrag(drag); return; }
      this.session.stateChanged();
      const visible = !this.edgesOnlyFilter || this.engine.geometry.pieces[piece].isBorder;
      this.refreshTray(true, visible ? new Set([piece]) : undefined);
      const origin = visible ? this.tray.pieceScreenOrigin(piece, true) : null;
      const finish = () => { drag.node.release(); if (visible) this.tray.setHidden(piece, false); this.requestFrame(); };
      let last = origin;
      if (origin) this.animateNode(drag, () => ({ origin: (last = this.tray.pieceScreenOrigin(piece, true) ?? last!), scale: this.tray.scale }), 200, finish);
      else this.tweens.add(160, easeOutCubic, (k) => { drag.node.alpha = 1 - k; }, finish);
      return;
    }

    // Commit a board drop.
    const s = this.board.scale;
    const anchor = sub(drag.finger, drag.catchUp);
    let offset = sub(this.board.toWorld(anchor), drag.grab);
    offset = this.engine.clampedOffset(drag.pieces, offset, this.board.table);
    // Never leave pieces hidden behind the tray.
    const bounds = this.engine.geometry.boundsOf(drag.pieces);
    const bottom = this.board.toScreen({ x: 0, y: bounds.y + bounds.height + offset.y }).y;
    const limit = this.tray.visibleTop - 6;
    if (bottom > limit) offset = { x: offset.x, y: offset.y - (bottom - limit) / s };
    const topLimit = this.board.toScreen({ x: 0, y: bounds.y + offset.y }).y;
    if (topLimit < 4) offset = { x: offset.x, y: offset.y + (4 - topLimit) / s };

    const tolerance = snapTolerance(t, s, this.engine.geometry.pieceScale, drag.pieces.length);
    const result = this.engine.drop(source, offset, tolerance);
    if (!result) { this.cancelDrag(drag); return; }
    this.session.stateChanged();
    if (source.kind === 'tray') this.refreshTray(true);

    const snapped = result.kind !== 'placed';
    const duration = snapped ? t.snapAnimationDuration * 1000 : 110;
    this.animateNode(drag, () => ({ origin: this.board.toScreen(result.finalOffset), scale: this.board.scale }), duration, () => {
      this.dragLayer.removeChild(drag.node);
      const glides = this.board.applyDrop(result, drag.node);
      if (snapped) {
        Audio.play(result.kind === 'locked' ? 'lock' : 'connect');
        const group = result.groupID !== null ? this.engine.group(result.groupID) : undefined;
        const lit = result.kind === 'locked' ? result.newlyLocked : (group?.pieces ?? []);
        if (lit.length && lit.length <= 400) {
          const set = this.board.flash(lit, result.finalOffset);
          const peak = prefersReducedMotion() ? 0.1 : 0.17;
          this.tweens.add(280, (x) => x, (k) => set(peak * Math.sin(Math.PI * Math.min(1, k * 1.15)) * (1 - k * 0.3) + 0.0001), () => set(0));
        }
      }
      for (const g of glides) {
        this.board.setPieceDelta(g.pieces, g.delta);
        this.tweens.add(prefersReducedMotion() ? 0 : 140, easeOutCubic, (k) => this.board.setPieceDelta(g.pieces, mul(g.delta, 1 - k)));
      }
      if (result.kind === 'locked') this.emitProgress();
      if (result.completedPuzzle) queueMicrotask(() => this.celebrate());
      this.requestFrame();
    });
  }

  private emitProgress() {
    this.events.onProgress(this.engine.lockedCount, this.engine.pieceCount);
  }

  // MARK: Completion

  private celebrate() {
    if (this.completedShown) return;
    this.completedShown = true;
    const reduce = prefersReducedMotion();
    this.cancelGesture();
    void this.session.flush();
    this.tweens.add(reduce ? 0 : 520, easeInOutCubic, (k) => { this.tray.setHiddenProgress(k); this.layout(); }, () => {
      const from = this.board.transform;
      const to = this.board.cameraFitting(this.board.puzzleRect, 28);
      this.animateCamera(from, to, 900);
      this.tweens.add(reduce ? 0 : 1100, easeInOutCubic, (k) => this.board.showCompleted(k), () => {
        this.requestFrame();
      });
      window.setTimeout(() => { if (!this.destroyed) { Audio.play('complete'); this.events.onCompleted(true); } }, reduce ? 0 : 700);
    });
    this.requestFrame();
  }

  // MARK: Teardown

  destroy() {
    if (this.destroyed) return;
    this.cancelGesture();
    this.tweens.finishAll();
    this.destroyed = true;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.resizeObserver?.disconnect();
    this.unsubscribers.forEach((u) => u());
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('blur', this.onBlur);
    this.session.view = null;
    this.board.destroy();
    this.tray.destroy();
    this.app.destroy({ removeView: true }, { children: true });
  }
}
