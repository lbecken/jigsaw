import Foundation

/// Gameplay rules: placing, moving, connecting, locking and returning pieces.
///
/// `PuzzleEngine` is a value type. Every mutating operation computes its complete outcome
/// on a copy of the state and assigns it in one step, so snapping and merging are atomic:
/// observers never see a half-merged group. Drag gestures never mutate the engine — the UI
/// shows a provisional position while dragging and only commits on release, which makes
/// cancelled gestures trivially safe.
public struct PuzzleEngine: Sendable {
    public let geometry: PuzzleGeometry
    public private(set) var state: PuzzleState
    /// Group membership per piece (nil for tray / locked). Derived from `state`.
    private var groupOfPiece: [GroupID?]

    public init(geometry: PuzzleGeometry, state: PuzzleState) throws {
        self.geometry = geometry
        self.state = state
        self.groupOfPiece = PuzzleEngine.buildIndex(state: state, pieceCount: geometry.pieceCount)
        if let violation = validate().first { throw violation }
    }

    /// A new game with all pieces in the tray in a random (seeded) order.
    public static func newGame(geometry: PuzzleGeometry, shuffleSeed: UInt64) -> PuzzleEngine {
        // A freshly shuffled tray is always valid.
        try! PuzzleEngine(geometry: geometry,
                          state: .newGame(pieceCount: geometry.pieceCount, shuffleSeed: shuffleSeed))
    }

    private static func buildIndex(state: PuzzleState, pieceCount: Int) -> [GroupID?] {
        var index = [GroupID?](repeating: nil, count: pieceCount)
        for group in state.groups.values {
            for piece in group.pieces where piece >= 0 && piece < pieceCount { index[piece] = group.id }
        }
        return index
    }

    // MARK: - Queries

    public var pieceCount: Int { geometry.pieceCount }
    public var lockedCount: Int { state.locked.count }
    public var isComplete: Bool { state.locked.count == geometry.pieceCount }
    /// Fraction of pieces locked into their final position (0…1).
    public var progress: Double {
        geometry.pieceCount == 0 ? 0 : Double(state.locked.count) / Double(geometry.pieceCount)
    }

    public func location(of piece: PieceID) -> PieceLocation {
        if let group = groupOfPiece[piece] { return .board(group) }
        if state.locked.contains(piece) { return .locked }
        return .tray
    }

    public func groupID(of piece: PieceID) -> GroupID? { groupOfPiece[piece] }
    public func group(_ id: GroupID) -> PieceGroup? { state.groups[id] }

    /// Loose groups in drawing order (bottom first).
    public var groupsByZ: [PieceGroup] {
        state.groups.values.sorted { $0.z == $1.z ? $0.id < $1.id : $0.z < $1.z }
    }

    /// Pieces belonging to a drag source.
    public func pieces(of source: DragSource) -> [PieceID] {
        switch source {
        case .tray(let piece): return state.tray.contains(piece) ? [piece] : []
        case .group(let id): return state.groups[id]?.pieces ?? []
        }
    }

    /// Current world-space bounds of a loose group.
    public func currentBounds(of id: GroupID) -> CGRect? {
        guard let group = state.groups[id] else { return nil }
        return geometry.bounds(of: group.pieces).offsetBy(group.offset)
    }

    /// Union of the current bounds of all loose groups (`.null` when there are none).
    public var looseBounds: CGRect {
        CGRect.union(state.groups.keys.compactMap { currentBounds(of: $0) })
    }

    /// Finds the topmost loose piece under a world point. Pieces whose outline contains the
    /// point win; otherwise the closest outline within `tolerance` is used, which makes small
    /// pieces easy to grab without resorting to rectangular hit boxes.
    public func hitTestLoose(_ point: CGPoint, tolerance: CGFloat) -> (group: GroupID, piece: PieceID)? {
        let ordered = groupsByZ.reversed()
        for group in ordered {
            let local = point - group.offset
            if let piece = geometry.hitTest(local, among: group.pieces, tolerance: 0) {
                return (group.id, piece)
            }
        }
        guard tolerance > 0 else { return nil }
        var best: (GroupID, PieceID, CGFloat)?
        for group in ordered {
            let local = point - group.offset
            for id in group.pieces {
                let piece = geometry.pieces[id]
                guard piece.bounds.insetBy(dx: -tolerance, dy: -tolerance).contains(local) else { continue }
                let d = Polygon.distanceToBoundary(piece.polygon, local)
                if d <= tolerance, d < (best?.2 ?? .infinity) { best = (group.id, id, d) }
            }
        }
        return best.map { ($0.0, $0.1) }
    }

    /// Returns `proposed` adjusted so that the pieces' bounds stay inside `table`.
    public func clampedOffset(for pieces: [PieceID], proposed: CGPoint, within table: CGRect) -> CGPoint {
        guard !pieces.isEmpty, !table.isNull, !table.isEmpty else { return proposed }
        let solved = geometry.bounds(of: pieces)
        var offset = proposed
        func clampAxis(_ value: CGFloat, minEdge: CGFloat, length: CGFloat, tableMin: CGFloat, tableLength: CGFloat) -> CGFloat {
            if length >= tableLength { return tableMin + (tableLength - length) / 2 - minEdge }
            let lowest = tableMin - minEdge
            let highest = tableMin + tableLength - length - minEdge
            return min(max(value, lowest), highest)
        }
        offset.x = clampAxis(offset.x, minEdge: solved.minX, length: solved.width, tableMin: table.minX, tableLength: table.width)
        offset.y = clampAxis(offset.y, minEdge: solved.minY, length: solved.height, tableMin: table.minY, tableLength: table.height)
        return offset
    }

    /// Index in the full tray at which to insert a piece so that it appears just before
    /// `piece` (or at the end when nil). Used when the tray shows a filtered subset.
    public func trayInsertionIndex(before piece: PieceID?) -> Int {
        guard let piece, let index = state.tray.firstIndex(of: piece) else { return state.tray.count }
        return index
    }

    // MARK: - Snapping

    /// Drops pieces at a proposed offset (translation from their solved position) and resolves
    /// snapping atomically.
    ///
    /// Resolution order (deterministic):
    /// 1. **Final position** — if the pieces are within `tolerance.lock` of their solved
    ///    position, or touch a locked neighbour within `tolerance.connect`, they lock in place.
    /// 2. **Closest neighbour** — otherwise the adjacent group with the smallest misalignment
    ///    (≤ `tolerance.connect`, ties broken by group id) is the target; the dropped pieces move
    ///    to its offset, so the stationary group does not move.
    /// 3. **Additional connections** — every other adjacent group (transitively) whose offset is
    ///    within `tolerance.connect` of the final offset joins too, so several connections can be
    ///    made by a single drop. If the merged result sits within lock tolerance of the solution
    ///    it locks.
    ///
    /// Only genuine grid neighbours are ever considered, so similar-looking pieces can never join.
    @discardableResult
    public mutating func drop(_ source: DragSource, at proposed: CGPoint, tolerance: SnapTolerance) -> DropResult? {
        let moving: [PieceID]
        let sourceGroup: GroupID?
        switch source {
        case .tray(let piece):
            guard state.tray.contains(piece) else { return nil }
            moving = [piece]
            sourceGroup = nil
        case .group(let id):
            guard let group = state.groups[id] else { return nil }
            moving = group.pieces
            sourceGroup = id
        }
        guard proposed.x.isFinite, proposed.y.isFinite else { return nil }
        let movingSet = Set(moving)

        // Candidate neighbours of the dragged pieces.
        var touchesLocked = false
        var candidates: [GroupID: CGFloat] = [:]
        for piece in moving {
            for neighbor in geometry.pieces[piece].neighbors where !movingSet.contains(neighbor) {
                if state.locked.contains(neighbor) {
                    touchesLocked = true
                } else if let g = groupOfPiece[neighbor], g != sourceGroup, let other = state.groups[g] {
                    candidates[g] = (proposed - other.offset).length
                }
            }
        }

        var kind: DropResult.Kind = .placed
        var finalOffset = proposed
        let distanceToSolution = proposed.length
        if distanceToSolution <= tolerance.lock || (touchesLocked && distanceToSolution <= tolerance.connect) {
            kind = .locked
            finalOffset = .zero
        } else if let target = candidates
                    .filter({ $0.value <= tolerance.connect })
                    .min(by: { $0.value == $1.value ? $0.key < $1.key : $0.value < $1.value }) {
            kind = .connected
            finalOffset = state.groups[target.key]!.offset
        }

        var absorbed: [GroupID: CGPoint] = [:]
        var included = movingSet
        if kind != .placed {
            var result = collectConnections(from: moving, excluding: sourceGroup, offset: finalOffset, tolerance: tolerance.connect)
            // A merge that lands (almost) on the solution, or that now touches a locked piece
            // close enough, locks into the final position.
            if kind == .connected,
               finalOffset.length <= tolerance.lock || (result.touchesLocked && finalOffset.length <= tolerance.connect) {
                kind = .locked
                finalOffset = .zero
                result = collectConnections(from: moving, excluding: sourceGroup, offset: .zero, tolerance: tolerance.connect)
            }
            absorbed = result.absorbed
            included = result.included
        }

        // Apply all changes to a copy, then commit at once.
        var next = state
        if case .tray(let piece) = source { next.tray.removeAll { $0 == piece } }

        var removed: [GroupID] = []
        var survivor: GroupID?
        var newlyLocked: [PieceID] = []
        let allPieces = included.sorted()

        if kind == .locked {
            if let sourceGroup { next.groups[sourceGroup] = nil; removed.append(sourceGroup) }
            for g in absorbed.keys.sorted() { next.groups[g] = nil; removed.append(g) }
            for piece in allPieces { next.locked.insert(piece) }
            newlyLocked = allPieces
        } else {
            let contenders = (sourceGroup.map { [$0] } ?? []) + absorbed.keys.sorted()
            let chosen = contenders.max { lhs, rhs in
                let l = state.groups[lhs]!.pieces.count, r = state.groups[rhs]!.pieces.count
                return l == r ? lhs > rhs : l < r
            }
            let id: GroupID
            if let chosen {
                id = chosen
            } else {
                id = next.nextGroupID
                next.nextGroupID += 1
            }
            for g in contenders where g != id { next.groups[g] = nil; removed.append(g) }
            next.groups[id] = PieceGroup(id: id, pieces: allPieces, offset: finalOffset, z: next.nextZ)
            next.nextZ += 1
            survivor = id
        }

        let completed = next.locked.count == geometry.pieceCount && !isComplete
        state = next
        groupOfPiece = PuzzleEngine.buildIndex(state: state, pieceCount: geometry.pieceCount)
        assertValid()

        return DropResult(kind: kind, movedPieces: moving.sorted(), groupID: survivor, finalOffset: finalOffset,
                          removedGroups: removed, absorbedGroups: absorbed, newlyLocked: newlyLocked,
                          connectionCount: absorbed.count + (kind == .locked && touchesLocked ? 1 : 0),
                          completedPuzzle: completed)
    }

    /// Breadth-first search for stationary neighbouring groups aligned with `offset`.
    private func collectConnections(from moving: [PieceID], excluding sourceGroup: GroupID?, offset: CGPoint,
                                    tolerance: CGFloat) -> (absorbed: [GroupID: CGPoint], included: Set<PieceID>, touchesLocked: Bool) {
        var absorbed: [GroupID: CGPoint] = [:]
        var included = Set(moving)
        var queue = moving
        var touchesLocked = false
        while let piece = queue.popLast() {
            for neighbor in geometry.pieces[piece].neighbors where !included.contains(neighbor) {
                if state.locked.contains(neighbor) { touchesLocked = true; continue }
                guard let g = groupOfPiece[neighbor], g != sourceGroup, absorbed[g] == nil,
                      let group = state.groups[g] else { continue }
                if (group.offset - offset).length <= tolerance {
                    absorbed[g] = group.offset
                    for member in group.pieces where !included.contains(member) {
                        included.insert(member)
                        queue.append(member)
                    }
                }
            }
        }
        return (absorbed, included, touchesLocked)
    }

    // MARK: - Tray

    /// Returns a single loose piece to the tray at `index` (clamped). Connected groups are
    /// never returned, so a group can't be broken apart by dragging it over the tray.
    @discardableResult
    public mutating func returnToTray(_ groupID: GroupID, at index: Int) -> Bool {
        guard let group = state.groups[groupID], group.pieces.count == 1 else { return false }
        var next = state
        next.groups[groupID] = nil
        next.tray.insert(group.pieces[0], at: min(max(index, 0), next.tray.count))
        state = next
        groupOfPiece[group.pieces[0]] = nil
        assertValid()
        return true
    }

    /// Resets the puzzle: every piece back in the tray with a new random order.
    public mutating func restart(shuffleSeed: UInt64) {
        state = .newGame(pieceCount: geometry.pieceCount, shuffleSeed: shuffleSeed)
        groupOfPiece = PuzzleEngine.buildIndex(state: state, pieceCount: geometry.pieceCount)
    }

    // MARK: - Invariants

    /// Checks every game-state invariant. Returns an empty array when the state is valid.
    public func validate() -> [InvariantViolation] {
        var problems: [String] = []
        let n = geometry.pieceCount
        var seen = [Int](repeating: 0, count: n)
        func mark(_ piece: PieceID, _ place: String) {
            guard piece >= 0 && piece < n else { problems.append("\(place) contains unknown piece \(piece)"); return }
            seen[piece] += 1
        }
        state.tray.forEach { mark($0, "tray") }
        state.locked.forEach { mark($0, "locked set") }
        for (key, group) in state.groups {
            if key != group.id { problems.append("group key \(key) does not match id \(group.id)") }
            if group.pieces.isEmpty { problems.append("group \(group.id) is empty") }
            if group.pieces != group.pieces.sorted() || Set(group.pieces).count != group.pieces.count {
                problems.append("group \(group.id) members are not unique and sorted")
            }
            if group.id >= state.nextGroupID { problems.append("group id \(group.id) ≥ nextGroupID") }
            if group.z >= state.nextZ { problems.append("group \(group.id) z ≥ nextZ") }
            if !group.offset.x.isFinite || !group.offset.y.isFinite { problems.append("group \(group.id) has a non-finite offset") }
            group.pieces.forEach { mark($0, "group \(group.id)") }
            // Members must form one connected set of genuine neighbours.
            if let first = group.pieces.first, group.pieces.allSatisfy({ $0 >= 0 && $0 < n }) {
                let members = Set(group.pieces)
                var reached: Set<PieceID> = [first]
                var stack = [first]
                while let p = stack.popLast() {
                    for q in geometry.pieces[p].neighbors where members.contains(q) && !reached.contains(q) {
                        reached.insert(q); stack.append(q)
                    }
                }
                if reached.count != members.count { problems.append("group \(group.id) is not a connected set of neighbours") }
            }
        }
        for piece in 0..<n where seen[piece] != 1 {
            problems.append("piece \(piece) is accounted for \(seen[piece]) times")
        }
        if PuzzleEngine.buildIndex(state: state, pieceCount: n) != groupOfPiece {
            problems.append("group index is out of sync with state")
        }
        return problems.map(InvariantViolation.init(description:))
    }

    private func assertValid() {
        #if DEBUG
        let problems = validate()
        assert(problems.isEmpty, "Puzzle invariants violated: \(problems)")
        #endif
    }
}
