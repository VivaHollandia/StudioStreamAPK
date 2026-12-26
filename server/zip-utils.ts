import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/**
 * Zero-dependency, standards-compliant PKZIP archive builder (STORE method + CRC-32 + UTF-8 flag).
 * Supports both in-memory small archives and streaming disk-backed multi-hundred-MB archives
 * using Node's native zlib.crc32 without buffering entire media files in RAM.
 */

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Buffer, previous = 0): number {
  if (typeof zlib.crc32 === 'function') {
    return zlib.crc32(buf, previous) >>> 0;
  }
  let crc = (previous ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntryInput {
  name: string;
  data: Buffer;
}

export interface DiskZipFileInput {
  name: string;
  filePath: string;
}

function getDosTimestamp(date = new Date()): { dosTime: number; dosDate: number } {
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((Math.floor(date.getSeconds() / 2) & 0x1f) << 0);
  const dosDate =
    (((Math.max(1980, date.getFullYear()) - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function sanitizeZipEntryName(rawName: string): string {
  const safeName = rawName
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\.\.\//g, '')
    .slice(0, 240);
  return safeName || 'file.bin';
}

function buildLocalHeader(
  nameBuf: Buffer,
  checksum: number,
  size: number,
  dosTime: number,
  dosDate: number
): Buffer {
  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
  localHeader.writeUInt16LE(20, 4); // Version needed to extract (2.0)
  localHeader.writeUInt16LE(0x0800, 6); // General purpose bit flag (UTF-8 filenames)
  localHeader.writeUInt16LE(0, 8); // Compression method: 0 (STORE)
  localHeader.writeUInt16LE(dosTime, 10);
  localHeader.writeUInt16LE(dosDate, 12);
  localHeader.writeUInt32LE(checksum >>> 0, 14);
  localHeader.writeUInt32LE(size >>> 0, 18); // Compressed size
  localHeader.writeUInt32LE(size >>> 0, 22); // Uncompressed size
  localHeader.writeUInt16LE(nameBuf.length, 26);
  localHeader.writeUInt16LE(0, 28); // Extra field length
  return localHeader;
}

function isExecutableZipEntry(name: string, fileMode?: number): boolean {
  const lower = name.toLowerCase();
  if (lower.endsWith('.command') || lower.endsWith('.sh')) return true;
  if (typeof fileMode === 'number' && (fileMode & 0o111) !== 0) return true;
  return false;
}

function buildCentralHeader(
  nameBuf: Buffer,
  checksum: number,
  size: number,
  offset: number,
  dosTime: number,
  dosDate: number,
  executable = false
): Buffer {
  const centralHeader = Buffer.alloc(46);
  const unixMode = executable ? 0o100755 : 0o100644;
  centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory signature
  centralHeader.writeUInt16LE(0x0314, 4); // Version made by: UNIX (3) + ZIP 2.0 (20)
  centralHeader.writeUInt16LE(20, 6); // Version needed
  centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
  centralHeader.writeUInt16LE(0, 10); // Compression method: STORE
  centralHeader.writeUInt16LE(dosTime, 12);
  centralHeader.writeUInt16LE(dosDate, 14);
  centralHeader.writeUInt32LE(checksum >>> 0, 16);
  centralHeader.writeUInt32LE(size >>> 0, 20);
  centralHeader.writeUInt32LE(size >>> 0, 24);
  centralHeader.writeUInt16LE(nameBuf.length, 28);
  centralHeader.writeUInt16LE(0, 30); // Extra length
  centralHeader.writeUInt16LE(0, 32); // Comment length
  centralHeader.writeUInt16LE(0, 34); // Disk number
  centralHeader.writeUInt16LE(0, 36); // Internal attrs
  centralHeader.writeUInt32LE(((unixMode << 16) >>> 0), 38); // External POSIX attrs (0755 / 0644)
  centralHeader.writeUInt32LE(offset >>> 0, 42); // Relative offset of local header
  return centralHeader;
}

function buildEndOfCentralDirectory(
  entryCount: number,
  centralDirSize: number,
  centralDirOffset: number
): Buffer {
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // End of central directory signature
  eocd.writeUInt16LE(0, 4); // Disk number
  eocd.writeUInt16LE(0, 6); // Disk with CD
  eocd.writeUInt16LE(entryCount, 8);
  eocd.writeUInt16LE(entryCount, 10);
  eocd.writeUInt32LE(centralDirSize >>> 0, 12);
  eocd.writeUInt32LE(centralDirOffset >>> 0, 16);
  eocd.writeUInt16LE(0, 20); // Comment length
  return eocd;
}

/**
 * Builds an in-memory standard ZIP buffer containing all provided files (ideal for small packs).
 */
export function buildZipArchive(entries: ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  const { dosTime, dosDate } = getDosTimestamp();

  for (const entry of entries) {
    const safeName = sanitizeZipEntryName(entry.name);
    const nameBuf = Buffer.from(safeName, 'utf8');
    const data = entry.data;
    const checksum = crc32(data);
    const size = data.length;

    const localHeader = buildLocalHeader(nameBuf, checksum, size, dosTime, dosDate);
    localParts.push(localHeader, nameBuf, data);

    const centralHeader = buildCentralHeader(
      nameBuf,
      checksum,
      size,
      offset,
      dosTime,
      dosDate,
      isExecutableZipEntry(safeName)
    );
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + size;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = buildEndOfCentralDirectory(entries.length, centralDirBuf.length, offset);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

async function computeFileCrc32(filePath: string): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    let checksum = 0;
    const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    stream.on('data', (chunk) => {
      checksum = crc32(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk), checksum);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve(checksum >>> 0));
  });
}

async function writeBufferToStream(ws: fs.WriteStream, buf: Buffer): Promise<void> {
  if (ws.write(buf)) return;
  await new Promise<void>((resolve, reject) => {
    const onDrain = () => {
      ws.off('error', onError);
      resolve();
    };
    const onError = (err: Error) => {
      ws.off('drain', onDrain);
      reject(err);
    };
    ws.once('drain', onDrain);
    ws.once('error', onError);
  });
}

async function pipeFileIntoStream(filePath: string, ws: fs.WriteStream): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const rs = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    rs.on('error', reject);
    rs.on('end', resolve);
    rs.pipe(ws, { end: false });
  });
}

/**
 * Streams files from disk directly into a standards-compliant PKZIP file on disk.
 * Uses < 2 MB RAM even for 500 MB+ multi-lesson MP4 course archives.
 */
export async function buildZipFileOnDisk(
  files: DiskZipFileInput[],
  outputZipPath: string
): Promise<{ sizeBytes: number; fileCount: number }> {
  const dir = path.dirname(outputZipPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${outputZipPath}.${process.pid}.${Date.now()}.tmp`;
  const ws = fs.createWriteStream(tmpPath, { highWaterMark: 1024 * 1024 });

  const centralParts: Buffer[] = [];
  let offset = 0;
  const { dosTime, dosDate } = getDosTimestamp();

  try {
    const usedNames = new Set<string>();
    for (const file of files) {
      const stat = fs.statSync(file.filePath);
      const size = stat.size;
      if (offset + size + 1024 > 0xffffffff) {
        throw new Error(
          'Combined archive exceeds the 4 GB standard ZIP limit. Please download lessons individually from the Files list.'
        );
      }

      let safeName = sanitizeZipEntryName(file.name);
      if (usedNames.has(safeName)) {
        const parsed = path.parse(safeName);
        safeName = `${parsed.name}_${usedNames.size}${parsed.ext}`;
      }
      usedNames.add(safeName);

      const nameBuf = Buffer.from(safeName, 'utf8');
      const checksum = await computeFileCrc32(file.filePath);

      const localHeader = buildLocalHeader(nameBuf, checksum, size, dosTime, dosDate);
      await writeBufferToStream(ws, localHeader);
      await writeBufferToStream(ws, nameBuf);
      await pipeFileIntoStream(file.filePath, ws);

      const centralHeader = buildCentralHeader(
        nameBuf,
        checksum,
        size,
        offset,
        dosTime,
        dosDate,
        isExecutableZipEntry(safeName, stat.mode)
      );
      centralParts.push(centralHeader, nameBuf);
      offset += localHeader.length + nameBuf.length + size;
    }

    const centralDirBuf = Buffer.concat(centralParts);
    const eocd = buildEndOfCentralDirectory(files.length, centralDirBuf.length, offset);
    await writeBufferToStream(ws, centralDirBuf);
    await writeBufferToStream(ws, eocd);

    await new Promise<void>((resolve, reject) => {
      ws.on('error', reject);
      ws.end(() => resolve());
    });

    fs.renameSync(tmpPath, outputZipPath);
    const finalStat = fs.statSync(outputZipPath);
    return { sizeBytes: finalStat.size, fileCount: files.length };
  } catch (err) {
    try {
      ws.destroy();
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

