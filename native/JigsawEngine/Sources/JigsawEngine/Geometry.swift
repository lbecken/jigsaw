import Foundation

// MARK: - Point arithmetic
//
// The engine uses Foundation's CGPoint / CGSize / CGRect (available on every platform,
// including Linux) so the app can use engine values directly with UIKit and Core Graphics.
// Offsets and vectors are also expressed as CGPoint to avoid depending on CGVector.

public extension CGPoint {
    static func + (lhs: CGPoint, rhs: CGPoint) -> CGPoint { CGPoint(x: lhs.x + rhs.x, y: lhs.y + rhs.y) }
    static func - (lhs: CGPoint, rhs: CGPoint) -> CGPoint { CGPoint(x: lhs.x - rhs.x, y: lhs.y - rhs.y) }
    static func * (lhs: CGPoint, rhs: CGFloat) -> CGPoint { CGPoint(x: lhs.x * rhs, y: lhs.y * rhs) }
    static func * (lhs: CGFloat, rhs: CGPoint) -> CGPoint { CGPoint(x: rhs.x * lhs, y: rhs.y * lhs) }
    static func / (lhs: CGPoint, rhs: CGFloat) -> CGPoint { CGPoint(x: lhs.x / rhs, y: lhs.y / rhs) }
    static prefix func - (p: CGPoint) -> CGPoint { CGPoint(x: -p.x, y: -p.y) }
    static func += (lhs: inout CGPoint, rhs: CGPoint) { lhs = lhs + rhs }
    static func -= (lhs: inout CGPoint, rhs: CGPoint) { lhs = lhs - rhs }

    var length: CGFloat { (x * x + y * y).squareRoot() }

    func distance(to other: CGPoint) -> CGFloat { (self - other).length }

    /// Linear interpolation between two points.
    static func lerp(_ a: CGPoint, _ b: CGPoint, _ t: CGFloat) -> CGPoint {
        CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
    }
}

public extension CGRect {
    var center: CGPoint { CGPoint(x: midX, y: midY) }

    func offsetBy(_ p: CGPoint) -> CGRect { offsetBy(dx: p.x, dy: p.y) }

    /// Smallest rectangle containing all the given rectangles (`.null` for an empty sequence).
    static func union<S: Sequence>(_ rects: S) -> CGRect where S.Element == CGRect {
        rects.reduce(CGRect.null) { $0.union($1) }
    }
}

// MARK: - Bézier paths

/// A single path segment. Pieces are built from straight border lines and cubic Bézier curves.
public enum PathSegment: Equatable, Sendable {
    case line(to: CGPoint)
    case cubic(to: CGPoint, control1: CGPoint, control2: CGPoint)

    public var end: CGPoint {
        switch self {
        case .line(let to): return to
        case .cubic(let to, _, _): return to
        }
    }
}

/// An open or closed vector path made of lines and cubic Bézier segments.
///
/// All piece outlines are expressed in puzzle world coordinates (y grows downwards,
/// matching UIKit), relative to the solved puzzle.
public struct BezierPath: Equatable, Sendable {
    public var start: CGPoint
    public var segments: [PathSegment]

    public init(start: CGPoint, segments: [PathSegment] = []) {
        self.start = start
        self.segments = segments
    }

    public var end: CGPoint { segments.last?.end ?? start }

    /// The same curve traversed in the opposite direction. Reversal is exact: the reversed
    /// path contains precisely the same control points, which is what guarantees that two
    /// neighbouring pieces share an identical boundary.
    public func reversed() -> BezierPath {
        var points: [CGPoint] = [start]
        for segment in segments { points.append(segment.end) }
        var result = BezierPath(start: end)
        for index in stride(from: segments.count - 1, through: 0, by: -1) {
            let target = points[index]
            switch segments[index] {
            case .line:
                result.segments.append(.line(to: target))
            case .cubic(_, let c1, let c2):
                result.segments.append(.cubic(to: target, control1: c2, control2: c1))
            }
        }
        return result
    }

    /// Appends another path that starts where this one ends.
    public mutating func append(_ other: BezierPath) {
        segments.append(contentsOf: other.segments)
    }

    public func translated(by delta: CGPoint) -> BezierPath {
        BezierPath(start: start + delta, segments: segments.map { segment in
            switch segment {
            case .line(let to): return .line(to: to + delta)
            case .cubic(let to, let c1, let c2): return .cubic(to: to + delta, control1: c1 + delta, control2: c2 + delta)
            }
        })
    }

    /// Exact axis-aligned bounding box of the curve (not of its control polygon).
    public var bounds: CGRect {
        var minX = start.x, maxX = start.x, minY = start.y, maxY = start.y
        func include(_ p: CGPoint) {
            minX = min(minX, p.x); maxX = max(maxX, p.x)
            minY = min(minY, p.y); maxY = max(maxY, p.y)
        }
        var current = start
        for segment in segments {
            switch segment {
            case .line(let to):
                include(to)
            case .cubic(let to, let c1, let c2):
                include(to)
                for t in BezierPath.extremaParameters(current.x, c1.x, c2.x, to.x) {
                    include(BezierPath.point(current, c1, c2, to, t))
                }
                for t in BezierPath.extremaParameters(current.y, c1.y, c2.y, to.y) {
                    include(BezierPath.point(current, c1, c2, to, t))
                }
            }
            current = segment.end
        }
        return CGRect(x: minX, y: minY, width: maxX - minX, height: maxY - minY)
    }

    /// Approximates the path with a polyline. Cubic segments are subdivided uniformly.
    public func flattened(stepsPerCurve: Int = 12) -> [CGPoint] {
        var result: [CGPoint] = [start]
        var current = start
        for segment in segments {
            switch segment {
            case .line(let to):
                result.append(to)
            case .cubic(let to, let c1, let c2):
                for i in 1...stepsPerCurve {
                    let t = CGFloat(i) / CGFloat(stepsPerCurve)
                    result.append(BezierPath.point(current, c1, c2, to, t))
                }
            }
            current = segment.end
        }
        return result
    }

    /// Evaluates a cubic Bézier curve.
    public static func point(_ p0: CGPoint, _ p1: CGPoint, _ p2: CGPoint, _ p3: CGPoint, _ t: CGFloat) -> CGPoint {
        let mt = 1 - t
        let a = mt * mt * mt
        let b = 3 * mt * mt * t
        let c = 3 * mt * t * t
        let d = t * t * t
        return CGPoint(x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
                       y: a * p0.y + b * p1.y + c * p2.y + d * p3.y)
    }

    /// Parameters in (0, 1) where the derivative of a 1-D cubic Bézier is zero.
    static func extremaParameters(_ p0: CGFloat, _ p1: CGFloat, _ p2: CGFloat, _ p3: CGFloat) -> [CGFloat] {
        // Derivative: 3[(p1-p0)(1-t)^2 + 2(p2-p1)(1-t)t + (p3-p2)t^2] = a t^2 + b t + c
        let a = -p0 + 3 * p1 - 3 * p2 + p3
        let b = 2 * (p0 - 2 * p1 + p2)
        let c = p1 - p0
        var roots: [CGFloat] = []
        if abs(a) < 1e-12 {
            if abs(b) > 1e-12 { roots.append(-c / b) }
        } else {
            let discriminant = b * b - 4 * a * c
            if discriminant >= 0 {
                let s = discriminant.squareRoot()
                roots.append((-b + s) / (2 * a))
                roots.append((-b - s) / (2 * a))
            }
        }
        return roots.filter { $0 > 0 && $0 < 1 }
    }
}

// MARK: - Polygon helpers (hit testing)

public enum Polygon {
    /// Even-odd point-in-polygon test. The polygon is treated as closed.
    public static func contains(_ polygon: [CGPoint], _ point: CGPoint) -> Bool {
        guard polygon.count >= 3 else { return false }
        var inside = false
        var j = polygon.count - 1
        for i in 0..<polygon.count {
            let pi = polygon[i], pj = polygon[j]
            if (pi.y > point.y) != (pj.y > point.y) {
                let xCross = (pj.x - pi.x) * (point.y - pi.y) / (pj.y - pi.y) + pi.x
                if point.x < xCross { inside.toggle() }
            }
            j = i
        }
        return inside
    }

    /// Shortest distance from a point to the polygon boundary.
    public static func distanceToBoundary(_ polygon: [CGPoint], _ point: CGPoint) -> CGFloat {
        guard !polygon.isEmpty else { return .infinity }
        var best = CGFloat.infinity
        var j = polygon.count - 1
        for i in 0..<polygon.count {
            best = min(best, segmentDistance(point, polygon[j], polygon[i]))
            j = i
        }
        return best
    }

    static func segmentDistance(_ p: CGPoint, _ a: CGPoint, _ b: CGPoint) -> CGFloat {
        let ab = b - a
        let lengthSquared = ab.x * ab.x + ab.y * ab.y
        guard lengthSquared > 0 else { return p.distance(to: a) }
        var t = ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / lengthSquared
        t = min(max(t, 0), 1)
        return p.distance(to: a + ab * t)
    }

    /// Signed area (positive for clockwise polygons in a y-down coordinate system).
    public static func signedArea(_ polygon: [CGPoint]) -> CGFloat {
        guard polygon.count >= 3 else { return 0 }
        var area: CGFloat = 0
        var j = polygon.count - 1
        for i in 0..<polygon.count {
            area += (polygon[j].x * polygon[i].y) - (polygon[i].x * polygon[j].y)
            j = i
        }
        return area / 2
    }
}

// MARK: - View transform

/// Maps puzzle world coordinates to a view's coordinate space:
/// `view = world * scale + translation`.
///
/// Coordinate spaces used by the app:
/// - **Puzzle world**: the solved puzzle occupies `(0, 0, puzzleSize)`; one cell is ~100 units.
///   All persistent positions (group offsets) are stored in this space.
/// - **Board viewport**: the board scroll view's visible region (world × zoom − scroll offset).
/// - **Screen / root view**: the gameplay controller's root view, used by the drag overlay.
/// - **Piece-local**: a piece's texture space, `world − piece.bounds.origin`.
public struct ViewTransform: Equatable, Sendable {
    public var scale: CGFloat
    public var translation: CGPoint

    public init(scale: CGFloat, translation: CGPoint) {
        precondition(scale > 0, "ViewTransform scale must be positive")
        self.scale = scale
        self.translation = translation
    }

    public static let identity = ViewTransform(scale: 1, translation: .zero)

    public func toView(_ world: CGPoint) -> CGPoint { world * scale + translation }
    public func toWorld(_ view: CGPoint) -> CGPoint { (view - translation) / scale }

    public func toView(_ rect: CGRect) -> CGRect {
        CGRect(origin: toView(rect.origin), size: CGSize(width: rect.width * scale, height: rect.height * scale))
    }

    public func toWorld(_ rect: CGRect) -> CGRect {
        CGRect(origin: toWorld(rect.origin), size: CGSize(width: rect.width / scale, height: rect.height / scale))
    }

    public func toWorld(distance: CGFloat) -> CGFloat { distance / scale }
    public func toView(distance: CGFloat) -> CGFloat { distance * scale }
}
