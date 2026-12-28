import { createReadStream } from "node:fs";

/**
 * Minimal streaming ZIP writer (STORE, no compression): attachment
 * bytes are usually already compressed, and a dependency-free writer
 * keeps the export auditable. Entries stream with data descriptors,
 * so memory stays flat regardless of archive size; callers enforce
 * file-count and total-byte limits before starting.
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32Update(crc: number, chunk: Buffer): number {
  let c = crc ^ 0xffffffff;
  for (const byte of chunk) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
  /** Archive path, already sanitized by the caller. */
  name: string;
  /** Inline bytes, or a file to stream from disk. */
  data?: Buffer;
  filePath?: string;
}

interface CentralRecord {
  name: Buffer;
  crc: number;
  size: number;
  offset: number;
}

function dosDateTime(date: Date): { time: number; day: number } {
  const time =
    (date.getHours() << 11) |
    (date.getMinutes() << 5) |
    Math.floor(date.getSeconds() / 2);
  const day =
    ((Math.max(1980, date.getFullYear()) - 1980) << 9) |
    ((date.getMonth() + 1) << 5) |
    date.getDate();
  return { time, day };
}

export async function writeZip(
  entries: ZipEntry[],
  write: (chunk: Buffer) => Promise<void>,
  now: Date = new Date(),
): Promise<void> {
  const { time, day } = dosDateTime(now);
  const central: CentralRecord[] = [];
  let offset = 0;
  const emit = async (chunk: Buffer) => {
    offset += chunk.length;
    await write(chunk);
  };

  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const localOffset = offset;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); // local file header
    header.writeUInt16LE(20, 4); // version needed
    header.writeUInt16LE(0x0808, 6); // UTF-8 names + data descriptor
    header.writeUInt16LE(0, 8); // STORE
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(day, 12);
    // crc/sizes live in the descriptor after the data
    header.writeUInt16LE(name.length, 26);
    await emit(header);
    await emit(name);

    let crc = 0;
    let size = 0;
    const feed = async (chunk: Buffer) => {
      crc = crc32Update(crc, chunk);
      size += chunk.length;
      await emit(chunk);
    };
    if (entry.data) await feed(entry.data);
    else if (entry.filePath)
      for await (const chunk of createReadStream(entry.filePath))
        await feed(chunk as Buffer);

    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc, 4);
    descriptor.writeUInt32LE(size, 8);
    descriptor.writeUInt32LE(size, 12);
    await emit(descriptor);
    central.push({ name, crc, size, offset: localOffset });
  }

  const centralStart = offset;
  for (const record of central) {
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0); // central directory
    header.writeUInt16LE(20, 4); // version made by
    header.writeUInt16LE(20, 6); // version needed
    header.writeUInt16LE(0x0808, 8);
    header.writeUInt16LE(0, 10); // STORE
    header.writeUInt16LE(time, 12);
    header.writeUInt16LE(day, 14);
    header.writeUInt32LE(record.crc, 16);
    header.writeUInt32LE(record.size, 20);
    header.writeUInt32LE(record.size, 24);
    header.writeUInt16LE(record.name.length, 28);
    header.writeUInt32LE(record.offset, 42);
    await emit(header);
    await emit(record.name);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(offset - centralStart, 12);
  end.writeUInt32LE(centralStart, 16);
  await emit(end);
}

/** Safe archive file name: no paths, no traversal, bounded length. */
export function safeEntryName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? "file";
  const cleaned = base
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/^\.+/, "")
    .slice(0, 120);
  return cleaned || "file";
}
