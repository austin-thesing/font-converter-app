import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { convertFontBytes } from "./convert";
import { resolveOutputStems } from "./filenames";
import {
  computeTableChecksum,
  FontValidationError,
  pad4,
  parseSfnt,
  SFNT_OTTO,
  SFNT_TRUETYPE,
} from "./sfnt";
import { decodeWoff, encodeWoff, WOFF_SIGNATURE } from "./woff";
import { encodeWoff2, WOFF2_SIGNATURE } from "./woff2";
import { buildFontsZip } from "./zip";

const require = createRequire(import.meta.url);
const wawoff2Decompress: (buf: Uint8Array) => Promise<Uint8Array> = require(
  "wawoff2/decompress"
);

function strTag(tag: string): number {
  return (
    ((tag.charCodeAt(0) & 0xff) << 24) |
    ((tag.charCodeAt(1) & 0xff) << 16) |
    ((tag.charCodeAt(2) & 0xff) << 8) |
    (tag.charCodeAt(3) & 0xff)
  ) >>> 0;
}

/**
 * Builds a minimal, spec-valid SFNT binary in memory so unit tests run
 * anywhere without committing third-party fonts.
 */
function buildSyntheticSfnt(options: {
  flavor: number;
  extraTables?: Record<string, Uint8Array>;
}): Uint8Array {
  const head = new Uint8Array(54);
  const headView = new DataView(head.buffer);
  headView.setUint32(0, 0x00010000, false); // majorVersion 1, minorVersion 0
  headView.setUint32(4, 0x00010000, false); // fontRevision 1.0
  headView.setUint32(12, 0x5f0f3cf5, false); // magicNumber
  headView.setUint16(18, 1000, false); // unitsPerEm
  headView.setUint16(50, 0, false); // indexToLocFormat = short (Offset16)

  const hhea = new Uint8Array(36);
  const hheaView = new DataView(hhea.buffer);
  hheaView.setUint32(0, 0x00010000, false);
  hheaView.setInt16(4, 800, false); // ascender
  hheaView.setInt16(6, -200, false); // descender
  hheaView.setUint16(34, 2, false); // numberOfHMetrics = 2

  const maxp =
    options.flavor === SFNT_OTTO ? new Uint8Array(6) : new Uint8Array(32);
  const maxpView = new DataView(maxp.buffer);
  maxpView.setUint32(
    0,
    options.flavor === SFNT_OTTO ? 0x00005000 : 0x00010000,
    false
  );
  maxpView.setUint16(4, 2, false); // numGlyphs = 2 (.notdef + 1 glyph)

  const hmtx = new Uint8Array(8);
  const hmtxView = new DataView(hmtx.buffer);
  hmtxView.setUint16(0, 500, false);
  hmtxView.setUint16(4, 600, false);

  // Minimal format 4 cmap mapping U+0041 ('A') -> glyph 1
  const cmap = new Uint8Array(44);
  const cmapView = new DataView(cmap.buffer);
  cmapView.setUint16(0, 0, false); // version
  cmapView.setUint16(2, 1, false); // numTables
  cmapView.setUint16(4, 3, false); // platformID = Windows
  cmapView.setUint16(6, 1, false); // encodingID = Unicode BMP
  cmapView.setUint32(8, 12, false); // offset to subtable
  cmapView.setUint16(12, 4, false); // format 4
  cmapView.setUint16(14, 32, false); // length
  cmapView.setUint16(18, 4, false); // segCountX2 = 2 * 2
  cmapView.setUint16(20, 4, false); // searchRange
  cmapView.setUint16(22, 1, false); // entrySelector
  cmapView.setUint16(24, 0, false); // rangeShift
  cmapView.setUint16(26, 0x0041, false); // endCode[0]
  cmapView.setUint16(28, 0xffff, false); // endCode[1]
  cmapView.setUint16(30, 0, false); // reservedPad
  cmapView.setUint16(32, 0x0041, false); // startCode[0]
  cmapView.setUint16(34, 0xffff, false); // startCode[1]
  cmapView.setInt16(36, 1 - 0x0041, false); // idDelta[0] -> glyph 1
  cmapView.setInt16(38, 1, false); // idDelta[1] -> glyph 0
  cmapView.setUint16(40, 0, false);
  cmapView.setUint16(42, 0, false);

  const post = new Uint8Array(32);
  new DataView(post.buffer).setUint32(0, 0x00030000, false); // format 3.0

  const name = new Uint8Array(12);
  new DataView(name.buffer).setUint16(4, 6, false); // stringOffset = 6

  const tables: Record<string, Uint8Array> = {
    cmap,
    head,
    hhea,
    hmtx,
    maxp,
    name,
    post,
    ...options.extraTables,
  };

  if (options.flavor === SFNT_OTTO) {
    // Minimal dummy CFF payload for SFNT/WOFF structure tests
    const cff = new Uint8Array(64);
    cff[0] = 1; // major
    cff[1] = 0; // minor
    cff[2] = 4; // hdrSize
    cff[3] = 1; // offSize
    tables["CFF "] = cff;
  } else {
    // Simple 1-contour square glyph for glyph 1; glyph 0 (.notdef) is empty
    const glyf = new Uint8Array(24);
    const gv = new DataView(glyf.buffer);
    gv.setInt16(0, 1, false); // numberOfContours = 1
    gv.setInt16(2, 0, false); // xMin
    gv.setInt16(4, 0, false); // yMin
    gv.setInt16(6, 500, false); // xMax
    gv.setInt16(8, 700, false); // yMax
    gv.setUint16(10, 2, false); // endPtsOfContours[0] = 2 (3 points)
    gv.setUint16(12, 0, false); // instructionLength = 0
    // 3 on-curve points using 1-byte positive deltas
    // flags: 0x01 (on-curve) | 0x02 (x-short) | 0x10 (x-pos) | 0x04 (y-short) | 0x20 (y-pos) = 0x37
    glyf[14] = 0x37;
    glyf[15] = 0x37;
    glyf[16] = 0x37;
    glyf[17] = 0; // dx0
    glyf[18] = 200; // dx1
    glyf[19] = 0; // dx2
    glyf[20] = 0; // dy0
    glyf[21] = 0; // dy1
    glyf[22] = 200; // dy2

    // Short loca table (numGlyphs + 1 entries, value = offset / 2)
    const loca = new Uint8Array(6);
    const lv = new DataView(loca.buffer);
    lv.setUint16(0, 0, false); // glyph 0 starts at 0
    lv.setUint16(2, 0, false); // glyph 0 ends at 0 (empty), glyph 1 starts at 0
    lv.setUint16(4, 12, false); // glyph 1 ends at 24 (24 / 2 = 12)

    tables["glyf"] = glyf;
    tables["loca"] = loca;
  }

  const sortedTags = Object.keys(tables).sort(
    (a, b) => strTag(a) - strTag(b)
  );
  const numTables = sortedTags.length;
  const headerSize = 12 + numTables * 16;
  let totalSize = headerSize;
  for (const tag of sortedTags) {
    totalSize += pad4(tables[tag].byteLength);
  }

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  view.setUint32(0, options.flavor, false);
  view.setUint16(4, numTables, false);
  const entrySelector = Math.floor(Math.log2(numTables));
  const searchRange = (1 << entrySelector) * 16;
  view.setUint16(6, searchRange, false);
  view.setUint16(8, entrySelector, false);
  view.setUint16(10, numTables * 16 - searchRange, false);

  let dataOffset = headerSize;
  for (let i = 0; i < numTables; i++) {
    const tagName = sortedTags[i];
    const data = tables[tagName];
    const dirOffset = 12 + i * 16;
    view.setUint32(dirOffset, strTag(tagName), false);
    view.setUint32(
      dirOffset + 4,
      computeTableChecksum(data, tagName === "head"),
      false
    );
    view.setUint32(dirOffset + 8, dataOffset, false);
    view.setUint32(dirOffset + 12, data.byteLength, false);
    out.set(data, dataOffset);
    dataOffset += pad4(data.byteLength);
  }

  return out;
}

describe("SFNT validation", () => {
  it("rejects garbage bytes renamed .ttf", () => {
    const garbage = new TextEncoder().encode("not a font file at all 12345");
    expect(() => parseSfnt(garbage)).toThrow(FontValidationError);
  });

  it("rejects truncated headers and table directories", () => {
    expect(() => parseSfnt(new Uint8Array(4))).toThrow(FontValidationError);

    const truncatedDir = new Uint8Array(32);
    const view = new DataView(truncatedDir.buffer);
    view.setUint32(0, SFNT_TRUETYPE, false);
    view.setUint16(4, 20, false); // claims 20 tables (needs 332 bytes)
    expect(() => parseSfnt(truncatedDir)).toThrow(FontValidationError);
  });

  it("rejects malicious out-of-bounds and uint32-overflow table offsets", () => {
    const valid = buildSyntheticSfnt({ flavor: SFNT_TRUETYPE });

    // Corrupt first table's offset to 0xFFFFFFFF
    const overflow = new Uint8Array(valid);
    new DataView(overflow.buffer).setUint32(12 + 8, 0xffffffff, false);
    expect(() => parseSfnt(overflow)).toThrow(FontValidationError);

    // Corrupt first table's length to exceed buffer end
    const pastEnd = new Uint8Array(valid);
    new DataView(pastEnd.buffer).setUint32(12 + 12, valid.byteLength + 100, false);
    expect(() => parseSfnt(pastEnd)).toThrow(FontValidationError);

    // Corrupt first table's offset to point inside SFNT header (offset = 0)
    const inHeader = new Uint8Array(valid);
    new DataView(inHeader.buffer).setUint32(12 + 8, 0, false);
    expect(() => parseSfnt(inHeader)).toThrow(FontValidationError);
  });

  it("rejects overlapping table ranges", () => {
    const valid = buildSyntheticSfnt({ flavor: SFNT_TRUETYPE });
    const overlapping = new Uint8Array(valid);
    const view = new DataView(overlapping.buffer);
    // Point table 1 to the same offset as table 0
    const firstOffset = view.getUint32(12 + 8, false);
    view.setUint32(12 + 16 + 8, firstOffset, false);
    expect(() => parseSfnt(overlapping)).toThrow(FontValidationError);
  });

  it("rejects TTC and already-converted WOFF/WOFF2 inputs", () => {
    for (const magic of [0x74746366, WOFF_SIGNATURE, WOFF2_SIGNATURE]) {
      const buf = new Uint8Array(64);
      new DataView(buf.buffer).setUint32(0, magic, false);
      expect(() => parseSfnt(buf)).toThrow(FontValidationError);
    }
  });
});

describe("WOFF 1.0 lossless encoding", () => {
  it("preserves flavor and every table byte-for-byte for TTF including GSUB/GPOS/fvar", () => {
    const gsub = new Uint8Array(256).fill(0x42);
    const gpos = new Uint8Array(128).map((_, i) => i & 0xff);
    const fvar = new Uint8Array(64).map((_, i) => (i * 7) & 0xff);

    const sfntBytes = buildSyntheticSfnt({
      flavor: SFNT_TRUETYPE,
      extraTables: { GSUB: gsub, GPOS: gpos, fvar },
    });
    const parsed = parseSfnt(sfntBytes);
    const woffBytes = encodeWoff(sfntBytes, parsed);

    expect(woffBytes.byteLength % 4).toBe(0);

    const decoded = decodeWoff(woffBytes);
    expect(decoded.flavor).toBe(SFNT_TRUETYPE);
    expect(decoded.numTables).toBe(parsed.numTables);

    for (const srcTable of parsed.tables) {
      const unpacked = decoded.tableMap.get(srcTable.tagName);
      expect(unpacked).toBeDefined();
      expect(unpacked!.data).toEqual(srcTable.data);
    }

    // Highly compressible table must be stored compressed
    expect(decoded.tableMap.get("GSUB")!.compLength).toBeLessThan(
      gsub.byteLength
    );
  });

  it("preserves OTTO flavor and every table byte-for-byte for CFF OTF", () => {
    const sfntBytes = buildSyntheticSfnt({ flavor: SFNT_OTTO });
    const parsed = parseSfnt(sfntBytes);
    const woffBytes = encodeWoff(sfntBytes, parsed);
    const decoded = decodeWoff(woffBytes);

    expect(decoded.flavor).toBe(SFNT_OTTO);
    for (const srcTable of parsed.tables) {
      expect(decoded.tableMap.get(srcTable.tagName)!.data).toEqual(
        srcTable.data
      );
    }
  });
});

describe("WOFF2 encoding & error handling", () => {
  it("converts a valid synthetic TTF to WOFF2 and round-trips glyph count and tables", async () => {
    const gsub = new Uint8Array(32).fill(0x11);
    const gpos = new Uint8Array(32).fill(0x22);
    const fvar = new Uint8Array(32).fill(0x33);

    const sfntBytes = buildSyntheticSfnt({
      flavor: SFNT_TRUETYPE,
      extraTables: { GSUB: gsub, GPOS: gpos, fvar },
    });

    const woff2Bytes = await encodeWoff2(sfntBytes);
    const view = new DataView(
      woff2Bytes.buffer,
      woff2Bytes.byteOffset,
      woff2Bytes.byteLength
    );
    expect(view.getUint32(0, false)).toBe(WOFF2_SIGNATURE);

    const restoredSfnt = await wawoff2Decompress(woff2Bytes);
    const restored = parseSfnt(new Uint8Array(restoredSfnt));
    expect(restored.numGlyphs).toBe(2);
    expect(restored.tableMap.has("GSUB")).toBe(true);
    expect(restored.tableMap.has("GPOS")).toBe(true);
    expect(restored.tableMap.has("fvar")).toBe(true);
  });

  it("fails cleanly on garbage bytes without producing fallback files", async () => {
    const garbage = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x00, 0x01]);
    const result = await convertFontBytes(garbage);
    expect(result.ok).toBe(false);
    expect(result.woff).toBeNull();
    expect(result.woff2).toBeNull();
    expect(result.error).toBeTruthy();
  });
});

describe("Filename disambiguation and ZIP packaging", () => {
  it("disambiguates Foo.otf and Foo.ttf so ZIP entries never overwrite", () => {
    const stems = resolveOutputStems(["Foo.otf", "Foo.ttf"]);
    expect(stems).toEqual(["Foo-otf", "Foo-ttf"]);

    const otfWoff = new Uint8Array([1, 2, 3, 4]);
    const otfWoff2 = new Uint8Array([5, 6, 7, 8]);
    const ttfWoff = new Uint8Array([9, 10, 11, 12]);
    const ttfWoff2 = new Uint8Array([13, 14, 15, 16]);

    const zipBytes = buildFontsZip([
      { outputStem: stems[0], woff: otfWoff, woff2: otfWoff2 },
      { outputStem: stems[1], woff: ttfWoff, woff2: ttfWoff2 },
    ]);

    const entries = unzipSync(zipBytes);
    expect(Object.keys(entries).sort()).toEqual([
      "Foo-otf.woff",
      "Foo-otf.woff2",
      "Foo-ttf.woff",
      "Foo-ttf.woff2",
    ]);
    expect(entries["Foo-otf.woff"]).toEqual(otfWoff);
    expect(entries["Foo-ttf.woff"]).toEqual(ttfWoff);
  });

  it("handles duplicate filenames and omits null/empty outputs from ZIP", () => {
    expect(resolveOutputStems(["Bar.ttf", "Bar.ttf", "Single.otf"])).toEqual([
      "Bar-ttf",
      "Bar-ttf-2",
      "Single",
    ]);

    const zipBytes = buildFontsZip([
      { outputStem: "Partial", woff: new Uint8Array([1, 2]), woff2: null },
      { outputStem: "Empty", woff: new Uint8Array(0), woff2: null },
    ]);
    const entries = unzipSync(zipBytes);
    expect(Object.keys(entries)).toEqual(["Partial.woff"]);
  });
});

const SYSTEM_FONTS = [
  { label: "static TTF (Arial.ttf)", path: "/System/Library/Fonts/Supplemental/Arial.ttf" },
  { label: "CFF OTF (STIXTwoMath.otf)", path: "/System/Library/Fonts/Supplemental/STIXTwoMath.otf" },
  { label: "variable TTF (NewYork.ttf)", path: "/System/Library/Fonts/NewYork.ttf" },
].filter((f) => existsSync(f.path));

describe.skipIf(SYSTEM_FONTS.length === 0)(
  "Real system fonts (local macOS check)",
  () => {
    for (const font of SYSTEM_FONTS) {
      it(`converts ${font.label} losslessly to WOFF and WOFF2`, async () => {
        const srcBytes = new Uint8Array(readFileSync(font.path));
        const srcParsed = parseSfnt(srcBytes);

        const result = await convertFontBytes(srcBytes);
        expect(result.ok).toBe(true);
        expect(result.woff).not.toBeNull();
        expect(result.woff2).not.toBeNull();

        // WOFF 1.0: magic wOFF, matching flavor, every table equals source byte-for-byte
        const decodedWoff = decodeWoff(result.woff!);
        expect(decodedWoff.flavor).toBe(srcParsed.flavor);
        expect(decodedWoff.numTables).toBe(srcParsed.numTables);
        for (const srcTable of srcParsed.tables) {
          const unpacked = decodedWoff.tableMap.get(srcTable.tagName);
          expect(unpacked).toBeDefined();
          expect(unpacked!.data.byteLength).toBe(srcTable.data.byteLength);
          expect(Buffer.compare(unpacked!.data, srcTable.data)).toBe(0);
        }

        // WOFF2: magic wOF2, same glyph count, GSUB/GPOS/fvar survive if present in source
        const woff2View = new DataView(
          result.woff2!.buffer,
          result.woff2!.byteOffset,
          result.woff2!.byteLength
        );
        expect(woff2View.getUint32(0, false)).toBe(WOFF2_SIGNATURE);

        const decompressed = await wawoff2Decompress(result.woff2!);
        const restored = parseSfnt(new Uint8Array(decompressed));
        expect(restored.numGlyphs).toBe(srcParsed.numGlyphs);

        for (const criticalTable of ["GSUB", "GPOS", "fvar"]) {
          if (srcParsed.tableMap.has(criticalTable)) {
            expect(restored.tableMap.has(criticalTable)).toBe(true);
          }
        }
      }, 30_000);
    }
  }
);
