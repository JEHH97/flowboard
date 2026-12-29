import { describe, expect, it } from "vitest";
import {
  crc32Update,
  safeEntryName,
  writeZip,
} from "@api/modules/portability/zip";

describe("zip export writer", () => {
  it("writes a readable STORE archive with data descriptors", async () => {
    const chunks: Buffer[] = [];
    await writeZip(
      [
        { name: "board.json", data: Buffer.from('{"ok":true}') },
        {
          name: "attachments/card/file.txt",
          data: Buffer.from("hello attachments"),
        },
      ],
      async (chunk) => {
        chunks.push(chunk);
      },
      new Date("2026-12-28T12:00:00"),
    );
    const zip = Buffer.concat(chunks);
    // Local header, central directory and end record signatures.
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    expect(zip.includes(Buffer.from("board.json"))).toBe(true);
    expect(zip.includes(Buffer.from("hello attachments"))).toBe(true);
    const end = zip.length - 22;
    expect(zip.readUInt32LE(end)).toBe(0x06054b50);
    expect(zip.readUInt16LE(end + 10)).toBe(2);
    const centralStart = zip.readUInt32LE(end + 16);
    expect(zip.readUInt32LE(centralStart)).toBe(0x02014b50);
  });

  it("computes CRC32 and sanitizes entry names", () => {
    expect(crc32Update(0, Buffer.from("123456789"))).toBe(0xcbf43926);
    expect(safeEntryName("../../etc/passwd")).toBe("passwd");
    expect(safeEntryName("my file (final).pdf")).toBe("my-file-final-.pdf");
    expect(safeEntryName("...")).toBe("file");
  });
});
