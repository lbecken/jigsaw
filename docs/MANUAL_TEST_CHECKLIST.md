# Manual test checklist (physical iPad)

Automated tests cover the engine and simulate touch in Chromium. Feel can only be judged
on real hardware, in Safari or the Home Screen app. Run through this list after
meaningful changes. Open the app with `?tuning` to adjust thresholds while testing.

Record: iPad model, iPadOS version, Home Screen app or Safari tab, date.

## Tray

- [ ] Scroll the tray rapidly back and forth. Motion tracks the finger 1:1, coasts
      naturally, rubber-bands at both ends and never stutters.
- [ ] Immediately after a fast scroll, touch a piece and pull it up. The tray stops and
      the piece lifts with no delay.
- [ ] Short, quick upward flicks reliably lift pieces. Slow, careful upward drags also do.
- [ ] Diagonal drags out of the tray (about 30–50° from vertical) lift the piece.
      Predominantly sideways movement scrolls.
- [ ] Hold a piece still for about 0.4 s and then drag sideways: it lifts.
- [ ] While dragging, the piece never jumps under the finger. The grab point is kept,
      including during the size change when leaving the tray.
- [ ] After a piece is placed, its neighbours glide to close the gap. The scroll position
      stays put.
- [ ] Tray order stays the same during a session and after relaunch.

## Board

- [ ] Touching a loose piece moves it instantly, with no long press.
- [ ] Overlapping pieces: the visually topmost one is picked up. Touching a socket gap
      does not pick up the piece behind the gap, unless that piece is actually there.
- [ ] Small pieces at low zoom are easy to grab (hit tolerance).
- [ ] Repeated short and long drags feel identical. No piece ever disappears.
- [ ] A piece released in the wrong place stays exactly there. There are no warnings,
      sounds or bounces.
- [ ] One finger on empty space pans (when zoomed in). Two fingers pinch-zoom smoothly
      around the fingers.
- [ ] Put two fingers down on top of a piece to zoom: the board zooms and the piece is
      not dragged away.
- [ ] Zoomed in, dragging a piece to the board edge scrolls the board. Lifting a piece
      out of the tray does not scroll the board by itself.
- [ ] The Fit button animates back to show everything.

## Snapping and groups

- [ ] Dropping a piece near its correct place snaps it in with a click and a soft glint.
      It can no longer be dragged.
- [ ] Snapping does not require precision, yet never feels like it solves the puzzle.
      Try at fit zoom and fully zoomed in.
- [ ] Two genuine neighbours connect anywhere on the board and then move as one.
- [ ] Similar-looking pieces that are not neighbours never connect.
- [ ] Piece→group, group→piece and group→group connections all work. The stationary
      group does not jump.
- [ ] A group joining a locked piece locks entirely.
- [ ] Dropping a piece that completes two connections plays one click, not a burst.
- [ ] Snapping near the board edges and the puzzle corners works.
- [ ] Large groups (50+ pieces) drag smoothly.
- [ ] Connected pieces show no shadows on each other and no gaps between them.

## Tray return

- [ ] Drag a loose single piece back onto the tray: neighbours part to preview the spot,
      and the piece lands there.
- [ ] Drag a group over the tray and release: it stays on the board, visible above the
      tray, and is not broken apart.

## Interruptions

- [ ] Go to the Home Screen in the middle of a drag, then return: the piece is back in
      a valid place.
- [ ] Swipe down Control Centre or Notification Centre during a drag.
- [ ] Rotate the iPad during a drag, and between drags: the board refits and every
      piece is still reachable.
- [ ] Use the app in Split View / Stage Manager at different window sizes.
- [ ] Force-quit (swipe away) right after placing pieces, then relaunch: everything is
      exactly where it was, including groups.
- [ ] Turn on Airplane Mode and relaunch from the Home Screen: the app opens and plays
      offline.
- [ ] Leave the app in the background for 10+ minutes (use other heavy apps meanwhile),
      then return: pieces render correctly (GPU context restore) and progress is intact.

## Import

- [ ] Import from Photos: a portrait photo, a landscape photo, a square image and a
      panorama.
- [ ] Import from Files: JPEG, PNG with transparency, HEIC.
- [ ] A photo taken in portrait orientation shows upright (EXIF orientation).
- [ ] A very large photo (48 MP) imports without the app reloading.
- [ ] Crop presets and pan/zoom work. The resulting piece count is shown before
      starting.
- [ ] Delete the original photo in Photos: the puzzle still opens.

## Library

- [ ] Several puzzles in progress at once. Each resumes correctly.
- [ ] Completed puzzles are clearly marked. Opening one shows the finished image.
- [ ] Restart (after confirmation) resets a puzzle. Delete (after confirmation) removes
      it.
- [ ] "New Puzzle from This Image" offers a different piece count.

## Backup

- [ ] ⋯ → Back Up All Puzzles… → Save… opens the share sheet; Save to Files works.
- [ ] Delete a puzzle, then Restore from Backup…: it comes back with its progress.
- [ ] Restoring the same file again reports everything up to date.
- [ ] Export Puzzle… on one card produces a file with just that puzzle.

## Sound

- [ ] The click is short, soft and physical, with no perceptible delay after release.
- [ ] Music or a podcast keeps playing while the app is used.
- [ ] Turning off Sound effects in settings silences the clicks.

## Performance and comfort

- [ ] 300-piece puzzle: drag, scroll and pinch stay smooth.
- [ ] 500-piece puzzle: loads in reasonable time and remains usable.
- [ ] Play for 30+ minutes: no slowdown, no reloads, the iPad does not get warm.
- [ ] Light and dark board colours, and system dark mode: the toolbar and tray stay
      legible.
- [ ] With Reduce Motion on, animations are minimal.
