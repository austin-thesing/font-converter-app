import { expect, test } from 'bun:test'
import { compress, decompress } from 'woff2-encoder'
import { outputName } from './names'
import { readTables, toWoff } from './woff'

/** A structurally valid sfnt with filler tables, so no licensed font has to live in the repo. */
function sfnt(tables: Record<string, Uint8Array>, flavor = 0x4f54544f) {
  const entries = Object.entries(tables)
  let offset = 12 + entries.length * 16
  const out = new Uint8Array(entries.reduce((sum, [, data]) => sum + ((data.length + 3) & ~3), offset))
  const view = new DataView(out.buffer)
  view.setUint32(0, flavor)
  view.setUint16(4, entries.length)
  entries.forEach(([tag, data], i) => {
    out.set(new TextEncoder().encode(tag), 12 + i * 16)
    view.setUint32(12 + i * 16 + 8, offset)
    view.setUint32(12 + i * 16 + 12, data.length)
    out.set(data, offset)
    offset += (data.length + 3) & ~3
  })
  return out
}

const tables = {
  'CFF ': new Uint8Array(3001).fill(7),
  GSUB: crypto.getRandomValues(new Uint8Array(41)), // incompressible, so stored raw
  head: new Uint8Array(54),
}

async function unpack(woff: Uint8Array<ArrayBuffer>) {
  const view = new DataView(woff.buffer)
  const out: Record<string, Uint8Array> = {}
  for (let i = 0; i < view.getUint16(12); i++) {
    const at = 44 + i * 20
    const [offset, packed, length] = [view.getUint32(at + 4), view.getUint32(at + 8), view.getUint32(at + 12)]
    const data = woff.slice(offset, offset + packed)
    out[new TextDecoder().decode(woff.subarray(at, at + 4))] =
      packed === length
        ? data
        : new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer())
  }
  return out
}

test('WOFF keeps the flavor and every table byte for byte', async () => {
  for (const flavor of [0x4f54544f, 0x00010000]) {
    const woff = await toWoff(sfnt(tables, flavor))
    const view = new DataView(woff.buffer)
    expect(new TextDecoder().decode(woff.subarray(0, 4))).toBe('wOFF')
    expect(view.getUint32(4)).toBe(flavor)
    expect(view.getUint32(8)).toBe(woff.length)
    expect(await unpack(woff)).toEqual(tables)
  }
})

test('WOFF2 round-trips layout tables', async () => {
  const woff2 = await compress(sfnt(tables))
  expect(new TextDecoder().decode(woff2.subarray(0, 4))).toBe('wOF2')
  const font = new Uint8Array(await decompress(woff2))
  const gsub = readTables(font).tables.find((t) => t.tag === 0x47535542)!
  expect(font.slice(gsub.offset, gsub.offset + gsub.length)).toEqual(tables.GSUB)
})

test('broken input fails with a readable error', () => {
  const font = sfnt(tables)
  const badOffset = font.slice()
  new DataView(badOffset.buffer).setUint32(12 + 8, 0xfffffff0)
  const tooMany = font.slice()
  new DataView(tooMany.buffer).setUint16(4, 0xffff)
  const overlapping = font.slice()
  new DataView(overlapping.buffer).setUint32(12 + 16 + 12, 3000)
  new DataView(overlapping.buffer).setUint32(12 + 16 + 8, 60)

  expect(() => readTables(new Uint8Array())).toThrow('not an OTF or TTF')
  expect(() => readTables(new Uint8Array(500).fill(9))).toThrow('not an OTF or TTF')
  expect(() => readTables(new TextEncoder().encode('ttcf12345678'))).toThrow('collections')
  expect(() => readTables(new TextEncoder().encode('wOF212345678'))).toThrow('already')
  for (const broken of [font.slice(0, 900), badOffset, tooMany, overlapping]) {
    expect(() => readTables(broken)).toThrow('damaged')
  }
})

test('same-named fonts get distinct output names', () => {
  const taken = new Set<string>()
  const names = ['Foo.otf', 'Foo.ttf', 'foo.ttf', 'Foo.ttf', 'A.B.otf'].map((name) => outputName(name, taken))
  expect(names).toEqual(['Foo', 'Foo-ttf', 'foo-ttf-2', 'Foo-ttf-3', 'A.B'])
})
