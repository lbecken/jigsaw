import Foundation

public typealias PieceID = Int
public typealias GroupID = Int

/// Everything needed to regenerate a puzzle's geometry exactly.
public struct PuzzleDescriptor: Codable, Equatable, Hashable, Sendable {
    public let grid: GridDimensions
    public let seed: UInt32
    public let geometryVersion: Int
    /// Width / height of the (cropped, orientation-normalised) source image.
    public let imageAspectRatio: Double

    /// Bump when the shape generator changes in a way that would alter existing puzzles.
    /// Old saves keep their version and are regenerated with the matching algorithm.
    public static let currentGeometryVersion = 1

    public init(grid: GridDimensions, seed: UInt32, imageAspectRatio: Double,
                geometryVersion: Int = PuzzleDescriptor.currentGeometryVersion) {
        precondition(imageAspectRatio > 0)
        self.grid = grid
        self.seed = seed
        self.imageAspectRatio = imageAspectRatio
        self.geometryVersion = geometryVersion
    }
}

/// What a piece edge looks like from the piece's point of view.
public enum EdgeKind: String, Codable, Sendable {
    case flat, tab, socket
}

/// Side of a piece, in outline order.
public enum PieceSide: Int, CaseIterable, Sendable {
    case top = 0, right, bottom, left
}

/// Immutable geometry of a single piece in solved (world) coordinates.
public struct PieceGeometry: Identifiable, Sendable {
    public let id: PieceID
    public let row: Int
    public let column: Int
    /// The rectangular grid cell of the piece in the solved puzzle.
    public let cellRect: CGRect
    /// Closed outline, clockwise (y-down), in world coordinates.
    public let outline: BezierPath
    /// Exact bounding box of `outline` (includes protruding tabs).
    public let bounds: CGRect
    /// Flattened outline for hit testing, in world coordinates.
    public let polygon: [CGPoint]
    /// Existing neighbours (top, right, bottom, left order; missing sides omitted).
    public let neighbors: [PieceID]
    /// Edge kinds in `PieceSide` order.
    public let edges: [EdgeKind]

    public var isBorder: Bool { edges.contains(.flat) }
    public var isCorner: Bool { edges.filter { $0 == .flat }.count >= 2 }
    public func edge(_ side: PieceSide) -> EdgeKind { edges[side.rawValue] }
}

/// The deterministic shape of a whole puzzle: grid, cell size and all piece outlines.
///
/// World units: the solved puzzle is `rows × 100` units tall, so a cell is ~100 units.
public struct PuzzleGeometry: Sendable {
    public static let cellHeight: CGFloat = 100

    public let descriptor: PuzzleDescriptor
    public let puzzleSize: CGSize
    public let cellSize: CGSize
    public let pieces: [PieceGeometry]
    /// Shared interior edges, kept for validation and tests.
    let horizontalEdges: [[EdgeCurve]]   // [line r-1][column]
    let verticalEdges: [[EdgeCurve]]     // [line c-1][row]

    public var grid: GridDimensions { descriptor.grid }
    public var pieceCount: Int { pieces.count }
    public var puzzleRect: CGRect { CGRect(origin: .zero, size: puzzleSize) }
    /// The shorter side of a cell, used to scale tabs and tolerances.
    public var pieceScale: CGFloat { min(cellSize.width, cellSize.height) }

    public init(descriptor: PuzzleDescriptor) {
        self.descriptor = descriptor
        let rows = descriptor.grid.rows
        let columns = descriptor.grid.columns
        let height = CGFloat(rows) * PuzzleGeometry.cellHeight
        let width = height * CGFloat(descriptor.imageAspectRatio)
        puzzleSize = CGSize(width: width, height: height)
        cellSize = CGSize(width: width / CGFloat(columns), height: PuzzleGeometry.cellHeight)

        let generator = EdgeGenerator(version: descriptor.geometryVersion, seed: descriptor.seed)
        let edges = generator.generateEdges(rows: rows, columns: columns, cellSize: cellSize)
        horizontalEdges = edges.horizontal
        verticalEdges = edges.vertical

        var pieces: [PieceGeometry] = []
        pieces.reserveCapacity(rows * columns)
        let cw = cellSize.width, ch = cellSize.height
        func vertex(_ r: Int, _ c: Int) -> CGPoint { CGPoint(x: CGFloat(c) * cw, y: CGFloat(r) * ch) }

        for r in 0..<rows {
            for c in 0..<columns {
                let topLeft = vertex(r, c), topRight = vertex(r, c + 1)
                let bottomRight = vertex(r + 1, c + 1), bottomLeft = vertex(r + 1, c)
                var path = BezierPath(start: topLeft)
                var kinds: [EdgeKind] = []

                // Top edge: shared line r, traversed left → right.
                if r == 0 {
                    path.segments.append(.line(to: topRight)); kinds.append(.flat)
                } else {
                    let e = edges.horizontal[r - 1][c]
                    path.append(e.path)
                    kinds.append(e.tabSign > 0 ? .socket : .tab)       // +y tab points into this piece
                }
                // Right edge: shared line c+1, traversed top → bottom.
                if c == columns - 1 {
                    path.segments.append(.line(to: bottomRight)); kinds.append(.flat)
                } else {
                    let e = edges.vertical[c][r]
                    path.append(e.path)
                    kinds.append(e.tabSign > 0 ? .tab : .socket)       // +x tab points out of this piece
                }
                // Bottom edge: shared line r+1, traversed right → left (reversed).
                if r == rows - 1 {
                    path.segments.append(.line(to: bottomLeft)); kinds.append(.flat)
                } else {
                    let e = edges.horizontal[r][c]
                    path.append(e.path.reversed())
                    kinds.append(e.tabSign > 0 ? .tab : .socket)
                }
                // Left edge: shared line c, traversed bottom → top (reversed).
                if c == 0 {
                    path.segments.append(.line(to: topLeft)); kinds.append(.flat)
                } else {
                    let e = edges.vertical[c - 1][r]
                    path.append(e.path.reversed())
                    kinds.append(e.tabSign > 0 ? .socket : .tab)
                }

                var neighbors: [PieceID] = []
                if r > 0 { neighbors.append((r - 1) * columns + c) }
                if c < columns - 1 { neighbors.append(r * columns + c + 1) }
                if r < rows - 1 { neighbors.append((r + 1) * columns + c) }
                if c > 0 { neighbors.append(r * columns + c - 1) }

                var polygon = path.flattened(stepsPerCurve: 10)
                if polygon.count > 1, polygon.first == polygon.last { polygon.removeLast() }

                pieces.append(PieceGeometry(
                    id: r * columns + c, row: r, column: c,
                    cellRect: CGRect(x: topLeft.x, y: topLeft.y, width: topRight.x - topLeft.x, height: bottomLeft.y - topLeft.y),
                    outline: path, bounds: path.bounds, polygon: polygon,
                    neighbors: neighbors, edges: kinds))
            }
        }
        self.pieces = pieces
    }

    public func pieceID(row: Int, column: Int) -> PieceID? {
        guard row >= 0, column >= 0, row < grid.rows, column < grid.columns else { return nil }
        return row * grid.columns + column
    }

    public func piece(_ id: PieceID) -> PieceGeometry { pieces[id] }

    public func areNeighbors(_ a: PieceID, _ b: PieceID) -> Bool {
        pieces[a].neighbors.contains(b)
    }

    /// Union of the solved bounds of a set of pieces.
    public func bounds<S: Sequence>(of pieceIDs: S) -> CGRect where S.Element == PieceID {
        CGRect.union(pieceIDs.map { pieces[$0].bounds })
    }

    /// Returns the piece whose outline contains `point` (solved coordinates), or — if none
    /// does — the closest piece within `tolerance` of its outline.
    public func hitTest(_ point: CGPoint, among candidates: [PieceID], tolerance: CGFloat) -> PieceID? {
        var closest: (PieceID, CGFloat)?
        for id in candidates {
            let piece = pieces[id]
            guard piece.bounds.insetBy(dx: -tolerance, dy: -tolerance).contains(point) else { continue }
            if Polygon.contains(piece.polygon, point) { return id }
            if tolerance > 0 {
                let d = Polygon.distanceToBoundary(piece.polygon, point)
                if d <= tolerance, d < (closest?.1 ?? .infinity) { closest = (id, d) }
            }
        }
        return closest?.0
    }
}

// MARK: - Edge generation

/// One shared boundary between two neighbouring pieces, generated exactly once.
struct EdgeCurve: Sendable {
    /// Path in world coordinates: left → right for horizontal lines, top → bottom for vertical.
    let path: BezierPath
    /// +1 when the tab protrudes towards +y (horizontal) or +x (vertical), −1 otherwise.
    let tabSign: CGFloat
}

/// Generates classic jigsaw edges from cubic Bézier curves.
///
/// Each interior edge is six cubic segments in an edge-local frame (u along the edge,
/// v perpendicular, positive towards the tab):
///   shoulder → neck → head side → head top → head side → neck → shoulder.
/// The knob is a near-circular head (quarter-circle Bézier arcs) on a pinched neck, giving the
/// familiar traditional shape. All joins are G1-continuous (no kinks). Per-edge jitter varies
/// the knob position, size, roundness and lean and the gentle wave of the flat parts, so no two
/// pieces look identical. Consecutive edges on one cut line share tangents at grid vertices, so
/// every cut reads as a single flowing line across the puzzle, like a real die-cut puzzle.
struct EdgeGenerator {
    let version: Int
    let seed: UInt32

    /// Shape proportions, as fractions of the piece scale (the shorter cell side) unless noted.
    struct Style {
        var centerJitter: Double = 0.040     // knob position along the edge, fraction of edge length
        var headRadius: Double = 0.130
        var headRadiusJitter: Double = 0.010
        var headRoundnessJitter: Double = 0.08  // relative difference between horizontal/vertical radius
        var headCenterHeight: Double = 0.150
        var headHeightJitter: Double = 0.012
        var headLeanJitter: Double = 0.015   // lateral shift of the head relative to the neck
        var neckBase: Double = 0.110         // half-width where the neck leaves the flat edge
        var neckBaseJitter: Double = 0.010
        var neckPinch: Double = 0.045        // half-width the neck is pulled towards
        var neckPinchJitter: Double = 0.008
        var shoulderHandle: Double = 1.25    // shoulder handle length relative to the neck handle
        var waveAmplitude: Double = 0.030    // wave of the flat parts
    }

    func generateEdges(rows: Int, columns: Int, cellSize: CGSize) -> (horizontal: [[EdgeCurve]], vertical: [[EdgeCurve]]) {
        // Version 1 is the only shape algorithm so far; future versions switch here.
        var rng = SeededRandom(seed: UInt64(seed) &* 0x2545_F491_4F6C_DD1D &+ 0x1234_5678)
        let style = Style()
        let scale = min(cellSize.width, cellSize.height)

        var horizontal: [[EdgeCurve]] = []
        for r in 1..<max(rows, 1) {
            var line: [EdgeCurve] = []
            var previousEndWave: Double? = nil
            var previousSign: Double = 1
            for c in 0..<columns {
                let a = CGPoint(x: CGFloat(c) * cellSize.width, y: CGFloat(r) * cellSize.height)
                let b = CGPoint(x: CGFloat(c + 1) * cellSize.width, y: CGFloat(r) * cellSize.height)
                let edge = makeEdge(from: a, to: b, normal: CGPoint(x: 0, y: 1), scale: scale, style: style,
                                    rng: &rng, previousEndWave: previousEndWave, previousSign: previousSign)
                previousEndWave = edge.endWave
                previousSign = edge.sign
                line.append(edge.curve)
            }
            horizontal.append(line)
        }

        var vertical: [[EdgeCurve]] = []
        for c in 1..<max(columns, 1) {
            var line: [EdgeCurve] = []
            var previousEndWave: Double? = nil
            var previousSign: Double = 1
            for r in 0..<rows {
                let a = CGPoint(x: CGFloat(c) * cellSize.width, y: CGFloat(r) * cellSize.height)
                let b = CGPoint(x: CGFloat(c) * cellSize.width, y: CGFloat(r + 1) * cellSize.height)
                let edge = makeEdge(from: a, to: b, normal: CGPoint(x: 1, y: 0), scale: scale, style: style,
                                    rng: &rng, previousEndWave: previousEndWave, previousSign: previousSign)
                previousEndWave = edge.endWave
                previousSign = edge.sign
                line.append(edge.curve)
            }
            vertical.append(line)
        }
        return (horizontal, vertical)
    }

    private func makeEdge(from a: CGPoint, to b: CGPoint, normal: CGPoint, scale: CGFloat, style: Style,
                          rng: inout SeededRandom, previousEndWave: Double?, previousSign: Double)
        -> (curve: EdgeCurve, endWave: Double, sign: Double) {
        // Always consume the same number of random values per edge (stable sequence).
        let sign: Double = rng.nextBool() ? 1 : -1
        let center = 0.5 + rng.jitter(style.centerJitter)
        let radius = style.headRadius + rng.jitter(style.headRadiusJitter)
        let roundness = 1 + rng.jitter(style.headRoundnessJitter)
        let headHeight = style.headCenterHeight + rng.jitter(style.headHeightJitter)
        let lean = rng.jitter(style.headLeanJitter)
        let neckBase = style.neckBase + rng.jitter(style.neckBaseJitter)
        let neckPinch = style.neckPinch + rng.jitter(style.neckPinchJitter)
        let freshStartWave = rng.jitter(style.waveAmplitude)
        let endWave = rng.jitter(style.waveAmplitude)

        // Mirror the previous edge's final wave through the shared vertex for a smooth cut line.
        // Waves are stored in the local (sign-adjusted) frame, so convert between frames.
        let startWave = previousEndWave.map { -$0 * previousSign * sign } ?? freshStartWave

        let length = Double(a.distance(to: b))
        let s = Double(scale)
        let along = (b - a) / CGFloat(length)
        let perpendicular = normal * CGFloat(sign)
        func p(_ u: Double, _ v: Double) -> CGPoint {
            a + along * CGFloat(u) + perpendicular * CGFloat(v)
        }

        let k = 0.5523                                  // quarter-circle Bézier constant
        let cx = length * center                        // knob position along the edge
        let hx = cx + s * lean                          // head centre (may lean slightly)
        let hy = s * headHeight
        let rx = s * radius * roundness                 // head radii
        let ry = s * radius / roundness
        let nb = s * neckBase, np = s * neckPinch
        let baseV = s * 0.010                           // neck leaves the edge just above the line

        let neckLeft = (u: cx - nb, v: baseV)
        let neckRight = (u: cx + nb, v: baseV)
        let pinchLeft = (u: cx - np, v: s * 0.050)      // neck handle pulled inwards → pinched neck
        let pinchRight = (u: cx + np, v: s * 0.050)
        // Shoulder handles are collinear with the neck handles for a kink-free join.
        let shoulderLeft = (u: neckLeft.u - (pinchLeft.u - neckLeft.u) * style.shoulderHandle,
                            v: neckLeft.v - (pinchLeft.v - neckLeft.v) * style.shoulderHandle)
        let shoulderRight = (u: neckRight.u - (pinchRight.u - neckRight.u) * style.shoulderHandle,
                             v: neckRight.v - (pinchRight.v - neckRight.v) * style.shoulderHandle)

        let wa = s * startWave, we = s * endWave
        var path = BezierPath(start: a)
        path.segments = [
            // Flat shoulder into the neck.
            .cubic(to: p(neckLeft.u, neckLeft.v), control1: p(length * 0.22, wa), control2: p(shoulderLeft.u, shoulderLeft.v)),
            // Neck up to the widest point of the head.
            .cubic(to: p(hx - rx, hy), control1: p(pinchLeft.u, pinchLeft.v), control2: p(hx - rx, hy - ry * 0.65)),
            // Head: two quarter arcs over the top.
            .cubic(to: p(hx, hy + ry), control1: p(hx - rx, hy + ry * k), control2: p(hx - rx * k, hy + ry)),
            .cubic(to: p(hx + rx, hy), control1: p(hx + rx * k, hy + ry), control2: p(hx + rx, hy + ry * k)),
            // Back down the neck.
            .cubic(to: p(neckRight.u, neckRight.v), control1: p(hx + rx, hy - ry * 0.65), control2: p(pinchRight.u, pinchRight.v)),
            // Flat shoulder to the far vertex.
            .cubic(to: b, control1: p(shoulderRight.u, shoulderRight.v), control2: p(length * 0.78, we)),
        ]
        return (EdgeCurve(path: path, tabSign: CGFloat(sign)), endWave, sign)
    }
}
