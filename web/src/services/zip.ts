// Minimal ZIP (store method, no compression) writer and reader for backups.
//
// Photos are already JPEG-compressed, so storing is as small as deflating and keeps this tiny
// and fast. The output opens in Files, Finder and any unzip tool. The reader accepts the
// stored entries this writer produces (and stored entries from other tools).

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipInput {
  name: string;
  data: Uint8Array | Blob | string;
}

type Bytes = Uint8Array<ArrayBuffer>;

async function bytesOf(data: Uint8Array | Blob | string): Promise<Bytes> {
  if (typeof data === 'string') return new Uint8Array(new TextEncoder().encode(data));
  if (data instanceof Uint8Array) return new Uint8Array(data);
  return new Uint8Array(await data.arrayBuffer());
}

function dosDateTime(date: Date): { time: number; date: number } {
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/** Builds a ZIP archive. Entries are added in order; names use forward slashes. */
export async function createZip(entries: ZipInput[], when = new Date()): Promise<Blob> {
  const parts: BlobPart[] = [];
  const central: Bytes[] = [];
  const { time, date } = dosDateTime(when);
  let offset = 0;
  for (const entry of entries) {
    const name: Bytes = new Uint8Array(new TextEncoder().encode(entry.name));
    const data = await bytesOf(entry.data);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);   // local file header signature
    local.setUint16(4, 20, true);           // version needed
    local.setUint16(6, 0x0800, true);       // flags: UTF-8 names
    local.setUint16(8, 0, true);            // method: store
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true); // compressed size
    local.setUint32(22, data.length, true); // uncompressed size
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    parts.push(local.buffer, name, data);

    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true);       // central directory signature
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true);
    c.setUint16(12, time, true);
    c.setUint16(14, date, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true);
    c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);          // local header offset
    const record = new Uint8Array(46 + name.length);
    record.set(new Uint8Array(c.buffer), 0);
    record.set(name, 46);
    central.push(record);
    offset += 30 + name.length + data.length;
    if (offset > 0xffffffff) throw new Error('Backup is too large (over 4 GB).');
  }
  const centralSize = central.reduce((a, r) => a + r.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);       // end of central directory
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

export class ZipError extends Error {}

/** Reads a ZIP archive's stored entries as Blobs, keyed by name. */
export async function readZip(file: Blob): Promise<Map<string, Blob>> {
  const tailSize = Math.min(file.size, 22 + 65535);
  const tail = new DataView(await file.slice(file.size - tailSize).arrayBuffer());
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new ZipError('This file is not a backup (not a ZIP archive).');
  const count = tail.getUint16(eocd + 10, true);
  const centralSize = tail.getUint32(eocd + 12, true);
  const centralOffset = tail.getUint32(eocd + 16, true);
  const dir = new DataView(await file.slice(centralOffset, centralOffset + centralSize).arrayBuffer());
  const entries = new Map<string, Blob>();
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (dir.getUint32(p, true) !== 0x02014b50) throw new ZipError('The backup file is damaged.');
    const method = dir.getUint16(p + 10, true);
    const size = dir.getUint32(p + 20, true);
    const nameLength = dir.getUint16(p + 28, true);
    const extraLength = dir.getUint16(p + 30, true);
    const commentLength = dir.getUint16(p + 32, true);
    const localOffset = dir.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(dir.buffer, dir.byteOffset + p + 46, nameLength));
    p += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith('/')) continue;
    if (method !== 0) throw new ZipError('This backup was re-compressed by another app and can’t be read. Use the original file.');
    const local = new DataView(await file.slice(localOffset, localOffset + 30).arrayBuffer());
    if (local.getUint32(0, true) !== 0x04034b50) throw new ZipError('The backup file is damaged.');
    const start = localOffset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
    entries.set(name, file.slice(start, start + size));
  }
  return entries;
}
