import XCTest
@testable import JigsawEngine

// Grid used below (4 rows × 5 columns): piece id = row * 5 + column.
final class EngineTests: XCTestCase {
    private let tol = TestSupport.tolerance
    private let noSnap = SnapTolerance(lock: 0, connect: 0)

    func testNewGameHasEveryPieceInTheTrayInSeededOrder() {
        let e = TestSupport.engine()
        XCTAssertEqual(e.state.tray.sorted(), Array(0..<20))
        XCTAssertEqual(e.state.tray, TestSupport.engine().state.tray)
        XCTAssertNotEqual(e.state.tray, Array(0..<20))
        XCTAssertTrue(e.validate().isEmpty)
    }

    func testLocksNearCorrectPositionAndLeavesWrongPlacementAlone() {
        var e = TestSupport.engine()
        XCTAssertEqual(e.drop(.tray(7), at: CGPoint(x: 8, y: -6), tolerance: tol)?.kind, .locked)
        XCTAssertEqual(e.location(of: 7), .locked)
        let target = e.geometry.pieces[12].cellRect.origin
        let r = e.drop(.tray(0), at: target, tolerance: tol)!
        XCTAssertEqual(r.kind, .placed)
        XCTAssertEqual(e.group(r.groupID!)?.offset, target)
    }

    func testNeighboursConnectAndStationaryGroupDoesNotMove() {
        var e = TestSupport.engine()
        let a = TestSupport.place(&e, 6, at: CGPoint(x: 700, y: 400))
        let r = e.drop(.tray(7), at: CGPoint(x: 707, y: 395), tolerance: tol)!
        XCTAssertEqual(r.kind, .connected)
        XCTAssertEqual(r.groupID, a)
        XCTAssertEqual(e.group(a)?.offset, CGPoint(x: 700, y: 400))
        XCTAssertEqual(e.group(a)?.pieces, [6, 7])
    }

    func testNonNeighboursNeverConnect() {
        var e = TestSupport.engine()
        TestSupport.place(&e, 6, at: CGPoint(x: 700, y: 400))
        XCTAssertEqual(e.drop(.tray(8), at: CGPoint(x: 700, y: 400), tolerance: tol)?.kind, .placed)
        XCTAssertEqual(e.state.groups.count, 2)
    }

    func testGroupToGroupAndMultipleConnections() {
        var e = TestSupport.engine()
        TestSupport.place(&e, 5, at: CGPoint(x: 300, y: 300))
        let right = TestSupport.place(&e, 7, at: CGPoint(x: 304, y: 302))
        let r = e.drop(.tray(6), at: CGPoint(x: 301, y: 299), tolerance: tol)!
        XCTAssertEqual(r.connectionCount, 2)
        XCTAssertEqual(r.finalOffset, CGPoint(x: 300, y: 300))
        XCTAssertEqual(r.absorbedGroups[right], CGPoint(x: 304, y: 302))
        XCTAssertEqual(e.group(r.groupID!)?.pieces, [5, 6, 7])

        let g3 = TestSupport.place(&e, 10, at: CGPoint(x: 200, y: 900))
        e.drop(.tray(15), at: CGPoint(x: 201, y: 899), tolerance: tol)
        let m = e.drop(.group(g3), at: CGPoint(x: 303, y: 297), tolerance: tol)!
        XCTAssertEqual(m.kind, .connected)
        XCTAssertEqual(e.group(m.groupID!)?.pieces, [5, 6, 7, 10, 15])
        XCTAssertEqual(e.state.groups.count, 1)
    }

    func testGroupLocksWhenItTouchesALockedPiece() {
        var e = TestSupport.engine()
        e.drop(.tray(0), at: .zero, tolerance: tol)
        let g = TestSupport.place(&e, 1, at: CGPoint(x: 600, y: 600))
        e.drop(.tray(2), at: CGPoint(x: 601, y: 600), tolerance: tol)
        let r = e.drop(.group(g), at: CGPoint(x: 13, y: -2), tolerance: SnapTolerance(lock: 10, connect: 15))!
        XCTAssertEqual(r.kind, .locked)
        XCTAssertEqual(e.state.locked, [0, 1, 2])
    }

    func testReturnToTrayOnlyForSinglePieces() {
        var e = TestSupport.engine()
        let original = e.state.tray
        let taken = original[3]
        let g = TestSupport.place(&e, taken, at: CGPoint(x: 400, y: 300))
        XCTAssertTrue(e.returnToTray(g, at: 1))
        var expected = original.filter { $0 != taken }
        expected.insert(taken, at: 1)
        XCTAssertEqual(e.state.tray, expected)

        let a = TestSupport.place(&e, 0, at: CGPoint(x: 300, y: 300))
        e.drop(.tray(1), at: CGPoint(x: 302, y: 299), tolerance: tol)
        XCTAssertFalse(e.returnToTray(a, at: 0))
    }

    func testCompletionAndSaveRoundTrip() throws {
        var e = TestSupport.engine(rows: 2, columns: 3)
        let order = e.state.tray
        for (i, piece) in order.enumerated() {
            let r = e.drop(.tray(piece), at: CGPoint(x: 1, y: -1), tolerance: tol)!
            XCTAssertEqual(r.completedPuzzle, i == order.count - 1)
        }
        XCTAssertTrue(e.isComplete)

        var f = TestSupport.engine(rows: 6, columns: 8, seed: 11)
        TestSupport.place(&f, 9, at: CGPoint(x: 500, y: 120))
        f.drop(.tray(10), at: CGPoint(x: 502, y: 121), tolerance: tol)
        f.drop(.tray(0), at: .zero, tolerance: tol)
        let saved = SavedGame(engine: f, viewport: SavedViewport(zoomRelativeToFit: 1.5, centerX: 10, centerY: 20))
        let restored = try SavedGame.decode(saved.encoded()).makeEngine()
        XCTAssertEqual(restored.state, f.state)

        var future = saved
        future.formatVersion = 99
        XCTAssertThrowsError(try future.makeEngine())
        var corrupted = saved
        corrupted.tray.append(corrupted.tray[0])
        XCTAssertThrowsError(try corrupted.makeEngine())
    }

    func testInvariantsHoldUnderRandomPlay() {
        var e = TestSupport.engine(rows: 7, columns: 9, seed: 3)
        var rng = SeededRandom(seed: 77)
        for _ in 0..<1500 {
            let t = SnapTolerance(lock: CGFloat(rng.uniform(5, 25)), connect: CGFloat(rng.uniform(5, 25)))
            let near = CGPoint(x: rng.uniform(-30, 30), y: rng.uniform(-30, 30))
            let far = CGPoint(x: rng.uniform(-500, 1500), y: rng.uniform(-500, 1000))
            let groups = Array(e.state.groups.values)
            let roll = rng.nextUnit()
            if !e.state.tray.isEmpty && (roll < 0.45 || groups.isEmpty) {
                e.drop(.tray(e.state.tray[rng.nextInt(below: e.state.tray.count)]), at: rng.nextBool() ? near : far, tolerance: t)
            } else if !groups.isEmpty && roll < 0.9 {
                let g = groups[rng.nextInt(below: groups.count)]
                let other = groups[rng.nextInt(below: groups.count)].offset
                let offset = [near, CGPoint(x: other.x + rng.uniform(-20, 20), y: other.y + rng.uniform(-20, 20)), far][rng.nextInt(below: 3)]
                e.drop(.group(g.id), at: offset, tolerance: t)
            } else if !groups.isEmpty {
                e.returnToTray(groups[rng.nextInt(below: groups.count)].id, at: rng.nextInt(below: e.state.tray.count + 1))
            }
        }
        XCTAssertTrue(e.validate().isEmpty, "\(e.validate())")
    }

    func testSnapToleranceAndViewTransform() {
        let t = GameplayTuning.default
        XCTAssertEqual(t.snapTolerance(zoomScale: 1, pieceScale: 100, movingPieceCount: 1).lock, 22, accuracy: 1e-9)
        XCTAssertEqual(t.snapTolerance(zoomScale: 4, pieceScale: 100, movingPieceCount: 1).lock, 46 / 4, accuracy: 1e-9)
        XCTAssertEqual(t.snapTolerance(zoomScale: 0.2, pieceScale: 100, movingPieceCount: 1).lock, 42, accuracy: 1e-9)
        XCTAssertEqual(t.classifyTrayMovement(dx: 0, dy: -10), .dragPiece)
        XCTAssertEqual(t.classifyTrayMovement(dx: 10, dy: -3), .scroll)
        XCTAssertNil(t.classifyTrayMovement(dx: 2, dy: -3))
        for scale in [0.1, 0.37, 1, 2.5, 8] as [CGFloat] {
            let v = ViewTransform(scale: scale, translation: CGPoint(x: 123.5, y: -42))
            let p = CGPoint(x: 512.25, y: -80)
            let back = v.toWorld(v.toView(p))
            XCTAssertEqual(back.x, p.x, accuracy: 1e-9)
            XCTAssertEqual(back.y, p.y, accuracy: 1e-9)
        }
    }
}
