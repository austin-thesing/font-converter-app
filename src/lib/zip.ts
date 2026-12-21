import { zipSync, type Zippable } from "fflate";

export interface ZipFontEntry {
  outputStem: string;
  woff: Uint8Array | null;
  woff2: Uint8Array | null;
}

/**
 * Packages converted WOFF and WOFF2 buffers into a ZIP archive.
 * Empty/null outputs are never included. Uses store mode (level 0) because
 * WOFF (zlib) and WOFF2 (Brotli) are already compressed.
 */
export function buildFontsZip(items: readonly ZipFontEntry[]): Uint8Array {
  const entries: Zippable = {};

  for (const item of items) {
    if (item.woff && item.woff.byteLength > 0) {
      entries[`${item.outputStem}.woff`] = [item.woff, { level: 0 }];
    }
    if (item.woff2 && item.woff2.byteLength > 0) {
      entries[`${item.outputStem}.woff2`] = [item.woff2, { level: 0 }];
    }
  }

  return zipSync(entries, { level: 0 });
}

export function createZipFilename(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `webfonts-${date}-${time}.zip`;
}
