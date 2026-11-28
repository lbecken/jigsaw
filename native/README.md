# Native engine (Swift)

`JigsawEngine` is a Swift package with the same gameplay core as the web app's
`web/src/engine/`. It was written first, before the project switched to a web-first
version. It is kept as the foundation for a future native iPad app (SwiftUI shell plus a
UIKit/Core Animation board).

- **Platforms:** iOS 17+, macOS 14+, Linux.
- **Dependencies:** Foundation only. It uses `CGPoint`/`CGRect`, so values plug straight
  into UIKit and Core Graphics.
- **Contents:**
  - deterministic geometry: grid selection, shared Bézier edges and the piece shape;
  - the group/snap/lock engine with atomic drops and invariant validation;
  - `GameplayTuning`, `TableLayout` and `ViewTransform`;
  - the versioned `SavedGame` format.
- **Compatibility:** the geometry is bit-identical to the TypeScript port for the same
  seed (control points match exactly). Puzzles therefore look the same on both
  platforms, and save formats can be bridged later.

```bash
cd native/JigsawEngine
swift test
```

All 23 tests pass on Linux with Swift 6.2. They cover geometry (complementary edges,
borders, tiling, no overlaps) and gameplay (locking, connections, multiple connections,
group locking, tray return, completion, save/restore, and invariants under random
play).
