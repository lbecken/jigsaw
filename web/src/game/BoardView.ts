// Renders the playing area: puzzle frame, locked pieces and loose groups, under a zoomable
// camera. Rendering is derived entirely from the engine state (the single source of truth).

import { Container, Graphics, Sprite } from 'pixi.js';
import { DropResult, PuzzleEngine } from '../engine/engine';
import { Point, Rect, ViewTransform, isNullRect } from '../engine/geometry';
import { GroupID, PieceID } from '../engine/puzzleGeometry';
import { fitScale, tableBounds } from '../engine/tuning';
import { PuzzleTextures } from '../render/PuzzleTextures';

export interface BoardTheme { board: number; frame: number; frameEdge: number }

interface PieceSprites { image: Sprite; shadow: Sprite }

/** A loose group: all shadows below all pieces, so connected pieces cast no inner shadows. */
export class GroupNode extends Container {
  readonly shadows = new Container();
  readonly piecesLayer = new Container();
  constructor(public groupID: GroupID | null) {
    super();
    this.addChild(this.shadows, this.piecesLayer);
  }
  add(sprites: PieceSprites) {
    this.shadows.addChild(sprites.shadow);
    this.piecesLayer.addChild(sprites.image);
  }
  /** Detaches the (shared, long-lived) piece sprites, then destroys this node. */
  release() {
    this.removeFromParent();
    this.shadows.removeChildren();
    this.piecesLayer.removeChildren();
    this.destroy({ children: true });
  }
}

export class BoardView {
  readonly layer = new Container();
  private readonly frame = new Graphics();
  private readonly lockedLayer = new Container();
  private readonly looseLayer = new Container();
  private readonly completed: Sprite;
  private readonly flashLayer = new Container();
  private readonly sprites: PieceSprites[];
  private readonly nodes = new Map<GroupID, GroupNode>();
  private camera = new ViewTransform(1, 0, 0);
  private frameScale = -1;
  /** Screen rect in which the board is visible (between toolbar and tray). */
  viewport: Rect = { x: 0, y: 0, width: 1, height: 1 };
  /** World rect of the playing area. */
  table: Rect;
  shadowsEnabled = true;
  restShadowOpacity = 0.42;

  constructor(private engine: PuzzleEngine, private textures: PuzzleTextures, private theme: BoardTheme) {
    const g = engine.geometry;
    this.table = g.puzzleRect;
    this.looseLayer.sortableChildren = true;
    this.completed = new Sprite(textures.fullImage);
    this.completed.position.set(0, 0);
    this.completed.width = g.puzzleWidth;
    this.completed.height = g.puzzleHeight;
    this.completed.alpha = 0;
    this.completed.visible = false;
    this.layer.addChild(this.frame, this.lockedLayer, this.looseLayer, this.flashLayer, this.completed);
    this.sprites = g.pieces.map((p) => {
      const t = textures.pieces[p.id];
      const image = new Sprite(t.texture);
      image.position.set(t.frame.x, t.frame.y);
      image.width = t.frame.width;
      image.height = t.frame.height;
      image.roundPixels = false;
      const shadow = new Sprite(t.shadow);
      shadow.position.set(t.shadowFrame.x, t.shadowFrame.y);
      shadow.width = t.shadowFrame.width;
      shadow.height = t.shadowFrame.height;
      return { image, shadow };
    });
    this.syncAll();
  }

  get transform(): ViewTransform { return this.camera; }
  get scale(): number { return this.camera.scale; }

  setTheme(theme: BoardTheme) { this.theme = theme; this.frameScale = -1; this.drawFrame(); }

  setShadows(enabled: boolean, opacity: number) {
    this.shadowsEnabled = enabled;
    this.restShadowOpacity = opacity;
    for (const node of this.nodes.values()) this.styleResting(node);
  }

  // MARK: Camera

  setCamera(t: ViewTransform) {
    this.camera = t;
    this.layer.scale.set(t.scale);
    this.layer.position.set(t.tx, t.ty);
    this.drawFrame();
  }

  toWorld(p: Point): Point { return this.camera.toWorld(p); }
  toScreen(p: Point): Point { return this.camera.toView(p); }

  /** Recomputes the table for the current viewport (call on resize and after drops). */
  updateTable() {
    const g = this.engine.geometry;
    this.table = tableBounds(g.puzzleRect, g.pieceScale, this.viewport.width, this.viewport.height, this.engine.looseBounds());
  }

  get fitZoom(): number { return fitScale(this.table, this.viewport.width, this.viewport.height); }

  zoomLimits(minRelative: number, maxPieceOnScreen: number): { min: number; max: number } {
    const fit = this.fitZoom;
    const min = fit * minRelative;
    const max = Math.max(fit * 1.6, maxPieceOnScreen / this.engine.geometry.pieceScale);
    return { min, max };
  }

  /** Camera that shows `worldRect` centred in the viewport. */
  cameraFitting(worldRect: Rect, padding = 0): ViewTransform {
    const vp = this.viewport;
    const s = Math.min((vp.width - 2 * padding) / worldRect.width, (vp.height - 2 * padding) / worldRect.height);
    return new ViewTransform(s, vp.x + vp.width / 2 - (worldRect.x + worldRect.width / 2) * s, vp.y + vp.height / 2 - (worldRect.y + worldRect.height / 2) * s);
  }

  /**
   * The default view: the puzzle itself fills the board with a slim margin (the surrounding
   * table stays available for loose pieces; pinch out to see all of it).
   */
  fitCamera(): ViewTransform { return this.clampCamera(this.cameraFitting(this.engine.geometry.puzzleRect, 18)); }

  /** The furthest-out view: the whole table, including every loose piece. */
  tableCamera(): ViewTransform { return this.cameraFitting(this.table); }

  /** Keeps the table covering the viewport (or centred when it is smaller). */
  clampCamera(t: ViewTransform, scaleLimits?: { min: number; max: number }): ViewTransform {
    let s = t.scale;
    let tx = t.tx, ty = t.ty;
    if (scaleLimits) {
      const clamped = Math.min(Math.max(s, scaleLimits.min), scaleLimits.max);
      if (clamped !== s) {
        // Keep the viewport centre fixed while clamping scale.
        const cx = this.viewport.x + this.viewport.width / 2, cy = this.viewport.y + this.viewport.height / 2;
        tx = cx - (cx - tx) * (clamped / s);
        ty = cy - (cy - ty) * (clamped / s);
        s = clamped;
      }
    }
    const vp = this.viewport, tb = this.table;
    const w = tb.width * s, h = tb.height * s;
    const left = tb.x * s + tx, top = tb.y * s + ty;
    if (w <= vp.width) tx += vp.x + (vp.width - w) / 2 - left;
    else tx += Math.min(0, vp.x - left) + Math.max(0, vp.x + vp.width - (left + w));
    if (h <= vp.height) ty += vp.y + (vp.height - h) / 2 - top;
    else ty += Math.min(0, vp.y - top) + Math.max(0, vp.y + vp.height - (top + h));
    return new ViewTransform(s, tx, ty);
  }

  private drawFrame() {
    const s = this.camera.scale;
    if (Math.abs(s - this.frameScale) < 1e-6) return;
    this.frameScale = s;
    const g = this.engine.geometry;
    const px = 1 / s; // one screen point in world units
    this.frame.clear();
    if (this.engine.isComplete) return;
    this.frame.rect(-px, -px, g.puzzleWidth + 2 * px, g.puzzleHeight + 2 * px).fill({ color: this.theme.frameEdge, alpha: 0.9 });
    this.frame.rect(0, 0, g.puzzleWidth, g.puzzleHeight).fill({ color: this.theme.frame });
  }

  // MARK: Groups

  /** Rebuilds every node from the engine state. */
  syncAll() {
    for (const node of this.nodes.values()) node.release();
    this.nodes.clear();
    this.lockedLayer.removeChildren();
    this.looseLayer.removeChildren();
    for (const id of this.engine.state.locked) this.lockedLayer.addChild(this.sprites[id].image);
    for (const g of this.engine.groupsByZ()) this.buildNode(g.id);
    this.frameScale = -1;
    this.drawFrame();
  }

  private buildNode(id: GroupID): GroupNode {
    const group = this.engine.group(id)!;
    const node = new GroupNode(id);
    for (const p of group.pieces) node.add(this.sprites[p]);
    node.position.set(group.offset.x, group.offset.y);
    node.zIndex = group.z;
    this.styleResting(node);
    this.nodes.set(id, node);
    this.looseLayer.addChild(node);
    return node;
  }

  styleResting(node: GroupNode) {
    const ps = this.engine.geometry.pieceScale;
    node.shadows.visible = this.shadowsEnabled;
    node.shadows.alpha = this.restShadowOpacity;
    node.shadows.position.set(0, ps * 0.018);
    node.scale.set(1);
  }

  node(id: GroupID): GroupNode | undefined { return this.nodes.get(id); }

  /** Removes a group's node from the board so the drag layer can own it. */
  detach(id: GroupID): GroupNode | undefined {
    const node = this.nodes.get(id);
    if (!node) return undefined;
    this.nodes.delete(id);
    node.parent?.removeChild(node);
    return node;
  }

  /** Creates a temporary node for a tray piece being dragged. */
  makeTrayNode(piece: PieceID): GroupNode {
    const node = new GroupNode(null);
    node.add(this.sprites[piece]);
    return node;
  }

  /** Puts a node back on the board at its group's committed position (cancelled drag). */
  reattach(node: GroupNode, id: GroupID) {
    const group = this.engine.group(id);
    if (!group) { node.release(); return; }
    node.groupID = id;
    node.position.set(group.offset.x, group.offset.y);
    node.zIndex = group.z;
    this.styleResting(node);
    this.nodes.set(id, node);
    this.looseLayer.addChild(node);
  }

  /**
   * Updates rendering after an engine drop. `dragNode` is the node that was dragged (already
   * removed from the board); its sprites are re-homed. Returns stationary groups that moved
   * slightly to merge, as (pieces, delta = previous − final offset), so they can glide in.
   */
  applyDrop(result: DropResult, dragNode: GroupNode): { pieces: readonly PieceID[]; delta: Point }[] {
    const adjustments: { pieces: readonly PieceID[]; delta: Point }[] = [];
    const removeNode = (id: GroupID) => {
      const n = this.nodes.get(id);
      if (!n) return;
      this.nodes.delete(id);
      n.parent?.removeChild(n);
      if (n !== dragNode) n.release();
    };

    for (const [gid, from] of result.absorbedGroups) {
      const dx = from.x - result.finalOffset.x, dy = from.y - result.finalOffset.y;
      if (dx !== 0 || dy !== 0) {
        const pieces = this.nodes.get(gid) ? this.engine.geometry.pieces.filter((pc) => this.sprites[pc.id].image.parent === this.nodes.get(gid)!.piecesLayer).map((pc) => pc.id) : [];
        if (pieces.length) adjustments.push({ pieces, delta: { x: dx, y: dy } });
      }
    }

    if (result.kind === 'locked') {
      for (const id of result.removedGroups) removeNode(id);
      for (const p of result.newlyLocked) {
        const sp = this.sprites[p];
        sp.shadow.parent?.removeChild(sp.shadow);
        this.lockedLayer.addChild(sp.image);
      }
      dragNode.release();
      if (this.engine.isComplete) { this.frameScale = -1; this.drawFrame(); }
      return adjustments;
    }

    const id = result.groupID!;
    const group = this.engine.group(id)!;
    let survivor = this.nodes.get(id);
    if (!survivor) {
      // The dragged node survives (a new group, or the dragged group absorbed others).
      survivor = dragNode;
      survivor.groupID = id;
      survivor.parent?.removeChild(survivor);
      this.nodes.set(id, survivor);
      this.looseLayer.addChild(survivor);
    }
    for (const p of group.pieces) {
      const sp = this.sprites[p];
      if (sp.image.parent !== survivor.piecesLayer) survivor.add(sp);
    }
    for (const gid of result.removedGroups) if (gid !== id) removeNode(gid);
    if (dragNode !== survivor) dragNode.release();
    survivor.position.set(group.offset.x, group.offset.y);
    survivor.zIndex = group.z;
    this.styleResting(survivor);
    return adjustments;
  }

  /** Temporarily displaces pieces from their solved position inside their node (for glides). */
  setPieceDelta(pieces: readonly PieceID[], delta: Point) {
    const t = this.textures.pieces;
    for (const p of pieces) {
      const sp = this.sprites[p];
      sp.image.position.set(t[p].frame.x + delta.x, t[p].frame.y + delta.y);
      sp.shadow.position.set(t[p].shadowFrame.x + delta.x, t[p].shadowFrame.y + delta.y);
    }
  }

  /** Brings a stationary group's node in front (used when merging animations finish). */
  refreshNode(id: GroupID) {
    const node = this.nodes.get(id);
    const group = this.engine.group(id);
    if (!node || !group) return;
    node.position.set(group.offset.x, group.offset.y);
    node.zIndex = group.z;
  }

  /**
   * A soft additive glint over freshly connected pieces (the visual half of the "click").
   * Returns a function that sets its strength (0 removes it).
   */
  flash(pieces: readonly PieceID[], offset: Point): (strength: number) => void {
    const glints = pieces.map((p) => {
      const t = this.textures.pieces[p];
      const g = new Sprite(t.texture);
      g.position.set(t.frame.x + offset.x, t.frame.y + offset.y);
      g.width = t.frame.width;
      g.height = t.frame.height;
      g.blendMode = 'add';
      g.alpha = 0;
      this.flashLayer.addChild(g);
      return g;
    });
    return (strength: number) => {
      if (strength <= 0) { for (const g of glints) g.destroy(); glints.length = 0; return; }
      for (const g of glints) g.alpha = strength;
    };
  }

  // MARK: Completion

  showCompleted(progress: number) {
    this.completed.visible = progress > 0;
    this.completed.alpha = progress;
    this.lockedLayer.alpha = 1;
    this.frame.visible = progress < 1;
  }

  get puzzleRect(): Rect { return this.engine.geometry.puzzleRect; }

  /** World bounds of everything that should be visible (puzzle + loose pieces). */
  contentBounds(): Rect {
    const loose = this.engine.looseBounds();
    const p = this.engine.geometry.puzzleRect;
    return isNullRect(loose) ? p : {
      x: Math.min(p.x, loose.x), y: Math.min(p.y, loose.y),
      width: Math.max(p.x + p.width, loose.x + loose.width) - Math.min(p.x, loose.x),
      height: Math.max(p.y + p.height, loose.y + loose.height) - Math.min(p.y, loose.y),
    };
  }

  destroy() {
    this.layer.destroy({ children: true });
  }
}
