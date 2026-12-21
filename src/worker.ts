import { Zip, ZipPassThrough } from "fflate";
import { compress } from "woff2-encoder";
import { readFont, woff } from "./font";
import type { Job, Reply } from "./queue";
import { readCharacters, readSource } from "./source";

const reply = (message: Reply, transfer: Transferable[] = []) =>
  self.postMessage(message, { transfer });

async function convert(file: File) {
  let buffer: ArrayBuffer;
  try {
    buffer = await file.arrayBuffer();
  } catch {
    return reply({ error: "This file can’t be read. If it’s a folder, add the fonts inside it." });
  }
  try {
    const { sfnt, formats, note } = await readSource(buffer);
    const font = readFont(sfnt);
    reply({ formats, note, characters: readCharacters(sfnt) });
    for (const format of formats) {
      try {
        const bytes =
          format === "woff2"
            ? new Uint8Array(await compress(sfnt))
            : format === "woff"
              ? woff(font)
              : new Uint8Array(sfnt.slice(0));
        reply({ format, bytes }, [bytes.buffer]);
      } catch {
        reply({ format, error: `The ${format.toUpperCase()} could not be made.` });
      }
    }
  } catch (error) {
    reply({ error: (error as Error).message });
  }
}

/** Reads one file at a time, so memory holds the archive once rather than twice. */
async function archive(files: File[]) {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    chunks.push(chunk as Uint8Array<ArrayBuffer>);
  });
  for (const file of files) {
    // Webfonts are already compressed.
    const entry = new ZipPassThrough(file.name);
    zip.add(entry);
    entry.push(new Uint8Array(await file.arrayBuffer()), true);
  }
  zip.end();
  reply({ zip: new Blob(chunks, { type: "application/zip" }) });
}

self.onmessage = ({ data }: MessageEvent<Job>) =>
  "file" in data
    ? convert(data.file)
    : archive(data.archive).catch(() => reply({ error: "The ZIP could not be made." }));
