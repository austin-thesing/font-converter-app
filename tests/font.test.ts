import { expect, test } from "bun:test";
import { brotliCompressSync, brotliDecompressSync, inflateSync } from "node:zlib";
import { readFont, woff, woff2 } from "../src/font";
import { outputNames } from "../src/jobs";

// Synthetic SFNT directory and opaque table payloads, no licensed font data.
function fixture(flavor = 0x10000) {
  const tags = ["head", "maxp", "cmap", "GSUB", "GPOS", "fvar", "DSIG"];
  const bytes = new Uint8Array(12 + tags.length * (16 + 128));
  const view = new DataView(bytes.buffer);
  view.setUint32(0, flavor);
  view.setUint16(4, tags.length);
  tags.forEach((tag, i) => {
    const entry = 12 + i * 16;
    const offset = 12 + tags.length * 16 + 128 * i;
    bytes.set(new TextEncoder().encode(tag), entry);
    view.setUint32(entry + 8, offset);
    view.setUint32(entry + 12, 128);
    bytes.fill(i, offset, offset + 128);
    if (tag === "head") view.setUint32(offset + 12, 0x5f0f3cf5);
  });
  return bytes.buffer;
}

test("WOFF preserves SFNT flavors and original table bytes", () => {
  for (const flavor of [0x10000, 0x4f54544f]) {
    const font = readFont(fixture(flavor));
    const bytes = woff(font);
    const view = new DataView(bytes.buffer);
    expect(view.getUint32(0)).toBe(0x774f4646);
    expect(view.getUint32(4)).toBe(flavor);
    expect(view.getUint32(8)).toBe(bytes.length);
    expect(view.getUint16(12)).toBe(font.tables.length);
    for (let i = 44; i < 44 + font.tables.length * 20; i += 20) {
      const tag = String.fromCharCode(...bytes.slice(i, i + 4));
      const offset = view.getUint32(i + 4);
      const length = view.getUint32(i + 8);
      const data = bytes.slice(offset, offset + length);
      const raw = length < view.getUint32(i + 12) ? new Uint8Array(inflateSync(data)) : data;
      const original = font.tables.find((t) => t.tag === tag);
      if (!original) throw new Error(`Unexpected table ${tag}`);
      expect(raw).toEqual(new Uint8Array(original.bytes));
    }
  }
});

test("WOFF2 packs untransformed tables, excludes DSIG and aligns the file", () => {
  const font = readFont(fixture());
  const bytes = woff2(font, brotliCompressSync);
  const view = new DataView(bytes.buffer);
  expect(view.getUint32(0)).toBe(0x774f4632);
  expect(view.getUint32(8)).toBe(bytes.length);
  expect(bytes.length % 4).toBe(0);
  expect(view.getUint16(12)).toBe(6);
  // Each directory entry has one tag index followed by 128 in UIntBase128.
  const indices = [1, 4, 0, 28, 27, 47];
  expect([...bytes.slice(48, 66)]).toEqual(indices.flatMap((i) => [i, 129, 0]));
  const raw = brotliDecompressSync(bytes.slice(66, 66 + view.getUint32(20)));
  expect(raw).toEqual(Buffer.concat(font.tables.slice(0, 6).map((t) => t.bytes)));
  expect(() => woff2(font, () => new Uint8Array())).toThrow();
});

test("reject garbage, truncated directories, out-of-bounds and overlapping tables", () => {
  for (const bytes of [new ArrayBuffer(16), fixture().slice(0, 16), fixture().slice(0, -1)]) {
    expect(() => readFont(bytes)).toThrow("Invalid");
  }
  for (const offset of [0, 0xfffffffc, 124]) {
    const bytes = fixture();
    new DataView(bytes).setUint32(36, offset);
    expect(() => readFont(bytes)).toThrow("Invalid");
  }
});

test("ZIP and individual download names stay distinct and flat", () => {
  const files = ["Foo.otf", "Foo.ttf", "FOO-2.TTF", "../x.otf"].map((name) => new File([], name));
  expect(outputNames(files)).toEqual(["Foo", "Foo-2", "FOO-2-2", "-x"]);
});
