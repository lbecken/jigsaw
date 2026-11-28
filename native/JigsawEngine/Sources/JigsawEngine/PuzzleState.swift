import Foundation

/// A set of connected pieces that move together.
///
/// Because rotation is disabled, every piece in a group shares a single translation
/// (`offset`) from its solved position: a piece's current world position is
/// `piece.cellRect.origin + offset`. Two neighbouring pieces are perfectly aligned exactly
/// when their groups have the same offset, so relative alignment never drifts.
public struct PieceGroup: Equatable, Sendable {
    public let id: GroupID
    /// Member pieces, sorted ascending.
    public internal(set) var pieces: [PieceID]
    /// Translation from the solved position, in world units.
    public internal(set) var offset: CGPoint
    /// Drawing order among loose groups (higher draws on top).
    public internal(set) var z: Int

    public init(id: GroupID, pieces: [PieceID], offset: CGPoint, z: Int) {
        self.id = id
        self.pieces = pieces.sorted()
        self.offset = offset
        self.z = z
    }
}

/// Where a piece currently is.
public enum PieceLocation: Equatable, Sendable {
    case tray
    case board(GroupID)
    case locked
}

/// The complete logical game state. This is the single source of truth for gameplay;
/// the board, tray and persistence layer are all derived from it.
public struct PuzzleState: Equatable, Sendable {
    /// Pieces waiting in the tray, in display order.
    public internal(set) var tray: [PieceID]
    /// Pieces locked into their correct final positions.
    public internal(set) var locked: Set<PieceID>
    /// Loose groups on the board, keyed by id.
    public internal(set) var groups: [GroupID: PieceGroup]
    public internal(set) var nextGroupID: GroupID
    public internal(set) var nextZ: Int

    public init(tray: [PieceID], locked: Set<PieceID> = [], groups: [GroupID: PieceGroup] = [:],
                nextGroupID: GroupID = 1, nextZ: Int = 1) {
        self.tray = tray
        self.locked = locked
        self.groups = groups
        self.nextGroupID = nextGroupID
        self.nextZ = nextZ
    }

    /// A fresh game: every piece in the tray in a seeded random order.
    public static func newGame(pieceCount: Int, shuffleSeed: UInt64) -> PuzzleState {
        var rng = SeededRandom(seed: shuffleSeed)
        return PuzzleState(tray: rng.shuffled(Array(0..<pieceCount)))
    }
}

/// Snap distances in world units for a single drop.
public struct SnapTolerance: Equatable, Sendable {
    /// Maximum distance from the correct final position that locks a piece/group in place.
    public var lock: CGFloat
    /// Maximum misalignment between two genuine neighbours that connects them.
    public var connect: CGFloat

    public init(lock: CGFloat, connect: CGFloat) {
        self.lock = lock
        self.connect = connect
    }
}

/// What the user is dropping.
public enum DragSource: Equatable, Sendable {
    /// A piece taken directly from the tray.
    case tray(PieceID)
    /// A loose group (possibly a single piece) already on the board.
    case group(GroupID)
}

/// Outcome of a drop, describing every state change so the renderer can animate it.
public struct DropResult: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        /// Left where it was released; no connection.
        case placed
        /// Connected to one or more neighbouring groups (still loose).
        case connected
        /// Locked into the final position (possibly together with other groups).
        case locked
    }

    public let kind: Kind
    /// The pieces that were dropped.
    public let movedPieces: [PieceID]
    /// The surviving loose group, or nil when everything locked.
    public let groupID: GroupID?
    /// Final offset of the dropped pieces (and of the surviving group).
    public let finalOffset: CGPoint
    /// Groups that ceased to exist because they merged or locked (excluding the source group
    /// when it survives as `groupID`).
    public let removedGroups: [GroupID]
    /// Stationary groups that joined the result, with the offset they had before the drop.
    /// Their pieces now sit at `finalOffset` (a difference of at most the connect tolerance).
    public let absorbedGroups: [GroupID: CGPoint]
    /// Pieces that became locked by this drop.
    public let newlyLocked: [PieceID]
    /// Number of distinct groups / locked regions the drop connected to.
    public let connectionCount: Int
    /// True when this drop completed the puzzle.
    public let completedPuzzle: Bool

    public var didSnap: Bool { kind != .placed }
}

/// Invariant violation found by `PuzzleEngine.validate()`.
public struct InvariantViolation: Error, CustomStringConvertible, Equatable, Sendable {
    public let description: String
}
