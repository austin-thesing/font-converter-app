import { zlibSync } from "fflate";

interface Table {
  tag: string;
  checksum: number;
  bytes: Uint8Array;
}

interface Font {
  flavor: number;
  revision: number;
  tables: Table[];
}

const padded = (length: number) => Math.ceil(length / 4) * 4;

export function readFont(buffer: ArrayBuffer): Font {
  const view = new DataView(buffer);
  const invalid = new Error("Invalid or incomplete OpenType or TrueType font.");
  if (buffer.byteLength < 12) throw invalid;
  const flavor = view.getUint32(0);
  const count = view.getUint16(4);
  const directoryEnd = 12 + 16 * count;
  if (
    (flavor !== 0x00010000 && flavor !== 0x4f54544f) ||
    count > 4095 ||
    directoryEnd > buffer.byteLength
  )
    throw invalid;

  const tables: Table[] = [];
  const tags = new Set<string>();
  for (let i = 12; i < directoryEnd; i += 16) {
    const tag = String.fromCharCode(...new Uint8Array(buffer, i, 4));
    const offset = view.getUint32(i + 8);
    const length = view.getUint32(i + 12);
    if (
      tags.has(tag) ||
      !/^[ -~]{4}$/.test(tag) ||
      offset < directoryEnd ||
      offset % 4 ||
      offset + length > buffer.byteLength
    )
      throw invalid;
    tags.add(tag);
    tables.push({
      tag,
      checksum: view.getUint32(i + 4),
      bytes: new Uint8Array(buffer, offset, length),
    });
  }

  // Check ranges before allocating or compressing any table data.
  tables.sort((a, b) => a.bytes.byteOffset - b.bytes.byteOffset);
  let end = directoryEnd;
  for (const { bytes } of tables) {
    if (bytes.byteOffset < end) throw invalid;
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
    throw invalid;
  return { flavor, revision: view.getUint32(head.byteOffset + 4), tables };
}

function header(font: Font, size: number, version2: boolean) {
  const out = new DataView(new ArrayBuffer(size));
  out.setUint32(0, version2 ? 0x774f4632 : 0x774f4646);
  out.setUint32(4, font.flavor);
  out.setUint32(8, size);
  out.setUint16(12, font.tables.length);
  const sfntSize = font.tables.reduce((n, t) => n + 16 + padded(t.bytes.length), 12);
  out.setUint32(16, sfntSize);
  out.setUint32(version2 ? 24 : 20, font.revision);
  return out;
}

export function woff(font: Font) {
  // Preserve physical order and checksums. Only the directory is sorted by tag.
  let size = 44 + 20 * font.tables.length;
  const entries = font.tables.map((table) => {
    const compressed = zlibSync(table.bytes);
    const data = compressed.length < table.bytes.length ? compressed : table.bytes;
    const offset = size;
    size += padded(data.length);
    return { ...table, offset, data };
  });
  const view = header(font, size, false);
  const out = new Uint8Array(view.buffer);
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

// W3C WOFF2 §4.1. Tag indexes are part of the wire format.
const knownTags = [
  "cmap",
  "head",
  "hhea",
  "hmtx",
  "maxp",
  "name",
  "OS/2",
  "post",
  "cvt ",
  "fpgm",
  "glyf",
  "loca",
  "prep",
  "CFF ",
  "VORG",
  "EBDT",
  "EBLC",
  "gasp",
  "hdmx",
  "kern",
  "LTSH",
  "PCLT",
  "VDMX",
  "vhea",
  "vmtx",
  "BASE",
  "GDEF",
  "GPOS",
  "GSUB",
  "EBSC",
  "JSTF",
  "MATH",
  "CBDT",
  "CBLC",
  "COLR",
  "CPAL",
  "SVG ",
  "sbix",
  "acnt",
  "avar",
  "bdat",
  "bloc",
  "bsln",
  "cvar",
  "fdsc",
  "feat",
  "fmtx",
  "fvar",
  "gvar",
  "hsty",
  "just",
  "lcar",
  "mort",
  "morx",
  "opbd",
  "prop",
  "trak",
  "Zapf",
  "Silf",
  "Glat",
  "Gloc",
  "Feat",
  "Sill",
];

function base128(length: number) {
  const bytes = [length & 127];
  for (let n = length >>> 7; n; n >>>= 7) bytes.unshift(128 | (n & 127));
  return bytes;
}

export function woff2(font: Font, compress: (input: Uint8Array) => Uint8Array) {
  // WOFF2 §5 requires dropping digital signatures. Use the null transform
  // for every table (version 3 for glyf/loca), so outlines stay untouched.
  const tables = font.tables.filter((t) => t.tag !== "DSIG");
  const directory: number[] = [];
  const raw = new Uint8Array(tables.reduce((n, t) => n + t.bytes.length, 0));
  let offset = 0;
  for (const { tag, bytes } of tables) {
    const index = knownTags.indexOf(tag);
    if (index === -1) directory.push(63, ...new TextEncoder().encode(tag));
    else directory.push(index | (tag === "glyf" || tag === "loca" ? 0xc0 : 0));
    directory.push(...base128(bytes.length));
    raw.set(bytes, offset);
    offset += bytes.length;
  }
  const data = compress(raw);
  if (!data.length) throw new Error("Empty Brotli output");
  // Chrome expects four-byte alignment, excluding padding from totalCompressedSize.
  const view = header({ ...font, tables }, padded(48 + directory.length + data.length), true);
  view.setUint32(20, data.length);
  const out = new Uint8Array(view.buffer);
  out.set(directory, 48);
  out.set(data, 48 + directory.length);
  return out;
}
