// Deterministic pseudo-random generator (SplitMix64), bit-identical to the Swift engine.
//
// Puzzle geometry must be reproducible from its seed forever, so the engine never uses
// Math.random() for anything that affects the puzzle. BigInt is used for exact 64-bit
// arithmetic; generation needs only a few thousand values, so speed is irrelevant.

const MASK = (1n << 64n) - 1n;
const TWO_POW_53 = 9007199254740992;

export class SeededRandom {
  private state: bigint;

  constructor(seed: bigint | number) {
    this.state = BigInt.asUintN(64, BigInt(seed));
  }

  next(): bigint {
    this.state = (this.state + 0x9e3779b97f4a7c15n) & MASK;
    let z = this.state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK;
    return z ^ (z >> 31n);
  }

  /** Uniform double in [0, 1) from the top 53 bits. */
  nextUnit(): number {
    return Number(this.next() >> 11n) * (1 / TWO_POW_53);
  }

  uniform(lower: number, upper: number): number {
    return lower + (upper - lower) * this.nextUnit();
  }

  jitter(amount: number): number {
    return this.uniform(-amount, amount);
  }

  nextBool(): boolean {
    return (this.next() & 1n) === 1n;
  }

  /** Unbiased integer in [0, upperBound). */
  nextInt(upperBound: number): number {
    if (upperBound <= 0) throw new Error('upperBound must be positive');
    const bound = BigInt(upperBound);
    const threshold = ((MASK + 1n - bound) & MASK) % bound;
    for (;;) {
      const value = this.next();
      if (value >= threshold) return Number(value % bound);
    }
  }

  /** Deterministic Fisher–Yates shuffle (returns a copy). */
  shuffled<T>(array: readonly T[]): T[] {
    const result = array.slice();
    for (let i = result.length - 1; i > 0; i--) {
      const j = this.nextInt(i + 1);
      if (i !== j) [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  /** A random 32-bit seed (safe to store as a JSON number). */
  static makeSeed(): number {
    const buffer = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buffer);
    return buffer[0] || 1;
  }
}
