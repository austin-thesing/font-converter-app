export const SFNT_TRUETYPE = 0x00010000;
export const SFNT_OTTO = 0x4f54544f; // 'OTTO' (CFF / CFF2)
export const SFNT_APPLE_TRUE = 0x74727565; // 'true'

const TAG_TTCF = 0x74746366; // 'ttcf'
const TAG_WOFF = 0x774f4646; // 'wOFF'
const TAG_WOF2 = 0x774f4632; // 'wOF2'
const HEAD_MAGIC = 0x5f0f3cf5;
const MAX_TABLES = 4096;

export interface SfntTable {
  tag: number;
  tagName: string;
  checkSum: number;
  offset: number;
  length: number;
  data: Uint8Array;
}

export interface ParsedSfnt {
  flavor: number;
  numTables: number;
  majorVersion: number;
  minorVersion: number;
  numGlyphs: number;
  tables: SfntTable[];
  tableMap: Map<string, SfntTable>;
}

export class FontValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FontValidationError";
  }
}

export function tagToString(tag: number): string {
  return String.fromCharCode(
    (tag >>> 24) & 0xff,
    (tag >>> 16) & 0xff,
    (tag >>> 8) & 0xff,
    tag & 0xff
  );
}

export function pad4(length: number): number {
  return (length + 3) & ~3;
}

export function computeTableChecksum(
  data: Uint8Array,
  isHeadTable: boolean
): number {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let sum = 0;
  const fullWords = Math.floor(data.byteLength / 4);

  for (let i = 0; i < fullWords; i++) {
    // OpenType spec: head.checkSumAdjustment (bytes 8..11) is zeroed for head checksum
    if (isHeadTable && i === 2) {
      continue;
    }
    sum = (sum + view.getUint32(i * 4, false)) >>> 0;
  }

  const remainder = data.byteLength % 4;
  if (remainder > 0) {
    const base = fullWords * 4;
    let tail = 0;
    for (let i = 0; i < remainder; i++) {
      tail |= data[base + i] << (24 - i * 8);
    }
    sum = (sum + (tail >>> 0)) >>> 0;
  }

  return sum >>> 0;
}

function isPrintableAsciiTag(tag: number): boolean {
  for (let shift = 24; shift >= 0; shift -= 8) {
    const byte = (tag >>> shift) & 0xff;
    if (byte < 0x20 || byte > 0x7e) {
      return false;
    }
  }
  return true;
}

export function parseSfnt(input: Uint8Array): ParsedSfnt {
  if (input.byteLength < 12) {
    throw new FontValidationError(
      "File is too small to be a valid TTF or OTF font."
    );
  }

  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const flavor = view.getUint32(0, false);

  if (flavor === TAG_TTCF) {
    throw new FontValidationError(
      "TrueType Collection (.ttc) files are not supported. Upload individual .ttf or .otf files."
    );
  }
  if (flavor === TAG_WOFF || flavor === TAG_WOF2) {
    throw new FontValidationError(
      "File is already in WOFF or WOFF2 format. Upload .ttf or .otf source fonts."
    );
  }
  if (
    flavor !== SFNT_TRUETYPE &&
    flavor !== SFNT_OTTO &&
    flavor !== SFNT_APPLE_TRUE
  ) {
    throw new FontValidationError("Not a valid TTF or OTF font file.");
  }

  const numTables = view.getUint16(4, false);
  if (numTables === 0 || numTables > MAX_TABLES) {
    throw new FontValidationError(
      `Invalid SFNT table count (${numTables}).`
    );
  }

  const headerEnd = 12 + numTables * 16;
  if (headerEnd > input.byteLength) {
    throw new FontValidationError(
      "Font file is truncated (incomplete table directory)."
    );
  }

  const tables: SfntTable[] = [];
  const tableMap = new Map<string, SfntTable>();

  for (let i = 0; i < numTables; i++) {
    const entryOffset = 12 + i * 16;
    const tag = view.getUint32(entryOffset, false);
    if (!isPrintableAsciiTag(tag)) {
      throw new FontValidationError(
        `Invalid table tag in font directory (entry ${i}).`
      );
    }

    const tagName = tagToString(tag);
    if (tableMap.has(tagName)) {
      throw new FontValidationError(`Duplicate SFNT table "${tagName}".`);
    }

    const checkSum = view.getUint32(entryOffset + 4, false);
    const offset = view.getUint32(entryOffset + 8, false);
    const length = view.getUint32(entryOffset + 12, false);

    if (
      offset < headerEnd ||
      offset > input.byteLength ||
      length > input.byteLength - offset
    ) {
      throw new FontValidationError(
        `Table "${tagName}" has an out-of-bounds offset or length.`
      );
    }

    const data = input.subarray(offset, offset + length);
    const table: SfntTable = {
      tag,
      tagName,
      checkSum,
      offset,
      length,
      data,
    };

    tables.push(table);
    tableMap.set(tagName, table);
  }

  // Reject overlapping table byte ranges (guards against corrupted files and
  // overlap-amplification attacks where many tables alias the same payload).
  const byOffset = tables
    .filter((t) => t.length > 0)
    .sort((a, b) => a.offset - b.offset);
  for (let i = 1; i < byOffset.length; i++) {
    const prev = byOffset[i - 1];
    const curr = byOffset[i];
    if (prev.offset + prev.length > curr.offset) {
      throw new FontValidationError(
        `Tables "${prev.tagName}" and "${curr.tagName}" have overlapping byte ranges.`
      );
    }
  }

  const head = tableMap.get("head");
  if (!head || head.length < 54) {
    throw new FontValidationError(
      'Font is missing a valid "head" table.'
    );
  }
  const headView = new DataView(
    head.data.buffer,
    head.data.byteOffset,
    head.data.byteLength
  );
  if (headView.getUint32(12, false) !== HEAD_MAGIC) {
    throw new FontValidationError(
      'Font "head" table has an invalid magic number.'
    );
  }
  const majorVersion = headView.getUint16(4, false);
  const minorVersion = headView.getUint16(6, false);

  const maxp = tableMap.get("maxp");
  if (!maxp || maxp.length < 6) {
    throw new FontValidationError(
      'Font is missing a valid "maxp" table.'
    );
  }
  const maxpView = new DataView(
    maxp.data.buffer,
    maxp.data.byteOffset,
    maxp.data.byteLength
  );
  const numGlyphs = maxpView.getUint16(4, false);
  if (numGlyphs === 0) {
    throw new FontValidationError("Font contains zero glyphs.");
  }

  const hasCffOutlines =
    tableMap.has("CFF ") || tableMap.has("CFF2") || tableMap.has("SVG ");
  const hasTrueTypeOutlines =
    (tableMap.has("glyf") && tableMap.has("loca")) ||
    tableMap.has("CBDT") ||
    tableMap.has("EBDT") ||
    tableMap.has("sbix") ||
    tableMap.has("SVG ");

  if (flavor === SFNT_OTTO && !hasCffOutlines) {
    throw new FontValidationError(
      'OTF font is missing required CFF outline table ("CFF " or "CFF2").'
    );
  }
  if (
    (flavor === SFNT_TRUETYPE || flavor === SFNT_APPLE_TRUE) &&
    !hasTrueTypeOutlines
  ) {
    throw new FontValidationError(
      'TTF font is missing required outline tables ("glyf" and "loca").'
    );
  }

  // WOFF 1.0 and OpenType require table directory entries sorted by ascending tag.
  tables.sort((a, b) => a.tag - b.tag);

  return {
    flavor,
    numTables,
    majorVersion,
    minorVersion,
    numGlyphs,
    tables,
    tableMap,
  };
}
