import { Rect, insetRect, isNullRect, unionRect } from './geometry';
import { SnapTolerance } from './engine';

/**
 * Central gameplay "feel" parameters. Every subjective interaction constant lives here, so the
 * feel can be refined after testing on a real iPad without touching gameplay logic. Open the
 * app with `?tuning` to adjust them live (Settings → Tuning). Distances are CSS pixels (points)
 * unless noted.
 */
export interface GameplayTuning {
  // Tray gesture arbitration
  /** Finger travel (pt) before a tray touch is classified as scroll or drag. */
  trayDragActivationDistance: number;
  /** Weight of the upward component: drag when up × upwardDragBias > |dx| × horizontalScrollBias. */
  upwardDragBias: number;
  /** Weight of the horizontal component. 0.65 → drags start up to ~57° from vertical. */
  horizontalScrollBias: number;
  /** Holding a tray piece still this long (s) lifts it for dragging in any direction. 0 disables. */
  trayHoldToLiftDelay: number;
  /** Tray scroll deceleration per millisecond (iOS "normal" is 0.998). */
  trayDecelerationRate: number;

  // Board interaction
  /** Extra distance (pt) around a piece outline that still counts as touching it. */
  boardHitTolerance: number;
  /** A pinch that starts before the dragged piece moved this far (pt) cancels the drag and zooms. */
  pinchCancelsDragDistance: number;
  /** Distance (pt) from the board edge where a dragged piece auto-scrolls a zoomed board. */
  edgeAutoScrollMargin: number;
  /** Maximum auto-scroll speed (pt/s). */
  edgeAutoScrollSpeed: number;
  /** Board pan inertia deceleration per millisecond. */
  boardDecelerationRate: number;

  // Snapping
  /** Lock-in-place tolerance as a fraction of the piece size. */
  lockToleranceFraction: number;
  /** Piece-to-piece connection tolerance as a fraction of the piece size. */
  connectToleranceFraction: number;
  /** Multiplier for both tolerances when dragging a group of 2+ pieces. */
  groupToleranceMultiplier: number;
  /** Minimum on-screen snap distance (pt): comfortable when zoomed out. */
  minSnapDistance: number;
  /** Maximum on-screen snap distance (pt): intentional when zoomed in. */
  maxSnapDistance: number;
  /** Hard cap as a fraction of the piece size, regardless of zoom (never "solves itself"). */
  maxSnapFractionOfPiece: number;
  /** Duration (s) of the magnetic snap animation. */
  snapAnimationDuration: number;

  // Tray appearance
  /** On-screen size (pt) of one puzzle cell in the tray (tabs extend beyond it). */
  trayPieceSize: number;
  /** Gap (pt) between tray pieces. */
  trayPieceSpacing: number;
  /** Tray height (pt), excluding the bottom safe area. */
  trayHeight: number;

  // Depth & motion
  /** Opacity of the resting shadow under loose pieces (0…1). */
  pieceShadowOpacity: number;
  /** Opacity of the shadow while a piece is held. */
  dragShadowOpacity: number;
  /** Shadow drop (pt) while dragging, conveying lift. */
  dragShadowOffset: number;
  /** Scale while held (1 = none). */
  dragLiftScale: number;
  /** Time constant (s) of the smooth scale change between tray size and board size. */
  dragScaleTransitionDuration: number;

  // Zoom
  /** Minimum zoom relative to fitting the whole table (puzzle + space for loose pieces). */
  minZoomRelativeToFit: number;
  /** Maximum zoom as the on-screen size (pt) of one piece. */
  maxPieceSizeOnScreen: number;

  // Sound
  /** Click volume (0…1). */
  soundVolume: number;
}

export const DEFAULT_TUNING: Readonly<GameplayTuning> = Object.freeze({
  trayDragActivationDistance: 7,
  upwardDragBias: 1.0,
  horizontalScrollBias: 0.65,
  trayHoldToLiftDelay: 0.38,
  trayDecelerationRate: 0.998,

  boardHitTolerance: 10,
  pinchCancelsDragDistance: 28,
  edgeAutoScrollMargin: 44,
  edgeAutoScrollSpeed: 700,
  boardDecelerationRate: 0.995,

  lockToleranceFraction: 0.22,
  connectToleranceFraction: 0.20,
  groupToleranceMultiplier: 1.15,
  minSnapDistance: 14,
  maxSnapDistance: 46,
  maxSnapFractionOfPiece: 0.42,
  snapAnimationDuration: 0.13,

  trayPieceSize: 76,
  trayPieceSpacing: 18,
  trayHeight: 128,

  pieceShadowOpacity: 0.42,
  dragShadowOpacity: 0.62,
  dragShadowOffset: 7,
  dragLiftScale: 1.04,
  dragScaleTransitionDuration: 0.09,

  minZoomRelativeToFit: 1.0,
  maxPieceSizeOnScreen: 260,

  soundVolume: 0.85,
});

/** Snap tolerances in world units for the current zoom (CSS px per world unit). */
export function snapTolerance(t: GameplayTuning, zoomScale: number, pieceScale: number, movingPieceCount: number): SnapTolerance {
  if (!(zoomScale > 0 && pieceScale > 0)) throw new Error('scales must be positive');
  const multiplier = movingPieceCount > 1 ? t.groupToleranceMultiplier : 1;
  const tolerance = (fraction: number) => {
    const world = pieceScale * fraction * multiplier;
    const onScreen = Math.min(Math.max(world * zoomScale, t.minSnapDistance), t.maxSnapDistance);
    return Math.min(onScreen / zoomScale, pieceScale * t.maxSnapFractionOfPiece);
  };
  return { lock: tolerance(t.lockToleranceFraction), connect: tolerance(t.connectToleranceFraction) };
}

export type TrayGestureClass = 'drag' | 'scroll';

/** Classifies a tray touch that moved (dx, dy); null while below the activation distance. */
export function classifyTrayMovement(t: GameplayTuning, dx: number, dy: number): TrayGestureClass | null {
  if (Math.sqrt(dx * dx + dy * dy) < t.trayDragActivationDistance) return null;
  return -dy * t.upwardDragBias > Math.abs(dx) * t.horizontalScrollBias ? 'drag' : 'scroll';
}

/**
 * The playing area ("table") around the puzzle: the puzzle plus a margin, widened to the
 * viewport's aspect ratio so the whole visible board is usable at fit zoom, and grown to
 * include every loose group so pieces can never become unreachable (e.g. after rotation).
 */
export function tableBounds(puzzleRect: Rect, pieceScale: number, viewportWidth: number, viewportHeight: number,
                            looseBounds: Rect, marginFraction = 0.07, minimumMarginPieces = 0.9): Rect {
  const margin = Math.max(pieceScale * minimumMarginPieces, Math.max(puzzleRect.width, puzzleRect.height) * marginFraction);
  let table = insetRect(puzzleRect, -margin, -margin);
  if (viewportWidth > 0 && viewportHeight > 0) {
    const va = viewportWidth / viewportHeight;
    const ta = table.width / table.height;
    if (ta < va) {
      const w = table.height * va;
      table = insetRect(table, -(w - table.width) / 2, 0);
    } else {
      const h = table.width / va;
      table = insetRect(table, 0, -(h - table.height) / 2);
    }
  }
  if (!isNullRect(looseBounds) && looseBounds.width > 0 && looseBounds.height > 0) {
    table = unionRect(table, insetRect(looseBounds, -pieceScale * 0.1, -pieceScale * 0.1));
  }
  return table;
}

/** Zoom (CSS px per world unit) that fits `table` inside the viewport. */
export function fitScale(table: Rect, viewportWidth: number, viewportHeight: number): number {
  if (table.width <= 0 || table.height <= 0 || viewportWidth <= 0 || viewportHeight <= 0) return 1;
  return Math.min(viewportWidth / table.width, viewportHeight / table.height);
}
