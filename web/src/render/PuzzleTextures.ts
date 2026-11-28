// Loads all GPU textures for a puzzle: one per piece, one shadow per piece and the full image
// (shown seamlessly when the puzzle is complete).

import { ImageSource, Texture } from 'pixi.js';
import { Rect } from '../engine/geometry';
import { PuzzleGeometry } from '../engine/puzzleGeometry';
import { PieceRaster, RasterParams, chooseTextureScale, rasterizePieces } from './pieceRaster';

export interface PieceTexture {
  texture: Texture;
  /** World rect covered by the texture (solved coordinates). */
  frame: Rect;
  shadow: Texture;
  shadowFrame: Rect;
}

export class PuzzleTextures {
  constructor(
    readonly pieces: PieceTexture[],
    readonly fullImage: Texture,
    readonly textureScale: number,
  ) {}

  destroy(): void {
    for (const p of this.pieces) {
      p.texture.destroy(true);
      p.shadow.destroy(true);
    }
    this.fullImage.destroy(true);
  }
}

function textureFrom(resource: ImageBitmap | HTMLCanvasElement, mipmaps: boolean): Texture {
  const source = new ImageSource({ resource, autoGenerateMipmaps: mipmaps, scaleMode: 'linear', autoGarbageCollect: false } as any);
  return new Texture({ source });
}

let worker: Worker | null = null;
let nextJob = 1;
function getWorker(): Worker | null {
  if (worker) return worker;
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') return null;
  try {
    worker = new Worker(new URL('./textureWorker.ts', import.meta.url), { type: 'module' });
    return worker;
  } catch {
    return null;
  }
}

export interface LoadOptions {
  onProgress?: (fraction: number) => void;
  isCancelled?: () => boolean;
}

export async function loadPuzzleTextures(imageBlob: Blob, geometry: PuzzleGeometry, options: LoadOptions = {}): Promise<PuzzleTextures> {
  const full = await createImageBitmap(imageBlob);
  const textureScale = chooseTextureScale(geometry, full.width);
  const params: RasterParams = {
    descriptor: geometry.descriptor,
    textureScale,
    shadowScale: Math.max(0.35, textureScale * 0.45),
    shadowBlur: geometry.pieceScale * 0.045,
  };
  const rasters = new Array<PieceRaster<ImageBitmap | HTMLCanvasElement>>(geometry.pieceCount);
  let received = 0;
  const accept = (r: PieceRaster<ImageBitmap | HTMLCanvasElement>) => {
    rasters[r.id] = r;
    received++;
    options.onProgress?.(received / geometry.pieceCount);
  };

  const w = getWorker();
  let usedWorker = false;
  if (w) {
    try {
      await new Promise<void>((resolve, reject) => {
        const jobId = nextJob++;
        const onMessage = (e: MessageEvent) => {
          const m = e.data;
          if (m.jobId !== jobId) return;
          if (m.type === 'pieces') {
            for (const r of m.pieces as PieceRaster<ImageBitmap>[]) accept(r);
            if (options.isCancelled?.()) w.postMessage({ type: 'cancel', jobId });
          } else if (m.type === 'done') { cleanup(); resolve(); }
          else if (m.type === 'error') { cleanup(); reject(new Error(m.message)); }
        };
        const onError = (e: ErrorEvent) => { cleanup(); reject(e.error ?? new Error(e.message)); };
        const cleanup = () => { w.removeEventListener('message', onMessage); w.removeEventListener('error', onError); };
        w.addEventListener('message', onMessage);
        w.addEventListener('error', onError);
        w.postMessage({ type: 'render', jobId, blob: imageBlob, params });
      });
      usedWorker = received === geometry.pieceCount;
    } catch {
      usedWorker = false;
    }
  }

  if (!usedWorker && !options.isCancelled?.()) {
    // Fallback: render on the main thread, yielding regularly so the UI keeps animating.
    received = 0;
    let rendered = 0;
    await rasterizePieces(
      full, full.width, full.height, params,
      (cw, ch) => { const c = document.createElement('canvas'); c.width = cw; c.height = ch; return c; },
      async (c) => {
        if (++rendered % 8 === 0) await new Promise((r) => setTimeout(r, 0));
        return c as HTMLCanvasElement;
      },
      accept,
      () => options.isCancelled?.() ?? false,
    );
  }

  const pieces: PieceTexture[] = rasters.map((r) => ({
    texture: textureFrom(r.image, true),
    frame: r.imageFrame,
    shadow: textureFrom(r.shadow, false),
    shadowFrame: r.shadowFrame,
  }));
  return new PuzzleTextures(pieces, textureFrom(full, true), textureScale);
}
