import Foundation
@testable import JigsawEngine

enum TestSupport {
    static func geometry(rows: Int = 4, columns: Int = 5, seed: UInt32 = 7, aspect: Double? = nil) -> PuzzleGeometry {
        let ratio = aspect ?? Double(columns) / Double(rows)
        return PuzzleGeometry(descriptor: PuzzleDescriptor(grid: GridDimensions(rows: rows, columns: columns),
                                                           seed: seed, imageAspectRatio: ratio))
    }

    static func engine(rows: Int = 4, columns: Int = 5, seed: UInt32 = 7) -> PuzzleEngine {
        PuzzleEngine.newGame(geometry: geometry(rows: rows, columns: columns, seed: seed), shuffleSeed: 99)
    }

    /// Generous tolerances for tests (world units; a cell is ~100 units).
    static let tolerance = SnapTolerance(lock: 15, connect: 15)

    /// Splits a piece outline into its four sides (top, right, bottom, left).
    static func sides(of piece: PieceGeometry) -> [BezierPath] {
        var result: [BezierPath] = []
        var index = 0
        var start = piece.outline.start
        for kind in piece.edges {
            let count = kind == .flat ? 1 : 6
            let segments = Array(piece.outline.segments[index..<(index + count)])
            result.append(BezierPath(start: start, segments: segments))
            start = segments.last!.end
            index += count
        }
        precondition(index == piece.outline.segments.count)
        return result
    }

    /// Places a tray piece on the board at an offset without snapping.
    @discardableResult
    static func place(_ engine: inout PuzzleEngine, _ piece: PieceID, at offset: CGPoint) -> GroupID {
        let result = engine.drop(.tray(piece), at: offset, tolerance: SnapTolerance(lock: 0, connect: 0))!
        precondition(result.kind == .placed || offset == .zero)
        return result.groupID!
    }

    static func segmentsIntersect(_ p1: CGPoint, _ p2: CGPoint, _ p3: CGPoint, _ p4: CGPoint) -> Bool {
        func cross(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint) -> CGFloat {
            (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
        }
        let d1 = cross(p3, p4, p1), d2 = cross(p3, p4, p2)
        let d3 = cross(p1, p2, p3), d4 = cross(p1, p2, p4)
        return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
    }
}
