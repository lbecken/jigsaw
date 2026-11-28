// End-to-end gameplay test with synthetic touch input (Chromium via Playwright).
//
// Usage:  npm run dev            (in another terminal, serves http://localhost:5173)
//         node e2e/gameplay.e2e.cjs [baseURL]
// Requires the `playwright` package and a Chromium build (`npx playwright install chromium`).
// Relies on two development-only hooks: `?play=<id>` opens a puzzle directly and
// `window.__game` exposes the game view for computing target positions.

const { chromium } = require('playwright');
const BASE = process.argv[2] || 'http://localhost:5173/';

let failures = 0;
function check(name, ok, detail) {
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `  ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
}

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 1, hasTouch: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);

  const makePuzzle = (target) => page.evaluate(async (target) => {
    const c = document.createElement('canvas'); c.width = 2400; c.height = 1600;
    const g = c.getContext('2d');
    for (let y = 0; y < 16; y++) for (let x = 0; x < 24; x++) { g.fillStyle = `hsl(${(x * 15 + y * 9) % 360} 55% ${40 + (y % 4) * 8}%)`; g.fillRect(x * 100, y * 100, 100, 100); }
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
    const imp = await import('/src/services/imageImport.ts');
    return imp.createPuzzle(await imp.prepareImage(await imp.decodeImageFile(blob)), target);
  }, target);
  const open = async (id) => { await page.goto(`${BASE}?play=${id}`); await page.waitForSelector('.game.ready', { timeout: 60000 }); await page.waitForTimeout(300); };

  const cdp = await context.newCDPSession(page);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, i) => ({ x: p.x, y: p.y, id: i })) });
  const drag = async (from, to, steps = 14) => {
    await touch('touchStart', [from]);
    if (from.y > 650) { // lift upward out of the tray first, like a person would
      for (let i = 1; i <= 4; i++) { await touch('touchMove', [{ x: from.x, y: from.y - i * 6 }]); await page.waitForTimeout(16); }
      from = { x: from.x, y: from.y - 24 };
    }
    for (let i = 1; i <= steps; i++) { const t = i / steps; await touch('touchMove', [{ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t }]); await page.waitForTimeout(16); }
    await touch('touchEnd', []);
    await page.waitForTimeout(380);
  };
  const state = () => page.evaluate(() => { const e = window.__game.engine; return { tray: e.state.tray.length, locked: e.state.locked.size, groups: [...e.state.groups.values()].map((g) => ({ pieces: g.pieces, x: g.offset.x, y: g.offset.y })), problems: e.validate() }; });
  const trayPoint = (piece) => page.evaluate((piece) => { const v = window.__game; v.tray.scrollToPiece(piece); v.tray.update(16); const o = v.tray.pieceScreenOrigin(piece); const c = v.engine.geometry.pieces[piece].cellRect; return { x: o.x + (c.x + c.width / 2) * v.tray.scale, y: o.y + (c.y + c.height / 2) * v.tray.scale }; }, piece);
  const boardPoint = (piece, offset) => page.evaluate(({ piece, offset }) => { const v = window.__game; const c = v.engine.geometry.pieces[piece].cellRect; return v.board.toScreen({ x: c.x + c.width / 2 + offset.x, y: c.y + c.height / 2 + offset.y }); }, { piece, offset });

  // --- Tray → board, connections, group lock ---------------------------------------------
  await open(await makePuzzle(96));
  const grid = await page.evaluate(() => window.__game.engine.geometry.grid);
  const A = grid.columns * 2 + 3, B = A + 1, C = A + grid.columns;
  await drag(await trayPoint(A), { x: 260, y: 220 });
  let s = await state();
  check('tray piece dropped on the board stays where released', s.groups.length === 1 && s.tray === grid.rows * grid.columns - 1, s);
  const gA = s.groups[0];
  await drag(await trayPoint(B), await boardPoint(B, { x: gA.x + 4, y: gA.y - 3 }));
  s = await state();
  check('neighbour connects anywhere on the board', s.groups.length === 1 && s.groups[0].pieces.length === 2 && s.groups[0].x === gA.x && s.groups[0].y === gA.y, s.groups);
  await drag(await trayPoint(C), await boardPoint(C, { x: gA.x - 3, y: gA.y + 5 }));
  s = await state();
  check('piece connects to a group', s.groups.length === 1 && s.groups[0].pieces.length === 3, s.groups);
  await drag(await boardPoint(B, { x: gA.x, y: gA.y }), await boardPoint(B, { x: 7, y: -6 }), 30);
  s = await state();
  check('whole group locks into its final position', s.locked === 3 && s.groups.length === 0, s);

  // --- Non-neighbours never connect --------------------------------------------------------
  const P = grid.columns * 4 + 2, Q = P + 2;
  await drag(await trayPoint(P), { x: 700, y: 260 });
  const gP = (await state()).groups.find((g) => g.pieces.includes(P));
  await drag(await trayPoint(Q), await boardPoint(Q, { x: gP.x, y: gP.y }));
  s = await state();
  check('non-neighbours never connect', s.groups.filter((g) => g.pieces.includes(P) || g.pieces.includes(Q)).length === 2, s.groups);

  // --- Tray scrolling vs dragging ----------------------------------------------------------
  const trayBefore = (await state()).tray;
  const scroll0 = await page.evaluate(() => { window.__game.tray.scrollToPiece(undefined); return window.__game.tray.scrollX; });
  await touch('touchStart', [{ x: 900, y: 760 }]);
  for (let i = 1; i <= 12; i++) { await touch('touchMove', [{ x: 900 - i * 40, y: 762 }]); await page.waitForTimeout(16); }
  await touch('touchEnd', []);
  await page.waitForTimeout(700);
  const scroll1 = await page.evaluate(() => window.__game.tray.scrollX);
  check('horizontal swipe scrolls the tray without lifting a piece', scroll1 > scroll0 + 300 && (await state()).tray === trayBefore, { scroll0, scroll1 });

  // --- Return a single piece to the tray --------------------------------------------------
  const D = grid.columns * 3;
  await drag(await trayPoint(D), { x: 900, y: 250 });
  const gD = (await state()).groups.find((g) => g.pieces.includes(D));
  await drag(await boardPoint(D, { x: gD.x, y: gD.y }), { x: 600, y: 750 });
  check('loose piece returns to the tray', await page.evaluate((D) => window.__game.engine.state.tray.includes(D), D), null);

  // --- A returned piece lands exactly in the previewed gap ---------------------------------
  const F = grid.columns * 3 + 5;
  await drag(await trayPoint(F), { x: 800, y: 260 });
  const gF = (await state()).groups.find((g) => g.pieces.includes(F));
  const fFrom = await boardPoint(F, { x: gF.x, y: gF.y });
  await touch('touchStart', [fFrom]);
  let previewed = null;
  for (let i = 1; i <= 24; i++) {
    const x = fFrom.x + (430 + i * 9 - fFrom.x) * Math.min(1, i / 12), y = fFrom.y + (752 - fFrom.y) * Math.min(1, i / 12);
    await touch('touchMove', [{ x, y }]);
    await page.waitForTimeout(16);
    previewed = await page.evaluate(() => window.__game.mode.drag?.gapIndex ?? null);
  }
  await touch('touchEnd', []);
  await page.waitForTimeout(450);
  const landed = await page.evaluate((F) => window.__game.tray.pieces.indexOf(F), F);
  check('returned piece lands in the previewed slot', previewed !== null && landed === previewed, { previewed, landed });

  // --- The frame loop stops when idle (battery) --------------------------------------------
  await page.waitForTimeout(1200);
  const idleFrames = await page.evaluate(() => new Promise((resolve) => {
    let count = 0; const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => { count++; return raf(cb); };
    setTimeout(() => { window.requestAnimationFrame = raf; resolve(count); }, 600);
  }));
  check('no frames are rendered while idle', idleFrames === 0, { idleFrames });

  // --- Pinch right after grabbing cancels the drag and zooms -------------------------------
  const E = grid.columns * 5 + 8;
  await drag(await trayPoint(E), { x: 700, y: 330 });
  const before = (await state()).groups.find((g) => g.pieces.includes(E));
  const pE = await boardPoint(E, { x: before.x, y: before.y });
  await touch('touchStart', [pE]);
  await touch('touchMove', [{ x: pE.x + 4, y: pE.y + 2 }]);
  await touch('touchStart', [{ x: pE.x + 4, y: pE.y + 2 }, { x: pE.x + 120, y: pE.y + 60 }]);
  for (let i = 1; i <= 8; i++) { await touch('touchMove', [{ x: pE.x + 4 - i * 10, y: pE.y + 2 }, { x: pE.x + 120 + i * 10, y: pE.y + 60 }]); await page.waitForTimeout(16); }
  await touch('touchEnd', []);
  await page.waitForTimeout(400);
  const after = (await state()).groups.find((g) => g.pieces.includes(E));
  const zoom = await page.evaluate(() => window.__game.board.scale / window.__game.board.fitZoom);
  check('pinch cancels a fresh drag, restoring the piece, and zooms', after.x === before.x && after.y === before.y && zoom > 1.2, { before, after, zoom });

  // --- Persistence -------------------------------------------------------------------------
  const snapshot = () => page.evaluate(async () => { const m = await import('/src/engine/savedGame.ts'); return JSON.stringify(m.makeSavedGame(window.__game.engine)); });
  const saved = await snapshot();
  await page.evaluate(() => window.__game.flush());
  await page.reload();
  await page.waitForSelector('.game.ready', { timeout: 60000 });
  check('state restores exactly after reload', (await snapshot()) === saved, null);
  check('invariants hold', (await state()).problems.length === 0, (await state()).problems);

  // --- Completion --------------------------------------------------------------------------
  await open(await makePuzzle(12));
  const n = await page.evaluate(() => window.__game.engine.pieceCount);
  for (let i = 0; i < n; i++) {
    const piece = await page.evaluate(() => window.__game.engine.state.tray[0]);
    await drag(await trayPoint(piece), await boardPoint(piece, { x: 3, y: -2 }));
  }
  await page.waitForTimeout(2600);
  const complete = await page.evaluate(() => ({ done: window.__game.engine.isComplete, card: !!document.querySelector('.completion-card.visible') }));
  check('puzzle completes with a completion message', complete.done && complete.card, complete);

  check('no page errors', errors.length === 0, errors);
  await browser.close();
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
