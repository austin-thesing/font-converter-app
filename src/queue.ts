import { outputName } from "./names";

export type Format = "otf" | "ttf" | "woff" | "woff2";
export type Job = { file: File } | { archive: File[] };
export type Reply =
  | { formats: Format[]; characters: Set<number>; note?: string }
  | { format: Format; bytes: Uint8Array<ArrayBuffer> }
  | { format: Format; error: string }
  | { zip: Blob }
  | { error: string };

export interface Font {
  file: File;
  /** Output name without an extension. */
  name: string;
  state: "waiting" | "converting" | "settled";
  /** What this source is converted to: a guess from its name until it has been read. */
  formats: Format[];
  /** The characters it can draw, once it has been read. */
  characters?: Set<number>;
  /** Something that the conversion leaves out. */
  note?: string;
  /** The whole file was refused. */
  error?: string;
  /** Stopped by the person before every format was done. */
  canceled?: boolean;
  outputs: Partial<Record<Format, { file: File } | { error: string }>>;
  /** The converted font, loaded by the browser. */
  face?: FontFace;
}

const MB = 1024 * 1024;
// The WOFF2 decoder refuses anything larger.
export const maxFileSize = 30 * MB;
// The encoder needs about 20 times the size of the font in memory.
const maxRunningBytes = 32 * MB;
const maxRunning = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
// A 23 MB font takes 48 s on a fast Mac. This only catches a stuck encoder; people can cancel.
const timeLimit = (file: File) => 60_000 + 15_000 * (file.size / MB);

const newWorker = () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
let faces = 0;
const loadFace = (bytes: Uint8Array<ArrayBuffer>) =>
  new FontFace(`converted-${faces++}`, bytes).load();
// ponytail: a WOFF usually unpacks to 2 or 3 times its size. Read the size from its header if that is too rough.
const weight = ({ file }: Font) => file.size * (/\.woff$/i.test(file.name) ? 3 : 1);
const guess = (name: string): Format[] => {
  if (/\.woff$/i.test(name)) return ["ttf", "woff2"];
  if (/\.woff2$/i.test(name)) return ["ttf", "woff"];
  return /\.svg$/i.test(name) ? ["ttf", "woff", "woff2"] : ["woff", "woff2"];
};

export const output = (font: Font, format: Format) => {
  const result = font.outputs[format];
  return result && "file" in result ? result.file : undefined;
};

/** Every number shown to people counts source fonts, never output files. */
export function count(fonts: Font[]) {
  const made = (font: Font) => font.formats.filter((format) => output(font, format)).length;
  const settled = fonts.filter((font) => font.state === "settled");
  const empty = settled.filter((font) => made(font) === 0);
  return {
    total: fonts.length,
    settled: settled.length,
    complete: settled.filter((font) => made(font) === font.formats.length).length,
    partial: settled.filter((font) => made(font) && made(font) < font.formats.length).length,
    failed: empty.filter((font) => !font.canceled).length,
    canceled: empty.filter((font) => font.canceled).length,
  };
}

export function createQueue(onChange: (font: Font) => void, start = newWorker, load = loadFace) {
  let fonts: Font[] = [];
  let taken = new Set<string>();
  const running = new Map<Font, (reason: string) => void>();

  function settle(font: Font) {
    font.state = "settled";
    running.delete(font);
    onChange(font);
    next();
  }

  // A fresh worker per font frees the encoder’s memory and keeps one bad font from affecting others.
  function convert(font: Font) {
    let worker: Worker | undefined;
    let pending = new Set(font.formats);
    const finish = () => {
      clearTimeout(timer);
      worker?.terminate();
      settle(font);
    };
    /** Ends the job early and keeps any format that is already done. */
    const stop = (error: string) => {
      if (font.state === "settled") return;
      for (const format of pending) font.outputs[format] = { error };
      finish();
    };
    const timer = setTimeout(stop, timeLimit(font.file), "This font took too long to convert.");
    font.state = "converting";
    running.set(font, stop);
    onChange(font);

    async function receive(reply: Reply) {
      if ("zip" in reply || font.state !== "converting") return;
      if ("formats" in reply) {
        font.formats = reply.formats;
        font.characters = reply.characters;
        font.note = reply.note;
        pending = new Set(reply.formats);
        return onChange(font);
      }
      if (!("format" in reply)) {
        font.error = reply.error;
        return finish();
      }
      const { format } = reply;
      let result: Font["outputs"][Format];
      if ("error" in reply) result = { error: reply.error };
      else {
        const type = `font/${format}`;
        try {
          // Browsers check fonts strictly. Never offer one that they would refuse.
          const face = await load(reply.bytes);
          if (font.state === "converting") font.face ??= face;
          result = { file: new File([reply.bytes], `${font.name}.${format}`, { type }) };
        } catch {
          result = { error: "Browsers can’t load the converted font." };
        }
      }
      // It may have been canceled or timed out while loading.
      if (font.state !== "converting") return;
      font.outputs[format] = result;
      pending.delete(format);
      if (pending.size) onChange(font);
      else finish();
    }

    try {
      worker = start();
      let received: Promise<unknown> = Promise.resolve();
      worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        received = Promise.all([received, receive(data)]);
      };
      // A format that arrived before the crash may still be loading.
      worker.onerror = worker.onmessageerror = () =>
        received.then(() => stop("The converter stopped unexpectedly."));
      worker.postMessage({ file: font.file } satisfies Job);
    } catch {
      stop("The converter could not start in this browser.");
    }
  }

  function next() {
    while (running.size < maxRunning) {
      const bytes = [...running.keys()].reduce((sum, font) => sum + weight(font), 0);
      const font = fonts.find(
        (font) =>
          font.state === "waiting" && (!running.size || bytes + weight(font) <= maxRunningBytes),
      );
      if (!font) return;
      convert(font);
    }
  }

  function cancel() {
    const unfinished = fonts.filter((font) => font.state !== "settled");
    for (const font of unfinished) font.canceled = true;
    // Settle waiting fonts first, so stopping one that is running does not start them.
    for (const font of unfinished)
      if (font.state === "waiting") {
        font.state = "settled";
        onChange(font);
      }
    for (const stop of [...running.values()]) stop("Canceled.");
  }

  return {
    get fonts(): readonly Font[] {
      return fonts;
    },
    add(files: File[]) {
      const added = files.map((file): Font => {
        const tooBig = file.size > maxFileSize;
        return {
          file,
          name: outputName(file.name, taken),
          state: tooBig ? "settled" : "waiting",
          error: tooBig ? "This font is over the 30 MB limit." : undefined,
          formats: guess(file.name),
          outputs: {},
        };
      });
      fonts.push(...added);
      added.forEach(onChange);
      next();
      return added;
    },
    /** Stops unfinished work and keeps everything that is ready. */
    cancel,
    clear() {
      cancel();
      fonts = [];
      taken = new Set();
    },
  };
}

export async function makeZip(files: File[], start = newWorker) {
  const worker = start();
  try {
    return await new Promise<Blob>((resolve, reject) => {
      const fail = () => reject(new Error("The ZIP could not be made."));
      worker.onmessage = ({ data }: MessageEvent<Reply>) =>
        "zip" in data ? resolve(data.zip) : fail();
      worker.onerror = worker.onmessageerror = fail;
      worker.postMessage({ archive: files } satisfies Job);
    });
  } finally {
    worker.terminate();
  }
}
