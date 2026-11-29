# Jigsaw

A calm, premium jigsaw-puzzle app for iPad that turns your own photos into real
jigsaw puzzles. There are no timers, scores, ads, accounts or tracking. You choose
a photo and a piece count, then drag pieces from a scrolling tray onto the board.
Pieces snap together with a soft click, and you can leave whenever you like.

The first version is a **web app** (an installable PWA) built for Safari on iPadOS.
It works fully offline, and photos never leave the device. A **Swift engine** with the
same algorithms lives in [`native/`](native/README.md) for a later native app.

---

## Contents

1. [Playing on your iPad](#playing-on-your-ipad)
2. [Development](#development)
3. [Architecture](#architecture)
4. [Puzzle generation](#puzzle-generation)
5. [Rendering](#rendering)
6. [Touch interaction](#touch-interaction)
7. [Snapping and groups](#snapping-and-groups)
8. [Persistence](#persistence)
9. [UX tuning guide](#ux-tuning-guide)
10. [Testing](#testing)
11. [Known limitations](#known-limitations)
12. [Decisions and assumptions](#decisions-and-assumptions)

---

## Playing on your iPad

### One-time setup (GitHub Pages)

1. On GitHub, open **lbecken/jigsaw → Settings → Pages → Build and deployment** and set
   **Source** to **GitHub Actions**.
2. The *Deploy to GitHub Pages* workflow builds, tests and publishes the app on every
   push to `claude/main` (the default branch) or `main`. You can also run it by hand from
   the **Actions** tab (**Run workflow**).
3. The app is then served at **https://lbecken.github.io/jigsaw/**.

### Install on the iPad

1. Open the address in **Safari**.
2. Tap **Share → Add to Home Screen**.
3. Open it once from the Home Screen while online. After that it works offline.

Launch it from the Home Screen icon rather than a Safari tab: it runs full screen with no
address bar or tabs. In a browser tab, use **Settings (⚙︎) → Full screen** instead. The Home Screen app runs
full-screen, has no Safari swipe-back gesture, and its storage is protected from
Safari's automatic clean-up of website data.

### Your data

- Imported photos and puzzle progress are stored in the app's private storage
  (IndexedDB) on the iPad. Nothing is uploaded, and there is no analytics or network
  API.
- Puzzles keep working even if you delete the original photo.
- **Deleting the Home Screen app deletes its puzzles.** Back them up first (below).

### Backup and restore

- **Back up everything:** in the library, tap **⋯ → Back Up All Puzzles…**, then **Save…**.
  On the iPad the share sheet opens: choose **Save to Files** (iCloud Drive keeps it off the
  device). On a computer the file downloads.
- **Export one puzzle:** use the card's **⋯ → Export Puzzle…**.
- **Restore:** tap **⋯ → Restore from Backup…** (or **Restore from Backup…** on the empty
  library) and pick the file.
- **What's in the file:** a standard `.zip` holding each puzzle's photo, thumbnail and full
  progress (groups, locked pieces, tray order, zoom). It opens in Files or any unzip tool.
- **Restoring merges.** New puzzles are added. A puzzle you already have is replaced only if
  the backup's copy was played more recently, so restoring never overwrites newer progress,
  and restoring the same file twice changes nothing. Damaged entries are skipped and
  reported.
- Updating the app (a new deploy) keeps your puzzles: the data is tied to the address,
  not to the app version.

---

## Development

Requirements: Node.js 22 and npm. All commands run in `web/`.

| Command | Purpose |
| --- | --- |
| `npm ci` | Install exact dependency versions |
| `npm run dev` | Dev server at http://localhost:5173 (`--host`, so an iPad on the same Wi-Fi can open `http://<your-mac>:5173`) |
| `npm test` | Engine unit tests (Vitest) |
| `npm run typecheck` | TypeScript type check |
| `npm run build` | Type check and production build into `web/dist` (includes the offline service worker) |
| `npm run preview` | Serve the production build |
| `npm run e2e` | End-to-end touch tests against a running dev server (needs `playwright` and Chromium) |
| `npm run icons` | Regenerate the app icons from the engine's piece shape |

Development-only URL options:

- `?tuning`: adds **Tuning…** to the in-game settings menu, with live sliders for every
  gameplay parameter (see the [UX tuning guide](#ux-tuning-guide)).
- `?play=<puzzle id>`: opens a puzzle directly (dev server only).

Dependencies are kept small: **PixiJS 8.22** (WebGL rendering), plus TypeScript, Vite and
Vitest for development. The UI uses no framework.

---

## Architecture

```
web/src/
  engine/        Pure TypeScript gameplay core: no DOM, no rendering, fully unit tested
    geometry.ts        Points, rects, Bézier paths, polygons, ViewTransform (world ⇄ view)
    random.ts          SplitMix64 seeded generator (bit-identical to Swift)
    grid.ts            Rows/columns from a piece-count target and the image aspect ratio
    puzzleGeometry.ts  Deterministic piece shapes (shared edges, flat borders)
    engine.ts          Game state, groups, snapping/merging, tray, invariants
    tuning.ts          GameplayTuning (all feel parameters), snap tolerance, table layout
    savedGame.ts       Versioned save format and library summary
  render/
    pieceRaster.ts     Cuts piece bitmaps + shadows from the photo (Canvas 2D)
    textureWorker.ts   Runs the rasteriser off the main thread (OffscreenCanvas)
    PuzzleTextures.ts  Turns rasters into GPU textures (mipmapped)
  game/
    GameScreen.ts      Loads a puzzle; DOM chrome: toolbar, settings, completion card
    GameView.ts        Pixi app, touch routing, drag lifecycle, zoom/pan, frame loop
    BoardView.ts       Board rendering: frame, locked layer, loose group nodes, camera
    TrayView.ts        Tray layout, iOS-like scroll physics, slot animations
    GameSession.ts     Owns the engine for an open puzzle, debounced ordered saves
    Tween.ts, TuningPanel.ts, game.css
  services/
    store.ts           IndexedDB (summaries, saves, images), atomic transactions
    imageImport.ts     Decode, orientation, crop, downsample, thumbnail, create puzzle
    audio.ts           Click sounds synthesised with Web Audio
    settings.ts        User settings and live tuning (localStorage)
    puzzleActions.ts   Restart a puzzle
  ui/                  Library, new-puzzle flow (photo, crop, piece count), dialogs, menus
  main.ts              App shell and navigation
native/JigsawEngine/   Swift package: the same engine, for a future native iPad app
```

**One source of truth.** `PuzzleEngine.state` holds the tray order, the locked set and
the loose groups. The board, the tray and the save file are all derived from it. A drag
never changes the engine; only a drop does, so a cancelled gesture can't corrupt state.

**Frame loop.** Pixi's automatic ticker is off. The game renders on demand: a frame is
requested by touch movement or a running animation, and the loop stops when idle,
which saves battery.

---

## Puzzle generation

**Piece counts.** The new-puzzle screen offers 48, 64, 80, 96, 150, 200, 300 and 500
(`PIECE_COUNT_OPTIONS` in `web/src/engine/grid.ts`; edit that one list to change them).

**Grid.** For a target piece count *N* and image aspect ratio *a*, nearby (rows,
columns) pairs are scored on how far the count is from *N* and how far cells are from
square (`|count−N|/N + 1.6·|ln(cell aspect)|`). The image is never distorted: each cell
is simply `width/columns × height/rows`. The new-puzzle screen shows the actual result,
e.g. "8 × 6 · 48 pieces".

**World units.** The solved puzzle occupies `(0, 0, width, rows × 100)`, so a cell is
about 100 units. All saved positions use these units, never screen pixels.

**Shared edges.** Every interior cut between two neighbours is generated once and stored.
One piece traces the edge forwards; its neighbour traces exactly the same control points
in reverse. A tab on one side is therefore a perfect socket on the other, with no gap
and no overlap (verified by tests). Border edges are straight lines.

**Shape.** Each edge is six cubic Bézier segments: shoulder → pinched neck → round head
(quarter-circle arcs) → neck → shoulder. All joins are tangent-continuous. Per-edge
jitter varies the knob position, size, roundness and lean, and gives the flat parts a
gentle wave. Consecutive edges on one cut line share tangents at the grid vertex, so a
cut reads as one flowing line, like a real die-cut puzzle.

**Determinism.** A puzzle is fully described by its grid, a 32-bit seed, the image
aspect ratio and a `geometryVersion`. The generator uses its own SplitMix64 random
generator, never `Math.random`, so a save regenerates identical shapes forever. If the
shape algorithm ever changes, bump `CURRENT_GEOMETRY_VERSION` and keep the old path for
old saves. The TypeScript and Swift generators produce identical control points
(checked to a maximum difference of 0.0).

---

## Rendering

- **GPU scene (PixiJS / WebGL).** The board, the tray and a drag layer above both share
  one canvas. Because the dragged piece lives in the top layer, crossing between tray and
  board never flickers.
- **Piece textures** are rendered once per puzzle load, in a Web Worker:
  - The photo region under each piece, including the image inside its tabs, is cut
    along the vector outline with antialiasing.
  - A very subtle bevel (light upper-left, shade lower-right) makes pieces read as
    physical objects.
  - The mask is dilated by about half a pixel, so neighbours overlap by a hair with
    identical image content. This removes background seams between connected pieces.
- **Texture budget.** Resolution is chosen per puzzle to stay under about 20 megapixels
  of textures in total: up to 360 px per cell for small puzzles, about 125 px for 500
  pieces. Textures are mipmapped for clean zoomed-out rendering.
- **Shadows** are pre-blurred bitmaps (no per-frame blur). In a group, all shadows are
  drawn beneath all pieces, so connected pieces never shadow each other. While a piece is
  held, its shadow deepens and drops further.
- **Completion** cross-fades to the original photo, so the finished image is exactly the
  source, with no seams.

---

## Touch interaction

All thresholds below are tuning parameters.

- **Board.**
  - A finger on a loose piece starts the drag immediately: no long press, no movement
    threshold. The piece stays anchored at the exact point you grabbed.
  - Hit testing uses the real piece outline, plus a small tolerance in points so small
    pieces are easy to catch. The topmost piece wins.
  - One finger on empty space pans, with inertia. Two fingers pinch-zoom around the
    gesture centre.
- **Tray.**
  - The tray is a custom horizontal scroller with iOS-like physics: 1:1 tracking,
    momentum with exponential deceleration, rubber-banding and a damped spring back.
  - A touch on a piece is classified once it moves 7 pt. Mostly upward (within about 57°
    of vertical) lifts the piece; anything else scrolls. The decision holds until the
    finger lifts, so the two never compete.
  - Holding still for 0.38 s also lifts the piece, which allows sideways drags out of the
    tray.
  - Touching a tray that is still coasting stops it, so you can scroll fast and
    immediately grab a piece.
- **Scale transition.** A tray piece is shown at tray size and glides to board size once
  your finger leaves the tray, staying anchored under the finger. A single piece dragged
  back over the tray shrinks to tray size, and its neighbours part to show where it will
  land.
- **Returning to the tray.** Dropping a single loose piece on the tray inserts it where
  you dropped it. Groups are never broken apart: a group dropped over the tray stays on
  the board, nudged up so it remains visible.
- **Zoomed in.** Dragging a piece near the edge of the board scrolls the board.
- **Multitouch and cancellation.**
  - A pinch that starts while a just-grabbed piece has barely moved (under 28 pt)
    cancels that drag and zooms. After that, the drag wins and extra fingers are
    ignored.
  - Touch cancellation, app backgrounding, window blur and rotation all cancel the
    active gesture. The piece animates back to its last committed position, so it can't
    be lost or duplicated.
- **Reachability.** The playing area ("table") is the puzzle plus a margin, widened to the
  screen's aspect ratio and grown to include every loose piece. Drops are clamped into
  it, and pieces are never left hidden behind the tray.
- **Fit button.** The puzzle fills the board with a slim margin. Tap again to show the
  whole table, including every loose piece.
- **Trackpad and mouse.** Scroll to pan; pinch or ⌘/Ctrl-scroll to zoom.

---

## Snapping and groups

**Group model.** Rotation is disabled, so every piece in a group shares one translation
(`offset`) from its solved position. Two genuine neighbours are perfectly aligned exactly
when their groups have equal offsets. As a result:

- Merging just assigns the target's offset, and alignment can never drift.
- Moving a group of 300 pieces is a single transform.
- A group is correctly placed exactly when its offset is (0, 0).

**Drop resolution.** Each drop is atomic and deterministic:

1. **Final position first.** If the pieces are within the *lock* tolerance of their
   solution, or touch a locked neighbour within the *connect* tolerance, they lock at
   offset (0, 0).
2. **Otherwise, closest neighbour.** Among adjacent groups (by the grid's neighbour
   relationships only, never by appearance), the one with the smallest misalignment
   within tolerance is the target. Ties go to the lowest group id. The dragged pieces
   move into alignment and the stationary group stays put.
3. **Additional connections.** Every other adjacent group, found transitively, that
   lines up within tolerance joins in the same drop. They glide the last few points into
   place, and one click plays.
4. **Merges that land on the solution lock.**

Only the dragged pieces' neighbours are examined, so there is no all-against-all search.

**Tolerances** start from the piece size (lock 22 %, connect 20 %). They are converted to
on-screen points and clamped to 14–46 pt, so snapping feels the same at every zoom
level. A hard cap of 42 % of a piece keeps the game from solving itself. Groups get
15 % extra.

**Invariants** are checked by `PuzzleEngine.validate()` in tests and on every load:

- Every piece is accounted for exactly once (tray, locked set or one group).
- Groups are non-empty, sorted, and connected sets of genuine neighbours.
- Ids and z-order are consistent, and offsets are finite.

---

## Persistence

- **IndexedDB stores:**

  | Store | Contents |
  | --- | --- |
  | `summaries` | Library info: piece count, progress, dates |
  | `saves` | Full game state |
  | `images` | Normalised photo plus thumbnail |

  A summary and its save are always written in one transaction, so they can't disagree,
  and an interrupted write leaves the previous version intact.
- **When it saves:**
  - Shortly after every meaningful change: placing, moving, connecting, locking or
    returning a piece.
  - Immediately when the app goes to the background.
  - When leaving the puzzle.
  - The camera and tray scroll are saved lazily.
  - Nothing is written during continuous drags, and writes are serialised so the newest
    state always wins.
- **Format.** `SavedGame` contains `formatVersion`, the puzzle descriptor (seed, grid,
  aspect ratio, geometry version), the tray order, locked pieces, groups (pieces, offset,
  z), the camera (zoom relative to fit plus the world centre, so it is
  screen-independent), the first visible tray piece and the edge filter. Loading rejects
  unknown future versions and any save that breaks an invariant.
- **Images.** Decoding goes through the browser, which applies EXIF orientation. Photos
  are then re-encoded as high-quality JPEG (92 %) at up to 3600 px on the long side and
  about 10.5 megapixels in total, well inside iPad Safari's canvas limits. Smaller images
  are never upscaled, and the original file is not kept. Transparent images are flattened
  onto a warm off-white background so no piece can be invisible.
- **Backups** (`services/backup.ts`, `services/zip.ts`) are ZIP files (stored, not
  compressed) with a versioned `jigsaw-backup.json` manifest. Every save is validated with
  the engine's invariants before it's written back.

---

## UX tuning guide

Every feel parameter lives in `GameplayTuning` (`web/src/engine/tuning.ts`), with the
defaults in `DEFAULT_TUNING`. Open the app with `?tuning` to adjust them live on the iPad
(Settings → Tuning…). Values persist on that device until you tap Reset. Copy good
values back into `DEFAULT_TUNING`.

| Parameter | Default | Effect |
| --- | --- | --- |
| `trayDragActivationDistance` | 7 pt | Finger travel before a tray touch becomes scroll or drag. Lower feels snappier; too low misreads shaky scrolls. |
| `upwardDragBias` / `horizontalScrollBias` | 1.0 / 0.65 | Drag when `up × upwardDragBias > |dx| × horizontalScrollBias` (≈57° cone). Raise the horizontal bias to favour scrolling. |
| `trayHoldToLiftDelay` | 0.38 s | Hold still to lift a tray piece in any direction (0 disables). |
| `trayDecelerationRate` | 0.998 /ms | Tray momentum (iOS default). Lower stops sooner. |
| `boardHitTolerance` | 10 pt | Grab distance around a piece outline. |
| `pinchCancelsDragDistance` | 28 pt | A pinch before the piece has moved this far zooms instead of dragging. |
| `edgeAutoScrollMargin` / `edgeAutoScrollSpeed` | 44 pt / 700 pt/s | Auto-scroll of a zoomed board while dragging near an edge. |
| `boardDecelerationRate` | 0.995 /ms | Board pan inertia. |
| `lockToleranceFraction` | 0.22 | Lock distance as a fraction of the piece size. |
| `connectToleranceFraction` | 0.20 | Piece-to-piece connect distance. |
| `groupToleranceMultiplier` | 1.15 | Extra tolerance for dragged groups. |
| `minSnapDistance` / `maxSnapDistance` | 14 / 46 pt | On-screen clamp for both tolerances. |
| `maxSnapFractionOfPiece` | 0.42 | Absolute cap, so snapping never jumps further than this. |
| `snapAnimationDuration` | 0.13 s | Magnetic glide into place. |
| `trayPieceSize` / `trayPieceSpacing` / `trayHeight` | 76 / 18 / 128 pt | Tray appearance, scaled by the Tray size setting (S 0.82×, M 1×, L 1.22×). |
| `pieceShadowOpacity` / `dragShadowOpacity` / `dragShadowOffset` | 0.42 / 0.62 / 7 pt | Depth at rest and while held. |
| `dragLiftScale` | 1.04 | Scale while held. |
| `dragScaleTransitionDuration` | 0.09 s | Time constant of the tray ⇄ board size glide. |
| `minZoomRelativeToFit` / `maxPieceSizeOnScreen` | 1.0 / 260 pt | Zoom range (minimum is relative to fitting the whole table). |
| `soundVolume` | 0.85 | Click volume. |

---

## Testing

- **Unit tests** (`npm test`, 48 tests) cover:
  - deterministic generation and the known-seed contract shared with Swift;
  - complementary edges, flat borders, exact image-to-piece mapping across aspect
    ratios, piece areas summing to the puzzle area, and pieces never overlapping;
  - grid selection;
  - piece, group and locked snapping, incorrect-piece rejection and non-neighbour
    rejection;
  - piece-to-piece, piece-to-group, group-to-group and group-to-locked merges, multiple
    simultaneous connections and deterministic tie-breaking;
  - large group movement and alignment;
  - completion detection;
  - tray membership and ordering, and returning pieces to the tray;
  - cancelled and invalid drops;
  - save/restore round-trips and rejection of corrupted or future saves;
  - thousands of random operations with invariant checks;
  - coordinate conversions at many zoom levels, snap tolerance clamping, gesture
    classification and table layout;
  - backup ZIP round-trips (CRC-32, byte-exact entries), skipping corrupted puzzles and
    rejecting foreign or newer files.
- **Swift engine tests:** `cd native/JigsawEngine && swift test` (23 tests: geometry and
  gameplay rules).
- **End-to-end** (`npm run e2e`) drives the real app in Chromium with synthesised touch
  events:
  - tray → board;
  - piece and group connections and a group locking into place;
  - non-neighbours never connecting;
  - a swipe scrolling the tray without lifting a piece;
  - returning a piece to the tray, landing exactly in the previewed slot;
  - the frame loop going fully idle when nothing moves;
  - a pinch cancelling a fresh drag;
  - exact restore after reload;
  - completion.
- **Measured in headless Chromium** (not an iPad):
  - A 500-piece target loads in about 1.9 s.
  - With all 486 pieces loose, pinch-zoom costs 2.0 ms per frame on average (4.6 ms at
    the 95th percentile, 6.2 ms max).
  - A typical drag costs about 0.3 ms per frame.
- **Manual testing on a physical iPad** is required before the feel can be called
  validated. See [docs/MANUAL_TEST_CHECKLIST.md](docs/MANUAL_TEST_CHECKLIST.md).

---

## Known limitations

- **Not yet validated on a physical iPad.** Touch feel, gesture thresholds, frame rate,
  sound latency and memory on real hardware still need the manual checklist. Chromium
  with synthetic touches is not Safari on an iPad.
- **No haptics.** Safari does not expose haptics to web apps. Feedback is the click
  sound, the glint and the motion.
- **Safari's audio policy** requires one tap before sounds can play. The first tap in
  the app unlocks audio.
- **First launch needs a network connection** to download the app. Everything is
  offline after that.
- **Very large puzzles (500).** Textures are budgeted (about 20 megapixels), so pieces
  are softer at maximum zoom. Older iPads with little memory may struggle.
- **Storage.** Data lives in the browser storage for this address. Deleting the Home
  Screen app, or clearing Safari website data when the app isn't installed, removes it.
  Use Backup to keep a copy. Backups aren't automatic.
- **Group removal.** Groups cannot be returned to the tray or taken apart (by design for
  this version).
- **Tray order.** The tray can't be reordered by hand. A tray piece dropped back on the
  tray returns to its original slot.

---

## Decisions and assumptions

- **Web first, native later.** At the owner's request the first version is a web app.
  It can be built and tested end to end in a Linux environment and installed without
  Xcode, signing or the 7-day re-signing of a free Apple ID. The Swift engine is kept
  bit-compatible for a future native port.
- **PixiJS over plain canvas.** GPU batching gives headroom for 300–500 pieces and large
  groups, mipmaps give clean zoomed-out rendering, and one scene graph makes the
  tray-to-board hand-off seamless. Gameplay rules and gesture handling stay in our own
  code.
- **No reference image during play,** at the owner's request: the library shows each
  photo large before you start, and completed puzzles are clearly marked.
- **Progress** counts pieces locked into their final position.
- **Snapping** is evaluated on release, which is predictable and means a locked piece can
  never be pulled loose by continued finger movement.
- **Locked pieces** stay locked. Restart from the library resets the whole puzzle with a
  freshly shuffled tray.
