import { expect, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { compress } from "woff2-encoder";
import { readFont, woff } from "../src/font";
import { outputName } from "../src/names";
import { readCharacters, readSource } from "../src/source";

// A synthetic table directory with filler data, so no licensed font is committed.
function fixture(flavor = 0x10000) {
  const tags = ["maxp", "head", "cmap", "GSUB", "GPOS", "fvar", "DSIG"];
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

test("WOFF keeps the flavor, every table byte and the physical order", () => {
  for (const flavor of [0x10000, 0x4f54544f, 0x74727565]) {
    const font = readFont(fixture(flavor));
    const bytes = woff(font);
    const view = new DataView(bytes.buffer);
    expect(view.getUint32(0)).toBe(0x774f4646);
    expect(view.getUint32(4)).toBe(flavor);
    expect(view.getUint32(8)).toBe(bytes.length);
    const entries = font.tables.map((_, i) => {
      const at = 44 + i * 20;
      const offset = view.getUint32(at + 4);
      const data = bytes.slice(offset, offset + view.getUint32(at + 8));
      const raw = data.length < view.getUint32(at + 12) ? new Uint8Array(inflateSync(data)) : data;
      return { tag: String.fromCharCode(...bytes.slice(at, at + 4)), offset, raw };
    });
    expect(entries.map((e) => e.tag)).toEqual(entries.map((e) => e.tag).sort());
    entries.sort((a, b) => a.offset - b.offset);
    expect(entries.map(({ tag, raw }) => ({ tag, raw }))).toEqual(
      font.tables.map(({ tag, bytes }) => ({ tag, raw: new Uint8Array(bytes) })),
    );
  }
});

test("damaged and unsupported files get a specific message", () => {
  const edit = (change: (view: DataView) => void) => {
    const bytes = fixture();
    change(new DataView(bytes));
    return bytes;
  };
  const cases: [ArrayBuffer, string][] = [
    [new ArrayBuffer(4), "not an OTF"],
    [new ArrayBuffer(64), "not an OTF"],
    [edit((v) => v.setUint32(0, 0x74746366)), "TTC"],
    [fixture().slice(0, 16), "damaged"],
    [fixture().slice(0, -1), "damaged"],
    [edit((v) => v.setUint32(36, 0)), "damaged"],
    [edit((v) => v.setUint32(36, 0xfffffffc)), "damaged"],
    [edit((v) => v.setUint32(36, v.getUint32(20))), "damaged"], // two tables share bytes
    [edit((v) => v.setUint32(60, v.getUint32(12))), "damaged"], // duplicate tag
  ];
  for (const [bytes, message] of cases) expect(() => readFont(bytes)).toThrow(message);
});

test("output names are distinct and safe on every OS", () => {
  const taken = new Set<string>();
  const names = ["Foo.otf", "Foo.ttf", "foo.TTF", "caf\u00e9.ttf", "cafe\u0301.ttf", "../x.otf", "CON.ttf", ".ttf"];
  expect(names.map((name) => outputName(name, taken))).toEqual([
    "Foo", "Foo-ttf", "foo-ttf-2", "caf\u00e9", "cafe\u0301-ttf", "-x", "CON-font", "font",
  ]);
  expect(outputName(`${"a".repeat(300)}.ttf`, taken)).toHaveLength(100);
  expect(outputName("Foo.a:b", taken)).toBe("Foo-font");
});

const svgFont = (glyphs: string) =>
  new TextEncoder().encode(`<?xml version="1.0"?>
<svg xmlns="http://www.w3.org/2000/svg"><defs><font id="Test" horiz-adv-x="500">
<font-face font-family="Test" units-per-em="1000" ascent="800" descent="-200"/>${glyphs}</font></defs></svg>`).buffer;

test("a WOFF unpacks to the font it was made from", async () => {
  const original = readFont(fixture());
  const { sfnt, formats } = await readSource(woff(original).buffer);
  expect(formats).toEqual(["ttf", "woff2"]);
  const others = (bytes: ArrayBuffer) => readFont(bytes).tables.filter((table) => table.tag !== "head");
  expect(others(sfnt)).toEqual(original.tables.filter((table) => table.tag !== "head"));
  // The whole font has to add up to this number, also when a tool moved the tables.
  const view = new DataView(sfnt);
  let sum = 0;
  for (let i = 0; i < sfnt.byteLength; i += 4) sum = (sum + view.getUint32(i)) >>> 0;
  expect(sum).toBe(0xb1b0afba);
  const otf = await readSource(woff(readFont(fixture(0x4f54544f))).buffer);
  expect(otf.formats).toEqual(["otf", "woff2"]);
  const broken = woff(original).slice(0, -64).buffer;
  await expect(readSource(broken)).rejects.toThrow("damaged");
  const huge = woff(original);
  new DataView(huge.buffer).setUint32(44 + 12, 0x7fffffff); // claims 2 GB for one table
  await expect(readSource(huge.buffer)).rejects.toThrow("30 MB");
  const longer = woff(original); // holds more data than it says
  new DataView(longer.buffer).setUint32(44 + 12, 100);
  await expect(readSource(longer.buffer)).rejects.toThrow("damaged");
  const shared = woff(original); // two tables use the same data
  const directory = new DataView(shared.buffer);
  directory.setUint32(44 + 20 + 4, directory.getUint32(44 + 4));
  await expect(readSource(shared.buffer)).rejects.toThrow("damaged");
});

test("an SVG font converts, including blank glyphs and awkward attributes", async () => {
  const { sfnt, formats, note } = await readSource(
    svgFont(`<missing-glyph/><glyph unicode=" " glyph-name="space d=0"/><glyph unicode="&gt;" glyph-name="a>b"></glyph>
      <glyph unicode="A" d="M0 0L250 700L500 0Z"/><glyph unicode="&#xe001;" d="M0 0H500V500H0Z"/>`),
  );
  expect(formats).toEqual(["ttf", "woff", "woff2"]);
  expect(note).toBeUndefined();
  const kerned = await readSource(svgFont('<glyph unicode="A" d="M0 0L9 9L9 0Z"/><hkern u1="A" u2="A" k="9"/>'));
  expect(kerned.note).toContain("kerning");
  expect([...readCharacters(sfnt)].sort((a, b) => a - b)).toEqual([0x20, 0x3e, 0x41, 0xe001]);
  const image = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>');
  await expect(readSource(image.buffer)).rejects.toThrow("an image");
  await expect(readSource(svgFont('<glyph unicode="A" d="M0 0Z"/>').slice(0, -40))).rejects.toThrow("damaged");
});

test("a WOFF2 unpacks to the same characters and refuses bad files", async () => {
  const font = await readSource(svgFont('<glyph unicode="A" d="M0 0L250 700L500 0Z"/><glyph unicode="B" d="M0 0H500V500H0Z"/>'));
  const packed = new Uint8Array(await compress(font.sfnt));
  const { sfnt, formats } = await readSource(packed.slice().buffer);
  expect(formats).toEqual(["ttf", "woff"]);
  const tables = (bytes: ArrayBuffer) => readFont(bytes).tables.map((table) => table.tag).sort();
  expect(tables(sfnt)).toEqual(tables(font.sfnt));
  expect(readCharacters(sfnt)).toEqual(readCharacters(font.sfnt));
  await expect(readSource(packed.slice(0, -20).buffer)).rejects.toThrow("damaged");
  await expect(readSource(packed.slice(0, 20).buffer)).rejects.toThrow("damaged");
  new DataView(packed.buffer).setUint32(16, 0x7fffffff); // claims to unpack to 2 GB
  await expect(readSource(packed.buffer)).rejects.toThrow("30 MB");
});

test("a bad character map can’t stall the preview or hide a good one", () => {
  const map = (entries: [number, number, number][], groups: [number, number][]) => {
    const font = fixture();
    const view = new DataView(font);
    const cmap = 12 + 7 * 16 + 128 * 2;
    view.setUint32(cmap, entries.length);
    entries.forEach(([platform, encoding, at], i) => {
      view.setUint16(cmap + 4 + 8 * i, platform);
      view.setUint16(cmap + 6 + 8 * i, encoding);
      view.setUint32(cmap + 8 + 8 * i, at);
    });
    view.setUint32(cmap + 64, 0x000c0000);
    view.setUint32(cmap + 76, groups.length);
    groups.forEach(([start, end], i) => {
      view.setUint32(cmap + 80 + 12 * i, start);
      view.setUint32(cmap + 84 + 12 * i, end);
    });
    return readCharacters(font);
  };
  const all: [number, number] = [0, 0x10ffff];
  expect(map([[3, 10, 64]], [all, all, all, all]).size).toBeLessThan(600_000);
  // An old Mac table and a broken Unicode one come first.
  expect([...map([[1, 0, 9999], [3, 1, 9999], [3, 10, 64]], [[65, 66]])]).toEqual([65, 66]);
  expect(map([[3, 2, 64]], [[65, 66]]).size).toBe(0); // Shift JIS codes are not Unicode
});
