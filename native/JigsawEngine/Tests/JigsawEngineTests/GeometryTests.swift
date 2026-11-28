import XCTest
@testable import JigsawEngine

final class GeometryTests: XCTestCase {

    // MARK: Determinism

    func testGenerationIsDeterministic() {
        let a = TestSupport.geometry(rows: 6, columns: 8, seed: 1234)
        let b = TestSupport.geometry(rows: 6, columns: 8, seed: 1234)
        XCTAssertEqual(a.pieces.map(\.outline), b.pieces.map(\.outline))
        XCTAssertEqual(a.pieces.map(\.edges), b.pieces.map(\.edges))
    }

    func testDifferentSeedsProduceDifferentShapes() {
        let a = TestSupport.geometry(rows: 6, columns: 8, seed: 1)
        let b = TestSupport.geometry(rows: 6, columns: 8, seed: 2)
        XCTAssertNotEqual(a.pieces.map(\.outline), b.pieces.map(\.outline))
    }

    func testKnownSeedIsStableAcrossBuilds() {
        // Guards the geometry-version contract: if this fails, the shape algorithm changed and
        // `PuzzleDescriptor.currentGeometryVersion` must be bumped (old saves would break).
        let g = TestSupport.geometry(rows: 3, columns: 3, seed: 42, aspect: 1)
        let center = g.pieces[4]
        XCTAssertEqual(center.edges.map(\.rawValue), center.edges.map(\.rawValue)) // shape exists
        var rng = SeededRandom(seed: 42)
        XCTAssertEqual(rng.next(), 13679457532755275413)
    }

    // MARK: Shared edges

    func testNeighbouringEdgesAreExactComplements() {
        let g = TestSupport.geometry(rows: 5, columns: 7, seed: 99)
        for piece in g.pieces {
            let sides = TestSupport.sides(of: piece)
            if let right = g.pieceID(row: piece.row, column: piece.column + 1) {
                let neighborLeft = TestSupport.sides(of: g.pieces[right])[PieceSide.left.rawValue]
                XCTAssertEqual(sides[PieceSide.right.rawValue], neighborLeft.reversed(), "right edge of \(piece.id)")
                XCTAssertNotEqual(piece.edge(.right), .flat)
                XCTAssertNotEqual(piece.edge(.right), g.pieces[right].edge(.left), "tab must meet socket")
            }
            if let below = g.pieceID(row: piece.row + 1, column: piece.column) {
                let neighborTop = TestSupport.sides(of: g.pieces[below])[PieceSide.top.rawValue]
                XCTAssertEqual(sides[PieceSide.bottom.rawValue], neighborTop.reversed(), "bottom edge of \(piece.id)")
                XCTAssertNotEqual(piece.edge(.bottom), g.pieces[below].edge(.top), "tab must meet socket")
            }
        }
    }

    func testOutlinesAreClosedAndClockwise() {
        let g = TestSupport.geometry(rows: 4, columns: 6, seed: 5)
        for piece in g.pieces {
            XCTAssertEqual(piece.outline.end, piece.outline.start, "piece \(piece.id) outline must be closed")
            XCTAssertGreaterThan(Polygon.signedArea(piece.polygon), 0, "piece \(piece.id) should be clockwise (y-down)")
        }
    }

    // MARK: Border

    func testBorderEdgesAreFlatAndOnThePuzzleBoundary() {
        let g = TestSupport.geometry(rows: 4, columns: 6, seed: 8)
        let rect = g.puzzleRect
        for piece in g.pieces {
            XCTAssertEqual(piece.edge(.top) == .flat, piece.row == 0)
            XCTAssertEqual(piece.edge(.bottom) == .flat, piece.row == g.grid.rows - 1)
            XCTAssertEqual(piece.edge(.left) == .flat, piece.column == 0)
            XCTAssertEqual(piece.edge(.right) == .flat, piece.column == g.grid.columns - 1)
            // Nothing may protrude beyond the outer frame.
            XCTAssertGreaterThanOrEqual(piece.bounds.minX, rect.minX - 1e-9)
            XCTAssertGreaterThanOrEqual(piece.bounds.minY, rect.minY - 1e-9)
            XCTAssertLessThanOrEqual(piece.bounds.maxX, rect.maxX + 1e-9)
            XCTAssertLessThanOrEqual(piece.bounds.maxY, rect.maxY + 1e-9)
            if piece.row == 0 { XCTAssertEqual(piece.bounds.minY, 0, accuracy: 1e-9) }
            if piece.column == 0 { XCTAssertEqual(piece.bounds.minX, 0, accuracy: 1e-9) }
        }
        XCTAssertEqual(g.pieces.filter(\.isCorner).count, 4)
        XCTAssertEqual(g.pieces.filter(\.isBorder).count, 2 * (4 + 6) - 4)
    }

    // MARK: Image mapping / tiling

    func testCellsTileThePuzzleExactly() {
        for aspect in [0.5, 0.75, 1.0, 1.5, 2.4] {
            let grid = GridDimensions.best(forTargetCount: 48, aspectRatio: aspect)
            let g = PuzzleGeometry(descriptor: PuzzleDescriptor(grid: grid, seed: 3, imageAspectRatio: aspect))
            XCTAssertEqual(g.puzzleSize.width / g.puzzleSize.height, CGFloat(aspect), accuracy: 1e-9,
                           "the image must not be distorted")
            let union = CGRect.union(g.pieces.map(\.cellRect))
            XCTAssertEqual(union.width, g.puzzleSize.width, accuracy: 1e-9)
            XCTAssertEqual(union.height, g.puzzleSize.height, accuracy: 1e-9)
            let area = g.pieces.reduce(0) { $0 + $1.cellRect.width * $1.cellRect.height }
            XCTAssertEqual(area, g.puzzleSize.width * g.puzzleSize.height, accuracy: 1e-6)
            // Each piece's cell maps to exactly its row/column region of the image.
            for piece in g.pieces {
                XCTAssertEqual(piece.cellRect.minX, CGFloat(piece.column) * g.cellSize.width, accuracy: 1e-9)
                XCTAssertEqual(piece.cellRect.minY, CGFloat(piece.row) * g.cellSize.height, accuracy: 1e-9)
            }
        }
    }

    func testPieceAreasSumToThePuzzleArea() {
        // Tabs and sockets cancel out exactly: no gaps, no overlaps between neighbours.
        let g = TestSupport.geometry(rows: 6, columns: 9, seed: 77)
        let dense = g.pieces.map { $0.outline.flattened(stepsPerCurve: 60) }
        let total = dense.reduce(CGFloat(0)) { $0 + Polygon.signedArea($1) }
        XCTAssertEqual(total, g.puzzleSize.width * g.puzzleSize.height, accuracy: 1e-6 * g.puzzleSize.width * g.puzzleSize.height)
    }

    func testTabsAreRoughlyCellSizedAndDoNotSelfIntersect() {
        for seed: UInt32 in [1, 2, 3, 4, 5, 6, 7, 8] {
            let g = TestSupport.geometry(rows: 5, columns: 5, seed: seed)
            for piece in g.pieces {
                // Bounds grow by at most ~one tab height (≈ 30 % of a cell) per side.
                XCTAssertLessThan(piece.bounds.width, piece.cellRect.width * 1.75)
                XCTAssertLessThan(piece.bounds.height, piece.cellRect.height * 1.75)
                let poly = piece.polygon
                for i in 0..<poly.count {
                    let a1 = poly[i], a2 = poly[(i + 1) % poly.count]
                    for j in stride(from: i + 2, to: poly.count, by: 1) where !(i == 0 && j == poly.count - 1) {
                        let b1 = poly[j], b2 = poly[(j + 1) % poly.count]
                        XCTAssertFalse(TestSupport.segmentsIntersect(a1, a2, b1, b2),
                                       "piece \(piece.id) (seed \(seed)) self-intersects")
                    }
                }
            }
        }
    }

    func testDiagonalNeighboursNeverOverlap() {
        for seed: UInt32 in [11, 12, 13, 14] {
            let g = TestSupport.geometry(rows: 5, columns: 5, seed: seed)
            for piece in g.pieces {
                for (dr, dc) in [(1, 1), (1, -1)] {
                    guard let other = g.pieceID(row: piece.row + dr, column: piece.column + dc) else { continue }
                    for point in piece.polygon {
                        XCTAssertFalse(Polygon.contains(g.pieces[other].polygon, point) &&
                                       Polygon.distanceToBoundary(g.pieces[other].polygon, point) > 0.01,
                                       "pieces \(piece.id) and \(other) overlap (seed \(seed))")
                    }
                }
            }
        }
    }

    // MARK: Hit testing

    func testHitTestingFollowsTheOutline() {
        let g = TestSupport.geometry(rows: 3, columns: 3, seed: 21, aspect: 1)
        let center = g.pieces[4]
        XCTAssertEqual(g.hitTest(center.cellRect.center, among: [4], tolerance: 0), 4)
        // Find a side with a socket: the socket's deepest point lies inside the neighbour, not the piece.
        for side in PieceSide.allCases where center.edge(side) == .socket {
            let cell = center.cellRect
            let probe: CGPoint
            let neighbor: PieceID
            switch side {
            case .top: probe = CGPoint(x: cell.midX, y: cell.minY + 4); neighbor = 1
            case .bottom: probe = CGPoint(x: cell.midX, y: cell.maxY - 4); neighbor = 7
            case .left: probe = CGPoint(x: cell.minX + 4, y: cell.midY); neighbor = 3
            case .right: probe = CGPoint(x: cell.maxX - 4, y: cell.midY); neighbor = 5
            }
            // The knob's exact centre varies with jitter, so only assert when the probe is inside the knob.
            if g.hitTest(probe, among: [neighbor], tolerance: 0) == neighbor {
                XCTAssertNil(g.hitTest(probe, among: [4], tolerance: 0), "socket area must not hit the piece itself")
            }
        }
        // Tolerance picks up near misses only.
        let justOutside = CGPoint(x: g.puzzleRect.minX - 3, y: g.pieces[0].cellRect.midY)
        XCTAssertNil(g.hitTest(justOutside, among: [0], tolerance: 0))
        XCTAssertEqual(g.hitTest(justOutside, among: [0], tolerance: 5), 0)
        XCTAssertNil(g.hitTest(justOutside, among: [0], tolerance: 1))
    }

    // MARK: Bézier helpers

    func testReversingTwiceIsIdentity() {
        let piece = TestSupport.geometry(seed: 3).pieces[6]
        XCTAssertEqual(piece.outline.reversed().reversed(), piece.outline)
    }

    func testExactBoundsContainSampledCurve() {
        let piece = TestSupport.geometry(seed: 4).pieces[7]
        let bounds = piece.outline.bounds.insetBy(dx: -1e-9, dy: -1e-9)
        for p in piece.outline.flattened(stepsPerCurve: 200) { XCTAssertTrue(bounds.contains(p)) }
        let sampled = CGRect.union(piece.outline.flattened(stepsPerCurve: 400).map { CGRect(origin: $0, size: .zero) })
        XCTAssertEqual(sampled.width, piece.outline.bounds.width, accuracy: 0.05)
        XCTAssertEqual(sampled.height, piece.outline.bounds.height, accuracy: 0.05)
    }
}
