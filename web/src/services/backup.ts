// Export and restore of puzzles as a single ZIP file.
//
//   jigsaw-backup.json             manifest: format version, export date, every puzzle's
//                                  library summary and complete saved game state
//   puzzles/<id>/image.jpg         the puzzle's photo (as stored by the app)
//   puzzles/<id>/thumbnail.jpg     its library thumbnail
//
// Restoring merges: a puzzle not on this device is added; one that exists is replaced only if
// the backup's copy was played more recently. Nothing newer is ever overwritten, so restoring
// the same backup twice is harmless. Every saved game is validated before it is written.

import { PuzzleSummary, SavedGame, restoreEngine } from '../engine/savedGame';
import { PuzzleStore } from './store';
import { createZip, readZip, ZipError } from './zip';

export const BACKUP_FORMAT_VERSION = 1;
const MANIFEST = 'jigsaw-backup.json';

export interface BackupRecord {
  summary: PuzzleSummary;
  save: SavedGame;
  image: Blob;
  thumbnail: Blob;
}

interface Manifest {
  app: 'jigsaw';
  formatVersion: number;
  exportedAt: string;
  puzzles: { summary: PuzzleSummary; save: SavedGame; image: string; thumbnail: string }[];
}

export class BackupError extends Error {}

// MARK: Pure (testable) encoding

export async function encodeBackup(records: BackupRecord[], when = new Date()): Promise<Blob> {
  const manifest: Manifest = {
    app: 'jigsaw',
    formatVersion: BACKUP_FORMAT_VERSION,
    exportedAt: when.toISOString(),
    puzzles: records.map((r) => ({
      summary: r.summary,
      save: r.save,
      image: `puzzles/${r.summary.id}/image.jpg`,
      thumbnail: `puzzles/${r.summary.id}/thumbnail.jpg`,
    })),
  };
  return createZip([
    { name: MANIFEST, data: JSON.stringify(manifest, null, 1) },
    ...records.flatMap((r, i) => [
      { name: manifest.puzzles[i].image, data: r.image },
      { name: manifest.puzzles[i].thumbnail, data: r.thumbnail },
    ]),
  ], when);
}

export interface DecodedBackup {
  records: BackupRecord[];
  /** Entries that were present but failed validation. */
  invalid: number;
  exportedAt: string;
}

export async function decodeBackup(file: Blob): Promise<DecodedBackup> {
  let entries: Map<string, Blob>;
  try { entries = await readZip(file); } catch (e) {
    throw new BackupError(e instanceof ZipError ? e.message : 'This file could not be read.');
  }
  const manifestBlob = entries.get(MANIFEST);
  if (!manifestBlob) throw new BackupError('This file is not a Jigsaw backup.');
  let manifest: Manifest;
  try { manifest = JSON.parse(await manifestBlob.text()); } catch { throw new BackupError('The backup file is damaged.'); }
  if (manifest?.app !== 'jigsaw' || !Array.isArray(manifest.puzzles)) throw new BackupError('This file is not a Jigsaw backup.');
  if (!(manifest.formatVersion >= 1) || manifest.formatVersion > BACKUP_FORMAT_VERSION) {
    throw new BackupError('This backup was made by a newer version of the app. Update the app and try again.');
  }
  const records: BackupRecord[] = [];
  let invalid = 0;
  for (const p of manifest.puzzles) {
    try {
      const engine = restoreEngine(p.save); // validates every game-state invariant
      const s = p.summary;
      if (typeof s?.id !== 'string' || !s.id || s.pieceCount !== engine.pieceCount) throw new Error('summary mismatch');
      const image = entries.get(p.image), thumbnail = entries.get(p.thumbnail);
      if (!image || !thumbnail || image.size === 0) throw new Error('missing image');
      // Copy out of the archive so stored Blobs never reference the picked file.
      records.push({
        summary: { ...s, lockedCount: engine.lockedCount },
        save: p.save,
        image: new Blob([await image.arrayBuffer()], { type: 'image/jpeg' }),
        thumbnail: new Blob([await thumbnail.arrayBuffer()], { type: 'image/jpeg' }),
      });
    } catch {
      invalid++;
    }
  }
  return { records, invalid, exportedAt: manifest.exportedAt };
}

// MARK: Device storage

/** Builds a backup of the given puzzles (all when omitted). */
export async function exportBackup(ids?: string[]): Promise<{ file: File; count: number }> {
  const summaries = await PuzzleStore.listSummaries();
  const chosen = ids ? summaries.filter((s) => ids.includes(s.id)) : summaries;
  const records: BackupRecord[] = [];
  for (const summary of chosen) {
    const [save, image] = await Promise.all([PuzzleStore.loadSave(summary.id), PuzzleStore.getImage(summary.id)]);
    if (save && image) records.push({ summary, save, image: image.image, thumbnail: image.thumbnail });
  }
  if (!records.length) throw new BackupError('There are no puzzles to back up.');
  const day = new Date().toISOString().slice(0, 10);
  const name = records.length === 1 && ids
    ? `Jigsaw Puzzle ${records[0].summary.pieceCount} pieces ${day}.zip`
    : `Jigsaw Backup ${day}.zip`;
  const blob = await encodeBackup(records);
  return { file: new File([blob], name, { type: 'application/zip' }), count: records.length };
}

export interface RestoreResult { added: number; updated: number; upToDate: number; invalid: number }

export async function restoreBackup(file: Blob): Promise<RestoreResult> {
  const decoded = await decodeBackup(file);
  if (!decoded.records.length) {
    throw new BackupError(decoded.invalid ? 'None of the puzzles in this backup could be read.' : 'This backup contains no puzzles.');
  }
  const existing = new Map((await PuzzleStore.listSummaries()).map((s) => [s.id, s]));
  const result: RestoreResult = { added: 0, updated: 0, upToDate: 0, invalid: decoded.invalid };
  for (const r of decoded.records) {
    const local = existing.get(r.summary.id);
    if (local && local.lastPlayedAt >= r.summary.lastPlayedAt) { result.upToDate++; continue; }
    await PuzzleStore.createPuzzle({ id: r.summary.id, image: r.image, thumbnail: r.thumbnail }, r.summary, r.save);
    if (local) result.updated++; else result.added++;
  }
  return result;
}

/**
 * Hands a file to the user: the share sheet on iPad/iPhone (Save to Files, iCloud Drive,
 * AirDrop…), a normal download elsewhere. Must be called from a tap.
 */
export async function deliverFile(file: File): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const touch = navigator.maxTouchPoints > 1;
  if (touch && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: file.name });
      return 'shared';
    } catch (e) {
      if ((e as DOMException)?.name === 'AbortError') return 'cancelled';
      // Otherwise fall back to a download.
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return 'downloaded';
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}
