import { zipSync } from "fflate";
import { readFont, woff, woff2 } from "./font";
import { formats, type Job, type Result } from "./jobs";

function send(message: Result) {
  self.postMessage(message);
}

async function convert(file: File) {
  let font: ReturnType<typeof readFont>;
  try {
    font = readFont(await file.arrayBuffer());
  } catch {
    send({ error: "Couldn’t read this font. Choose a valid OTF or TTF file." });
    return;
  }

  for (const format of formats) {
    try {
      let bytes: Uint8Array<ArrayBuffer>;
      if (format === "woff") {
        bytes = woff(font);
      } else {
        const brotli = await (await import("brotli-wasm")).default;
        bytes = woff2(font, (data) => brotli.compress(data, { quality: 5 }));
      }
      // Let the browser reject broken font internals before offering a download.
      await new FontFace("Validation", bytes).load();
      send({ format, blob: new Blob([bytes], { type: `font/${format}` }) });
    } catch {
      send({ format, error: `Couldn’t create a usable ${format.toUpperCase()} file.` });
    }
  }
}

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  if ("file" in data) return convert(data.file);
  try {
    const entries: Record<string, Uint8Array> = {};
    for (const file of data.archive) entries[file.name] = new Uint8Array(await file.arrayBuffer());
    // The webfonts are already compressed.
    const zip = zipSync(entries, { level: 0 });
    send({ zip: new Blob([zip], { type: "application/zip" }) });
  } catch {
    send({ error: "Couldn’t create the ZIP. Download the files individually." });
  }
};
