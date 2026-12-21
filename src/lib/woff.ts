import { unzlibSync, zlibSync } from "fflate";
import {
  computeTableChecksum,
  pad4,
  parseSfnt,
  tagToString,
  type ParsedSfnt,
} from "./sfnt";

export const WOFF_SIGNATURE = 0x774f4646; // 'wOFF'
const WOFF_HEADER_SIZE = 44;
const WOFF_DIR_ENTRY_SIZE = 20;
const MAX_UINT32 = 0xffffffff;

export interface DecodedWoffTable {
  tag: number;
  tagName: string;
  compLength: number;
  origLength: number;
  origChecksum: number;
  data: Uint8Array;
}

export interface DecodedWoff {
  flavor: number;
  length: number;
  numTables: number;
  totalSfntSize: number;
  majorVersion: number;
  minorVersion: number;
  tables: DecodedWoffTable[];
  tableMap: Map<string, DecodedWoffTable>;
}

/**
 * Losslessly wraps a validated SFNT (TTF/OTF) font into a W3C WOFF 1.0 container.
 * Every source table is preserved byte-for-byte (including GSUB, GPOS, fvar, etc.)
 * and compressed individually with zlib deflate when smaller than the raw bytes.
 */
export function encodeWoff(
  input: Uint8Array,
  parsedInput?: ParsedSfnt
): Uint8Array {
  const sfnt = parsedInput ?? parseSfnt(input);

  let totalSfntSize = 12 + sfnt.numTables * 16;
  const encodedTables: {
    tag: number;
    stored: Uint8Array;
    compLength: number;
    origLength: number;
    origChecksum: number;
  }[] = [];

  for (const table of sfnt.tables) {
    totalSfntSize += pad4(table.length);
    if (totalSfntSize > MAX_UINT32) {
      throw new Error("Font exceeds maximum WOFF 1.0 size.");
    }

    let stored: Uint8Array = table.data;
    if (table.length > 0) {
      const compressed = zlibSync(table.data, { level: 6 });
      // WOFF 1.0 spec section 5: store uncompressed unless compressed is strictly smaller.
      if (compressed.byteLength < table.length) {
        stored = compressed;
      }
    }

    encodedTables.push({
      tag: table.tag,
      stored,
      compLength: stored.byteLength,
      origLength: table.length,
      origChecksum: computeTableChecksum(
        table.data,
        table.tagName === "head"
      ),
    });
  }

  const directoryEnd =
    WOFF_HEADER_SIZE + encodedTables.length * WOFF_DIR_ENTRY_SIZE;
  let totalWoffLength = directoryEnd;
  for (const entry of encodedTables) {
    totalWoffLength += pad4(entry.compLength);
  }
  if (totalWoffLength > MAX_UINT32) {
    throw new Error("Encoded WOFF exceeds maximum file size.");
  }

  const output = new Uint8Array(totalWoffLength);
  const view = new DataView(output.buffer);

  // WOFF Header (44 bytes)
  view.setUint32(0, WOFF_SIGNATURE, false);
  view.setUint32(4, sfnt.flavor, false);
  view.setUint32(8, totalWoffLength, false);
  view.setUint16(12, encodedTables.length, false);
  view.setUint16(14, 0, false); // reserved
  view.setUint32(16, totalSfntSize, false);
  view.setUint16(20, sfnt.majorVersion, false);
  view.setUint16(22, sfnt.minorVersion, false);
  view.setUint32(24, 0, false); // metaOffset
  view.setUint32(28, 0, false); // metaLength
  view.setUint32(32, 0, false); // metaOrigLength
  view.setUint32(36, 0, false); // privOffset
  view.setUint32(40, 0, false); // privLength

  let dataOffset = directoryEnd;
  for (let i = 0; i < encodedTables.length; i++) {
    const entry = encodedTables[i];
    const dirPos = WOFF_HEADER_SIZE + i * WOFF_DIR_ENTRY_SIZE;

    view.setUint32(dirPos, entry.tag, false);
    view.setUint32(dirPos + 4, dataOffset, false);
    view.setUint32(dirPos + 8, entry.compLength, false);
    view.setUint32(dirPos + 12, entry.origLength, false);
    view.setUint32(dirPos + 16, entry.origChecksum, false);

    output.set(entry.stored, dataOffset);
    // Uint8Array is zero-initialized, so trailing padding bytes are already 0x00.
    dataOffset += pad4(entry.compLength);
  }

  return output;
}

/**
 * Unpacks a WOFF 1.0 buffer into its header fields and raw SFNT tables.
 * Used for verification and automated tests.
 */
export function decodeWoff(woff: Uint8Array): DecodedWoff {
  if (woff.byteLength < WOFF_HEADER_SIZE) {
    throw new Error("WOFF buffer is smaller than the 44-byte header.");
  }

  const view = new DataView(woff.buffer, woff.byteOffset, woff.byteLength);
  const signature = view.getUint32(0, false);
  if (signature !== WOFF_SIGNATURE) {
    throw new Error(`Invalid WOFF signature: 0x${signature.toString(16)}`);
  }

  const flavor = view.getUint32(4, false);
  const length = view.getUint32(8, false);
  const numTables = view.getUint16(12, false);
  const reserved = view.getUint16(14, false);
  const totalSfntSize = view.getUint32(16, false);
  const majorVersion = view.getUint16(20, false);
  const minorVersion = view.getUint16(22, false);

  if (reserved !== 0) {
    throw new Error("WOFF reserved header field must be 0.");
  }
  if (length !== woff.byteLength) {
    throw new Error(
      `WOFF declared length (${length}) does not match buffer length (${woff.byteLength}).`
    );
  }

  const directoryEnd = WOFF_HEADER_SIZE + numTables * WOFF_DIR_ENTRY_SIZE;
  if (directoryEnd > woff.byteLength) {
    throw new Error("WOFF table directory is truncated.");
  }

  const tables: DecodedWoffTable[] = [];
  const tableMap = new Map<string, DecodedWoffTable>();

  for (let i = 0; i < numTables; i++) {
    const dirPos = WOFF_HEADER_SIZE + i * WOFF_DIR_ENTRY_SIZE;
    const tag = view.getUint32(dirPos, false);
    const offset = view.getUint32(dirPos + 4, false);
    const compLength = view.getUint32(dirPos + 8, false);
    const origLength = view.getUint32(dirPos + 12, false);
    const origChecksum = view.getUint32(dirPos + 16, false);

    if (
      offset < directoryEnd ||
      offset > woff.byteLength ||
      compLength > woff.byteLength - offset
    ) {
      throw new Error(`WOFF table "${tagToString(tag)}" is out of bounds.`);
    }
    if (compLength > origLength) {
      throw new Error(
        `WOFF table "${tagToString(tag)}" has compLength > origLength.`
      );
    }

    const slice = woff.subarray(offset, offset + compLength);
    const data =
      compLength < origLength ? unzlibSync(slice) : new Uint8Array(slice);

    if (data.byteLength !== origLength) {
      throw new Error(
        `WOFF table "${tagToString(tag)}" unpacked length (${data.byteLength}) does not match origLength (${origLength}).`
      );
    }

    const tagName = tagToString(tag);
    const decoded: DecodedWoffTable = {
      tag,
      tagName,
      compLength,
      origLength,
      origChecksum,
      data,
    };
    tables.push(decoded);
    tableMap.set(tagName, decoded);
  }

  return {
    flavor,
    length,
    numTables,
    totalSfntSize,
    majorVersion,
    minorVersion,
    tables,
    tableMap,
  };
}
