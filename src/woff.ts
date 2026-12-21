const pad4 = (n: number) => (n + 3) & ~3

async function deflate(bytes: Uint8Array<ArrayBuffer>) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** Reads the sfnt table directory, throwing a readable error for anything that is not one intact OTF/TTF. */
export function readTables(font: Uint8Array<ArrayBuffer>) {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength)
  const flavor = font.length >= 12 ? view.getUint32(0) : 0
  if (flavor === 0x774f4646 || flavor === 0x774f4632) throw new Error('This is already a WOFF file.')
  if (flavor === 0x74746366) throw new Error('Font collections (TTC) are not supported.')
  // 1.0, 'OTTO', 'true'
  if (![0x00010000, 0x4f54544f, 0x74727565].includes(flavor)) throw new Error('This is not an OTF or TTF font.')

  const count = view.getUint16(4)
  const dataStart = 12 + count * 16
  if (count === 0 || dataStart > font.length) throw new Error('The font file is damaged or incomplete.')

  const tables = Array.from({ length: count }, (_, i) => {
    const at = 12 + i * 16
    return {
      tag: view.getUint32(at),
      checksum: view.getUint32(at + 4),
      offset: view.getUint32(at + 8),
      length: view.getUint32(at + 12),
    }
  })
  const intact = tables.every((t) => t.offset >= dataStart && t.offset + t.length <= font.length)
  // More table data than file means overlapping tables, which browsers reject anyway.
  const total = tables.reduce((sum, t) => sum + t.length, 0)
  if (!intact || total > font.length) throw new Error('The font file is damaged or incomplete.')
  return { flavor, tables }
}

/**
 * WOFF 1.0 is only a container: the original tables, each zlib-compressed.
 * Copying them untouched keeps every feature; parsing and re-writing the font is what used to break it.
 */
export async function toWoff(font: Uint8Array<ArrayBuffer>) {
  const { flavor, tables } = readTables(font)

  // Data keeps the source order; the directory must be sorted by tag.
  let offset = 44 + tables.length * 20
  const entries = []
  for (const table of tables.sort((a, b) => a.offset - b.offset)) {
    const raw = font.subarray(table.offset, table.offset + table.length)
    const packed = await deflate(raw)
    const data = packed.length < raw.length ? packed : raw
    entries.push({ ...table, data, offset })
    offset += pad4(data.length)
  }

  const out = new Uint8Array(offset)
  const view = new DataView(out.buffer)
  view.setUint32(0, 0x774f4646) // 'wOFF'
  view.setUint32(4, flavor)
  view.setUint32(8, out.length)
  view.setUint16(12, tables.length)
  view.setUint32(16, tables.reduce((sum, t) => sum + pad4(t.length), 12 + tables.length * 16))
  view.setUint16(20, 1) // file version; metadata and private blocks stay zero

  entries.sort((a, b) => a.tag - b.tag).forEach((entry, i) => {
    const at = 44 + i * 20
    view.setUint32(at, entry.tag)
    view.setUint32(at + 4, entry.offset)
    view.setUint32(at + 8, entry.data.length)
    view.setUint32(at + 12, entry.length)
    view.setUint32(at + 16, entry.checksum)
    out.set(entry.data, entry.offset)
  })
  return out
}
