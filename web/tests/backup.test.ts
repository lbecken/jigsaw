import { describe, expect, it } from 'vitest';
import { crc32, createZip, readZip } from '../src/services/zip';
import { BackupError, BackupRecord, decodeBackup, encodeBackup } from '../src/services/backup';
import { makeSavedGame, PuzzleSummary } from '../src/engine/savedGame';
import { NO_SNAP, TOL, engine, place } from './helpers';

function record(id: string, seed = 7): BackupRecord {
  const e = engine(4, 5, seed);
  place(e, 3, { x: 500, y: 200 });
  e.drop({ kind: 'tray', piece: 7 }, { x: 2, y: 1 }, TOL);
  e.drop({ kind: 'tray', piece: 0 }, { x: 900, y: 50 }, NO_SNAP);
  const summary: PuzzleSummary = {
    id, createdAt: 1, lastPlayedAt: 2, completedAt: null, pieceCount: 20, rows: 4, columns: 5,
    lockedCount: e.lockedCount, imageWidth: 1000, imageHeight: 800, started: true,
  };
  return {
    summary, save: makeSavedGame(e, { edgesOnly: true }),
    image: new Blob([new Uint8Array([0xff, 0xd8, 1, 2, 3, id.length])], { type: 'image/jpeg' }),
    thumbnail: new Blob([new Uint8Array([0xff, 0xd8, 9])], { type: 'image/jpeg' }),
  };
}

describe('zip', () => {
  it('computes standard CRC-32', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('round-trips entries byte for byte', async () => {
    const big = new Uint8Array(300_000).map((_, i) => (i * 31) & 0xff);
    const zip = await createZip([
      { name: 'a.txt', data: 'hello' },
      { name: 'dir/ü.bin', data: big },
      { name: 'empty', data: new Uint8Array(0) },
    ]);
    const entries = await readZip(zip);
    expect([...entries.keys()]).toEqual(['a.txt', 'dir/ü.bin', 'empty']);
    expect(await entries.get('a.txt')!.text()).toBe('hello');
    expect(new Uint8Array(await entries.get('dir/ü.bin')!.arrayBuffer())).toEqual(big);
    expect(entries.get('empty')!.size).toBe(0);
  });

  it('rejects files that are not ZIP archives', async () => {
    await expect(readZip(new Blob(['not a zip at all']))).rejects.toThrow(/not a backup/);
  });
});

describe('backup', () => {
  it('encodes and decodes puzzles with their complete state and images', async () => {
    const records = [record('one'), record('two', 9)];
    const decoded = await decodeBackup(await encodeBackup(records));
    expect(decoded.invalid).toBe(0);
    expect(decoded.records.map((r) => r.summary.id)).toEqual(['one', 'two']);
    for (let i = 0; i < records.length; i++) {
      expect(decoded.records[i].save).toEqual(records[i].save);
      expect(decoded.records[i].summary).toEqual(records[i].summary);
      expect(new Uint8Array(await decoded.records[i].image.arrayBuffer())).toEqual(new Uint8Array(await records[i].image.arrayBuffer()));
      expect(decoded.records[i].image.type).toBe('image/jpeg');
    }
  });

  it('skips corrupted puzzles but keeps the valid ones', async () => {
    const good = record('good');
    const bad = record('bad');
    bad.save = { ...bad.save, tray: [...bad.save.tray, bad.save.tray[0]] }; // duplicated piece
    const decoded = await decodeBackup(await encodeBackup([good, bad]));
    expect(decoded.records.map((r) => r.summary.id)).toEqual(['good']);
    expect(decoded.invalid).toBe(1);
  });

  it('rejects other ZIP files and newer backup formats', async () => {
    await expect(decodeBackup(await createZip([{ name: 'x.txt', data: 'x' }]))).rejects.toThrow(BackupError);
    const future = await createZip([{ name: 'jigsaw-backup.json', data: JSON.stringify({ app: 'jigsaw', formatVersion: 99, puzzles: [] }) }]);
    await expect(decodeBackup(future)).rejects.toThrow(/newer version/);
  });
});
