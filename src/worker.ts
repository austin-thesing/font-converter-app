import { compress } from 'woff2-encoder'
import { readTables, toWoff } from './woff'

export type Format = 'woff' | 'woff2'
export type Result = { format: Format; bytes?: Uint8Array<ArrayBuffer>; error?: string }

const toWoff2 = async (font: Uint8Array<ArrayBuffer>) => {
  readTables(font) // the encoder only says "failed", so check first for a useful message
  return new Uint8Array(await compress(font))
}

onmessage = async ({ data: file }: MessageEvent<File>) => {
  const font = file.arrayBuffer().then((buffer) => new Uint8Array(buffer))
  for (const [format, convert] of [['woff', toWoff], ['woff2', toWoff2]] as const) {
    let result: Result
    try {
      result = { format, bytes: await convert(await font) }
    } catch (error) {
      result = { format, error: error instanceof Error ? error.message : String(error) }
    }
    postMessage(result)
  }
}
