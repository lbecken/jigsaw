import Foundation

/// Versioned, JSON-encodable save format for a puzzle in progress.
///
/// Positions are stored in puzzle world units (never screen points), so a save restores
/// identically on any screen size, orientation or zoom. Geometry is not stored: it is
/// regenerated deterministically from `descriptor` (seed + geometry version).
public struct SavedGame: Codable, Equatable, Sendable {
    public static let currentFormatVersion = 1

    public var formatVersion: Int
    public var descriptor: PuzzleDescriptor
    public var tray: [PieceID]
    public var locked: [PieceID]
    public var groups: [SavedGroup]
    public var nextGroupID: GroupID
    public var nextZ: Int
    /// Board camera, if known.
    public var viewport: SavedViewport?
    /// First piece visible in the tray, used to restore the tray scroll position.
    public var trayFirstVisiblePiece: PieceID?
    /// Tray filter: show only edge pieces.
    public var edgesOnly: Bool?

    public init(engine: PuzzleEngine, viewport: SavedViewport? = nil,
                trayFirstVisiblePiece: PieceID? = nil, edgesOnly: Bool? = nil) {
        formatVersion = SavedGame.currentFormatVersion
        descriptor = engine.geometry.descriptor
        tray = engine.state.tray
        locked = engine.state.locked.sorted()
        groups = engine.state.groups.values.sorted { $0.id < $1.id }.map {
            SavedGroup(id: $0.id, pieces: $0.pieces, x: Double($0.offset.x), y: Double($0.offset.y), z: $0.z)
        }
        nextGroupID = engine.state.nextGroupID
        nextZ = engine.state.nextZ
        self.viewport = viewport
        self.trayFirstVisiblePiece = trayFirstVisiblePiece
        self.edgesOnly = edgesOnly
    }

    public enum LoadError: Error, Equatable {
        case unsupportedFormatVersion(Int)
        case unsupportedGeometryVersion(Int)
        case invalidState(String)
    }

    /// Rebuilds the engine. `geometry` may be passed in when it has already been generated.
    public func makeEngine(geometry: PuzzleGeometry? = nil) throws -> PuzzleEngine {
        guard formatVersion <= SavedGame.currentFormatVersion else {
            throw LoadError.unsupportedFormatVersion(formatVersion)
        }
        guard descriptor.geometryVersion <= PuzzleDescriptor.currentGeometryVersion else {
            throw LoadError.unsupportedGeometryVersion(descriptor.geometryVersion)
        }
        let geometry = geometry ?? PuzzleGeometry(descriptor: descriptor)
        var groupMap: [GroupID: PieceGroup] = [:]
        for g in groups {
            guard groupMap[g.id] == nil else { throw LoadError.invalidState("duplicate group \(g.id)") }
            groupMap[g.id] = PieceGroup(id: g.id, pieces: g.pieces, offset: CGPoint(x: g.x, y: g.y), z: g.z)
        }
        let state = PuzzleState(tray: tray, locked: Set(locked), groups: groupMap,
                                nextGroupID: nextGroupID, nextZ: nextZ)
        do {
            return try PuzzleEngine(geometry: geometry, state: state)
        } catch let violation as InvariantViolation {
            throw LoadError.invalidState(violation.description)
        }
    }

    public func encoded() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(self)
    }

    public static func decode(_ data: Data) throws -> SavedGame {
        try JSONDecoder().decode(SavedGame.self, from: data)
    }
}

public struct SavedGroup: Codable, Equatable, Sendable {
    public var id: GroupID
    public var pieces: [PieceID]
    public var x: Double
    public var y: Double
    public var z: Int
}

/// Board camera in a screen-independent form.
public struct SavedViewport: Codable, Equatable, Sendable {
    /// Zoom divided by the fit-to-screen zoom at save time.
    public var zoomRelativeToFit: Double
    /// World point at the centre of the visible board.
    public var centerX: Double
    public var centerY: Double

    public init(zoomRelativeToFit: Double, centerX: Double, centerY: Double) {
        self.zoomRelativeToFit = zoomRelativeToFit
        self.centerX = centerX
        self.centerY = centerY
    }
}

/// Lightweight per-puzzle summary used by the library (stored next to the save).
public struct PuzzleSummary: Codable, Equatable, Identifiable, Sendable {
    public var id: UUID
    public var createdAt: Date
    public var lastPlayedAt: Date
    public var completedAt: Date?
    public var pieceCount: Int
    public var rows: Int
    public var columns: Int
    public var lockedCount: Int
    public var imageFileName: String
    public var thumbnailFileName: String
    public var imagePixelWidth: Int
    public var imagePixelHeight: Int

    public init(id: UUID, createdAt: Date, lastPlayedAt: Date, completedAt: Date?, pieceCount: Int,
                rows: Int, columns: Int, lockedCount: Int, imageFileName: String, thumbnailFileName: String,
                imagePixelWidth: Int, imagePixelHeight: Int) {
        self.id = id
        self.createdAt = createdAt
        self.lastPlayedAt = lastPlayedAt
        self.completedAt = completedAt
        self.pieceCount = pieceCount
        self.rows = rows
        self.columns = columns
        self.lockedCount = lockedCount
        self.imageFileName = imageFileName
        self.thumbnailFileName = thumbnailFileName
        self.imagePixelWidth = imagePixelWidth
        self.imagePixelHeight = imagePixelHeight
    }

    public var progress: Double { pieceCount == 0 ? 0 : Double(lockedCount) / Double(pieceCount) }
    public var isCompleted: Bool { completedAt != nil || (pieceCount > 0 && lockedCount == pieceCount) }
    public var hasStarted: Bool { lockedCount > 0 || lastPlayedAt > createdAt.addingTimeInterval(1) }
}
