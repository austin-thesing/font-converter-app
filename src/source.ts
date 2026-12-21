import { unzlibSync } from "fflate";
import { decompress } from "woff2-encoder";
import { readFont } from "./font";
import { type Format, maxFileSize } from "./queue";

const damaged = () => new Error("The font file is damaged or incomplete.");
const tooBig = () => new Error("This font is over the 30 MB limit once unpacked.");

/** Turns any supported source into plain OTF or TTF bytes, and says which other formats to make from it. */
export async function readSource(
  buffer: ArrayBuffer,
): Promise<{ sfnt: ArrayBuffer; formats: Format[]; note?: string }> {
  const start = new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(4096, buffer.byteLength)));
  if (start.startsWith("wOFF")) {
    const sfnt = unpackWoff(buffer);
    return { sfnt, formats: [desktop(sfnt), "woff2"] };
  }
  if (start.startsWith("wOF2")) {
    const sfnt = await unpackWoff2(buffer);
    return { sfnt, formats: [desktop(sfnt), "woff"] };
  }
  if (/^\s*<(\?xml|!doctype\s+svg|!--|svg)/i.test(start.replace("\ufeff", "")))
    return { ...(await svgToTtf(buffer)), formats: ["ttf", "woff", "woff2"] };
  return { sfnt: buffer, formats: ["woff", "woff2"] };
}

/** OTF means PostScript outlines ("OTTO"). Everything else is TrueType. */
const desktop = (sfnt: ArrayBuffer): Format =>
  sfnt.byteLength >= 4 && new DataView(sfnt).getUint32(0) === 0x4f54544f ? "otf" : "ttf";

async function unpackWoff2(buffer: ArrayBuffer) {
  if (buffer.byteLength < 48) throw damaged();
  if (new DataView(buffer).getUint32(16) > maxFileSize) throw tooBig();
  try {
    return new Uint8Array(await decompress(buffer)).buffer;
  } catch {
    throw damaged();
  }
}

/** WOFF holds the original tables, so unpacking gives back the font as it was. */
export function unpackWoff(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  if (buffer.byteLength < 44) throw damaged();
  const count = view.getUint16(12);
  const directoryEnd = 44 + 20 * count;
  if (!count || directoryEnd > buffer.byteLength) throw damaged();
  const tables = Array.from({ length: count }, (_, i) => {
    const at = 44 + 20 * i;
    return {
      tag: view.getUint32(at),
      offset: view.getUint32(at + 4),
      packed: view.getUint32(at + 8),
      length: view.getUint32(at + 12),
      checksum: view.getUint32(at + 16),
      target: 0,
    };
  });
  // Keep the original order of the table data.
  tables.sort((a, b) => a.offset - b.offset);
  let size = 12 + 16 * count;
  let end = directoryEnd;
  for (const table of tables) {
    // Tables that share data would let a tiny file unpack into a huge one.
    if (
      table.offset < end ||
      table.offset + table.packed > buffer.byteLength ||
      table.packed > table.length
    )
      throw damaged();
    end = table.offset + table.packed;
    table.target = size;
    size += Math.ceil(table.length / 4) * 4;
  }
  if (size > maxFileSize) throw tooBig();

  const out = new Uint8Array(size);
  const target = new DataView(out.buffer);
  const power = Math.floor(Math.log2(count));
  target.setUint32(0, view.getUint32(4));
  target.setUint16(4, count);
  target.setUint16(6, 16 * 2 ** power);
  target.setUint16(8, power);
  target.setUint16(10, 16 * (count - 2 ** power));
  for (const { offset, packed, length, target: to } of tables) {
    const data = new Uint8Array(buffer, offset, packed);
    if (packed === length) {
      out.set(data, to);
      continue;
    }
    let raw: Uint8Array;
    try {
      // One byte of room to spare, because fflate cuts off longer data without an error.
      raw = unzlibSync(data, { out: new Uint8Array(length + 1) });
    } catch {
      throw damaged();
    }
    if (raw.length !== length) throw damaged();
    out.set(raw, to);
  }
  tables
    .sort((a, b) => a.tag - b.tag)
    .forEach(({ tag, checksum, target: to, length }, i) => {
      for (const [j, value] of [tag, checksum, to, length].entries())
        target.setUint32(12 + 16 * i + 4 * j, value);
    });
  // Some WOFF tools move tables, which makes the checksum of the whole font wrong.
  const head = tables.find((table) => table.tag === 0x68656164);
  if (head && head.length >= 12) {
    target.setUint32(head.target + 8, 0);
    let sum = 0;
    for (let i = 0; i < size; i += 4) sum = (sum + target.getUint32(i)) >>> 0;
    target.setUint32(head.target + 8, 0xb1b0afba - sum);
  }
  return out.buffer;
}

// svg2ttf fails on glyphs without an outline, such as spaces, which most SVG fonts have.
const blankGlyph = /<glyph((?:\s+[\w:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(?:\/>|>\s*<\/glyph>)/g;

/** Only the first font in the file is used. Curves are redrawn for TrueType, and there is no hinting. */
async function svgToTtf(buffer: ArrayBuffer) {
  const svg = new TextDecoder().decode(buffer);
  if (!/<font[\s>]/.test(svg) || !/<glyph[\s>]/.test(svg))
    throw new Error("This SVG is an image, not a font.");
  // The XML parser repairs a cut-off file, which would silently lose characters.
  if (!svg.includes("</font>")) throw damaged();
  const { default: svg2ttf } = await import("svg2ttf");
  let sfnt: ArrayBuffer;
  try {
    const source = svg.replace(blankGlyph, (glyph, attributes: string) =>
      /\sd\s*=/.test(attributes.replace(/"[^"]*"|'[^']*'/g, "")) ? glyph : `<glyph d=""${attributes}/>`,
    );
    const { buffer: bytes } = svg2ttf(source, { description: "Converted from an SVG font", url: " " });
    sfnt = new Uint8Array(bytes).buffer;
  } catch {
    throw damaged();
  }
  if (sfnt.byteLength > maxFileSize) throw tooBig();
  // svg2ttf leaves kerning out.
  const note = /<[hv]kern[\s/]/.test(svg) ? "The kerning in this SVG font can’t be converted." : undefined;
  return { sfnt, note };
}

/** The characters a font can draw, so a preview never shows another font in its place. */
export function readCharacters(sfnt: ArrayBuffer) {
  const codes = new Set<number>();
  const cmap = readFont(sfnt).tables.find((table) => table.tag === "cmap")?.bytes;
  if (!cmap) return codes;
  const view = new DataView(cmap.buffer, cmap.byteOffset, cmap.length);
  // A bad table can list the same ranges again and again. Real fonts stay far below this.
  let steps = 0;
  const step = () => {
    if (++steps > 500_000) throw damaged();
  };
  const seen = new Set<number>();
  for (let entry = 4; entry + 8 <= cmap.length && entry < 4 + 8 * view.getUint16(2); entry += 8) {
    const platform = view.getUint16(entry);
    const encoding = view.getUint16(entry + 2);
    const at = view.getUint32(entry + 4);
    // Only Unicode and symbol tables. Others use older codes, such as Shift JIS.
    const readable = platform === 0 || (platform === 3 && [0, 1, 10].includes(encoding));
    const key = platform === 3 && encoding === 0 ? -at : at; // symbol tables are read differently
    if (!readable || seen.has(key)) continue;
    seen.add(key);
    try {
      step();
      const format = view.getUint16(at);
      if (format === 4) {
        const segments = view.getUint16(at + 6);
        for (let s = 0; s < segments; s += 2) {
          step();
          const end = view.getUint16(at + 14 + s);
          const start = view.getUint16(at + 16 + segments + s);
          const delta = view.getUint16(at + 16 + 2 * segments + s);
          const rangeAt = at + 16 + 3 * segments + s;
          const range = view.getUint16(rangeAt);
          for (let code = start; code <= end && code < 0xffff; code++) {
            step();
            const glyph = range ? view.getUint16(rangeAt + range + 2 * (code - start)) : code + delta;
            if (!(glyph & 0xffff)) continue;
            codes.add(code);
            // Symbol fonts store ordinary characters from U+F000, and browsers map them back.
            if (platform === 3 && encoding === 0 && code >= 0xf000 && code <= 0xf0ff)
              codes.add(code - 0xf000);
          }
        }
      } else if (format === 12) {
        for (let g = 0; g < view.getUint32(at + 12); g++) {
          step();
          const start = view.getUint32(at + 16 + 12 * g);
          const end = Math.min(view.getUint32(at + 20 + 12 * g), 0x10ffff);
          for (let code = start; code <= end; code++) {
            step();
            codes.add(code);
          }
        }
      }
    } catch {
      // A damaged table only costs the preview. The browser still checks the font itself.
    }
  }
  return codes;
}
