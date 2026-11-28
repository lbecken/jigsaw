// Image import: decoding, orientation, cropping, downsampling and thumbnail generation.
//
// - Decoding goes through HTMLImageElement, which applies EXIF orientation in every modern
//   browser (Safari since iOS 13.4); the normalised pixels are then baked by re-encoding, so
//   orientation can never be applied twice.
// - Large photos are downsampled to stay well within iPad Safari's canvas limits
//   (16.7 megapixels per canvas) and to keep piece textures memory-efficient.
// - Transparent images are flattened onto a neutral light background so no piece can end up
//   invisible.
// - The original is stored privately in IndexedDB, so puzzles survive deleting the photo.

import { PuzzleSummary, makeSavedGame } from '../engine/savedGame';
import { PuzzleEngine } from '../engine/engine';
import { PuzzleGeometry, CURRENT_GEOMETRY_VERSION } from '../engine/puzzleGeometry';
import { bestGrid, GridDimensions } from '../engine/grid';
import { Rect } from '../engine/geometry';
import { SeededRandom } from '../engine/random';
import { PuzzleStore, newPuzzleID } from './store';

/** Longest side of the stored puzzle image (px). */
export const MAX_IMAGE_SIDE = 3600;
/** Upper bound on stored image area (px²). */
export const MAX_IMAGE_AREA = 10_500_000;
const THUMBNAIL_SIDE = 720;
const FLATTEN_BACKGROUND = '#f4f1ec';

export interface DecodedImage {
  /** Orientation-corrected image element, ready to draw. */
  element: HTMLImageElement;
  width: number;
  height: number;
  objectURL: string;
}

export interface PreparedImage {
  image: Blob;
  thumbnail: Blob;
  width: number;
  height: number;
}

export class ImageImportError extends Error {}

/** Decodes a user-selected file (JPEG, PNG, HEIC on Safari, WebP, GIF, …). */
export async function decodeImageFile(file: Blob): Promise<DecodedImage> {
  const objectURL = URL.createObjectURL(file);
  const element = new Image();
  element.decoding = 'async';
  element.src = objectURL;
  try {
    await element.decode();
  } catch {
    URL.revokeObjectURL(objectURL);
    throw new ImageImportError('This image format could not be opened. Try a JPEG, PNG or HEIC photo.');
  }
  const width = element.naturalWidth, height = element.naturalHeight;
  if (!width || !height) {
    URL.revokeObjectURL(objectURL);
    throw new ImageImportError('This image appears to be empty.');
  }
  return { element, width, height, objectURL };
}

export function releaseDecodedImage(image: DecodedImage): void {
  URL.revokeObjectURL(image.objectURL);
}

/** Output size for a crop, respecting the stored-image limits and never upscaling. */
export function outputSize(cropWidth: number, cropHeight: number): { width: number; height: number } {
  let scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(cropWidth, cropHeight));
  scale = Math.min(scale, Math.sqrt(MAX_IMAGE_AREA / (cropWidth * cropHeight)));
  return { width: Math.max(1, Math.round(cropWidth * scale)), height: Math.max(1, Math.round(cropHeight * scale)) };
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new ImageImportError('Could not encode the image.'))), type, quality));
}

function releaseCanvas(canvas: HTMLCanvasElement) {
  // Safari keeps canvas memory alive until the backing store is shrunk.
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Crops (in decoded-image pixels; full image when omitted), downsamples and re-encodes the
 * image, and produces a thumbnail. The heavy work is a couple of GPU-backed drawImage calls
 * plus asynchronous encoding, so the UI stays responsive.
 */
export async function prepareImage(decoded: DecodedImage, crop?: Rect): Promise<PreparedImage> {
  const c = crop ?? { x: 0, y: 0, width: decoded.width, height: decoded.height };
  const size = outputSize(c.width, c.height);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new ImageImportError('Canvas is unavailable.');
  ctx.fillStyle = FLATTEN_BACKGROUND;
  ctx.fillRect(0, 0, size.width, size.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(decoded.element, c.x, c.y, c.width, c.height, 0, 0, size.width, size.height);
  const image = await canvasToBlob(canvas, 'image/jpeg', 0.92);

  const thumbScale = Math.min(1, THUMBNAIL_SIDE / Math.max(size.width, size.height));
  const thumb = document.createElement('canvas');
  thumb.width = Math.max(1, Math.round(size.width * thumbScale));
  thumb.height = Math.max(1, Math.round(size.height * thumbScale));
  const tctx = thumb.getContext('2d', { alpha: false })!;
  tctx.imageSmoothingEnabled = true;
  tctx.imageSmoothingQuality = 'high';
  tctx.drawImage(canvas, 0, 0, thumb.width, thumb.height);
  const thumbnail = await canvasToBlob(thumb, 'image/jpeg', 0.85);
  releaseCanvas(canvas);
  releaseCanvas(thumb);
  return { image, thumbnail, width: size.width, height: size.height };
}

/** Grid that would be generated for an image of the given size. */
export function gridFor(width: number, height: number, targetPieces: number): GridDimensions {
  return bestGrid(targetPieces, width / height);
}

/** Creates and stores a new puzzle; returns its id. */
export async function createPuzzle(prepared: PreparedImage, targetPieces: number): Promise<string> {
  const id = newPuzzleID();
  const grid = gridFor(prepared.width, prepared.height, targetPieces);
  const geometry = new PuzzleGeometry({
    grid, seed: SeededRandom.makeSeed(), geometryVersion: CURRENT_GEOMETRY_VERSION,
    imageAspectRatio: prepared.width / prepared.height,
  });
  const engine = PuzzleEngine.newGame(geometry, SeededRandom.makeSeed());
  const now = Date.now();
  const summary: PuzzleSummary = {
    id, createdAt: now, lastPlayedAt: now, completedAt: null,
    pieceCount: geometry.pieceCount, rows: grid.rows, columns: grid.columns, lockedCount: 0,
    imageWidth: prepared.width, imageHeight: prepared.height, started: false,
  };
  await PuzzleStore.createPuzzle({ id, image: prepared.image, thumbnail: prepared.thumbnail }, summary, makeSavedGame(engine));
  return id;
}

/** Creates a new puzzle from an existing puzzle's stored image (e.g. a different piece count). */
export async function createPuzzleFromExisting(sourceID: string, targetPieces: number): Promise<string> {
  const stored = await PuzzleStore.getImage(sourceID);
  const summary = await PuzzleStore.getSummary(sourceID);
  if (!stored || !summary) throw new ImageImportError('The original image is no longer available.');
  return createPuzzle({ image: stored.image, thumbnail: stored.thumbnail, width: summary.imageWidth, height: summary.imageHeight }, targetPieces);
}
