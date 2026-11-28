// The bottom piece tray: a horizontally scrolling strip of real piece shapes.
//
// Scrolling is implemented here (not by the browser) so that scroll-vs-drag arbitration is
// fully under our control, with iOS-like physics: 1:1 tracking, momentum with exponential
// deceleration, rubber-banding at the ends and a damped spring back. Items keep their order;
// removals and insertions glide neighbours into place without moving the scroll position.

import { Container, Graphics, Sprite } from 'pixi.js';
import { Point } from '../engine/geometry';
import { PieceID, PuzzleGeometry } from '../engine/puzzleGeometry';
import { PuzzleTextures } from '../render/PuzzleTextures';

interface TrayItem {
  piece: PieceID;
  node: Container;
  /** Slot width including spacing (pt). */
  width: number;
  /** Animated and target slot left edge, in content coordinates (pt). */
  x: number;
  targetX: number;
  hidden: boolean;
}

const RUBBER = 0.55;

export class TrayView {
  readonly layer = new Container();
  private readonly background = new Graphics();
  private readonly content = new Container();
  private readonly mask = new Graphics();
  private items: TrayItem[] = [];
  private byPiece = new Map<PieceID, TrayItem>();

  /** Screen geometry. */
  top = 0;
  width = 0;
  height = 0;        // visible strip height (without safe area)
  bottomInset = 0;
  /** Points per world unit for tray pieces. */
  scale = 1;
  spacing = 10;
  private padding = 18;

  // Scrolling state
  scrollX = 0;
  private velocity = 0;          // pt/ms
  private tracking: { startX: number; startScroll: number; samples: { x: number; t: number }[] } | null = null;
  private gap: { index: number; width: number } | null = null;
  /** Vertical slide used to hide the tray when the puzzle is complete (0…1). */
  hiddenProgress = 0;
  decelerationRate = 0.998;

  constructor(private geometry: PuzzleGeometry, private textures: PuzzleTextures) {
    this.content.mask = this.mask;
    this.layer.addChild(this.background, this.mask, this.content);
  }

  setTheme(trayColor: string, dark: boolean) {
    this.trayColor = trayColor;
    this.dark = dark;
    this.drawBackground();
  }
  private trayColor = 'rgba(250,248,244,0.86)';
  private dark = false;

  layout(screenWidth: number, screenHeight: number, trayHeight: number, bottomInset: number, pieceSize: number, spacing: number) {
    this.width = screenWidth;
    this.height = trayHeight;
    this.bottomInset = bottomInset;
    this.top = screenHeight - trayHeight - bottomInset;
    const newScale = pieceSize / this.geometry.pieceScale;
    const scaleChanged = Math.abs(newScale - this.scale) > 1e-9 || spacing !== this.spacing;
    this.scale = newScale;
    this.spacing = spacing;
    this.padding = Math.max(16, spacing * 1.5);
    this.drawBackground();
    if (scaleChanged) {
      for (const item of this.items) {
        item.width = this.slotWidth(item.piece);
        item.node.scale.set(this.scale);
      }
    }
    this.relayout(true);
    this.applyPositions();
  }

  private drawBackground() {
    const y = this.top + this.hiddenProgress * (this.height + this.bottomInset + 8);
    const h = this.height + this.bottomInset;
    this.background.clear();
    const [r, g, b, a] = parseRGBA(this.trayColor);
    this.background.rect(0, y, this.width, h + 2).fill({ color: (r << 16) | (g << 8) | b, alpha: a });
    this.background.rect(0, y, this.width, 1).fill({ color: this.dark ? 0xffffff : 0x000000, alpha: this.dark ? 0.08 : 0.07 });
    this.mask.clear();
    this.mask.rect(0, y + 1, this.width, h).fill({ color: 0xffffff });
  }

  get visibleTop(): number { return this.top + this.hiddenProgress * (this.height + this.bottomInset + 8); }

  containsScreenPoint(p: Point): boolean { return this.hiddenProgress < 0.5 && p.y >= this.top; }

  private slotWidth(piece: PieceID): number {
    return this.geometry.pieces[piece].bounds.width * this.scale + this.spacing;
  }

  private makeNode(piece: PieceID): Container {
    const t = this.textures.pieces[piece];
    const node = new Container();
    const shadow = new Sprite(t.shadow);
    shadow.position.set(t.shadowFrame.x, t.shadowFrame.y + this.geometry.pieceScale * 0.02);
    shadow.width = t.shadowFrame.width;
    shadow.height = t.shadowFrame.height;
    shadow.alpha = 0.32;
    const image = new Sprite(t.texture);
    image.position.set(t.frame.x, t.frame.y);
    image.width = t.frame.width;
    image.height = t.frame.height;
    node.addChild(shadow, image);
    node.scale.set(this.scale);
    return node;
  }

  /**
   * Sets the displayed pieces (in order). Existing items keep their animated positions, so
   * removals and insertions glide. New items appear in place (optionally hidden).
   */
  setPieces(pieces: readonly PieceID[], options: { hidden?: ReadonlySet<PieceID>; animate?: boolean } = {}) {
    const next: TrayItem[] = [];
    const keep = new Set(pieces);
    for (const item of this.items) {
      if (!keep.has(item.piece)) { item.node.destroy({ children: true }); this.byPiece.delete(item.piece); }
    }
    for (const piece of pieces) {
      let item = this.byPiece.get(piece);
      if (!item) {
        item = { piece, node: this.makeNode(piece), width: this.slotWidth(piece), x: NaN, targetX: 0, hidden: false };
        this.byPiece.set(piece, item);
        this.content.addChild(item.node);
      }
      item.hidden = options.hidden?.has(piece) ?? item.hidden;
      next.push(item);
    }
    this.items = next;
    this.relayout(!options.animate);
    this.applyPositions();
  }

  get pieces(): PieceID[] { return this.items.map((i) => i.piece); }
  get count(): number { return this.items.length; }

  setHidden(piece: PieceID, hidden: boolean) {
    const item = this.byPiece.get(piece);
    if (!item) return;
    item.hidden = hidden;
    this.applyPositions(); // position before it becomes visible (no one-frame blink)
  }

  /** Opens (or closes with null) a gap at a display index to preview where a piece will land. */
  setGap(gap: { index: number; width: number } | null) {
    if (gap?.index === this.gap?.index && gap?.width === this.gap?.width) return;
    this.gap = gap;
    this.relayout(false);
  }

  private relayout(snap: boolean) {
    let x = this.padding;
    this.items.forEach((item, i) => {
      if (this.gap && this.gap.index === i) x += this.gap.width;
      item.targetX = x;
      if (snap || Number.isNaN(item.x)) item.x = x;
      x += item.width;
    });
    this.contentWidth = x + this.padding + (this.gap && this.gap.index >= this.items.length ? this.gap.width : 0);
  }
  private contentWidth = 0;

  get maxScroll(): number { return Math.max(0, this.contentWidth - this.width); }

  /** Screen point where the piece's solved-space origin maps for a slot. */
  private nodeOrigin(item: TrayItem, x = item.x): Point {
    const b = this.geometry.pieces[item.piece].bounds;
    const cell = this.geometry.pieces[item.piece].cellRect;
    const centerY = this.visibleTop + this.height / 2;
    return {
      x: x - this.scrollX + this.spacing / 2 - b.x * this.scale,
      y: centerY - (cell.y + cell.height / 2) * this.scale,
    };
  }

  /** Screen transform of a tray piece: screen = origin + world × scale. */
  pieceScreenOrigin(piece: PieceID, useTarget = false): Point | null {
    const item = this.byPiece.get(piece);
    return item ? this.nodeOrigin(item, useTarget ? item.targetX : item.x) : null;
  }

  private applyPositions() {
    const left = this.scrollX - 200, right = this.scrollX + this.width + 200;
    for (const item of this.items) {
      const visible = !item.hidden && item.x + item.width > left && item.x < right;
      item.node.visible = visible;
      if (visible) {
        const o = this.nodeOrigin(item);
        item.node.position.set(o.x, o.y);
      }
    }
  }

  /** Topmost tray piece under a screen point, using the real outline (with tolerance in pt). */
  hitTest(p: Point, tolerance: number): PieceID | null {
    if (!this.containsScreenPoint(p)) return null;
    let best: PieceID | null = null;
    let bestDistance = Infinity;
    for (const item of this.items) {
      if (item.hidden) continue;
      const o = this.nodeOrigin(item);
      const local = { x: (p.x - o.x) / this.scale, y: (p.y - o.y) / this.scale };
      const piece = this.geometry.pieces[item.piece];
      const tol = tolerance / this.scale;
      const b = piece.bounds;
      if (local.x < b.x - tol || local.x > b.x + b.width + tol || local.y < b.y - tol || local.y > b.y + b.height + tol) continue;
      const hit = this.geometry.hitTest(local, [item.piece], tol);
      if (hit !== null) {
        const d = Math.hypot(local.x - (piece.cellRect.x + piece.cellRect.width / 2), local.y - (piece.cellRect.y + piece.cellRect.height / 2));
        if (d < bestDistance) { best = hit; bestDistance = d; }
      }
    }
    return best;
  }

  /** Display index at which a piece dropped at screen x would be inserted. */
  insertionIndex(screenX: number): number {
    const x = screenX + this.scrollX;
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      if (x < item.targetX + item.width / 2) return i;
    }
    return this.items.length;
  }

  slotWidthFor(piece: PieceID): number { return this.slotWidth(piece); }

  /** Screen origin for a piece that will be inserted at `index` (with the gap open). */
  insertionScreenOrigin(piece: PieceID, index: number): Point {
    let x = this.padding;
    for (let i = 0; i < Math.min(index, this.items.length); i++) x += this.items[i].width;
    const fake: TrayItem = { piece, node: this.content, width: this.slotWidth(piece), x, targetX: x, hidden: false };
    return this.nodeOrigin(fake, x);
  }

  /** First fully visible piece (for restoring the scroll position later). */
  firstVisiblePiece(): PieceID | undefined {
    return this.items.find((i) => i.x + i.width > this.scrollX)?.piece;
  }

  scrollToPiece(piece: PieceID | undefined) {
    const item = piece === undefined ? undefined : this.byPiece.get(piece);
    this.scrollX = item ? Math.min(Math.max(0, item.targetX - this.padding), this.maxScroll) : 0;
    this.applyPositions();
  }

  /** Keeps a piece's slot on screen (e.g. after it was returned). */
  ensureVisible(piece: PieceID) {
    const item = this.byPiece.get(piece);
    if (!item) return;
    if (item.targetX < this.scrollX) { this.velocity = 0; this.scrollX = Math.max(0, item.targetX - this.padding); }
    else if (item.targetX + item.width > this.scrollX + this.width) this.scrollX = Math.min(this.maxScroll, item.targetX + item.width - this.width + this.padding);
  }

  // MARK: Scroll physics

  get isTracking(): boolean { return this.tracking !== null; }
  get isMoving(): boolean { return this.velocity !== 0 || this.scrollX < 0 || this.scrollX > this.maxScroll; }

  stopMomentum() { this.velocity = 0; }

  beginScroll(x: number, t: number) {
    this.velocity = 0;
    // Continue from the current (possibly rubber-banded) position without a jump.
    this.tracking = { startX: x, startScroll: this.unrubber(this.scrollX), samples: [{ x, t }] };
  }

  moveScroll(x: number, t: number) {
    if (!this.tracking) return;
    const raw = this.tracking.startScroll - (x - this.tracking.startX);
    this.scrollX = this.rubber(raw);
    const s = this.tracking.samples;
    s.push({ x, t });
    while (s.length > 2 && t - s[0].t > 100) s.shift();
    this.applyPositions();
  }

  endScroll(t: number) {
    if (!this.tracking) return;
    const s = this.tracking.samples;
    this.tracking = null;
    const first = s.find((p) => t - p.t <= 100) ?? s[0];
    const last = s[s.length - 1];
    const dt = Math.max(1, last.t - first.t);
    // Ignore a stale flick: finger stopped before lifting.
    this.velocity = t - last.t > 60 ? 0 : -(last.x - first.x) / dt;
    if (Math.abs(this.velocity) > 6) this.velocity = Math.sign(this.velocity) * 6;
  }

  private rubber(raw: number): number {
    const max = this.maxScroll;
    const dim = Math.max(1, this.width);
    if (raw < 0) { const d = -raw; return -(1 - 1 / ((d * RUBBER) / dim + 1)) * dim; }
    if (raw > max) { const d = raw - max; return max + (1 - 1 / ((d * RUBBER) / dim + 1)) * dim; }
    return raw;
  }

  private unrubber(shown: number): number {
    const max = this.maxScroll;
    const dim = Math.max(1, this.width);
    const inv = (o: number) => { const f = Math.min(0.999, o / dim); return (dim * (1 / (1 - f) - 1)) / RUBBER; };
    if (shown < 0) return -inv(-shown);
    if (shown > max) return max + inv(shown - max);
    return shown;
  }

  /** Advances animations; returns true while anything is still moving. */
  update(dt: number): boolean {
    let active = false;
    // Slot glide.
    const k = 1 - Math.exp(-dt / 120);
    for (const item of this.items) {
      const d = item.targetX - item.x;
      if (Math.abs(d) > 0.25) { item.x += d * k; active = true; } else item.x = item.targetX;
    }
    if (!this.tracking) {
      const max = this.maxScroll;
      if (this.velocity !== 0) {
        this.scrollX += this.velocity * dt;
        const outside = this.scrollX < 0 || this.scrollX > max;
        this.velocity *= Math.pow(outside ? 0.9 : this.decelerationRate, dt);
        if (Math.abs(this.velocity) < 0.01) this.velocity = 0;
        active = true;
      }
      if (this.velocity === 0 || Math.abs(this.velocity) < 0.3) {
        const target = Math.min(Math.max(this.scrollX, 0), max);
        if (Math.abs(target - this.scrollX) > 0.3) {
          if (target !== this.scrollX && (this.scrollX < 0 || this.scrollX > max)) this.velocity = 0;
          this.scrollX += (target - this.scrollX) * (1 - Math.exp(-dt / 90));
          active = true;
        } else if (this.velocity === 0) this.scrollX = target;
      }
    }
    this.applyPositions();
    return active || this.tracking !== null;
  }

  setHiddenProgress(p: number) {
    this.hiddenProgress = p;
    this.drawBackground();
    this.applyPositions();
  }

  destroy() {
    this.layer.destroy({ children: true });
  }
}

function parseRGBA(css: string): [number, number, number, number] {
  const m = css.match(/rgba?\(([^)]+)\)/);
  if (!m) return [250, 248, 244, 1];
  const parts = m[1].split(',').map((v) => parseFloat(v.trim()));
  return [parts[0] | 0, parts[1] | 0, parts[2] | 0, parts[3] ?? 1];
}
