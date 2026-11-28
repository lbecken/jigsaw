// Rasterises puzzle pieces into bitmaps, once per puzzle load (never per frame).
//
// Each piece gets:
//  - an image bitmap: the exact region of the source image under the piece (including the
//    image inside protruding tabs), cut along the vector outline with high-quality antialiasing
//    and a very subtle bevel so loose pieces read as physical objects. The mask is dilated by
//    ~half a pixel: neighbouring pieces then overlap by a hair, with identical image content,
//    which removes background "conflation" seams between connected pieces.
//  - a shadow bitmap: a soft blurred silhouette at lower resolution, drawn beneath loose
//    pieces. Drawing all shadows of a group below all of its pieces means connected pieces never
//    cast shadows on each other.
// Shared by the Web Worker (OffscreenCanvas) and the main-thread fallback.

import { Rect, tracePath } from '../engine/geometry';
import { PuzzleGeometry, PuzzleDescriptor, PieceGeometry } from '../engine/puzzleGeometry';

export interface RasterParams {
  descriptor: PuzzleDescriptor;
  /** Piece texture resolution, in pixels per world unit. */
  textureScale: number;
  /** Shadow texture resolution, in pixels per world unit. */
  shadowScale: number;
  /** Shadow blur radius in world units. */
  shadowBlur: number;
}

export interface PieceRaster<B> {
  id: number;
  image: B;
  /** World-space rectangle covered by `image` (solved coordinates). */
  imageFrame: Rect;
  shadow: B;
  shadowFrame: Rect;
}

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;
type Ctx = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
type Source = ImageBitmap | HTMLImageElement | HTMLCanvasElement | OffscreenCanvas;

/** Chooses a texture resolution that keeps memory bounded for large puzzles. */
export function chooseTextureScale(geometry: PuzzleGeometry, imageWidth: number): number {
  const sourceScale = imageWidth / geometry.puzzleWidth;            // source px per world unit
  const budgetPixels = 20_000_000;                                  // total piece texture pixels
  const perPiece = budgetPixels / (geometry.pieceCount * 2.6);      // bounds ≈ 1.6² × cell area
  const cellPx = Math.min(360, Math.sqrt(perPiece), sourceScale * geometry.pieceScale);
  return Math.max(48, cellPx) / geometry.pieceScale;
}

function makePath(piece: PieceGeometry, originX: number, originY: number, scale: number): Path2D {
  const path = new Path2D();
  tracePath(path, piece.outline, -originX, -originY, scale);
  path.closePath();
  return path;
}

export async function rasterizePieces<B>(
  source: Source,
  sourceWidth: number,
  sourceHeight: number,
  params: RasterParams,
  makeCanvas: (w: number, h: number) => AnyCanvas,
  toBitmap: (canvas: AnyCanvas) => B | Promise<B>,
  onPiece: (raster: PieceRaster<B>) => void,
  shouldStop: () => boolean = () => false,
): Promise<void> {
  const geometry = new PuzzleGeometry(params.descriptor);
  const ts = params.textureScale;
  const k = sourceWidth / geometry.puzzleWidth; // source pixels per world unit
  const cellPx = geometry.pieceScale * ts;
  const pad = 2 / ts;                           // world units of transparent padding
  const bevel = Math.max(0.7, cellPx * 0.0075); // px

  for (const piece of geometry.pieces) {
    if (shouldStop()) return;
    const b = piece.bounds;
    const fx = b.x - pad, fy = b.y - pad;
    const w = Math.ceil((b.width + 2 * pad) * ts), h = Math.ceil((b.height + 2 * pad) * ts);
    const canvas = makeCanvas(w, h);
    const ctx = canvas.getContext('2d') as Ctx | null;
    if (!ctx) throw new Error('2D canvas unavailable');
    const path = makePath(piece, fx, fy, ts);

    // 1. Mask: fill + hairline stroke (≈0.5 px dilation).
    ctx.fillStyle = '#000';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 1.1;
    ctx.lineJoin = 'round';
    ctx.fill(path);
    ctx.stroke(path);

    // 2. Image region through the mask.
    ctx.globalCompositeOperation = 'source-in';
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const worldW = w / ts, worldH = h / ts;
    let sx = fx * k, sy = fy * k, sw = worldW * k, sh = worldH * k;
    let dx = 0, dy = 0, dw = w, dh = h;
    // Clamp the source rect to the image, adjusting the destination proportionally.
    if (sx < 0) { const cut = -sx; dx += (cut / sw) * dw; dw -= (cut / sw) * dw; sw -= cut; sx = 0; }
    if (sy < 0) { const cut = -sy; dy += (cut / sh) * dh; dh -= (cut / sh) * dh; sh -= cut; sy = 0; }
    if (sx + sw > sourceWidth) { const cut = sx + sw - sourceWidth; dw -= (cut / sw) * dw; sw -= cut; }
    if (sy + sh > sourceHeight) { const cut = sy + sh - sourceHeight; dh -= (cut / sh) * dh; sh -= cut; }
    if (sw > 0 && sh > 0) ctx.drawImage(source as CanvasImageSource, sx, sy, sw, sh, dx, dy, dw, dh);

    // 3. Subtle bevel: light on the upper-left inner edge, shade on the lower-right.
    ctx.globalCompositeOperation = 'source-atop';
    ctx.lineWidth = bevel * 1.8;
    ctx.save();
    ctx.translate(bevel, bevel);
    ctx.strokeStyle = 'rgba(255,255,255,0.26)';
    ctx.stroke(path);
    ctx.restore();
    ctx.save();
    ctx.translate(-bevel, -bevel);
    ctx.strokeStyle = 'rgba(0,0,0,0.24)';
    ctx.stroke(path);
    ctx.restore();
    // A whisper-thin outline defines the cut without looking drawn.
    ctx.lineWidth = Math.max(0.6, bevel * 0.7);
    ctx.strokeStyle = 'rgba(0,0,0,0.12)';
    ctx.stroke(path);
    ctx.globalCompositeOperation = 'source-over';

    const image = await toBitmap(canvas);

    // Shadow silhouette.
    const ss = params.shadowScale;
    const margin = params.shadowBlur * 2.2;
    const sfx = b.x - margin, sfy = b.y - margin;
    const swPx = Math.ceil((b.width + 2 * margin) * ss), shPx = Math.ceil((b.height + 2 * margin) * ss);
    const shadowCanvas = makeCanvas(swPx, shPx);
    const sctx = shadowCanvas.getContext('2d') as Ctx;
    const shadowPath = makePath(piece, sfx, sfy, ss);
    const shift = swPx + shPx + 64;
    sctx.shadowColor = '#000';
    sctx.shadowBlur = params.shadowBlur * ss * 2; // canvas blur ≈ 2σ
    sctx.shadowOffsetX = shift;
    sctx.translate(-shift, 0);
    sctx.fillStyle = '#000';
    sctx.fill(shadowPath);
    const shadow = await toBitmap(shadowCanvas);

    onPiece({
      id: piece.id,
      image,
      imageFrame: { x: fx, y: fy, width: worldW, height: worldH },
      shadow,
      shadowFrame: { x: sfx, y: sfy, width: swPx / ss, height: shPx / ss },
    });
  }
}
