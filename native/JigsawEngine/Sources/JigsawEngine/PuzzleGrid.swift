import Foundation

/// Rows and columns of a puzzle.
public struct GridDimensions: Equatable, Hashable, Codable, Sendable {
    public let rows: Int
    public let columns: Int

    public init(rows: Int, columns: Int) {
        precondition(rows >= 1 && columns >= 1)
        self.rows = rows
        self.columns = columns
    }

    public var pieceCount: Int { rows * columns }

    /// Piece-count choices offered when creating a puzzle (approximate targets).
    public static let pieceCountOptions: [Int] = [12, 24, 48, 96, 150, 200, 300, 500]

    /// Picks the grid whose piece count is close to `targetCount` while keeping individual
    /// cells as square as possible for the given image aspect ratio (width / height).
    ///
    /// The image itself is never distorted: cells simply become `width/columns` by
    /// `height/rows`, and this search keeps that ratio close to 1.
    public static func best(forTargetCount targetCount: Int, aspectRatio: Double) -> GridDimensions {
        precondition(aspectRatio > 0, "aspect ratio must be positive")
        let target = max(4, targetCount)
        let idealColumns = (Double(target) * aspectRatio).squareRoot()

        var best: GridDimensions?
        var bestScore = Double.infinity
        let lower = max(2, Int(idealColumns * 0.5))
        let upper = max(lower, Int((idealColumns * 1.6).rounded(.up)) + 1)
        for columns in lower...upper {
            let idealRows = Double(target) / Double(columns)
            for rows in max(2, Int(idealRows.rounded(.down)) - 1)...max(2, Int(idealRows.rounded(.up)) + 1) {
                let count = rows * columns
                // Cell aspect ratio: (imageWidth / columns) / (imageHeight / rows)
                let cellAspect = aspectRatio * Double(rows) / Double(columns)
                let squareness = abs(log(cellAspect))          // 0 for perfectly square cells
                let countError = abs(Double(count - target)) / Double(target)
                let score = countError * 1.0 + squareness * 1.6
                if score < bestScore - 1e-9 {
                    bestScore = score
                    best = GridDimensions(rows: rows, columns: columns)
                }
            }
        }
        return best ?? GridDimensions(rows: 2, columns: 2)
    }
}
