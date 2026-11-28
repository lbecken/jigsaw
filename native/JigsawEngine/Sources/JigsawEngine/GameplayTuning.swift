import Foundation

/// Central gameplay "feel" parameters.
///
/// Every subjective interaction constant lives here so it can be tuned after testing on a real
/// iPad without touching gameplay logic. Debug builds expose these values live in the in-game
/// tuning panel (toolbar menu → Tuning). Distances are in screen points unless noted.
public struct GameplayTuning: Codable, Equatable, Sendable {

    // MARK: Tray gesture arbitration

    /// Finger travel (pt) before a touch on a tray piece is classified as scroll or drag.
    /// Smaller feels more immediate; too small misclassifies shaky horizontal scrolls.
    public var trayDragActivationDistance: Double = 7
    /// Weight of the upward component when classifying. A touch becomes a piece drag when
    /// `upward × upwardDragBias > horizontal × horizontalScrollBias`.
    public var upwardDragBias: Double = 1.0
    /// Weight of the horizontal component. 0.65 means a drag starts for movement up to ~57°
    /// away from straight up; larger values favour scrolling.
    public var horizontalScrollBias: Double = 0.65
    /// Holding a tray piece still for this long (s) lifts it so it can be dragged in any
    /// direction (including sideways). 0 disables hold-to-lift.
    public var trayHoldToLiftDelay: Double = 0.38

    // MARK: Board interaction

    /// Extra distance (pt) around a piece outline that still counts as touching the piece.
    public var boardHitTolerance: Double = 10
    /// A two-finger pinch that starts before the dragged piece has moved this far (pt)
    /// cancels the drag and zooms instead. After that, the drag wins and pinches are ignored.
    public var pinchCancelsDragDistance: Double = 28
    /// Distance (pt) from the board edge at which a dragged piece auto-scrolls a zoomed board.
    public var edgeAutoScrollMargin: Double = 44
    /// Maximum auto-scroll speed (pt/s).
    public var edgeAutoScrollSpeed: Double = 700

    // MARK: Snapping

    /// Lock-in-place tolerance as a fraction of the piece size (shorter cell side).
    public var lockToleranceFraction: Double = 0.22
    /// Piece-to-piece connection tolerance as a fraction of the piece size.
    public var connectToleranceFraction: Double = 0.20
    /// Multiplier applied to both tolerances when dragging a group of two or more pieces
    /// (larger groups are harder to position precisely with a finger).
    public var groupToleranceMultiplier: Double = 1.15
    /// Minimum snap distance on screen (pt) — keeps snapping comfortable when zoomed out.
    public var minSnapDistance: Double = 14
    /// Maximum snap distance on screen (pt) — keeps snapping intentional when zoomed in.
    public var maxSnapDistance: Double = 46
    /// Hard cap as a fraction of the piece size, so snapping never jumps further than this
    /// regardless of zoom (prevents the game from "solving itself").
    public var maxSnapFractionOfPiece: Double = 0.42
    /// Duration (s) of the magnetic snap animation.
    public var snapAnimationDuration: Double = 0.13

    // MARK: Tray appearance

    /// On-screen size (pt) of one puzzle cell in the tray (tabs extend beyond this).
    public var trayPieceSize: Double = 76
    /// Horizontal gap (pt) between tray pieces.
    public var trayPieceSpacing: Double = 18
    /// Height (pt) of the tray, excluding the bottom safe area.
    public var trayHeight: Double = 128

    // MARK: Depth & motion

    /// Opacity of the resting shadow under loose pieces (0…1).
    public var pieceShadowOpacity: Double = 0.42
    /// Opacity of the shadow while a piece is lifted by a finger.
    public var dragShadowOpacity: Double = 0.62
    /// How far (pt) the shadow drops while dragging, giving a sense of lift.
    public var dragShadowOffset: Double = 7
    /// Scale applied while a piece is held (1 = none).
    public var dragLiftScale: Double = 1.04
    /// Time constant (s) of the smooth scale change between tray size and board size.
    public var dragScaleTransitionDuration: Double = 0.09

    // MARK: Zoom

    /// Minimum zoom relative to the fit-to-screen zoom.
    public var minZoomRelativeToFit: Double = 1.0
    /// Maximum zoom expressed as the on-screen size (pt) of one piece.
    public var maxPieceSizeOnScreen: Double = 260

    // MARK: Sound

    /// Playback volume of the click (0…1), multiplied by the system volume.
    public var soundVolume: Double = 0.85

    public init() {}

    public static let `default` = GameplayTuning()

    /// Snap tolerances in world units for the current zoom (points per world unit).
    public func snapTolerance(zoomScale: CGFloat, pieceScale: CGFloat, movingPieceCount: Int) -> SnapTolerance {
        precondition(zoomScale > 0 && pieceScale > 0)
        let multiplier = movingPieceCount > 1 ? CGFloat(groupToleranceMultiplier) : 1
        func tolerance(_ fraction: Double) -> CGFloat {
            let world = pieceScale * CGFloat(fraction) * multiplier
            let onScreen = min(max(world * zoomScale, CGFloat(minSnapDistance)), CGFloat(maxSnapDistance))
            return min(onScreen / zoomScale, pieceScale * CGFloat(maxSnapFractionOfPiece))
        }
        return SnapTolerance(lock: tolerance(lockToleranceFraction), connect: tolerance(connectToleranceFraction))
    }

    /// Decides whether a tray touch that has moved by (dx, dy) points should become a drag.
    /// Returns nil while the movement is still below the activation distance.
    public func classifyTrayMovement(dx: Double, dy: Double) -> TrayGestureClass? {
        guard (dx * dx + dy * dy).squareRoot() >= trayDragActivationDistance else { return nil }
        let upward = -dy
        return upward * upwardDragBias > abs(dx) * horizontalScrollBias ? .dragPiece : .scroll
    }
}

public enum TrayGestureClass: Equatable, Sendable {
    case dragPiece
    case scroll
}

/// Computes the playing-area ("table") rectangle around the puzzle.
///
/// The table is the solved puzzle plus a margin, widened to the viewport's aspect ratio so
/// that at fit-to-screen zoom the whole visible board is usable for loose pieces, and grown to
/// include every loose group so pieces can never end up outside the reachable area (for
/// example after rotating the iPad).
public enum TableLayout {
    public static func tableBounds(puzzleRect: CGRect, pieceScale: CGFloat, viewportSize: CGSize,
                                   looseBounds: CGRect, marginFraction: CGFloat = 0.07,
                                   minimumMarginPieces: CGFloat = 0.9) -> CGRect {
        let margin = max(pieceScale * minimumMarginPieces, max(puzzleRect.width, puzzleRect.height) * marginFraction)
        var table = puzzleRect.insetBy(dx: -margin, dy: -margin)
        if viewportSize.width > 0, viewportSize.height > 0 {
            let viewportAspect = viewportSize.width / viewportSize.height
            let tableAspect = table.width / table.height
            if tableAspect < viewportAspect {
                let width = table.height * viewportAspect
                table = table.insetBy(dx: -(width - table.width) / 2, dy: 0)
            } else {
                let height = table.width / viewportAspect
                table = table.insetBy(dx: 0, dy: -(height - table.height) / 2)
            }
        }
        if !looseBounds.isNull, !looseBounds.isEmpty {
            table = table.union(looseBounds.insetBy(dx: -pieceScale * 0.1, dy: -pieceScale * 0.1))
        }
        return table
    }

    /// Zoom (points per world unit) that fits `table` inside `viewport`.
    public static func fitScale(table: CGRect, viewport: CGSize) -> CGFloat {
        guard table.width > 0, table.height > 0, viewport.width > 0, viewport.height > 0 else { return 1 }
        return min(viewport.width / table.width, viewport.height / table.height)
    }
}
