import Foundation

/// Deterministic pseudo-random generator (SplitMix64).
///
/// Puzzle geometry must be reproducible from a seed forever, so the engine never relies on
/// the standard library's `random(in:using:)` or `shuffle(using:)` (whose algorithms are not
/// guaranteed to stay stable between Swift versions). All derived values are computed here.
public struct SeededRandom: Sendable {
    private var state: UInt64

    public init(seed: UInt64) {
        state = seed
    }

    public mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }

    /// Uniform double in [0, 1) using the top 53 bits.
    public mutating func nextUnit() -> Double {
        Double(next() >> 11) * (1.0 / 9_007_199_254_740_992.0)
    }

    /// Uniform value in [lower, upper).
    public mutating func uniform(_ lower: Double, _ upper: Double) -> Double {
        lower + (upper - lower) * nextUnit()
    }

    /// Symmetric jitter in [-amount, amount).
    public mutating func jitter(_ amount: Double) -> Double {
        uniform(-amount, amount)
    }

    public mutating func nextBool() -> Bool {
        next() & 1 == 1
    }

    /// Uniform integer in 0..<upperBound (rejection sampling, unbiased).
    public mutating func nextInt(below upperBound: Int) -> Int {
        precondition(upperBound > 0)
        let bound = UInt64(upperBound)
        let threshold = (0 &- bound) % bound
        while true {
            let value = next()
            if value >= threshold { return Int(value % bound) }
        }
    }

    /// Deterministic Fisher–Yates shuffle.
    public mutating func shuffled<T>(_ array: [T]) -> [T] {
        var result = array
        guard result.count > 1 else { return result }
        for i in stride(from: result.count - 1, to: 0, by: -1) {
            let j = nextInt(below: i + 1)
            if i != j { result.swapAt(i, j) }
        }
        return result
    }

    /// A random 32-bit seed suitable for storing in JSON without precision loss.
    public static func makeSeed() -> UInt32 {
        UInt32.random(in: 1...UInt32.max)
    }
}
