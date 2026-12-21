import { zlibSync } from "fflate";

interface Table {
  tag: string;
  checksum: number;
  bytes: Uint8Array;
}

interface Font {
  flavor: number;
  tables: Table[];
}

const padded = (length: number) => Math.ceil(length / 4) * 4;

const damaged = () => new Error("The font file is damaged or incomplete.");

/** Reads the SFNT table directory. Throws a message for the user unless the file is one intact OTF or TTF. */
export function readFont(buffer: ArrayBuffer): Font {
  const view = new DataView(buffer);
  const flavor = buffer.byteLength >= 12 ? view.getUint32(0) : 0;
  if (flavor === 0x74746366)
    throw new Error("Font collections (TTC) aren’t supported. Add single fonts.");
  // 1.0, "OTTO" and Apple’s "true"
  if (![0x00010000, 0x4f54544f, 0x74727565].includes(flavor))
    throw new Error("This is not an OTF, TTF, WOFF, WOFF2 or SVG font.");

  const directoryEnd = 12 + 16 * view.getUint16(4);
  if (directoryEnd > buffer.byteLength) throw damaged();
  const tables: Table[] = [];
  const tags = new Set<string>();
  for (let i = 12; i < directoryEnd; i += 16) {
    const tag = String.fromCharCode(...new Uint8Array(buffer, i, 4));
    const offset = view.getUint32(i + 8);
    const length = view.getUint32(i + 12);
    if (tags.has(tag) || !/^[ -~]{4}$/.test(tag) || offset + length > buffer.byteLength)
      throw damaged();
    tags.add(tag);
    tables.push({
      tag,
      checksum: view.getUint32(i + 4),
      bytes: new Uint8Array(buffer, offset, length),
    });
  }

  // Overlapping tables would let a small file expand into a huge one.
  tables.sort((a, b) => a.bytes.byteOffset - b.bytes.byteOffset);
  let end = directoryEnd;
  for (const { bytes } of tables) {
    if (bytes.byteOffset < end) throw damaged();
    end = bytes.byteOffset + bytes.length;
  }
  const head = tables.find((t) => t.tag === "head")?.bytes;
  if (
    !head ||
    head.length < 54 ||
    view.getUint32(head.byteOffset + 12) !== 0x5f0f3cf5 ||
    !tags.has("maxp") ||
    !tags.has("cmap")
  )
    throw damaged();
  return { flavor, tables };
}

/**
 * WOFF is only a container for the original tables, so nothing is parsed or rebuilt.
 * Rebuilding the font is what used to lose features and fail on some files.
 */
export function woff(font: Font) {
  // Keep the physical order and checksums. Only the directory is sorted by tag.
  let size = 44 + 20 * font.tables.length;
  const entries = font.tables.map((table) => {
    const compressed = zlibSync(table.bytes);
    const data = compressed.length < table.bytes.length ? compressed : table.bytes;
    const offset = size;
    size += padded(data.length);
    return { ...table, offset, data };
  });
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x774f4646);
  view.setUint32(4, font.flavor);
  view.setUint32(8, size);
  view.setUint16(12, font.tables.length);
  view.setUint32(16, font.tables.reduce((n, t) => n + 16 + padded(t.bytes.length), 12));
  view.setUint16(20, 1);
  entries.sort((a, b) => (a.tag < b.tag ? -1 : 1));
  entries.forEach(({ tag, offset, data, bytes, checksum }, i) => {
    const entry = 44 + i * 20;
    out.set(new TextEncoder().encode(tag), entry);
    view.setUint32(entry + 4, offset);
    view.setUint32(entry + 8, data.length);
    view.setUint32(entry + 12, bytes.length);
    view.setUint32(entry + 16, checksum);
    out.set(data, offset);
  });
  return out;
}
