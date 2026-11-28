/// <reference lib="webworker" />
// Renders piece bitmaps off the main thread with OffscreenCanvas, so loading a puzzle never
// blocks touch handling or animation.

import { rasterizePieces, RasterParams, PieceRaster } from './pieceRaster';

interface RenderRequest { type: 'render'; jobId: number; blob: Blob; params: RasterParams }
interface CancelRequest { type: 'cancel'; jobId: number }

const cancelled = new Set<number>();
const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async (event: MessageEvent<RenderRequest | CancelRequest>) => {
  const message = event.data;
  if (message.type === 'cancel') { cancelled.add(message.jobId); return; }
  const { jobId, blob, params } = message;
  try {
    const bitmap = await createImageBitmap(blob);
    let batch: PieceRaster<ImageBitmap>[] = [];
    const flush = () => {
      if (!batch.length) return;
      scope.postMessage({ type: 'pieces', jobId, pieces: batch }, batch.flatMap((r) => [r.image, r.shadow]));
      batch = [];
    };
    await rasterizePieces(
      bitmap, bitmap.width, bitmap.height, params,
      (w, h) => new OffscreenCanvas(w, h),
      (canvas) => (canvas as OffscreenCanvas).transferToImageBitmap(),
      (raster) => { batch.push(raster); if (batch.length >= 12) flush(); },
      () => cancelled.has(jobId),
    );
    flush();
    bitmap.close();
    scope.postMessage({ type: 'done', jobId });
  } catch (error) {
    scope.postMessage({ type: 'error', jobId, message: String((error as Error)?.message ?? error) });
  } finally {
    cancelled.delete(jobId);
  }
};
