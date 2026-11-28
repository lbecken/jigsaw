#!/usr/bin/env node
// Generates the app icons in web/public/icons from a real jigsaw piece produced by the engine.
//
//   node scripts/generate-icons.mjs                    # (re)write every icon
//   node scripts/generate-icons.mjs --preview out.png  # also render a review sheet
//
// The piece is the centre piece of a 3×3 PuzzleGeometry (seed below), so the icon has exactly
// the same knob shape as the pieces in the game. The outline is emitted as an SVG path and
// rendered with headless Chromium, which rasterises the vector art directly at every size.
//
// Needs esbuild (installed with Vite) to load the TypeScript engine and Playwright with
// Chromium (not a project dependency: it is resolved from the global install / NODE_PATH).

import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(WEB, 'public/icons');

/** Seed whose centre piece has tabs on top and right and sockets on bottom and left. */
const SEED = 75;

const COLORS = {
  backgroundTop: '#3a8678',   // deep calm teal (#2c6e63) graded for a soft top light
  backgroundBottom: '#1f5249',
  faceTop: '#fdfbf7',         // warm paper, lit from above
  faceBottom: '#e9e2d6',
  edge: '#d5ccbd',            // the die-cut thickness visible under the face
  shadow: '#08221d',
};

// All measurements below are in a 1024 × 1024 icon canvas.
const CANVAS = 1024;
const STYLE = {
  pieceSize: 0.65,     // longest side of the piece (tabs included) / canvas
  edgeDepth: 7,        // visible thickness of the piece
  shadowBlur: 30,
  shadowDrop: 24,
  shadowOpacity: 0.38,
  contactOpacity: 0.22,
  rim: 5,              // width of the top highlight / bottom shade on the face
  rimLight: 0.75,
  rimShade: 0.08,
  topGlow: 0.08,
};

// MARK: Piece outline from the engine

async function loadEngine() {
  const esbuild = require('esbuild');
  const result = await esbuild.build({
    entryPoints: [resolve(WEB, 'src/engine/puzzleGeometry.ts')],
    bundle: true, format: 'esm', platform: 'neutral', write: false, logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

async function pieceOutline() {
  const { PuzzleGeometry } = await loadEngine();
  const geometry = new PuzzleGeometry({ grid: { rows: 3, columns: 3 }, seed: SEED, geometryVersion: 1, imageAspectRatio: 1 });
  const piece = geometry.pieces[4];
  const { bounds: b, cellRect: c } = piece;
  // Optical centre: halfway between the bounding box (tabs included) and the cell body.
  const cx = (b.x + b.width / 2 + c.x + c.width / 2) / 2;
  const cy = (b.y + b.height / 2 + c.y + c.height / 2) / 2;
  const n = (v) => +v.toFixed(2);
  const P = (p) => `${n(p.x - cx)} ${n(p.y - cy)}`;
  let d = `M${P(piece.outline.start)}`;
  for (const s of piece.outline.segments) d += s.kind === 'line' ? `L${P(s.to)}` : `C${P(s.c1)} ${P(s.c2)} ${P(s.to)}`;
  d += 'Z';
  const radius = Math.max(...piece.polygon.map((p) => Math.hypot(p.x - cx, p.y - cy)));
  return { d, size: Math.max(b.width, b.height), radius, edges: piece.edges };
}

// MARK: SVG

/**
 * @param piece  outline from pieceOutline()
 * @param scale  canvas units per piece unit
 * @param corner corner radius of the background (0 = full bleed square)
 * @param detail false drops the bevel, which is invisible at favicon sizes
 */
function iconSVG(piece, { scale, corner = 0, detail = true }) {
  const u = (px) => +(px / scale).toFixed(3); // canvas px → piece units (filters run in piece space)
  const s = STYLE;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS} ${CANVAS}">
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${COLORS.backgroundTop}"/><stop offset="1" stop-color="${COLORS.backgroundBottom}"/></linearGradient>
<radialGradient id="glow" cx="0.5" cy="0" r="0.85"><stop offset="0" stop-color="#fff" stop-opacity="${s.topGlow}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
<linearGradient id="face" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${COLORS.faceTop}"/><stop offset="1" stop-color="${COLORS.faceBottom}"/></linearGradient>
<filter id="shadow" x="-40%" y="-40%" width="180%" height="190%" color-interpolation-filters="sRGB">
<feGaussianBlur in="SourceAlpha" stdDeviation="${u(s.shadowBlur)}"/><feOffset dy="${u(s.shadowDrop)}" result="soft"/>
<feFlood flood-color="${COLORS.shadow}" flood-opacity="${s.shadowOpacity}"/><feComposite in2="soft" operator="in" result="ambient"/>
<feGaussianBlur in="SourceAlpha" stdDeviation="${u(s.shadowBlur / 5)}"/><feOffset dy="${u(s.shadowDrop / 4)}" result="tight"/>
<feFlood flood-color="${COLORS.shadow}" flood-opacity="${s.contactOpacity}"/><feComposite in2="tight" operator="in" result="contact"/>
<feMerge><feMergeNode in="ambient"/><feMergeNode in="contact"/></feMerge>
</filter>${detail ? `
<filter id="bevel" x="-10%" y="-10%" width="120%" height="120%" color-interpolation-filters="sRGB">
<feOffset in="SourceAlpha" dy="${u(s.rim)}" result="down"/><feComposite in="SourceAlpha" in2="down" operator="out" result="topRim"/>
<feGaussianBlur in="topRim" stdDeviation="${u(s.rim / 2)}" result="topSoft"/>
<feFlood flood-color="#fff" flood-opacity="${s.rimLight}"/><feComposite in2="topSoft" operator="in" result="light"/>
<feOffset in="SourceAlpha" dy="${-u(s.rim)}" result="up"/><feComposite in="SourceAlpha" in2="up" operator="out" result="bottomRim"/>
<feGaussianBlur in="bottomRim" stdDeviation="${u(s.rim / 2)}" result="bottomSoft"/>
<feFlood flood-color="#000" flood-opacity="${s.rimShade}"/><feComposite in2="bottomSoft" operator="in" result="shade"/>
<feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="light"/><feMergeNode in="shade"/></feMerge>
</filter>` : ''}
<clipPath id="tile"><rect width="${CANVAS}" height="${CANVAS}" rx="${corner}"/></clipPath>
</defs>
<g clip-path="url(#tile)">
<rect width="${CANVAS}" height="${CANVAS}" rx="${corner}" fill="url(#bg)"/>
<rect width="${CANVAS}" height="${CANVAS}" rx="${corner}" fill="url(#glow)"/>
<g transform="translate(${CANVAS / 2} ${CANVAS / 2}) scale(${+scale.toFixed(4)})">
<path d="${piece.d}" fill="#000" filter="url(#shadow)"/>
<path d="${piece.d}" fill="${COLORS.edge}" transform="translate(0 ${u(s.edgeDepth)})"/>
<path d="${piece.d}" fill="url(#face)"${detail ? ' filter="url(#bevel)"' : ''}/>
</g>
</g>
</svg>
`;
}

// MARK: PNG

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes) => {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** Re-deflates Chromium's fast-compressed PNG at maximum compression (~35% smaller, lossless). */
function recompressPNG(png) {
  const chunks = [];
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    chunks.push({ type: png.toString('latin1', offset + 4, offset + 8), data: png.subarray(offset + 8, offset + 8 + length) });
    offset += 12 + length;
  }
  const pixels = inflateSync(Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data)));
  const out = [png.subarray(0, 8)];
  const write = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    out.push(head, data, crc);
  };
  for (const chunk of chunks) {
    if (chunk.type === 'IDAT') continue;
    if (chunk.type === 'IEND') write('IDAT', deflateSync(pixels, { level: 9, memLevel: 9 }));
    write(chunk.type, chunk.data);
  }
  return Buffer.concat(out);
}

// MARK: Rendering

async function main() {
  const previewIndex = process.argv.indexOf('--preview');
  const previewPath = previewIndex > 0 ? resolve(process.argv[previewIndex + 1]) : null;

  const piece = await pieceOutline();
  const fullScale = (CANVAS * STYLE.pieceSize) / piece.size;
  // Maskable icons may be cropped to a circle of 80% diameter: fit the piece (and its edge) in it.
  const maskableScale = Math.min(fullScale, (CANVAS * 0.4 * 0.94) / (piece.radius + STYLE.edgeDepth / fullScale));

  const full = iconSVG(piece, { scale: fullScale });
  const maskable = iconSVG(piece, { scale: maskableScale });
  const favicon = iconSVG(piece, { scale: (CANVAS * 0.74) / piece.size, corner: CANVAS * 0.22, detail: false });

  mkdirSync(OUT, { recursive: true });
  writeFileSync(resolve(OUT, 'favicon.svg'), favicon);

  const targets = [
    { file: 'icon-512.png', size: 512, svg: full },
    { file: 'icon-192.png', size: 192, svg: full },
    { file: 'apple-touch-icon.png', size: 180, svg: full }, // opaque, square: iOS applies its own mask
    { file: 'icon-maskable-512.png', size: 512, svg: maskable },
  ];

  let playwright;
  try {
    playwright = require('playwright');
  } catch {
    console.error('Playwright is not installed: wrote favicon.svg only. Install Playwright + Chromium to render the PNGs.');
    process.exit(1);
  }
  const browser = await playwright.chromium.launch();
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    for (const t of targets) {
      await page.setViewportSize({ width: t.size, height: t.size });
      await page.setContent(`<!doctype html><style>html,body{margin:0;background:#000}svg{display:block;width:${t.size}px;height:${t.size}px}</style>${t.svg}`);
      writeFileSync(resolve(OUT, t.file), recompressPNG(await page.screenshot({ type: 'png' })));
      console.log(`icons/${t.file}  ${t.size}×${t.size}`);
    }
    console.log('icons/favicon.svg');

    if (previewPath) {
      const img = (svg, size, radius = 0, extra = '') =>
        `<img style="width:${size}px;height:${size}px;border-radius:${radius}px;${extra}" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}">`;
      const html = `<!doctype html><body style="margin:0;padding:24px;background:#f3f0eb;font:13px -apple-system,sans-serif;color:#6e6e73">
<div style="display:flex;gap:24px;align-items:flex-end">
${img(full, 512)}
<div style="display:flex;flex-direction:column;gap:16px">
${img(full, 180, 40)} <span>home screen (iOS mask)</span>
${img(maskable, 180, 90, 'outline:1px dashed #9a9aa0')} <span>maskable, circle crop</span>
</div>
<div style="display:flex;flex-direction:column;gap:16px;align-items:center">
${img(full, 76, 17)}${img(full, 60, 13)}${img(full, 40, 9)}${img(full, 29, 6.5)}${img(favicon, 32)}${img(favicon, 16)}
</div></div>
<div style="margin-top:16px;padding:16px;background:#151618;display:flex;gap:16px;align-items:center;border-radius:12px">
${img(full, 120, 27)}${img(full, 60, 13)}${img(full, 40, 9)}${img(favicon, 32)}${img(favicon, 16)}
</div>`;
      await page.setViewportSize({ width: 860, height: 600 });
      await page.setContent(html);
      await page.screenshot({ path: previewPath, fullPage: true });
      console.log(`preview → ${previewPath}`);
    }
  } finally {
    await browser.close();
  }
  console.log(`seed ${SEED}, centre piece edges (top, right, bottom, left): ${piece.edges.join(', ')}`);
}

await main();
